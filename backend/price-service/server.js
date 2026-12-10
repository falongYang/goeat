'use strict';

/**
 * goeat 五平台比价后端服务（CONTRACT.md §9.3）
 * 零依赖 Node.js（node:http + 内置模块），自包含。
 * 端口走 PORT 环境变量，默认 3101。
 *
 * 响应包络（§1.1）：成功 {code:0,data} / 失败 {code:非零,message}
 * source 标识强制（§9.2）：所有真实数据响应 data 内带 source:'real'|'fixture'；
 * 降级必须标 source:'fixture' 且 degraded:true，绝不伪造 source:'real'。
 *
 * 凭据一律环境变量注入；代码/日志/响应不得出现明文 Secret。
 */
const http = require('node:http');
const C = require('./constants');
const fixtures = require('./fixtures');
const adapters = require('./adapters');
const pricing = require('./pricing');
const channels = require('./channels');

const PORT = Number.isFinite(Number(process.env.PORT)) && Number(process.env.PORT) > 0
  ? Number(process.env.PORT)
  : C.DEFAULT_PORT;
// 监听地址默认 0.0.0.0，供云服务器上经公网 IP:端口代理访问；可用 HOST 环境变量覆盖。
const HOST = process.env.HOST || '0.0.0.0';

function ok(res, data, status = 200) {
  const body = JSON.stringify({ code: 0, data });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function fail(res, code, message, status = 200) {
  const body = JSON.stringify({ code, message });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function parseQuery(url) {
  const q = {};
  for (const [k, v] of url.searchParams.entries()) q[k] = v;
  return q;
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > C.MAX_BODY_BYTES) {
        resolve({ error: 'body_too_large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_e) {
        resolve({ error: 'invalid_json' });
      }
    });
    req.on('error', () => resolve({ error: 'read_error' }));
  });
}

/**
 * 取指定商家的报价数据源。
 * 真实数据链路未接入前，无论 env 是否注入凭据，一律 fixture + degraded，
 * 绝不把 fixture 数字标成 source:'real'（§8.0.1 / §9.3）。
 */
function resolveQuotes({ merchantId, keyword }) {
  const { source, degraded } = pricing.sourceState();
  let raw = null;
  if (merchantId) raw = fixtures.quotesFor(merchantId);
  if ((!raw || raw.length === 0) && keyword) raw = fixtures.searchQuotes(keyword);

  return { raw: raw || [], source, degraded };
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const q = parseQuery(url);
  const method = req.method || 'GET';

  // GET /health
  if (method === 'GET' && pathname === '/health') {
    return ok(res, { ok: true, service: 'price', ts: new Date().toISOString() });
  }

  // GET /api/quotes?merchantId=&keyword=
  if (method === 'GET' && pathname === '/api/quotes') {
    const merchantId = q.merchantId || fixtures.quotes && Object.keys(fixtures.quotes)[0];
    const { raw, source, degraded } = resolveQuotes({ merchantId, keyword: q.keyword });
    const aligned = pricing.alignToFiveSlots(raw);
    // 对 fixture 报价逐条重算 afterCouponPrice（服务端口径），但保留 source:'fixture'
    const list = aligned.map((r) => {
      if (!r) return null;
      const rating = (fixtures.merchantById(merchantId) || {}).rating || 0;
      return pricing.sanitizeQuote(r, rating).quote;
    });
    return ok(res, { list, source, degraded });
  }

  // GET /api/compare?merchantId=
  if (method === 'GET' && pathname === '/api/compare') {
    const merchantId = q.merchantId || (fixtures.quotes && Object.keys(fixtures.quotes)[0]);
    const { raw, source, degraded } = resolveQuotes({ merchantId });
    const rating = (fixtures.merchantById(merchantId) || {}).rating || 0;
    const summary = pricing.computePriceSummary(raw, { rating });
    return ok(res, {
      merchantId,
      quotes: summary.quotes,
      bestQuote: summary.bestQuote,
      bestPrice: summary.bestPrice,
      marketAvgPrice: summary.marketAvgPrice,
      maxSaving: summary.maxSaving,
      savingRate: summary.savingRate,
      stale: summary.stale,
      noData: summary.noData,
      source,
      degraded,
    });
  }

  // GET /api/channels/state?openid=
  if (method === 'GET' && pathname === '/api/channels/state') {
    return ok(res, channels.getChannelState(q.openid));
  }

  // POST /api/channels/authorize {openid, platform}
  if (method === 'POST' && pathname === '/api/channels/authorize') {
    const body = await readJsonBody(req);
    if (body.error) return fail(res, 400, body.error === 'invalid_json' ? 'invalid json body' : body.error);
    const result = channels.startAuthorize({ openid: body.openid, platform: body.platform });
    if (result.error) return fail(res, 400, result.message);
    return ok(res, result);
  }

  // GET /api/channels/platforms
  if (method === 'GET' && pathname === '/api/channels/platforms') {
    return ok(res, { list: channels.listPlatforms() });
  }

  return fail(res, 404, 'not found', 404);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((_e) => {
    // 不输出堆栈中的任何敏感信息
    if (!res.headersSent) fail(res, 500, 'internal error', 500);
    else res.end();
  });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    // 日志只打印实际监听地址与 service，绝不打印任何凭据
    console.log(`[price-service] listening on http://${HOST}:${PORT} (service=price, source=fixture until real credentials+API ready)`);
  });
}

module.exports = { server, handle, PORT };
