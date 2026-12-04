/**
 * Garmin / COROS FIT 二进制无损原位坐标修改器
 * 严禁重编码：仅在原 ArrayBuffer 拷贝上定点覆写 sint32 坐标字段并重算尾部 CRC-16
 */
(function (root) {
  'use strict';

  const CRC_TABLE = [
    0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
    0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
  ];

  const SEMICIRCLES_TO_DEG = 180.0 / 2147483648.0; // 180 / 2^31
  const DEG_TO_SEMICIRCLES = 2147483648.0 / 180.0; // 2^31 / 180
  const SINT32_INVALID = 0x7fffffff; // 2147483647
  const BASE_TYPE_SINT32_MASK = 0x1f;
  const BASE_TYPE_SINT32_NUM = 0x05; // 0x85 & 0x1f === 0x05

  /**
   * 需要原位修改的 Global Message 及其成对 (latFieldDefNum, lonFieldDefNum)
   */
  const COORD_FIELD_PAIRS = {
    20: [[0, 1]], // Record: position_lat, position_long
    19: [
      [3, 4], // Lap: start_position_lat, start_position_long
      [5, 6], // Lap: end_position_lat, end_position_long
    ],
    18: [
      [3, 4], // Session: start_position_lat, start_position_long
      [29, 30], // Session: nec_lat, nec_long
      [31, 32], // Session: swc_lat, swc_long
    ],
    32: [[2, 3]], // Course Point: position_lat, position_long
  };

  /**
   * Garmin FIT 标准 nibble 查表 CRC-16
   */
  function computeFitCrc(bytes, start, end) {
    let crc = 0;
    for (let i = start; i < end; i++) {
      const byte = bytes[i];
      let tmp = CRC_TABLE[crc & 0xf];
      crc = (crc >> 4) & 0x0fff;
      crc = crc ^ tmp ^ CRC_TABLE[byte & 0xf];

      tmp = CRC_TABLE[crc & 0xf];
      crc = (crc >> 4) & 0x0fff;
      crc = crc ^ tmp ^ CRC_TABLE[(byte >> 4) & 0xf];
    }
    return crc & 0xffff;
  }

  /**
   * 原位无损修改 FIT 二进制缓冲区的经纬度坐标
   * @param {ArrayBuffer} inputBuffer 原始 FIT ArrayBuffer
   * @param {(lat: number, lon: number) => [number, number, boolean]} transformFn 坐标转换函数
   * @param {{ skipLeadingPoints?: number }} [options] 可选参数：skipLeadingPoints 保留前 N 个轨迹点不转换（用于规避 iOS Apple 健身 FB25306175 首段双重加偏 Bug）
   */
  function patchFitBuffer(inputBuffer, transformFn, options) {
    if (!inputBuffer || inputBuffer.byteLength < 14) {
      throw new Error('文件体积过小，不是合法的 .fit 文件');
    }

    const skipLeadingPoints = Math.max(
      0,
      Math.floor((options && options.skipLeadingPoints) || 0)
    );

    const outBuffer = inputBuffer.slice(0);
    const view = new DataView(outBuffer);
    const bytes = new Uint8Array(outBuffer);

    let blockOffset = 0;
    let seenTrackPoints = 0;
    let skippedLeadingPoints = 0;
    let patchedTrackPoints = 0;
    let patchedSummaryPairs = 0;
    let skippedOutOfChina = 0;
    const trackBefore = [];
    const trackAfter = [];
    let firstPairSample = null;
    let oldCrcHex = '';
    let newCrcHex = '';

    while (blockOffset < bytes.length) {
      if (blockOffset + 14 > bytes.length) {
        throw new Error('FIT 文件头不完整或已损坏');
      }

      const headerSize = bytes[blockOffset];
      if (headerSize !== 12 && headerSize !== 14) {
        throw new Error(`不支持的 FIT Header 长度 (${headerSize})`);
      }

      // 校验 '.FIT' 魔数
      const magic = String.fromCharCode(
        bytes[blockOffset + 8],
        bytes[blockOffset + 9],
        bytes[blockOffset + 10],
        bytes[blockOffset + 11]
      );
      if (magic !== '.FIT') {
        throw new Error('文件头缺少 .FIT 标识，不是合法的 FIT 文件');
      }

      const dataSize = view.getUint32(blockOffset + 4, true);
      const dataStart = blockOffset + headerSize;
      const dataEnd = dataStart + dataSize;
      const crcOffset = dataEnd;

      if (crcOffset + 2 > bytes.length) {
        throw new Error('FIT 数据区长度超出文件实际字节数，文件可能已截断');
      }

      // 校验原文件 CRC（帮助提早发现损坏源）
      const headerCrc =
        headerSize === 14 ? view.getUint16(blockOffset + 12, true) : 0;
      const crcCalcStart =
        headerSize === 14 && headerCrc !== 0 ? dataStart : blockOffset;
      const origFileCrc = view.getUint16(crcOffset, true);
      oldCrcHex = '0x' + origFileCrc.toString(16).toUpperCase().padStart(4, '0');

      const definitions = Object.create(null);
      let offset = dataStart;

      while (offset < dataEnd) {
        const recordHeader = bytes[offset];
        offset += 1;

        // 情况 A：压缩时间戳数据消息 ((recordHeader & 0x80) !== 0)
        if ((recordHeader & 0x80) !== 0) {
          const localMsgType = (recordHeader >> 5) & 0x03;
          const def = definitions[localMsgType];
          if (!def) {
            throw new Error(
              `FIT 解析异常：未定义压缩时间戳消息 localMsgType=${localMsgType}`
            );
          }
          patchDataMessage(def, offset);
          offset += def.totalSize;
        }
        // 情况 B：定义消息 ((recordHeader & 0x40) !== 0)
        else if ((recordHeader & 0x40) !== 0) {
          const localMsgType = recordHeader & 0x0f;
          const hasDevData = (recordHeader & 0x20) !== 0;

          if (offset + 5 > dataEnd) {
            throw new Error('FIT 定义消息越界');
          }

          // offset + 0: Reserved
          const architecture = bytes[offset + 1];
          const littleEndian = architecture === 0;
          const globalMsgNum = view.getUint16(offset + 2, littleEndian);
          const numFields = bytes[offset + 4];
          offset += 5;

          const fieldMap = Object.create(null);
          let relOffset = 0;

          if (offset + numFields * 3 > dataEnd) {
            throw new Error('FIT 字段定义越界');
          }

          for (let i = 0; i < numFields; i++) {
            const fieldDefNum = bytes[offset];
            const size = bytes[offset + 1];
            const baseType = bytes[offset + 2];
            fieldMap[fieldDefNum] = {
              fieldDefNum,
              size,
              baseType,
              relOffset,
            };
            relOffset += size;
            offset += 3;
          }

          if (hasDevData) {
            if (offset + 1 > dataEnd) {
              throw new Error('FIT 开发者字段计数越界');
            }
            const numDevFields = bytes[offset];
            offset += 1;
            if (offset + numDevFields * 3 > dataEnd) {
              throw new Error('FIT 开发者字段定义越界');
            }
            for (let i = 0; i < numDevFields; i++) {
              const devSize = bytes[offset + 1];
              relOffset += devSize;
              offset += 3;
            }
          }

          // 预筛该定义是否含需要转换的成对坐标字段
          const activePairs = [];
          const candidatePairs = COORD_FIELD_PAIRS[globalMsgNum];
          if (candidatePairs) {
            for (const [latNum, lonNum] of candidatePairs) {
              const latField = fieldMap[latNum];
              const lonField = fieldMap[lonNum];
              if (
                latField &&
                lonField &&
                latField.size === 4 &&
                lonField.size === 4 &&
                (latField.baseType & BASE_TYPE_SINT32_MASK) ===
                  BASE_TYPE_SINT32_NUM &&
                (lonField.baseType & BASE_TYPE_SINT32_MASK) ===
                  BASE_TYPE_SINT32_NUM
              ) {
                activePairs.push([latField.relOffset, lonField.relOffset]);
              }
            }
          }

          definitions[localMsgType] = {
            globalMsgNum,
            littleEndian,
            totalSize: relOffset,
            activePairs,
          };
        }
        // 情况 C：普通数据消息 ((recordHeader & 0xC0) === 0)
        else {
          const localMsgType = recordHeader & 0x0f;
          const def = definitions[localMsgType];
          if (!def) {
            throw new Error(
              `FIT 解析异常：未定义普通数据消息 localMsgType=${localMsgType}`
            );
          }
          patchDataMessage(def, offset);
          offset += def.totalSize;
        }
      }

      if (offset !== dataEnd) {
        throw new Error(
          `FIT 数据区游标未对齐 (offset=${offset}, expected=${dataEnd})`
        );
      }

      // 重新计算并写回文件尾部 2 字节 CRC-16（Little-Endian）
      const newFileCrc = computeFitCrc(bytes, crcCalcStart, dataEnd);
      view.setUint16(crcOffset, newFileCrc, true);
      newCrcHex = '0x' + newFileCrc.toString(16).toUpperCase().padStart(4, '0');

      blockOffset = crcOffset + 2;
    }

    function patchDataMessage(def, msgStartOffset) {
      if (msgStartOffset + def.totalSize > bytes.length) {
        throw new Error('FIT 数据消息越界');
      }
      if (def.activePairs.length === 0) return;

      for (let i = 0; i < def.activePairs.length; i++) {
        const [latRel, lonRel] = def.activePairs[i];
        const latAbs = msgStartOffset + latRel;
        const lonAbs = msgStartOffset + lonRel;

        const rawLat = view.getInt32(latAbs, def.littleEndian);
        const rawLon = view.getInt32(lonAbs, def.littleEndian);

        // 跳过无效坐标 0x7FFFFFFF
        if (rawLat === SINT32_INVALID || rawLon === SINT32_INVALID) {
          continue;
        }

        const latDeg = rawLat * SEMICIRCLES_TO_DEG;
        const lonDeg = rawLon * SEMICIRCLES_TO_DEG;

        if (Math.abs(latDeg) > 90 || Math.abs(lonDeg) > 180) {
          continue;
        }

        const [newLatDeg, newLonDeg, changed] = transformFn(latDeg, lonDeg);

        if (!changed) {
          skippedOutOfChina += 1;
          if (def.globalMsgNum === 20) {
            trackBefore.push([latDeg, lonDeg]);
            trackAfter.push([latDeg, lonDeg]);
          }
          continue;
        }

        // Apple 健身 FB25306175 规避：保留前 N 个有效 Record 轨迹点为原坐标
        if (def.globalMsgNum === 20) {
          seenTrackPoints += 1;
          if (seenTrackPoints <= skipLeadingPoints) {
            skippedLeadingPoints += 1;
            trackBefore.push([latDeg, lonDeg]);
            trackAfter.push([latDeg, lonDeg]);
            continue;
          }
        }

        const newRawLat = Math.round(newLatDeg * DEG_TO_SEMICIRCLES);
        const newRawLon = Math.round(newLonDeg * DEG_TO_SEMICIRCLES);

        view.setInt32(latAbs, newRawLat, def.littleEndian);
        view.setInt32(lonAbs, newRawLon, def.littleEndian);

        if (!firstPairSample) {
          firstPairSample = {
            before: [latDeg, lonDeg],
            after: [
              newRawLat * SEMICIRCLES_TO_DEG,
              newRawLon * SEMICIRCLES_TO_DEG,
            ],
          };
        }

        if (def.globalMsgNum === 20) {
          patchedTrackPoints += 1;
          trackBefore.push([latDeg, lonDeg]);
          trackAfter.push([
            newRawLat * SEMICIRCLES_TO_DEG,
            newRawLon * SEMICIRCLES_TO_DEG,
          ]);
        } else {
          patchedSummaryPairs += 1;
        }
      }
    }

    return {
      buffer: outBuffer,
      originalBytes: inputBuffer.byteLength,
      outputBytes: outBuffer.byteLength,
      patchedTrackPoints,
      skippedLeadingPoints,
      patchedSummaryPairs,
      totalPatched: patchedTrackPoints + patchedSummaryPairs,
      skippedOutOfChina,
      oldCrcHex,
      newCrcHex,
      firstPairSample,
      trackBefore,
      trackAfter,
    };
  }

  root.CorosFitPatcher = {
    patchFitBuffer,
    computeFitCrc,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
