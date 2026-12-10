'use strict';

/**
 * goeat 商家体系后端服务（CONTRACT.md §9.2 / §9.4，写域 backend/merchant-service/**）。
 * 零依赖：node:http + 内置模块。PORT 环境变量（默认 3102）。
 *
 * 商家从五平台聚合：经 PRICE_SERVICE_URL 调 be-price（/api/quotes、/api/channels/platforms）
 * 判定真实链路；不可达则降级 data/fixtures 并强制 source:'fixture', degraded:true。
 * 实体解析/去重严格按 §7.4，服务端重算，权威在服务端。
 */

const http = require('node:http');
const fx = require('./fixtures');
const ent = require('./entity');
const price = require('./price-client');

const PORT = Number(process.env.PORT) || 3102;
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY = 256 * 1024;

// ---------------------------------------------------------------------------
// 响应包络（§1.1 / §9.2）：成功 {code:0,data}，失败 {code:非零,message}
// ---------------------------------------------------------------------------

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function ok(res, data) {
  send(res, 200, { code: 0, data });
}

function fail(res, httpStatus, code, message) {
  send(res, httpStatus, { code, message });
}

function sourceTag(store) {
  return { source: store.probe.source, degraded: store.probe.degraded };
}

// ---------------------------------------------------------------------------
// store：夹具商家 + 来源映射 + §7.4 服务端置信度重算；be-price 链路状态
// ---------------------------------------------------------------------------

/** 来源并集去重：同平台+平台ID 视为同一条，高 trustLevel（数字小）优先。 */
function dedupeSources(sources) {
  const out = [];
  const index = new Map();
  for (const s of sources) {
    const key = s.platform + '|' + (s.platformMerchantId || s.name || '');
    const trust = typeof s.trustLevel === 'number' ? s.trustLevel : 99;
    if (index.has(key)) {
      const at = index.get(key);
      if (trust < out[at].trustLevel) out[at] = s;
    } else {
      index.set(key, out.length);
      out.push(s);
    }
  }
  return out;
}

/** 计算一组来源间的最高置信度（服务端重算，§7.4）。 */
function bestConfidence(sources) {
  let best = 0;
  for (let i = 0; i < sources.length; i += 1) {
    for (let j = i + 1; j < sources.length; j += 1) {
      const r = ent.computeConfidence(sources[i], sources[j]);
      if (r.confidence > best) best = r.confidence;
    }
  }
  return Math.round(best * 1000) / 1000;
}

let storePromise = null;

async function buildStore() {
  const merchants = fx.loadMerchants();
  const sourceData = fx.loadSources();
  const rawSources = sourceData.raw;
  const candidates = fx.loadCandidates();
  const probe = await price.probe();

  // 商家主体 = 夹具主档（§2.1 字段严格投影）+ 五平台来源（§2.2）+ 服务端重算 confidence。
  const list = merchants.map((m) => {
    const out = fx.projectMerchant(m);
    const mergedIn = rawSources.filter((s) => s.mergedInto === m.id);
    const nameMatched = rawSources.filter((s) => {
      if (s.mergedInto) return false;
      const sim = ent.diceCoefficient(ent.normalizeName(s.name), ent.normalizeName(m.name));
      return sim >= 0.9;
    });
    const combined = dedupeSources(mergedIn.concat(nameMatched));
    if (combined.length) out.sources = combined.map(fx.projectSource);
    if (combined.length >= 2) out.confidence = bestConfidence(combined);
    return out;
  });

  // 说明：be-price 的 /api/quotes 为价格侧证据（PriceQuote[]），价格重算归 be-price（§9.3），
  // 本服务不伪造 priceSummary、不注入 §2.1 之外字段；真实链路仅体现在 source:'real'。
  return { list, rawSources, candidates, probe };
}

function getStore() {
  if (!storePromise) storePromise = buildStore();
  return storePromise;
}

// ---------------------------------------------------------------------------
// 过滤 / 分页
// ---------------------------------------------------------------------------

function filterMerchants(list, query) {
  // 状态过滤：休息中不进营业列表（与云端 getMerchants 一致，§9.4）。
  let out = list.filter((m) => m.status !== '休息中');
  if (query.scene) out = out.filter((m) => m.scene === query.scene);
  if (query.keyword) {
    const kw = String(query.keyword).toLowerCase();
    out = out.filter((m) => {
      const haystack = [m.name, m.category, m.address, m.scene]
        .concat(Array.isArray(m.tags) ? m.tags : []);
      return haystack.some((v) => typeof v === 'string' && v.toLowerCase().includes(kw));
    });
  }
  return out;
}

function pagination(query) {
  let limit = Number.parseInt(query.limit, 10);
  if (!Number.isFinite(limit) || limit < 1) limit = 12;
  if (limit > 20) limit = 20;
  let offset = Number.parseInt(query.offset, 10);
  if (!Number.isFinite(offset) || offset < 0) offset = 0;
  return { limit, offset };
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleResolve(req, res, store) {
  let body;
  try {
    body = await readBody(req);
  } catch (_e) {
    return fail(res, 413, 413, 'request body too large');
  }
  let parsed = {};
  if (body && body.trim()) {
    try {
      parsed = JSON.parse(body);
    } catch (_e) {
      return fail(res, 400, 400, 'invalid JSON body');
    }
  }
  if (!parsed || typeof parsed !== 'object') parsed = {};

  const tag = sourceTag(store);

  // 形状 1：直接给两条来源 a/b -> 重算置信度
  if (parsed.a && parsed.b) {
    const r = ent.computeConfidence(parsed.a, parsed.b);
    return ok(res, Object.assign({}, r, tag));
  }

  // 形状 2：pairs:[{pairId,a,b}] -> 逐对重算
  if (Array.isArray(parsed.pairs)) {
    const list = parsed.pairs.map((p) => {
      const r = ent.computeConfidence(p && p.a, p && p.b);
      return {
        pairId: p && p.pairId,
        confidence: r.confidence,
        signals: r.signals,
        decision: r.decision,
      };
    });
    return ok(res, Object.assign({ list, total: list.length }, tag));
  }

  // 形状 3（默认）：夹具候选对，服务端权威重算（不采信夹具预存 confidence）。
  const byPid = new Map();
  for (const s of store.rawSources) {
    if (s.platformMerchantId) byPid.set(s.platformMerchantId, s);
  }
  const list = store.candidates.map((c) => {
    const a = byPid.get(c.a) || {};
    const b = byPid.get(c.b) || {};
    const r = ent.computeConfidence(a, b);
    return {
      pairId: c.pairId,
      a: fx.projectSource(a),
      b: fx.projectSource(b),
      fixtureConfidence: c.confidence,
      confidence: r.confidence,
      signals: r.signals,
      decision: r.decision,
    };
  });
  return ok(res, Object.assign({ list, total: list.length }, tag));
}

async function handleRequest(req, res) {
  let u;
  try {
    u = new URL(req.url, 'http://localhost');
  } catch (_e) {
    return fail(res, 400, 400, 'bad request url');
  }
  const pathname = u.pathname.replace(/\/+$/, '') || '/';
  const query = Object.fromEntries(u.searchParams.entries());
  const method = (req.method || 'GET').toUpperCase();

  try {
    // /health —— 健康检查，非真实数据，无需 source 标识
    if (pathname === '/health' && method === 'GET') {
      return ok(res, { ok: true, service: 'merchant', ts: new Date().toISOString() });
    }

    // POST /api/merchants/resolve —— 必须在 :id 路由之前匹配
    if (pathname === '/api/merchants/resolve' && method === 'POST') {
      return await handleResolve(req, res, await getStore());
    }

    if (method !== 'GET') {
      return fail(res, 405, 405, 'method not allowed');
    }

    // GET /api/merchants 与 GET /api/search
    if (pathname === '/api/merchants' || pathname === '/api/search') {
      const store = await getStore();
      const filtered = filterMerchants(store.list, query);
      const { limit, offset } = pagination(query);
      return ok(res, Object.assign({
        list: filtered.slice(offset, offset + limit),
        total: filtered.length,
        limit,
        offset,
      }, sourceTag(store)));
    }

    // GET /api/merchants/:id/sources
    let m = /^\/api\/merchants\/([^/]+)\/sources$/.exec(pathname);
    if (m) {
      const store = await getStore();
      const id = decodeURIComponent(m[1]);
      const merchant = store.list.find((x) => x.id === id || x.entityId === id);
      if (!merchant) return fail(res, 404, 404, 'merchant not found');
      const list = merchant.sources || [];
      return ok(res, Object.assign({ list, total: list.length }, sourceTag(store)));
    }

    // GET /api/merchants/:id
    m = /^\/api\/merchants\/([^/]+)$/.exec(pathname);
    if (m) {
      const store = await getStore();
      const id = decodeURIComponent(m[1]);
      const merchant = store.list.find((x) => x.id === id || x.entityId === id);
      if (!merchant) return fail(res, 404, 404, 'merchant not found');
      // §2.1 业务字段严格；source/degraded 为 §9.2 强制传输元数据。
      return ok(res, Object.assign({}, merchant, sourceTag(store)));
    }

    return fail(res, 404, 404, 'not found');
  } catch (err) {
    // catch 只吞预期错误，不泄漏凭据/堆栈；不伪造 real。
    return fail(res, 500, 500, 'internal error');
  }
}

function start() {
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      if (!res.headersSent) fail(res, 500, 500, 'internal error');
      else res.end();
    });
  });
  server.listen(PORT, HOST, () => {
    // 启动日志不含任何凭据；只打印端口与 price 端点 host。
    console.log(`[merchant-service] listening on http://${HOST}:${PORT} price=${price.priceBaseUrl()}`);
  });
  return server;
}

if (require.main === module) start();

module.exports = { start, buildStore, filterMerchants, pagination, dedupeSources, bestConfidence };
