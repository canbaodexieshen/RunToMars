/**
 * GPX XML 无损坐标属性替换器
 * 使用原生 DOMParser + XMLSerializer，仅修改节点经纬度属性，保留全部时间戳、心率、步频、功率等扩展标签
 */
(function (root) {
  'use strict';

  const POINT_TAG_NAMES = ['trkpt', 'rtept', 'wpt', 'startPoint', 'endPoint'];

  /**
   * 无损转换 GPX 文本中的经纬度坐标
   * @param {string} xmlText 原始 GPX UTF-8 字符串
   * @param {(lat: number, lon: number) => [number, number, boolean]} transformFn 坐标转换函数
   * @param {{ skipLeadingPoints?: number }} [options] 可选参数：保留前 N 个 trkpt 不转换
   */
  function patchGpxText(xmlText, transformFn, options) {
    if (!xmlText || typeof xmlText !== 'string') {
      throw new Error('GPX 文件内容为空');
    }

    const skipLeadingPoints = Math.max(
      0,
      Math.floor((options && options.skipLeadingPoints) || 0)
    );

    // 提取原始 XML 声明（如 <?xml version="1.0" encoding="UTF-8"?>），防止 XMLSerializer 丢失声明头
    const declMatch = xmlText.match(/^\uFEFF?\s*(<\?xml[^?]*\?>)/i);
    const xmlDeclaration = declMatch ? declMatch[1] : '<?xml version="1.0" encoding="UTF-8"?>';

    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, 'application/xml');

    const parserErrors = xmlDoc.getElementsByTagName('parsererror');
    if (parserErrors.length > 0) {
      throw new Error('GPX XML 解析失败：文件格式不合法');
    }

    let seenTrackPoints = 0;
    let skippedLeadingPoints = 0;
    let patchedTrackPoints = 0;
    let patchedSummaryPairs = 0;
    let skippedOutOfChina = 0;
    const trackBefore = [];
    const trackAfter = [];
    let firstPairSample = null;

    for (const tagName of POINT_TAG_NAMES) {
      const nodes = xmlDoc.getElementsByTagNameNS('*', tagName);
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const latStr = node.getAttribute('lat');
        const lonStr = node.getAttribute('lon');
        if (latStr === null || lonStr === null) continue;

        const lat = parseFloat(latStr);
        const lon = parseFloat(lonStr);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

        const [newLat, newLon, changed] = transformFn(lat, lon);
        if (!changed) {
          skippedOutOfChina += 1;
          if (tagName === 'trkpt') {
            trackBefore.push([lat, lon]);
            trackAfter.push([lat, lon]);
          }
          continue;
        }

        if (tagName === 'trkpt') {
          seenTrackPoints += 1;
          if (seenTrackPoints <= skipLeadingPoints) {
            skippedLeadingPoints += 1;
            trackBefore.push([lat, lon]);
            trackAfter.push([lat, lon]);
            continue;
          }
        }

        node.setAttribute('lat', newLat.toFixed(7));
        node.setAttribute('lon', newLon.toFixed(7));

        if (!firstPairSample) {
          firstPairSample = {
            before: [lat, lon],
            after: [Number(newLat.toFixed(7)), Number(newLon.toFixed(7))],
          };
        }

        if (tagName === 'trkpt') {
          patchedTrackPoints += 1;
          trackBefore.push([lat, lon]);
          trackAfter.push([newLat, newLon]);
        } else {
          patchedSummaryPairs += 1;
        }
      }
    }

    // 处理 <bounds minlat="" minlon="" maxlat="" maxlon=""/>
    const boundsNodes = xmlDoc.getElementsByTagNameNS('*', 'bounds');
    for (let i = 0; i < boundsNodes.length; i++) {
      const b = boundsNodes[i];
      const minLat = parseFloat(b.getAttribute('minlat'));
      const minLon = parseFloat(b.getAttribute('minlon'));
      const maxLat = parseFloat(b.getAttribute('maxlat'));
      const maxLon = parseFloat(b.getAttribute('maxlon'));

      if (
        Number.isFinite(minLat) &&
        Number.isFinite(minLon) &&
        Number.isFinite(maxLat) &&
        Number.isFinite(maxLon)
      ) {
        const [nMinLat, nMinLon, c1] = transformFn(minLat, minLon);
        const [nMaxLat, nMaxLon, c2] = transformFn(maxLat, maxLon);
        if (c1 || c2) {
          b.setAttribute('minlat', Math.min(nMinLat, nMaxLat).toFixed(7));
          b.setAttribute('minlon', Math.min(nMinLon, nMaxLon).toFixed(7));
          b.setAttribute('maxlat', Math.max(nMinLat, nMaxLat).toFixed(7));
          b.setAttribute('maxlon', Math.max(nMinLon, nMaxLon).toFixed(7));
          patchedSummaryPairs += 2;
        }
      }
    }

    const serializer = new XMLSerializer();
    let serialized = serializer.serializeToString(xmlDoc);
    if (!/^\s*<\?xml/i.test(serialized)) {
      serialized = xmlDeclaration + '\n' + serialized;
    }

    const encoder = new TextEncoder();
    const outUint8 = encoder.encode(serialized);
    const origUint8 = encoder.encode(xmlText);

    return {
      text: serialized,
      buffer: outUint8.buffer,
      originalBytes: origUint8.byteLength,
      outputBytes: outUint8.byteLength,
      patchedTrackPoints,
      skippedLeadingPoints,
      patchedSummaryPairs,
      totalPatched: patchedTrackPoints + patchedSummaryPairs,
      skippedOutOfChina,
      firstPairSample,
      trackBefore,
      trackAfter,
    };
  }

  root.CorosGpxPatcher = {
    patchGpxText,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
