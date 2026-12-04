/**
 * 零依赖纯前端 ZIP 打包器（PKZIP Store 模式 + UTF-8 文件名支持 + 标准 IEEE CRC-32）
 * 兼容 iOS 文件 App、macOS 归档实用工具与 Windows 资源管理器，100% 离线可用
 */
(function (root) {
  'use strict';

  const CRC32_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    CRC32_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function toDosDateTime(date) {
    const year = Math.max(1980, date.getFullYear()) - 1980;
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const hours = date.getHours();
    const minutes = date.getMinutes();
    const seconds = Math.floor(date.getSeconds() / 2);

    const dosTime = (hours << 11) | (minutes << 5) | seconds;
    const dosDate = (year << 9) | (month << 5) | day;
    return { dosTime, dosDate };
  }

  /**
   * 将多个文件打包为标准 .zip Blob
   * @param {Array<{ name: string, data: ArrayBuffer | Uint8Array }>} entries
   * @returns {Blob}
   */
  function createZipBlob(entries) {
    const encoder = new TextEncoder();
    const now = new Date();
    const { dosTime, dosDate } = toDosDateTime(now);

    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    // 防止重名冲突（如同一文件被重复拖入）
    const usedNames = Object.create(null);

    for (const entry of entries) {
      let safeName = entry.name.replace(/[\\/:*?"<>|]/g, '_');
      if (usedNames[safeName]) {
        usedNames[safeName] += 1;
        const m = safeName.match(/^(.*)(\.[^.]+)$/);
        safeName = m
          ? `${m[1]}_${usedNames[safeName]}${m[2]}`
          : `${safeName}_${usedNames[safeName]}`;
      } else {
        usedNames[safeName] = 1;
      }

      const nameBytes = encoder.encode(safeName);
      const dataBytes =
        entry.data instanceof Uint8Array
          ? entry.data
          : new Uint8Array(entry.data);
      const checksum = crc32(dataBytes);
      const size = dataBytes.length;

      // Local File Header (30 bytes + filename)
      const localHeader = new ArrayBuffer(30 + nameBytes.length);
      const lv = new DataView(localHeader);
      lv.setUint32(0, 0x04034b50, true); // signature
      lv.setUint16(4, 20, true); // version needed (2.0)
      lv.setUint16(6, 0x0800, true); // general purpose bit flag: UTF-8 filename
      lv.setUint16(8, 0, true); // compression method: 0 (store)
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true); // extra field length
      new Uint8Array(localHeader, 30).set(nameBytes);

      localChunks.push(new Uint8Array(localHeader), dataBytes);

      // Central Directory Header (46 bytes + filename)
      const centralHeader = new ArrayBuffer(46 + nameBytes.length);
      const cv = new DataView(centralHeader);
      cv.setUint32(0, 0x02014b50, true); // signature
      cv.setUint16(4, 20, true); // version made by
      cv.setUint16(6, 20, true); // version needed
      cv.setUint16(8, 0x0800, true); // UTF-8 filename
      cv.setUint16(10, 0, true); // store
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, checksum, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true); // extra
      cv.setUint16(32, 0, true); // comment
      cv.setUint16(34, 0, true); // disk number start
      cv.setUint16(36, 0, true); // internal attrs
      cv.setUint32(38, 0, true); // external attrs
      cv.setUint32(42, offset, true); // relative offset of local header
      new Uint8Array(centralHeader, 46).set(nameBytes);

      centralChunks.push(new Uint8Array(centralHeader));
      offset += 30 + nameBytes.length + size;
    }

    const centralOffset = offset;
    let centralSize = 0;
    for (const c of centralChunks) {
      centralSize += c.length;
    }

    // End of Central Directory Record (22 bytes)
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, centralOffset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localChunks, ...centralChunks, new Uint8Array(eocd)], {
      type: 'application/zip',
    });
  }

  root.CorosMiniZip = {
    createZipBlob,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
