'use strict';

/**
 * goeat v2.0 — auth-service（手机号解密适配器 / 绑定账本 / 用户资料聚合）
 * 口径源：CONTRACT.md §8.1、§8.5(getPhoneNumber/bindPhone/getProfile)、§9.2、§9.5。
 *
 * 零依赖（node 内置模块），PORT 环境变量（默认 3201）。
 * 红线（§8.0）：
 *  - 凭据服务端持有：微信认证凭据 / 上游解密 Key 仅环境变量注入，绝不进日志/响应。
 *  - 未认证/未配置上游 → 一律 auth_required 降级，绝不返回手机号、绝不伪造 phoneMask。
 *  - 手机号绑定关系以服务端账本为真值；openid 由可信云函数代理注入，客户端自报不采信。
 *
 * 环境变量：
 *  - PORT                    监听端口（默认 3201）
 *  - WECHAT_AUTH_ENABLED     'true' 才可能走真实解密（默认 false → 一律降级）
 *  - PHONE_DECRYPT_URL       上游解密服务地址（仅 WECHAT_AUTH_ENABLED=true 时使用）
 *  - PHONE_DECRYPT_KEY       上游解密凭据（仅服务端持有，绝不外泄）
 *  - PRICE_SERVICE_URL       price-service 基址（默认 http://127.0.0.1:3101），供 getProfile 读渠道状态
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const PORT = Number.parseInt(process.env.PORT || '3201', 10) || 3201;
const HOST = process.env.HOST || '0.0.0.0';
const WECHAT_AUTH_ENABLED = process.env.WECHAT_AUTH_ENABLED === 'true';
const PHONE_DECRYPT_URL = process.env.PHONE_DECRYPT_URL || '';
const PHONE_DECRYPT_KEY = process.env.PHONE_DECRYPT_KEY || '';
const PRICE_SERVICE_URL = process.env.PRICE_SERVICE_URL || 'http://127.0.0.1:3101';

// 解密上游仅在「开关开启 + URL 已配置 + Key 已注入」三者齐备时才可用；否则纯降级，不发起任何请求。
const DECRYPT_READY = WECHAT_AUTH_ENABLED && PHONE_DECRYPT_URL.length > 0 && PHONE_DECRYPT_KEY.length > 0;

const CHANNEL_ORDER = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];

// 进程内绑定账本（生产应换持久存储，见 backend/README.md 协调项 §8.8-3）。
// 仅当真实解密成功（得到真手机号）后才写入，键 = openid，值 = {phoneMask, ts}。
const bindingStore = new Map();

/** §1.1 响应包络。 */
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
  const text = Buffer.concat(chunks).toString('utf8');
  const parsed = JSON.parse(text);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

/** 前 3 后 4，中间 ****（§8.1）。仅对真实手机号调用；phone 必须是 11 位数字串。 */
function maskPhone(phone) {
  if (typeof phone !== 'string') return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return null;
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

function authRequiredData() {
  // 绝不含 phone / phoneMask；degraded + fixture，与 §8.1「绝不生成假手机号」一致。
  return { state: 'auth_required', degraded: true, source: 'fixture' };
}

/**
 * 解密适配器占位：
 *  - 未就绪（默认）→ auth_required 降级，不发起外部请求、不返回手机号。
 *  - 就绪（凭据齐备）→ 服务端带 Key 请求上游，拿到真手机号才脱敏返回 real。
 */
async function decryptPhone(code) {
  if (!DECRYPT_READY) return { ok: false, data: authRequiredData() };
  if (typeof code !== 'string' || code.length === 0) return { ok: false, data: authRequiredData() };
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 2500);
    let upstream;
    try {
      upstream = await fetch(PHONE_DECRYPT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Auth-Key': PHONE_DECRYPT_KEY },
        body: JSON.stringify({ code }),
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!upstream || !upstream.ok) return { ok: false, data: authRequiredData() };
    const json = await upstream.json();
    // 上游只信任 phone(countryCode 可选)；任何异常一律降级，不回显上游错误。
    const phone = json && (json.phone || (json.data && json.data.phone));
    const mask = maskPhone(phone);
    if (!mask) return { ok: false, data: authRequiredData() };
    const countryCode = (json && (json.countryCode || (json.data && json.data.countryCode))) || '86';
    return {
      ok: true,
      phoneMask: mask,
      data: { state: 'bound', phoneMask: mask, countryCode: String(countryCode), degraded: false, source: 'real' },
    };
  } catch (_e) {
    // 上游失败静默降级，不打印 text / 异常 / 凭据
    return { ok: false, data: authRequiredData() };
  }
}

/** 所有平台默认 unauthorized（§8.2），无任何伪造授权态。 */
function unauthorizedChannels() {
  return CHANNEL_ORDER.map((platform) => ({ platform, state: 'unauthorized' }));
}

/** 短超时读 price-service 渠道真值；不可达即全部 unauthorized + degraded。 */
async function fetchChannelStates(openid) {
  const fallback = { list: unauthorizedChannels(), degraded: true, source: 'fixture' };
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 1500);
    let resp;
    try {
      resp = await fetch(`${PRICE_SERVICE_URL}/api/channels/state?openid=${encodeURIComponent(openid || '')}`, {
        signal: ctl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!resp || !resp.ok) return fallback;
    const json = await resp.json();
    const list = json && json.data && Array.isArray(json.data.list) ? json.data.list : null;
    if (!list) return fallback;
    // 只保留合法平台与冻结枚举内的 state，缺 platform 的补 null 占位语义由 list 结构体现。
    const allowed = ['unauthorized', 'authorizing', 'authorized', 'denied', 'expired'];
    const safe = list
      .filter((it) => it && CHANNEL_ORDER.includes(it.platform))
      .map((it) => ({
        platform: it.platform,
        state: allowed.includes(it.state) ? it.state : 'unauthorized',
        ...(it.authorizedAt ? { authorizedAt: it.authorizedAt } : {}),
      }));
    return { list: safe, degraded: false, source: 'real' };
  } catch (_e) {
    return fallback;
  }
}

function route(req, res, url) {
  const p = url.pathname;

  // /health
  if (req.method === 'GET' && p === '/health') {
    return wrap(res, 0, { ok: true, service: 'auth', ts: Date.now() });
  }

  // 手机号解密（适配器占位）
  if (req.method === 'POST' && p === '/api/phone/decrypt') {
    return readJsonBody(req).then(async (body) => {
      const result = await decryptPhone(body.code);
      return wrap(res, 0, result.data);
    });
  }

  // 手机号绑定：仅在真实解密成功拿到 phoneMask 时写账本
  if (req.method === 'POST' && p === '/api/phone/bind') {
    return readJsonBody(req).then(async (body) => {
      const openid = typeof body.openid === 'string' ? body.openid : '';
      if (!openid) return wrap(res, 400, undefined, 'openid required');
      const result = await decryptPhone(body.code);
      if (!result.ok || !result.phoneMask) {
        // 未认证/解密失败 → 不写账本、不返回伪造脱敏号
        return wrap(res, 0, { bound: false, degraded: true, source: 'fixture', state: 'auth_required' });
      }
      bindingStore.set(openid, { phoneMask: result.phoneMask, ts: Date.now() });
      return wrap(res, 0, { bound: true, phoneMask: result.phoneMask, degraded: false, source: 'real' });
    });
  }

  // 用户资料聚合 getProfile
  if (req.method === 'GET' && p === '/api/profile') {
    const openid = url.searchParams.get('openid') || '';
    return fetchChannelStates(openid).then((channels) => {
      const binding = bindingStore.get(openid);
      const phoneMask = binding ? binding.phoneMask : undefined;
      const allReal = !channels.degraded && Boolean(phoneMask);
      const data = {
        openid,
        ...(phoneMask ? { phoneMask } : {}),
        channels: channels.list,
        locationConsent: false, // 服务端暂无权威来源，保守 false，不伪造同意态
        source: allReal ? 'real' : 'fixture',
        degraded: !allReal,
      };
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
    // 不打印任何凭据；仅提示能力与降级态。
    process.stdout.write(`[auth-service] listening on ${HOST}:${PORT} decryptReady=${DECRYPT_READY}\n`);
  });
}

// 供本地单测 require（不自动 listen）：导出纯函数
module.exports = { maskPhone, authRequiredData, unauthorizedChannels, bindingStore, DECRYPT_READY };
