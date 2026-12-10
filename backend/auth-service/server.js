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
 *  - WECHAT_APPID            微信 AppID（与 APPSECRET 齐备时启用「微信官方直连」解密分支）
 *  - WECHAT_APPSECRET        微信 AppSecret（仅服务端 env 持有，绝不进日志/响应/源码）
 *  - PRICE_SERVICE_URL       price-service 基址（默认 http://127.0.0.1:3101），供 getProfile 读渠道状态
 *  - DATA_SERVICE_URL        data-service 基址（默认 http://127.0.0.1:3204），权威绑定账本
 *
 * 解密优先级：① WECHAT_APPID + WECHAT_APPSECRET 齐备 → 微信官方直连（access_token + getuserphonenumber）；
 *            ② 否则 PHONE_DECRYPT_URL + KEY + WECHAT_AUTH_ENABLED → 原有自建上游适配器；
 *            ③ 两者均未配置 → auth_required + degraded + fixture，绝不伪造手机号。
 * 绑定账本优先级：data-service（DATA_SERVICE_URL）读写，不可达时回退进程内 Map（逐方法语义一致）。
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
const WECHAT_APPID = process.env.WECHAT_APPID || '';
const WECHAT_APPSECRET = process.env.WECHAT_APPSECRET || '';
const PRICE_SERVICE_URL = process.env.PRICE_SERVICE_URL || 'http://127.0.0.1:3101';
const DATA_SERVICE_URL = (process.env.DATA_SERVICE_URL || 'http://127.0.0.1:3204').replace(/\/$/, '');

// ① 微信官方直连：APPID + APPSECRET 齐备即启用（无需 WECHAT_AUTH_ENABLED 开关）。
// ② 自建上游：开关开启 + URL + KEY 齐备。二者互斥，优先官方直连。
const WECHAT_DIRECT_READY = WECHAT_APPID.length > 0 && WECHAT_APPSECRET.length > 0;
const DECRYPT_READY = WECHAT_DIRECT_READY
  || (WECHAT_AUTH_ENABLED && PHONE_DECRYPT_URL.length > 0 && PHONE_DECRYPT_KEY.length > 0);

const CHANNEL_ORDER = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];

// 进程内绑定账本：作为 data-service 不可达时的回退（§8.8-3 权威存储落 data-service）。
// 仅当真实解密成功（得到真手机号）后才写入，键 = openid，值 = {phoneMask, countryCode, ts}。
const bindingStore = new Map();

/** 短超时 fetch 包装：任何外部请求都有界，失败返回 null，绝不回显错误体。 */
async function boundedFetch(url, options, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs || 2500);
  try {
    return await fetch(url, { ...(options || {}), signal: ctl.signal });
  } catch (_e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 权威绑定账本：优先读写 data-service；不可达时回退进程内 Map。
 * 所有读方法返回 {phoneMask, countryCode, ts}|null；写方法静默降级，不抛错。
 */
async function bindingGet(openid) {
  try {
    const resp = await boundedFetch(`${DATA_SERVICE_URL}/api/binding/get?openid=${encodeURIComponent(openid)}`, {}, 1200);
    if (resp && resp.ok) {
      const json = await resp.json();
      const d = json && json.data;
      if (d && d.bound && typeof d.phoneMask === 'string') {
        return {
          phoneMask: d.phoneMask,
          countryCode: String(d.countryCode || '86'),
          ts: Date.now(),
          source: d.source || 'fixture',
          degraded: Boolean(d.degraded),
        };
      }
      // data-service 可达但明确未绑定 → 权威返回未绑定，不再查本地 Map（避免陈旧数据冒充）。
      return null;
    }
  } catch (_e) { /* 静默降级回 Map */ }
  const local = bindingStore.get(openid);
  return local ? { ...local, source: 'fixture', degraded: true } : null;
}

async function bindingSet(openid, phoneMask, countryCode) {
  const rec = { phoneMask, countryCode: String(countryCode || '86'), ts: Date.now() };
  // 本地 Map 永远同步更新（回退时即最新），再尝试写穿到 data-service。
  bindingStore.set(openid, rec);
  try {
    const resp = await boundedFetch(`${DATA_SERVICE_URL}/api/binding/set`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        openid,
        phoneMask,
        countryCode: rec.countryCode,
      }),
    }, 1200);
    if (resp && resp.ok) {
      const json = await resp.json();
      return {
        ok: true,
        phoneMask,
        countryCode: rec.countryCode,
        source: (json && json.data && json.data.source) || 'fixture',
        degraded: Boolean(json && json.data && json.data.degraded),
      };
    }
  } catch (_e) { /* 静默降级 */ }
  return { ok: true, phoneMask, countryCode: rec.countryCode, source: 'fixture', degraded: true };
}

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

/** 微信官方直连：AppID+AppSecret 换 access_token，再用 code 换 phone_info.phone。 */
async function decryptViaWechat(code) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 3000);
  try {
    const tokenUrl = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${encodeURIComponent(WECHAT_APPID)}&secret=${encodeURIComponent(WECHAT_APPSECRET)}`;
    const tokenResp = await fetch(tokenUrl, { signal: ctl.signal });
    if (!tokenResp || !tokenResp.ok) return null;
    const tokenJson = await tokenResp.json();
    const accessToken = tokenJson && tokenJson.access_token;
    if (typeof accessToken !== 'string' || accessToken.length === 0) return null;

    const phoneResp = await fetch(
      `https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
        signal: ctl.signal,
      }
    );
    if (!phoneResp || !phoneResp.ok) return null;
    const phoneJson = await phoneResp.json();
    const phone = phoneJson && phoneJson.phone_info && phoneJson.phone_info.phone;
    const countryCode = (phoneJson && phoneJson.phone_info && phoneJson.phone_info.countryCode) || '86';
    const mask = maskPhone(phone);
    if (!mask) return null;
    return { phoneMask: mask, countryCode: String(countryCode) };
  } catch (_e) {
    // 官方接口失败静默降级，绝不打印 AppSecret / 响应体 / 异常
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 解密适配器：
 *  - 微信官方直连（WECHAT_APPID + WECHAT_APPSECRET 齐备）→ 官方 token + getuserphonenumber。
 *  - 自建上游适配器（WECHAT_AUTH_ENABLED + PHONE_DECRYPT_URL + KEY）→ 原有行为。
 *  - 均未配置（默认）→ auth_required 降级，不发起外部请求、不返回手机号。
 * 拿到真手机号后一律脱敏、写 data-service，返回 real；任何异常静默降级，绝不伪造。
 */
async function decryptPhone(code) {
  if (typeof code !== 'string' || code.length === 0) return { ok: false, data: authRequiredData() };

  let masked = null;
  if (WECHAT_DIRECT_READY) {
    masked = await decryptViaWechat(code);
  } else if (DECRYPT_READY) {
    masked = await decryptViaUpstream(code);
  }
  if (!masked) return { ok: false, data: authRequiredData() };
  return {
    ok: true,
    phoneMask: masked.phoneMask,
    data: {
      state: 'bound',
      phoneMask: masked.phoneMask,
      countryCode: masked.countryCode,
      degraded: false,
      source: 'real',
    },
  };
}

/** 原有自建上游适配器（PHONE_DECRYPT_URL + KEY）。 */
async function decryptViaUpstream(code) {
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
    if (!upstream || !upstream.ok) return null;
    const json = await upstream.json();
    const phone = json && (json.phone || (json.data && json.data.phone));
    const mask = maskPhone(phone);
    if (!mask) return null;
    const countryCode = (json && (json.countryCode || (json.data && json.data.countryCode))) || '86';
    return { phoneMask: mask, countryCode: String(countryCode) };
  } catch (_e) {
    return null;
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

  // 手机号绑定：仅在真实解密成功拿到 phoneMask 时写权威账本（data-service 优先）
  if (req.method === 'POST' && p === '/api/phone/bind') {
    return readJsonBody(req).then(async (body) => {
      const openid = typeof body.openid === 'string' && body.openid.trim() ? body.openid.trim() : '';
      if (!openid) return wrap(res, 400, undefined, 'openid required');
      const result = await decryptPhone(body.code);
      if (!result.ok || !result.phoneMask) {
        // 未认证/解密失败 → 不写账本、不返回伪造脱敏号
        return wrap(res, 0, { bound: false, degraded: true, source: 'fixture', state: 'auth_required' });
      }
      const persisted = await bindingSet(openid, result.phoneMask, result.data.countryCode);
      return wrap(res, 0, {
        bound: true,
        phoneMask: persisted.phoneMask,
        countryCode: persisted.countryCode,
        degraded: false,
        source: 'real', // 真手机号解密成功即 real；账本持久化层由 data-service 自己标记 source
      });
    });
  }

  // 用户资料聚合 getProfile：绑定关系优先从 data-service 读权威值
  if (req.method === 'GET' && p === '/api/profile') {
    const openid = url.searchParams.get('openid') || '';
    return Promise.all([fetchChannelStates(openid), bindingGet(openid)]).then(([channels, binding]) => {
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
      return wrap(res, 0, data); // 字段集严格按 §8.5 getProfile，不额外注入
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

// 供本地单测 require（不自动 listen）：导出纯函数与账本访问器
module.exports = {
  maskPhone,
  authRequiredData,
  unauthorizedChannels,
  bindingStore,
  DECRYPT_READY,
  WECHAT_DIRECT_READY,
  bindingGet,
  bindingSet,
  decryptPhone,
};
