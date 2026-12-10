'use strict';

/**
 * goeat v2.0 — data-service（权威绑定账本 / 渠道授权态 / 埋点聚合）
 * 口径源：CONTRACT.md §8.0、§8.1、§8.2、§9.2、§9.5；be-data-svc 任务书（2026-12-10）。
 *
 * 零依赖 Node http 服务。默认 PORT=3204、HOST=0.0.0.0。
 * 存储分层：Node22 用 node:sqlite 的 DatabaseSync 持久化到 GOEAT_DB_PATH；
 *           Node20 / require 失败 / sqlite 写穿失败 → 降级 JSON 文件 → 再降级内存。
 *           三层「逐方法行为一致」（同一内存镜像 + 写穿），仅 source/degraded 体现存储层级。
 *
 * 红线：
 *  - 只存脱敏手机号（phoneMask），任何字段名为 phone / 明文数字串一律拒收，绝不落盘、绝不进日志。
 *  - 查询接口绝不回传 openid；params 在写入前递归剔除敏感键，且 summary 完全不回传 params。
 *  - 无凭据不伪造 real；写穿失败静默降级；所有入参长度/类型有界；请求超时有界。
 *
 * 环境变量：
 *  - PORT                监听端口（默认 3204）
 *  - HOST                绑定地址（默认 0.0.0.0）
 *  - GOEAT_DB_PATH       sqlite 文件（默认 ./data/goeat.db；服务器建议 /opt/goeat/data/goeat.db）
 *  - GOEAT_DATA_JSON     sqlite 不可用时的 JSON 兜底文件（默认与 DB 同目录 goeat-store.json）
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const PORT = Number.parseInt(process.env.PORT || '3204', 10) || 3204;
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.GOEAT_DB_PATH || path.join(process.cwd(), 'data', 'goeat.db');
const DATA_DIR = path.dirname(DB_PATH);
const JSON_PATH = process.env.GOEAT_DATA_JSON || path.join(DATA_DIR, 'goeat-store.json');

const CHANNEL_ORDER = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];
const CONSENT_STATES = ['unauthorized', 'authorizing', 'authorized', 'denied', 'expired'];
const SENSITIVE_KEY_RE = /(phone|mobile|openid|secret|password|passwd|token|idcard|id_card|credential|apikey|api_key|appsecret|accesskey|access_key)/i;

// ---------------------------------------------------------------------------
// 存储层：内存镜像为唯一读源，写入时按 sqlite → json → memory 顺序写穿；
// 任一层失败静默降一级，不影响已写入的内存状态（行为逐方法一致）。
// ---------------------------------------------------------------------------
const state = {
  bindings: new Map(),  // openid -> { openid, phoneMask, countryCode, ts }
  consents: new Map(),  // `${openid}\u0000${platform}` -> { openid, platform, state, authorizedAt }
  analytics: new Map(), // id -> { id, event, ts, openid, params }
};

let storeMode = 'memory';
let db = null; // DatabaseSync

function storageMeta() {
  return {
    source: storeMode === 'sqlite' ? 'real' : 'fixture',
    degraded: storeMode !== 'sqlite',
  };
}

function safeMkdir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_e) { /* 静默 */ }
}

function openSqlite() {
  try {
    // Node20 上 require('node:sqlite') 会抛 ERR_UNKNOWN_BUILTIN_MODULE —— 被本 try 捕获。
    const sqlite = require('node:sqlite');
    const DatabaseSync = sqlite && sqlite.DatabaseSync;
    if (typeof DatabaseSync !== 'function') return false;
    safeMkdir(DATA_DIR);
    db = new DatabaseSync(DB_PATH);
    db.exec('CREATE TABLE IF NOT EXISTS phone_bindings (openid TEXT PRIMARY KEY, phone_mask TEXT, country_code TEXT, ts INTEGER)');
    db.exec('CREATE TABLE IF NOT EXISTS channel_consents (openid TEXT, platform TEXT, state TEXT, authorized_at INTEGER, PRIMARY KEY(openid, platform))');
    db.exec('CREATE TABLE IF NOT EXISTS analytics (id TEXT PRIMARY KEY, event TEXT, ts INTEGER, openid TEXT, params TEXT)');
    for (const r of db.prepare('SELECT openid,phone_mask,country_code,ts FROM phone_bindings').all()) {
      state.bindings.set(r.openid, { openid: r.openid, phoneMask: r.phone_mask, countryCode: r.country_code, ts: r.ts });
    }
    for (const r of db.prepare('SELECT openid,platform,state,authorized_at FROM channel_consents').all()) {
      state.consents.set(`${r.openid}\u0000${r.platform}`, {
        openid: r.openid, platform: r.platform, state: r.state, authorizedAt: r.authorized_at || null,
      });
    }
    for (const r of db.prepare('SELECT id,event,ts,openid,params FROM analytics').all()) {
      let params = {};
      try { params = JSON.parse(r.params || '{}'); } catch (_e) { params = {}; }
      state.analytics.set(r.id, { id: r.id, event: r.event, ts: r.ts, openid: r.openid, params });
    }
    storeMode = 'sqlite';
    return true;
  } catch (_e) {
    try { if (db && typeof db.close === 'function') db.close(); } catch (_e2) { /* 静默 */ }
    db = null;
    return false;
  }
}

function snapshot() {
  return {
    bindings: Array.from(state.bindings.values()),
    consents: Array.from(state.consents.values()),
    analytics: Array.from(state.analytics.values()),
  };
}

function writeJsonFile() {
  safeMkdir(path.dirname(JSON_PATH));
  const tmp = `${JSON_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snapshot()), 'utf8');
  fs.renameSync(tmp, JSON_PATH);
}

function loadJsonFile() {
  try {
    const raw = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object') return false;
    if (Array.isArray(raw.bindings)) {
      for (const r of raw.bindings) if (r && typeof r.openid === 'string') {
        state.bindings.set(r.openid, { openid: r.openid, phoneMask: r.phoneMask, countryCode: r.countryCode, ts: r.ts });
      }
    }
    if (Array.isArray(raw.consents)) {
      for (const r of raw.consents) if (r && typeof r.openid === 'string' && typeof r.platform === 'string') {
        state.consents.set(`${r.openid}\u0000${r.platform}`, {
          openid: r.openid, platform: r.platform, state: r.state, authorizedAt: r.authorizedAt || null,
        });
      }
    }
    if (Array.isArray(raw.analytics)) {
      for (const r of raw.analytics) if (r && typeof r.id === 'string') {
        state.analytics.set(r.id, { id: r.id, event: r.event, ts: r.ts, openid: r.openid, params: r.params || {} });
      }
    }
    return true;
  } catch (_e) {
    return false;
  }
}

/** 写穿失败：sqlite → json → memory，全程静默、不打印任何字段。 */
function downgrade() {
  if (storeMode === 'sqlite') {
    try { if (db && typeof db.close === 'function') db.close(); } catch (_e) { /* 静默 */ }
    db = null;
    storeMode = 'json';
    try { writeJsonFile(); return; } catch (_e) { /* 继续降级 */ }
  }
  storeMode = 'memory';
}

function persist(kind, rec) {
  try {
    if (storeMode === 'sqlite' && db) {
      if (kind === 'binding') {
        db.prepare('INSERT OR REPLACE INTO phone_bindings(openid,phone_mask,country_code,ts) VALUES(?,?,?,?)')
          .run(rec.openid, rec.phoneMask, String(rec.countryCode), rec.ts);
      } else if (kind === 'consent') {
        db.prepare('INSERT OR REPLACE INTO channel_consents(openid,platform,state,authorized_at) VALUES(?,?,?,?)')
          .run(rec.openid, rec.platform, rec.state, rec.authorizedAt);
      } else if (kind === 'analytics') {
        db.prepare('INSERT OR REPLACE INTO analytics(id,event,ts,openid,params) VALUES(?,?,?,?,?)')
          .run(rec.id, rec.event, rec.ts, rec.openid || '', JSON.stringify(rec.params || {}));
      }
      return;
    }
    if (storeMode === 'json') {
      writeJsonFile();
      return;
    }
    // memory：内存镜像已更新，无需落盘。
  } catch (_e) {
    downgrade();
    // 降级后立刻补写一次，保证 json 层拿到刚才那条记录（内存镜像已是最新）。
    try { if (storeMode === 'json') writeJsonFile(); } catch (_e2) { storeMode = 'memory'; }
  }
}

function initStorage() {
  if (openSqlite()) return;
  // Node20 / sqlite 不可用：JSON 文件是首选降级层（即使文件尚不存在）。
  // 先 hydrate 已有文件，再把 storeMode 固定为 json，写入时自然走 writeJsonFile 持久化。
  loadJsonFile();
  try {
    writeJsonFile(); // 首次启动时落一个空快照，确认该层可写
    storeMode = 'json';
    return;
  } catch (_e) {
    storeMode = 'memory'; // JSON 也不可写 → 纯内存
  }
}

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------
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

function validOpenid(v) {
  return typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 128 && !/[\x00-\x1f\x7f]/.test(v);
}

/** 只接受脱敏形态：必须含至少两个星号，长度有界，且不是一串纯数字。 */
function validPhoneMask(v) {
  return typeof v === 'string' && v.length >= 6 && v.length <= 32
    && /\*{2,}/.test(v) && /\d/.test(v) && !/^\d+$/.test(v);
}

function validCountryCode(v) {
  if (v === undefined || v === null || v === '') return '86';
  const s = String(v);
  return /^\d{1,8}$/.test(s) ? s : null;
}

function validTimestamp(v) {
  if (v === undefined || v === null || v === '') return Date.now();
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 4102444800000 ? Math.floor(n) : null;
}

function newId() {
  try { return crypto.randomUUID(); } catch (_e) { return `${Date.now()}-${crypto.randomBytes(8).toString('hex')}`; }
}

/** 递归剔除 params 中的敏感键；只保留普通对象/数组/标量，深度与数组长度有界。 */
function sanitizeParams(input, depth) {
  const d = depth || 0;
  if (d > 5) return '[truncated]';
  if (input === null || input === undefined) return {};
  if (Array.isArray(input)) {
    return input.slice(0, 50).map((v) => sanitizeParams(v, d + 1));
  }
  if (typeof input !== 'object') return String(input).slice(0, 256);
  const out = {};
  for (const key of Object.keys(input).slice(0, 50)) {
    if (SENSITIVE_KEY_RE.test(key)) { out[key] = '[REDACTED]'; continue; }
    const v = input[key];
    if (v && typeof v === 'object') out[key] = sanitizeParams(v, d + 1);
    else if (typeof v === 'string') out[key] = v.slice(0, 256);
    else if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    else if (typeof v === 'boolean') out[key] = v;
  }
  return out;
}

/** 明文手机号字段——一旦出现即整条拒绝，绝不进入 state / 落盘 / 日志。 */
function hasPlainPhone(body) {
  return ['phone', 'phoneNumber', 'plainPhone', 'mobile', 'phone_number'].some(
    (k) => Object.prototype.hasOwnProperty.call(body, k)
  );
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------
async function route(req, res, url) {
  const p = url.pathname;

  if (req.method === 'GET' && p === '/health') {
    return wrap(res, 0, { ok: true, service: 'data', ts: Date.now(), storage: storeMode });
  }

  // 绑定写入：只接受 phoneMask，明文 phone 一律拒收。
  if (req.method === 'POST' && p === '/api/binding/set') {
    let body;
    try { body = await readJsonBody(req); } catch (_e) { return wrap(res, 400, null, 'invalid body'); }
    if (hasPlainPhone(body)) {
      return wrap(res, 400, null, 'plaintext phone rejected; use phoneMask only');
    }
    if (!validOpenid(body.openid)) return wrap(res, 400, null, 'invalid openid');
    if (!validPhoneMask(body.phoneMask)) return wrap(res, 400, null, 'phoneMask required (masked form only)');
    const countryCode = validCountryCode(body.countryCode);
    if (!countryCode) return wrap(res, 400, null, 'invalid countryCode');
    const rec = {
      openid: body.openid.trim(),
      phoneMask: body.phoneMask,
      countryCode,
      ts: Date.now(),
    };
    state.bindings.set(rec.openid, rec);
    persist('binding', rec);
    return wrap(res, 0, { bound: true, phoneMask: rec.phoneMask, countryCode: rec.countryCode, ...storageMeta() });
  }

  if (req.method === 'GET' && p === '/api/binding/get') {
    const openid = url.searchParams.get('openid') || '';
    if (!validOpenid(openid)) return wrap(res, 400, null, 'invalid openid');
    const rec = state.bindings.get(openid.trim());
    if (!rec) {
      return wrap(res, 0, { bound: false, ...storageMeta() });
    }
    return wrap(res, 0, {
      bound: true,
      phoneMask: rec.phoneMask,
      countryCode: rec.countryCode,
      ...storageMeta(),
    });
  }

  // 渠道授权态写入：platform / state 必须在冻结枚举内。
  if (req.method === 'POST' && p === '/api/consent/set') {
    let body;
    try { body = await readJsonBody(req); } catch (_e) { return wrap(res, 400, null, 'invalid body'); }
    if (!validOpenid(body.openid)) return wrap(res, 400, null, 'invalid openid');
    if (!CHANNEL_ORDER.includes(body.platform)) return wrap(res, 400, null, 'invalid platform');
    if (!CONSENT_STATES.includes(body.state)) return wrap(res, 400, null, 'invalid consent state');
    const authorizedAt = body.authorizedAt === undefined || body.authorizedAt === null
      ? null : validTimestamp(body.authorizedAt);
    if (authorizedAt === null) return wrap(res, 400, null, 'invalid authorizedAt');
    const openid = body.openid.trim();
    const rec = { openid, platform: body.platform, state: body.state, authorizedAt };
    state.consents.set(`${openid}\u0000${body.platform}`, rec);
    persist('consent', rec);
    const data = { platform: rec.platform, state: rec.state, ...storageMeta() };
    if (rec.authorizedAt) data.authorizedAt = rec.authorizedAt;
    return wrap(res, 0, data);
  }

  if (req.method === 'GET' && p === '/api/consent/get') {
    const openid = url.searchParams.get('openid') || '';
    if (!validOpenid(openid)) return wrap(res, 400, null, 'invalid openid');
    const keyPrefix = `${openid.trim()}\u0000`;
    const list = CHANNEL_ORDER.map((platform) => {
      const rec = state.consents.get(`${keyPrefix}${platform}`);
      const item = {
        platform,
        state: rec && CONSENT_STATES.includes(rec.state) ? rec.state : 'unauthorized',
      };
      if (rec && rec.authorizedAt) item.authorizedAt = rec.authorizedAt;
      return item;
    });
    return wrap(res, 0, { list, ...storageMeta() });
  }

  // 埋点写入：openid 与 params 均先清洗；params 敏感键写入前即 REDACTED。
  if (req.method === 'POST' && p === '/api/analytics/append') {
    let body;
    try { body = await readJsonBody(req); } catch (_e) { return wrap(res, 400, null, 'invalid body'); }
    if (typeof body.event !== 'string' || body.event.trim().length === 0 || body.event.length > 64) {
      return wrap(res, 400, null, 'invalid event');
    }
    const ts = validTimestamp(body.ts);
    if (ts === null) return wrap(res, 400, null, 'invalid ts');
    const rec = {
      id: newId(),
      event: body.event.trim(),
      ts,
      openid: validOpenid(body.openid) ? body.openid.trim() : '',
      params: sanitizeParams(body.params && typeof body.params === 'object' ? body.params : {}),
    };
    state.analytics.set(rec.id, rec);
    persist('analytics', rec);
    return wrap(res, 0, { appended: true, id: rec.id, ts: rec.ts, ...storageMeta() });
  }

  // 聚合查询：只返回事件计数与时间范围，绝不回传 openid / params。
  if (req.method === 'GET' && p === '/api/analytics/summary') {
    const byEvent = new Map();
    let total = 0;
    for (const rec of state.analytics.values()) {
      total += 1;
      const cur = byEvent.get(rec.event) || { event: rec.event, count: 0, firstTs: rec.ts, lastTs: rec.ts };
      cur.count += 1;
      cur.firstTs = Math.min(cur.firstTs, rec.ts);
      cur.lastTs = Math.max(cur.lastTs, rec.ts);
      byEvent.set(rec.event, cur);
    }
    const events = Array.from(state.analytics.values()).length
      ? Array.from(byEvent.values()).sort((a, b) => a.event.localeCompare(b.event))
      : [];
    return wrap(res, 0, {
      total,
      events,
      generatedAt: Date.now(),
      ...storageMeta(),
    });
  }

  return wrap(res, 404, null, 'not found', 404);
}

function createServer() {
  const server = http.createServer((req, res) => {
    let url;
    try { url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`); }
    catch (_e) { return wrap(res, 400, null, 'invalid url'); }
    Promise.resolve(route(req, res, url)).catch(() => {
      if (!res.headersSent) wrap(res, 500, null, 'internal error', 500);
    });
  });
  // 超时有界，避免慢连接/半开连接长期占用。
  server.requestTimeout = 10 * 1000;
  server.headersTimeout = 11 * 1000;
  server.keepAliveTimeout = 5 * 1000;
  return server;
}

function start() {
  initStorage();
  const server = createServer();
  server.listen(PORT, HOST, () => {
    // 仅打印非敏感元信息（端口 / 存储层），绝不打印任何业务字段。
    console.log(`[data-service] listening on ${HOST}:${PORT} (storage=${storeMode})`);
  });
  return server;
}

if (require.main === module) start();

module.exports = { createServer, start, storageMeta, CHANNEL_ORDER, CONSENT_STATES };
