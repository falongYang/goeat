'use strict';

/**
 * be-price 适配客户端（CONTRACT.md §9.3 响应签名对接，§9.4 商家从五平台取）。
 *
 * 只读调用 PRICE_SERVICE_URL（默认 http://127.0.0.1:3101）：
 *   - GET /api/quotes              -> data.list: PriceQuote[]（§9.3）
 *   - GET /api/channels/platforms  -> 五平台枚举与能力声明（§9.3）
 * 解析 {code:0,data} 包络（§1.1）。不可达 / 超时 / 结构不符即降级，绝不伪造 real。
 * 发现响应结构与 §9.3 不符时记录到 issues，由交付回执报 lead（不改他人写域）。
 */

const http = require('node:http');
const https = require('node:https');

const DEFAULT_URL = 'http://127.0.0.1:3101';
const TIMEOUT_MS = Number(process.env.PRICE_SERVICE_TIMEOUT_MS) || 1500;

function priceBaseUrl() {
  return (process.env.PRICE_SERVICE_URL || DEFAULT_URL).replace(/\/+$/, '');
}

/** 单次 GET + JSON 解析，超时/非 2xx/解析失败返回 {ok:false,reason}。凭据永不进入日志。 */
function getJson(pathname) {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL(priceBaseUrl() + pathname);
    } catch (_e) {
      return resolve({ ok: false, reason: 'bad_price_service_url' });
    }
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(
      url,
      { method: 'GET', headers: { accept: 'application/json' }, timeout: TIMEOUT_MS },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return resolve({ ok: false, reason: 'http_' + res.statusCode });
          }
          try {
            const json = JSON.parse(text);
            resolve({ ok: true, json });
          } catch (_e) {
            resolve({ ok: false, reason: 'invalid_json' });
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ ok: false, reason: 'unreachable' }));
    req.end();
  });
}

/** 解包 {code:0,data}；返回 data 或 null，code 非零视为错误。 */
function unwrap(json) {
  if (!json || typeof json !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(json, 'code')) {
    if (json.code !== 0) return null;
    return json.data && typeof json.data === 'object' ? json.data : null;
  }
  return json; // 兼容服务端直接返回 data 对象
}

/** 从 /api/channels/platforms 的 data 中提取平台 id 列表，兼容多种声明形状。 */
function extractPlatforms(data) {
  if (!data) return [];
  let arr = null;
  if (Array.isArray(data)) arr = data;
  else if (Array.isArray(data.platforms)) arr = data.platforms;
  else if (Array.isArray(data.list)) arr = data.list;
  if (!arr) return [];
  const out = [];
  for (const item of arr) {
    if (typeof item === 'string') out.push(item);
    else if (item && typeof item === 'object') {
      const id = item.platform || item.id || item.key || item.channel;
      if (typeof id === 'string') out.push(id);
    }
  }
  return Array.from(new Set(out));
}

/** 从 /api/quotes 的 data 中提取 PriceQuote[]，兼容 list/quotes/按 merchantId 分组。 */
function extractQuotes(data) {
  if (!data) return [];
  let arr = null;
  if (Array.isArray(data)) arr = data;
  else if (Array.isArray(data.list)) arr = data.list;
  else if (Array.isArray(data.quotes)) arr = data.quotes;
  else {
    // data 形如 { m001: {quotes:[...]}, m003:{quotes:[...]}, defaultMerchantId }
    const grouped = [];
    for (const k of Object.keys(data)) {
      const v = data[k];
      if (v && typeof v === 'object' && Array.isArray(v.quotes)) grouped.push(...v.quotes);
    }
    if (grouped.length) arr = grouped;
  }
  if (!Array.isArray(arr)) return [];
  return arr.filter((q) => q && typeof q === 'object');
}

/** 读取上游 data 的 §9.2 source 标识；未标注 / fixture / degraded 一律不判 real。 */
function upstreamState(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.source === 'fixture' || data.degraded === true) return { source: 'fixture', degraded: true };
  if (data.source === 'real' && data.degraded !== true) return { source: 'real', degraded: false };
  return null; // 缺 §9.2 强制标识：不伪造 real
}

/**
 * 探测 be-price 链路（§9.4）。
 * 关键：即使 be-price 可达，若其自身报告 degraded:true / source:'fixture'（真实平台 API 未接入），
 * 本服务也必须原样降级，绝不能把上游的降级态提升为 source:'real'。
 * 返回 { source:'real'|'fixture', degraded:boolean, platforms, quotes, issues }。
 */
async function probe() {
  const issues = [];
  const [platRes, quoteRes] = await Promise.all([
    getJson('/api/channels/platforms'),
    getJson('/api/quotes'),
  ]);

  let platforms = [];
  let quotes = [];
  let reachable = false;
  let quoteState = null;

  if (platRes.ok) {
    const data = unwrap(platRes.json);
    if (data === null) {
      issues.push('platforms: envelope code!=0 or missing data');
    } else {
      reachable = true;
      platforms = extractPlatforms(data);
      if (platforms.length === 0) issues.push('platforms: no platform enumeration (§9.3)');
    }
  } else {
    issues.push('platforms: ' + platRes.reason);
  }

  if (quoteRes.ok) {
    const data = unwrap(quoteRes.json);
    if (data === null) {
      issues.push('quotes: envelope code!=0 or missing data');
    } else {
      reachable = true;
      quotes = extractQuotes(data);
      quoteState = upstreamState(data);
      if (quotes.length === 0) issues.push('quotes: no PriceQuote[] under data.list (§9.3 shape)');
      if (quoteState === null) issues.push('quotes: missing §9.2 source/degraded tag');
    }
  } else {
    issues.push('quotes: ' + quoteRes.reason);
  }

  if (!reachable || !quoteState || quoteState.source !== 'real') {
    if (reachable && quoteState && quoteState.source === 'fixture') {
      issues.push('upstream be-price reports degraded -> propagate source:fixture');
    }
    return { source: 'fixture', degraded: true, platforms, quotes, issues };
  }
  return { source: 'real', degraded: false, platforms, quotes, issues };
}

module.exports = {
  DEFAULT_URL,
  TIMEOUT_MS,
  priceBaseUrl,
  getJson,
  unwrap,
  extractPlatforms,
  extractQuotes,
  probe,
};
