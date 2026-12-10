'use strict';

/**
 * goeat 渠道授权真值服务（be-consent-svc）
 * 契约依据：CONTRACT.md §8.0.4 / §8.2 / §8.5 / §9.2 / §9.5
 *
 * 与 price-service 的「引导态」channels 接口互补：本服务持久化用户在登录后
 * 明确选择的授权/拒绝结果，作为服务端真值（绝不伪造 authorized）。
 *
 * 零依赖 Node.js（node:http + 内置模块），自包含。
 * PORT 默认 3205，HOST 默认 0.0.0.0；GOEAT_DB_PATH 默认 ./data/goeat-consent.db。
 *
 * 持久化分层（逐方法语义一致）：
 *   Node22+ 且有 node:sqlite  -> sqlite 表 channel_consents（source:'real', degraded:false）
 *   否则                      -> JSON 文件（同目录 .json 后缀）
 *   JSON 不可写               -> 纯内存 Map（source:'fixture', degraded:true）
 *
 * 安全口径：
 *   - 响应包络 {code:0,data} / {code:非零,message}（§1.1 / §9.2）
 *   - state 只取 §8.2 冻结枚举；platform 只取五平台枚举
 *   - 不打印 openid；日志只含监听地址与存储模式
 *   - 请求体 16KiB 封顶 + 有界读超时；server 级 header/request/keepalive 超时有界
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

// ── 冻结枚举（与 runtime.js ALL_CHANNELS / auth-service / price-service 一致）──
const PLATFORMS = Object.freeze(['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou']);
const AUTH_STATES = Object.freeze(['unauthorized', 'authorizing', 'authorized', 'denied', 'expired']);
const STATE_SET = new Set(AUTH_STATES);
const PLATFORM_SET = new Set(PLATFORMS);

const DEFAULT_PORT = 3205;
const DEFAULT_DB_PATH = './data/goeat-consent.db';
const MAX_BODY_BYTES = 16 * 1024;
const BODY_READ_TIMEOUT_MS = 5000;
const SERVER_REQUEST_TIMEOUT_MS = 10000;
const SERVER_HEADERS_TIMEOUT_MS = 11000;
const SERVER_KEEPALIVE_TIMEOUT_MS = 5000;

const PORT = Number.isFinite(Number(process.env.PORT)) && Number(process.env.PORT) > 0
  ? Number(process.env.PORT)
  : DEFAULT_PORT;
const HOST = process.env.HOST || '0.0.0.0';
const DB_PATH = process.env.GOEAT_DB_PATH || DEFAULT_DB_PATH;

/** state 归一化：库内出现越界值时回落 unauthorized，绝不返回枚举外状态。 */
function normalizeState(s) {
  return STATE_SET.has(s) ? s : 'unauthorized';
}

/** JSON 降级文件路径：/x/goeat-consent.db -> /x/goeat-consent.json */
function jsonPathFromDbPath(dbPath) {
  return /\.db$/i.test(dbPath) ? dbPath.replace(/\.db$/i, '.json') : `${dbPath}.json`;
}

function nowIso() {
  return new Date().toISOString();
}

/**
 * 统一存储门面。三种后端对外暴露完全相同的方法：
 *   init() / get(openid,platform) / list(openid) / upsert(record)
 *   mode / degraded / source
 */
class ConsentStore {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.jsonPath = jsonPathFromDbPath(dbPath);
    this.mode = 'memory';
    this.db = null;
    this.mem = new Map(); // key = `${openid}\u0000${platform}` -> record
  }

  get degraded() { return this.mode !== 'sqlite'; }
  get source() { return this.mode === 'sqlite' ? 'real' : 'fixture'; }

  static key(openid, platform) { return `${openid}\u0000${platform}`; }

  async init() {
    if (this.#initSqlite()) return this;
    if (this.#initJson()) return this;
    this.mode = 'memory';
    return this;
  }

  // ── sqlite（Node22+）──
  #initSqlite() {
    let DatabaseSync;
    try {
      ({ DatabaseSync } = require('node:sqlite'));
    } catch (_e) {
      return false; // Node20 或构建不含 node:sqlite
    }
    try {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
      const db = new DatabaseSync(this.dbPath);
      db.exec(`
        CREATE TABLE IF NOT EXISTS channel_consents (
          openid       TEXT NOT NULL,
          platform     TEXT NOT NULL,
          state        TEXT NOT NULL,
          authorizedAt TEXT,
          ts           INTEGER NOT NULL,
          PRIMARY KEY (openid, platform)
        )
      `);
      this.db = db;
      this.mode = 'sqlite';
      return true;
    } catch (_e) {
      this.db = null;
      return false;
    }
  }

  // ── JSON 文件降级 ──
  #initJson() {
    try {
      fs.mkdirSync(path.dirname(this.jsonPath), { recursive: true });
      if (fs.existsSync(this.jsonPath)) {
        const raw = JSON.parse(fs.readFileSync(this.jsonPath, 'utf8'));
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          for (const [openid, platforms] of Object.entries(raw)) {
            if (!platforms || typeof platforms !== 'object') continue;
            for (const [platform, rec] of Object.entries(platforms)) {
              if (!PLATFORM_SET.has(platform) || !rec || typeof rec !== 'object') continue;
              this.mem.set(ConsentStore.key(openid, platform), {
                openid,
                platform,
                state: normalizeState(rec.state),
                authorizedAt: typeof rec.authorizedAt === 'string' && rec.authorizedAt ? rec.authorizedAt : null,
                ts: Number.isFinite(Number(rec.ts)) ? Number(rec.ts) : 0,
              });
            }
          }
        }
      }
      this.mode = 'json';
      // 探针写：不可写则退到纯内存（下面的 upsert 仍会再判一次）
      this.#flushJson();
      return true;
    } catch (_e) {
      this.mem.clear();
      return false;
    }
  }

  #flushJson() {
    const snapshot = {};
    for (const rec of this.mem.values()) {
      if (!snapshot[rec.openid]) snapshot[rec.openid] = {};
      snapshot[rec.openid][rec.platform] = rec;
    }
    const tmp = `${this.jsonPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(snapshot), 'utf8');
    fs.renameSync(tmp, this.jsonPath);
  }

  // ── 统一方法：三种后端同语义 ──
  get(openid, platform) {
    if (this.mode === 'sqlite') {
      const row = this.db.prepare(
        'SELECT openid, platform, state, authorizedAt, ts FROM channel_consents WHERE openid = ? AND platform = ?'
      ).get(openid, platform);
      return row ? this.#shape(row) : null;
    }
    return this.mem.get(ConsentStore.key(openid, platform)) || null;
  }

  list(openid) {
    let recs;
    if (this.mode === 'sqlite') {
      recs = this.db.prepare(
        'SELECT openid, platform, state, authorizedAt, ts FROM channel_consents WHERE openid = ?'
      ).all(openid).map((r) => this.#shape(r));
    } else {
      recs = [];
      for (const rec of this.mem.values()) if (rec.openid === openid) recs.push(rec);
    }
    const byPlatform = new Map();
    for (const rec of recs) {
      if (!PLATFORM_SET.has(rec.platform)) continue;
      const prev = byPlatform.get(rec.platform);
      if (!prev || rec.ts >= prev.ts) byPlatform.set(rec.platform, rec);
    }
    return byPlatform;
  }

  upsert({ openid, platform, state, authorizedAt, ts }) {
    const rec = {
      openid,
      platform,
      state: normalizeState(state),
      authorizedAt: typeof authorizedAt === 'string' && authorizedAt ? authorizedAt : null,
      ts: Number.isFinite(Number(ts)) ? Number(ts) : Date.now(),
    };
    if (this.mode === 'sqlite') {
      this.db.prepare(`
        INSERT INTO channel_consents (openid, platform, state, authorizedAt, ts)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(openid, platform) DO UPDATE SET
          state = excluded.state,
          authorizedAt = excluded.authorizedAt,
          ts = excluded.ts
        WHERE excluded.ts >= channel_consents.ts
      `).run(rec.openid, rec.platform, rec.state, rec.authorizedAt, rec.ts);
      return rec;
    }
    const key = ConsentStore.key(openid, platform);
    const prev = this.mem.get(key);
    if (prev && rec.ts < prev.ts) return prev;
    this.mem.set(key, rec);
    if (this.mode === 'json') {
      try {
        this.#flushJson();
      } catch (_e) {
        this.mode = 'memory'; // 写失败即时降级为纯内存，语义不变
      }
    }
    return rec;
  }

  #shape(row) {
    return {
      openid: row.openid,
      platform: row.platform,
      state: normalizeState(row.state),
      authorizedAt: typeof row.authorizedAt === 'string' && row.authorizedAt ? row.authorizedAt : null,
      ts: Number(row.ts) || 0,
    };
  }
}

// ── HTTP 工具 ──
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
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function parseQuery(url) {
  const q = {};
  for (const [k, v] of url.searchParams.entries()) q[k] = v;
  return q;
}

/** 有界请求体读取：16KiB 封顶 + 5s 超时，不打印任何请求内容。 */
function readJsonBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    let done = false;
    const chunks = [];
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      finish({ error: 'body_timeout' });
      req.destroy();
    }, BODY_READ_TIMEOUT_MS);
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        finish({ error: 'body_too_large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      if (size === 0) return finish({});
      try {
        finish(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (_e) {
        finish({ error: 'invalid_json' });
      }
    });
    req.on('error', () => finish({ error: 'read_error' }));
  });
}

function validOpenid(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

/** 组装 state 响应：固定五平台顺序；无记录即 unauthorized，不伪造 authorized。 */
function buildStateData(store, openid) {
  const byPlatform = store.list(openid);
  const list = PLATFORMS.map((platform) => {
    const rec = byPlatform.get(platform);
    const item = { platform, state: normalizeState(rec && rec.state) };
    if (rec && rec.authorizedAt) item.authorizedAt = rec.authorizedAt;
    return item;
  });
  return { list, source: store.source, degraded: store.degraded };
}

function writeState(store, openid, platform, state, authorizedAt) {
  const ts = Date.now();
  store.upsert({ openid, platform, state, authorizedAt, ts });
  const rec = store.get(openid, platform);
  const data = { platform, state: normalizeState(rec && rec.state), source: store.source, degraded: store.degraded };
  if (rec && rec.authorizedAt) data.authorizedAt = rec.authorizedAt;
  return data;
}

async function handle(req, res, store) {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const q = parseQuery(url);
  const method = req.method || 'GET';

  // GET /health
  if (method === 'GET' && pathname === '/health') {
    return ok(res, { ok: true, service: 'consent', ts: Date.now() });
  }

  // GET /api/state?openid=
  if (method === 'GET' && pathname === '/api/state') {
    const openid = validOpenid(q.openid) ? q.openid : '_anonymous';
    return ok(res, buildStateData(store, openid));
  }

  // POST /api/authorize {openid, platform, choice:'grant'|'deny'}
  if (method === 'POST' && pathname === '/api/authorize') {
    const body = await readJsonBody(req);
    if (body.error) return fail(res, 400, `invalid body: ${body.error}`, 400);
    if (!validOpenid(body.openid)) return fail(res, 400, 'invalid_openid', 400);
    if (!PLATFORM_SET.has(body.platform)) return fail(res, 400, 'invalid_platform', 400);
    if (body.choice !== 'grant' && body.choice !== 'deny') return fail(res, 400, 'invalid_choice', 400);
    const isGrant = body.choice === 'grant';
    return ok(res, writeState(store, body.openid, body.platform,
      isGrant ? 'authorized' : 'denied',
      isGrant ? nowIso() : null));
  }

  // POST /api/revoke {openid, platform} -> denied（用户主动撤销）
  if (method === 'POST' && pathname === '/api/revoke') {
    const body = await readJsonBody(req);
    if (body.error) return fail(res, 400, `invalid body: ${body.error}`, 400);
    if (!validOpenid(body.openid)) return fail(res, 400, 'invalid_openid', 400);
    if (!PLATFORM_SET.has(body.platform)) return fail(res, 400, 'invalid_platform', 400);
    return ok(res, writeState(store, body.openid, body.platform, 'denied', null));
  }

  // POST /api/expire {openid, platform} -> expired（授权过期流程）
  if (method === 'POST' && pathname === '/api/expire') {
    const body = await readJsonBody(req);
    if (body.error) return fail(res, 400, `invalid body: ${body.error}`, 400);
    if (!validOpenid(body.openid)) return fail(res, 400, 'invalid_openid', 400);
    if (!PLATFORM_SET.has(body.platform)) return fail(res, 400, 'invalid_platform', 400);
    return ok(res, writeState(store, body.openid, body.platform, 'expired', null));
  }

  return fail(res, 404, 'not found', 404);
}

const store = new ConsentStore(DB_PATH);

const server = http.createServer((req, res) => {
  handle(req, res, store).catch((_e) => {
    // 异常细节不落日志、不回传，杜绝任何敏感字段泄漏
    if (!res.headersSent) fail(res, 500, 'internal error', 500);
    else res.end();
  });
});
server.requestTimeout = SERVER_REQUEST_TIMEOUT_MS;
server.headersTimeout = SERVER_HEADERS_TIMEOUT_MS;
server.keepAliveTimeout = SERVER_KEEPALIVE_TIMEOUT_MS;

if (require.main === module) {
  store.init().then(() => {
    server.listen(PORT, HOST, () => {
      // 日志只打印监听地址与存储模式，绝不打印 openid 或任何凭据
      console.log(`[consent-service] listening on http://${HOST}:${PORT} (store=${store.mode}, source=${store.source}, degraded=${store.degraded})`);
    });
  }).catch(() => {
    // init 内部已逐层降级，理论上不会抛；兜底也只输出无敏感信息的错误
    console.log('[consent-service] store init failed; exiting');
    process.exit(1);
  });
}

module.exports = { server, handle, store, ConsentStore, PLATFORMS, AUTH_STATES, PORT };
