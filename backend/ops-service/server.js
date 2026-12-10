'use strict';

/**
 * goeat v2.0 — ops-service（埋点聚合 / 内容安全适配器）
 * 口径源：CONTRACT.md §7.2、§8.7-P2-3(敏感字段递归过滤)、§8.7-P3-7(review 视同放行)、§9.2、§9.5。
 *
 * 零依赖（node 内置模块），PORT 环境变量（默认 3203）。
 * 红线（团队准则「遥测/埋点不得阻断、改鉴权或泄密」）：
 *  - 事件白名单 14 项（§7.7），非白名单静默 ok，不入库。
 *  - 敏感键 code/phone/licenseNo/evidence 递归剔除（比云端顶层过滤更严，供 cloud-be 对齐参考）。
 *  - analytics 聚合绝不回传 openid / params 敏感字段。
 *  - 内容安全无凭据一律降级放行 {pass:true,degraded:true,source:'fixture'}，text 不落日志/响应。
 *  - suggest:'review' 视同放行（P3-7），仅 risky 拦截。
 *
 * 环境变量：
 *  - PORT               监听端口（默认 3203）
 *  - CONTENT_CHECK_URL  可选自建审核上游（含 {text}?占位符），未配置则不请求
 *  - CONTENT_CHECK_KEY  可选审核凭据（仅服务端持有）
 */

const http = require('node:http');
const { URL } = require('node:url');

const PORT = Number.parseInt(process.env.PORT || '3203', 10) || 3203;
const HOST = process.env.HOST || '0.0.0.0';
const CONTENT_CHECK_URL = process.env.CONTENT_CHECK_URL || '';
const CONTENT_CHECK_KEY = process.env.CONTENT_CHECK_KEY || '';
const CHECK_READY = CONTENT_CHECK_URL.length > 0 && CONTENT_CHECK_KEY.length > 0;

const ANALYTICS_EVENTS = [
  'app_launch', 'scene_select', 'spin_start', 'spin_result', 'merchant_view', 'compare_view',
  'best_price_click', 'coupon_auto_claimed', 'coupon_claim', 'favorite_toggle', 'filter_apply',
  'search_query', 'share_click', 'price_watch_subscribe',
];
const SENSITIVE_KEYS = ['code', 'phone', 'licenseNo', 'evidence'];

// 进程内埋点账本（离线骨架；生产应换持久存储）。记录 {event,ts,params}，绝不存 openid。
const analyticsStore = [];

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

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

/** 递归剔除敏感键（§8.7-P2-3），只保留标量/数组内的标量，绝不透传 code/phone 等。 */
function sanitizeParams(value, depth) {
  if (depth > 6) return undefined;
  if (value === null || typeof value !== 'object') {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
  }
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const clean = sanitizeParams(item, depth + 1);
      if (clean !== undefined) out.push(clean);
    }
    return out;
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (SENSITIVE_KEYS.includes(key)) continue;
    const clean = sanitizeParams(value[key], depth + 1);
    if (clean !== undefined) out[key] = clean;
  }
  return out;
}

function degradedContentResult() {
  return { pass: true, degraded: true, source: 'fixture' };
}

/**
 * 内容安全适配器：默认降级放行；有凭据且上游给出明确 suggested 语义时才判。
 * 上游字段兼容 suggest/label/pass；review（含 'review'、'review' 数组、label=1）一律放行。
 */
async function checkContent(text) {
  if (!CHECK_READY || typeof text !== 'string' || text.length === 0) return degradedContentResult();
  try {
    const target = CONTENT_CHECK_URL.replace('{text}', encodeURIComponent(text));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 2500);
    let resp;
    try {
      resp = await fetch(target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Key': CONTENT_CHECK_KEY },
        body: JSON.stringify({ content: text, version: 2, scene: 1 }),
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!resp || !resp.ok) return degradedContentResult();
    const json = await resp.json();
    const result = (json && (json.result || json.data || json)) || {};
    const raw = result.suggest !== undefined ? result.suggest : result.label;
    let suggest = raw;
    if (Array.isArray(raw)) suggest = raw[0];
    // 归一化：0/'pass'/'review'/1 均视同放行；仅 'risky'/2 拦截。
    const risky = suggest === 'risky' || suggest === 2 || suggest === '2';
    if (risky) return { pass: false, degraded: false, source: 'real', reason: 'risky' };
    return { pass: true, degraded: false, source: 'real' };
  } catch (_e) {
    return degradedContentResult();
  }
}

function route(req, res, url) {
  const p = url.pathname;

  if (req.method === 'GET' && p === '/health') {
    return wrap(res, 0, { ok: true, service: 'ops', ts: Date.now() });
  }

  // 埋点写入（静默 ok，不阻断业务；不存 openid）
  if (req.method === 'POST' && p === '/api/track') {
    return readJsonBody(req).then((body) => {
      const event = body.event;
      if (!ANALYTICS_EVENTS.includes(event)) return wrap(res, 0, { ok: true, ignored: true });
      const ts = Number.isFinite(body.ts) ? body.ts : Date.now();
      const params = body.params && typeof body.params === 'object' ? sanitizeParams(body.params, 0) : null;
      analyticsStore.push({ event, ts, params });
      return wrap(res, 0, { ok: true });
    });
  }

  // 运营只读聚合：按 event 汇总 count/lastTs，绝不回传 openid/params
  if (req.method === 'GET' && p === '/api/analytics') {
    const agg = {};
    for (const rec of analyticsStore) {
      if (!agg[rec.event]) agg[rec.event] = { event: rec.event, count: 0, lastTs: 0 };
      agg[rec.event].count += 1;
      if (rec.ts > agg[rec.event].lastTs) agg[rec.event].lastTs = rec.ts;
    }
    const list = Object.keys(agg).map((k) => agg[k]).sort((a, b) => b.lastTs - a.lastTs);
    return wrap(res, 0, { list, source: 'fixture', degraded: true });
  }

  // 内容安全
  if (req.method === 'POST' && p === '/api/content/check') {
    return readJsonBody(req).then(async (body) => {
      const data = await checkContent(body.text);
      return wrap(res, 0, data);
    });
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
    process.stdout.write(`[ops-service] listening on ${HOST}:${PORT} contentCheckReady=${CHECK_READY}\n`);
  });
}

module.exports = { sanitizeParams, degradedContentResult, analyticsStore, CHECK_READY };
