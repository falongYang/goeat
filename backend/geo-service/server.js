'use strict';

/**
 * goeat v2.0 — geo-service（逆地理编码代理）
 * 口径源：CONTRACT.md §8.3、§8.5(reverseGeocode)、§8.0-2、§9.2、§9.5。
 *
 * 零依赖（node 内置模块），PORT 环境变量（默认 3202）。
 * 红线（§8.3）：定位只取经纬度，逆地理编码/POI 一律走自有后端代理，前端不拼第三方 key。
 *  - MAP_SERVICE_KEY 缺失 → 不发起任何上游请求，直接 §8.3 降级体，绝不伪造真实地址。
 *  - 上游失败 → 静默降级，擦除上游错误细节，绝不回显 key。
 *
 * 环境变量：
 *  - PORT             监听端口（默认 3202）
 *  - MAP_SERVICE_KEY  地图 WebService Key（仅服务端持有，当前未就绪）
 *  - MAP_SERVICE_URL  上游逆地理编码 URL（可含占位符 {lat}/{lng}/{key}，未配置则不请求）
 */

const http = require('node:http');
const { URL } = require('node:url');

const PORT = Number.parseInt(process.env.PORT || '3202', 10) || 3202;
const HOST = process.env.HOST || '0.0.0.0';
const MAP_SERVICE_KEY = process.env.MAP_SERVICE_KEY || '';
const MAP_SERVICE_URL = process.env.MAP_SERVICE_URL || '';

const GEO_READY = MAP_SERVICE_KEY.length > 0 && MAP_SERVICE_URL.length > 0;

function wrap(res, code, data, message, httpStatus) {
  const status = httpStatus || 200;
  const body = code === 0 ? { code: 0, data } : { code, message: message || 'error' };
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

/** §8.3 规定降级体：固定文案 + degraded + fixture，不伪造地址/POI。 */
function degradedResult() {
  return { address: '定位解析暂不可用', degraded: true, source: 'fixture' };
}

function isValidLatLng(lat, lng) {
  return typeof lat === 'number' && isFinite(lat) && lat >= -90 && lat <= 90
    && typeof lng === 'number' && isFinite(lng) && lng >= -180 && lng <= 180;
}

/**
 * 逆地理编码代理：仅在 key 与 URL 齐备时才请求上游，服务端带 key。
 * 上游响应按常见字段address/city/district兼容解析；任何异常一律降级，绝不回显上游错误/key。
 */
async function resolveLocation(lat, lng) {
  if (!GEO_READY) return degradedResult();
  try {
    const target = MAP_SERVICE_URL
      .replace('{lat}', encodeURIComponent(String(lat)))
      .replace('{lng}', encodeURIComponent(String(lng)))
      .replace('{key}', encodeURIComponent(MAP_SERVICE_KEY));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 2500);
    let resp;
    try {
      resp = await fetch(target, { headers: { 'X-Auth-Key': MAP_SERVICE_KEY }, signal: ctl.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!resp || !resp.ok) return degradedResult();
    const json = await resp.json();
    const root = (json && (json.data || json.result || json)) || {};
    const address = root.address || root.formatted_address || (root.addressComponent && root.addressComponent.address);
    if (typeof address !== 'string' || address.length === 0) return degradedResult();
    const city = root.city || (root.addressComponent && root.addressComponent.city) || '';
    const district = root.district || (root.addressComponent && root.addressComponent.district) || '';
    // 仅返回解析出的最小集合；nearbyMerchantIds 只有上游明确给出才透传，绝不伪造 POI。
    return {
      address,
      city: String(city),
      district: String(district),
      ...(Array.isArray(root.nearbyMerchantIds) ? { nearbyMerchantIds: root.nearbyMerchantIds } : {}),
      source: 'real',
      degraded: false,
    };
  } catch (_e) {
    return degradedResult();
  }
}

function route(req, res, url) {
  const p = url.pathname;

  if (req.method === 'GET' && p === '/health') {
    return wrap(res, 0, { ok: true, service: 'geo', ts: Date.now() });
  }

  if (req.method === 'GET' && p === '/api/reverse-geocode') {
    const lat = Number(url.searchParams.get('lat'));
    const lng = Number(url.searchParams.get('lng'));
    if (!isValidLatLng(lat, lng)) return wrap(res, 400, undefined, 'invalid lat/lng', 400);
    return resolveLocation(lat, lng).then((data) => wrap(res, 0, data));
  }

  return wrap(res, 404, undefined, 'not found', 404);
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  } catch (_e) {
    return wrap(res, 400, undefined, 'bad url', 400);
  }
  Promise.resolve(route(req, res, url)).catch(() => {
    if (!res.headersSent) wrap(res, 500, undefined, 'internal error', 500);
    else res.end();
  });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    process.stdout.write(`[geo-service] listening on ${HOST}:${PORT} geoReady=${GEO_READY}\n`);
  });
}

module.exports = { degradedResult, isValidLatLng, GEO_READY };
