/**
 * WGS-84 <-> GCJ-02 坐标系无损互转核心算法
 * 采用 Krasovsky 1940 椭球参数与精确迭代逆向还原（误差 < 1e-9°，优于 0.1mm）
 */
(function (root) {
  'use strict';

  const PI = Math.PI;
  const A = 6378245.0; // Krasovsky 1940 长半轴
  const EE = 0.00669342162296594323; // 偏心率平方

  /**
   * 粗略判断是否在中国大陆范围之外
   */
  function isOutOfChina(lat, lon) {
    return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
  }

  function transformLat(x, y) {
    let ret =
      -100.0 +
      2.0 * x +
      3.0 * y +
      0.2 * y * y +
      0.1 * x * y +
      0.2 * Math.sqrt(Math.abs(x));
    ret +=
      ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) /
      3.0;
    ret +=
      ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
    ret +=
      ((160.0 * Math.sin((y / 12.0) * PI) +
        320.0 * Math.sin((y * PI) / 30.0)) *
        2.0) /
      3.0;
    return ret;
  }

  function transformLon(x, y) {
    let ret =
      300.0 +
      x +
      2.0 * y +
      0.1 * x * x +
      0.1 * x * y +
      0.1 * Math.sqrt(Math.abs(x));
    ret +=
      ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) /
      3.0;
    ret +=
      ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
    ret +=
      ((150.0 * Math.sin((x / 12.0) * PI) +
        300.0 * Math.sin((x / 30.0) * PI)) *
        2.0) /
      3.0;
    return ret;
  }

  function computeDelta(lat, lon) {
    let dLat = transformLat(lon - 105.0, lat - 35.0);
    let dLon = transformLon(lon - 105.0, lat - 35.0);
    const radLat = (lat / 180.0) * PI;
    let magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
    dLon = (dLon * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
    return { dLat, dLon };
  }

  /**
   * 正向转换：WGS-84 -> GCJ-02
   * @param {number} lat 纬度
   * @param {number} lon 经度
   * @returns {[number, number, boolean]} [newLat, newLon, changed]
   */
  function wgs84ToGcj02(lat, lon) {
    if (isOutOfChina(lat, lon)) {
      return [lat, lon, false];
    }
    const { dLat, dLon } = computeDelta(lat, lon);
    return [lat + dLat, lon + dLon, true];
  }

  /**
   * 精确逆向转换：GCJ-02 -> WGS-84（迭代逼近法，精度优于厘米级）
   * @param {number} lat 纬度
   * @param {number} lon 经度
   * @returns {[number, number, boolean]} [newLat, newLon, changed]
   */
  function gcj02ToWgs84(lat, lon) {
    if (isOutOfChina(lat, lon)) {
      return [lat, lon, false];
    }
    let wgsLat = lat;
    let wgsLon = lon;
    for (let i = 0; i < 10; i++) {
      const [estLat, estLon] = wgs84ToGcj02(wgsLat, wgsLon);
      const errLat = estLat - lat;
      const errLon = estLon - lon;
      wgsLat -= errLat;
      wgsLon -= errLon;
      if (Math.abs(errLat) < 1e-9 && Math.abs(errLon) < 1e-9) {
        break;
      }
    }
    return [wgsLat, wgsLon, true];
  }

  /**
   * 计算两点地面距离（米，Haversine 公式，用于展示偏移距离）
   */
  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (d) => (d * PI) / 180.0;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  const api = {
    isOutOfChina,
    wgs84ToGcj02,
    gcj02ToWgs84,
    haversineMeters,
  };

  root.CorosCoordTransform = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
