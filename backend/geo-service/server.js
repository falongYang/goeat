'use strict';

/**
 * goeat v2.0 — geo-service（逆地理编码代理：有 key 上游 + 无 key 公网接口）
 * 口径源：CONTRACT.md §8.3、§8.5(reverseGeocode)、§8.0-2、§9.2、§9.5。
 *
 * 零依赖（node 内置模块），PORT 环境变量（默认 3202）。
 * 红线（§8.3）：定位只取经纬度，逆地理编码/POI 一律走自有后端代理，前端不拼第三方 key。
 * 红线（§8.0-2）：绝不伪造真实地址/POI；上游不可达/限流/字段缺失一律 §8.3 降级体。
 *
 * 上游优先级：
 *  1) MAP_SERVICE_KEY + MAP_SERVICE_URL 齐备 → 原有有 key 路径（服务端携带 key）。
 *  2) 无 key 且 GEO_KEYLESS_ENABLED !== 'false' → keyless 公网接口（默认已启用，因用户暂无地图 key）。
 *  3) 否则 → 降级体。
 *  有 key 路径请求失败不回退 keyless（避免掩盖凭据错误），直接降级。
 *
 * keyless 上游实测（2026-12-10，从腾讯云 Ubuntu 22.04 / Node v22.23.5 服务器侧）：
 *  - Nominatim（nominatim.openstreetmap.org）HTTP/HTTPS 均 TCP 超时（HTTP:000），服务器侧不可达，未设为默认。
 *  - BigDataCloud 免 key 反向地理编码（api.bigdatacloud.net/data/reverse-geocode-client）HTTP 200，
 *    稳定返回 city/locality/principalSubdivision/countryName 等真实字段，已设为默认 GEO_KEYLESS_URL。
 *  - 该服务器 Node 全局 fetch(undici) 对 BigDataCloud 超时，而 node:https with family:4 稳定 200；
 *    故 keyless 请求统一走 node:https/node:http（family:4、短超时），不使用全局 fetch。
 *
 * 环境变量：
 *  - PORT               监听端口（默认 3202）
 *  - HOST               监听地址（默认 0.0.0.0）
 *  - MAP_SERVICE_KEY    地图 WebService Key（仅服务端持有；当前未就绪）
 *  - MAP_SERVICE_URL    有 key 上游 URL（可含占位符 {lat}/{lng}/{key}）
 *  - GEO_KEYLESS_ENABLED   'false' 关闭 keyless；默认 true（用户暂无 key）
 *  - GEO_KEYLESS_URL       keyless 上游 URL（含 {lat}/{lng} 占位符；默认 BigDataCloud，见上）
 *  - GEO_KEYLESS_TIMEOUT_MS 上游超时毫秒（默认 6000，短超时；服务器侧实测上游偶发 3s+ 抖动）
 *  - GEO_KEYLESS_CACHE_TTL_MS 成功结果缓存毫秒（默认 600000 = 10min）
 *  - GEO_KEYLESS_CACHE_MAX   缓存条目上限（默认 500，超出淘汰最早条目）
 */

const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');

const PORT = Number.parseInt(process.env.PORT || '3202', 10) || 3202;
const HOST = process.env.HOST || '0.0.0.0';
const MAP_SERVICE_KEY = process.env.MAP_SERVICE_KEY || '';
const MAP_SERVICE_URL = process.env.MAP_SERVICE_URL || '';
const GEO_KEYLESS_ENABLED = process.env.GEO_KEYLESS_ENABLED !== 'false';
const GEO_KEYLESS_URL = process.env.GEO_KEYLESS_URL
  || 'https://api.bigdatacloud.net/data/reverse-geocode-client?latitude={lat}&longitude={lng}&localityLanguage=zh-CN';
const GEO_KEYLESS_TIMEOUT_MS = Math.max(800, Number.parseInt(process.env.GEO_KEYLESS_TIMEOUT_MS || '6000', 10) || 6000);
const GEO_KEYLESS_CACHE_TTL_MS = Math.max(0, Number.parseInt(process.env.GEO_KEYLESS_CACHE_TTL_MS || '600000', 10) || 600000);
const GEO_KEYLESS_CACHE_MAX = Math.max(1, Number.parseInt(process.env.GEO_KEYLESS_CACHE_MAX || '500', 10) || 500);

// 合规 UA：携带产品标识与联系标识（Nominatim usage policy 要求；对 BigDataCloud 亦无害）。
const GEO_UA = process.env.GEO_KEYLESS_UA || 'goeat-geo-service/1.0 (contact: loganyang@goeat.local)';

const KEYED_READY = MAP_SERVICE_KEY.length > 0 && MAP_SERVICE_URL.length > 0;
const KEYLESS_READY = GEO_KEYLESS_ENABLED && GEO_KEYLESS_URL.length > 0;
const GEO_READY = KEYED_READY || KEYLESS_READY; // 兼容旧导出语义

// keyless 成功结果进程内缓存：key = "lat,lng"（5 位小数），value = {data, expiresAt}。
// 只缓存成功解析结果，不缓存降级；命中即返回同一真实数据，不二次请求上游。
const keylessCache = new Map();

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
 * 零依赖 HTTP(S) JSON GET（node:https/node:http，family:4 规避服务器 IPv6 超时）。
 * 任何异常/非 2xx/超时/非法 JSON 一律 resolve(null)，绝不把上游错误细节带出。
 */
function requestJson(targetUrl, timeoutMs, headers) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(targetUrl);
    } catch (_e) {
      resolve(null);
      return;
    }
    const lib = u.protocol === 'https:' ? https : http;
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    let req;
    try {
      req = lib.get({
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || undefined,
        path: `${u.pathname}${u.search}`,
        family: 4,
        headers: Object.assign({ 'User-Agent': GEO_UA, Accept: 'application/json' }, headers || {}),
        timeout: timeoutMs,
      }, (res) => {
        const status = res.statusCode || 0;
        if (status < 200 || status >= 300) {
          res.resume();
          done(null);
          return;
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (raw.length < 1e6) raw += chunk;
        });
        res.on('end', () => {
          try {
            done(JSON.parse(raw));
          } catch (_e) {
            done(null);
          }
        });
        res.on('error', () => done(null));
      });
    } catch (_e) {
      done(null);
      return;
    }
    req.on('timeout', () => {
      req.destroy();
      done(null);
    });
    req.on('error', () => done(null));
  });
}

/**
 * 解析 keyless 上游响应为 {address,city,district}，兼容两类格式：
 *  - BigDataCloud reverse-geocode-client：city/locality/principalSubdivision/postcode/countryName；
 *  - Nominatim jsonv2：display_name / address{city,town,county,state,...}。
 * 只取上游明确给出的字段拼接地址，缺任一核心字段（city/district 均空）即视为字段缺失 → 降级。
 * 相邻重复字段（如直辖市 city===principalSubdivision）去重，不引入上游未给的字面量。
 */
function parseKeyless(json) {
  if (!json || typeof json !== 'object') return null;
  let city = '';
  let district = '';
  let address = '';
  let region = '';

  if (typeof json.city === 'string' || typeof json.locality === 'string' || typeof json.principalSubdivision === 'string') {
    // BigDataCloud 形状
    city = String(json.city || json.locality || json.principalSubdivision || '');
    district = String(json.locality || '');
    region = String(json.principalSubdivision || '');
    const country = String(json.countryName || '');
    const postcode = String(json.postcode || '');
    const parts = [country, region, city, district, postcode].filter((s) => s.length > 0);
    address = dedupeAdjacent(parts).join('');
  } else if (json.address && typeof json.address === 'object') {
    // Nominatim jsonv2 形状
    const a = json.address;
    city = String(a.city || a.town || a.village || a.state || '');
    district = String(a.county || a.district || a.suburb || '');
    region = String(a.state || '');
    const country = String(a.country || '');
    const parts = [country, region, city, district].filter((s) => s.length > 0);
    address = dedupeAdjacent(parts).join('') || String(json.display_name || '');
  } else if (typeof json.display_name === 'string') {
    address = json.display_name;
    city = '';
    district = '';
  }

  if (!address) return null;
  if (!city && !district) return null; // 字段缺失 → 降级，不伪造
  return { address, city: String(city), district: String(district) };
}

function dedupeAdjacent(parts) {
  const out = [];
  for (const p of parts) {
    if (out.length === 0 || out[out.length - 1] !== p) out.push(p);
  }
  return out;
}

function cacheKey(lat, lng) {
  return `${lat.toFixed(5)},${lng.toFixed(5)}`;
}

function cacheGet(key) {
  const hit = keylessCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    keylessCache.delete(key);
    return null;
  }
  return hit.data;
}

function cacheSet(key, data) {
  if (GEO_KEYLESS_CACHE_TTL_MS <= 0) return;
  if (keylessCache.has(key)) keylessCache.delete(key);
  keylessCache.set(key, { data, expiresAt: Date.now() + GEO_KEYLESS_CACHE_TTL_MS });
  while (keylessCache.size > GEO_KEYLESS_CACHE_MAX) {
    const oldest = keylessCache.keys().next().value;
    if (oldest === undefined) break;
    keylessCache.delete(oldest);
  }
}

/** keyless 公网接口分支：短超时 + 缓存 + 失败静默降级，绝不回显上游错误或 key。 */
async function resolveKeyless(lat, lng) {
  const key = cacheKey(lat, lng);
  const cached = cacheGet(key);
  if (cached) return cached;
  const target = GEO_KEYLESS_URL
    .replace('{lat}', encodeURIComponent(String(lat)))
    .replace('{lng}', encodeURIComponent(String(lng)));
  const json = await requestJson(target, GEO_KEYLESS_TIMEOUT_MS);
  const parsed = parseKeyless(json);
  if (!parsed) return degradedResult();
  const data = { ...parsed, source: 'real', degraded: false, provider: 'keyless' };
  cacheSet(key, data);
  return data;
}

/**
 * 有 key 上游路径（保留原逻辑）：仅在 key 与 URL 齐备时才请求上游，服务端带 key。
 * 上游响应按常见字段 address/city/district 兼容解析；任何异常一律降级，绝不回显上游错误/key。
 */
async function resolveKeyed(lat, lng) {
  if (!KEYED_READY) return degradedResult();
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

async function resolveLocation(lat, lng) {
  if (KEYED_READY) return resolveKeyed(lat, lng);
  if (KEYLESS_READY) return resolveKeyless(lat, lng);
  return degradedResult();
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
    process.stdout.write(
      `[geo-service] listening on ${HOST}:${PORT} keyedReady=${KEYED_READY} keylessReady=${KEYLESS_READY}\n`,
    );
  });
}

module.exports = {
  degradedResult,
  isValidLatLng,
  GEO_READY,
  KEYED_READY,
  KEYLESS_READY,
  parseKeyless,
  resolveLocation,
};
