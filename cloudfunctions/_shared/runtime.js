'use strict';

/**
 * goeat 云函数共享运行时（唯一实现源）
 * ============================================================
 * 契约口径源：/Users/loganyang/project_idea/goeat/CONTRACT.md v1.2
 * 继承口径：sufood/contracts/api.contract.json v1.1.0 + docs/增补口径-比价与优惠券.md v1.1
 *
 * 设计约束：
 *  1. 零 npm 外部依赖，仅 node 内置模块 + 可选 wx-server-sdk（require 失败自动内存降级）。
 *  2. 所有数据夹具只读：path.join(__dirname, '../../data/fixtures/xxx.json')。
 *  3. 所有状态为模块级 Map 内存态 —— 云函数冷启动会丢失，生产环境应接云数据库/云数据库缓存；
 *     此处保留内存实现以满足离线可测与 M0-M1 mock 验证。
 *  4. 外部返回的报价/券/商家数据一律视为不可信，服务端二次校验后才参与计算。
 *  5. 敏感字段（券码 code、phone、licenseNo、evidence）不落日志、不进返回体。
 *
 * 本文件同时承载「聚合去重引擎」（computeConfidence / dedupeMerchants / applyMerge / splitEntity）。
 */

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');

// ---------------------------------------------------------------------------
// 可选微信云开发 SDK：本地/CI 无该包时降级为纯内存 mock，保证 node 直接可测
// ---------------------------------------------------------------------------
let cloud = null;
try {
  // eslint-disable-next-line global-require
  const sdk = require('wx-server-sdk');
  cloud = sdk || null;
  if (cloud && typeof cloud.init === 'function') {
    try {
      cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV || 'goeat-env' });
    } catch (_e) {
      // 未配置云环境时忽略，全部走本地内存/夹具路径
    }
  }
} catch (_e) {
  cloud = null;
}

// 夹具目录解析优先级：云函数自身目录（单独打包上传时夹具随函数一起上传）
// > 项目根目录（本地开发/直接 require 时）。保证 index.js 单独上传即可运行。
const _localFixturesDir = path.join(__dirname, 'data', 'fixtures');
const _rootFixturesDir = path.join(__dirname, '..', '..', 'data', 'fixtures');
const FIXTURES_DIR = fs.existsSync(_localFixturesDir) ? _localFixturesDir : _rootFixturesDir;

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------
const CHANNEL_ORDER = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];
const CHANNEL_NAME = {
  dianping: '大众点评',
  meituan: '美团',
  taobao: '淘宝',
  douyin: '抖音',
  kuaishou: '快手',
};
const PLATFORM_DOMAINS = CHANNEL_ORDER.map((c) => `${c}.com`); // 平台域名白名单：dianping.com / meituan.com / taobao.com / douyin.com / kuaishou.com
const ALL_CHANNELS = CHANNEL_ORDER.slice();
const STALE_THRESHOLD_MS = 30 * 60 * 1000; // 报价过期阈值 30 分钟
const CACHE_TTL_MS = 30 * 60 * 1000; // PriceCache TTL 30 分钟
const HISTORY_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 历史保留 90 天
const CACHE_PREFIX = 'price:';

// 灰区/自动合并阈值（CONTRACT §4）
const AUTO_MERGE_THRESHOLD = 0.92;
const MANUAL_REVIEW_THRESHOLD = 0.70;

// ---------------------------------------------------------------------------
// 持久化适配层（R3 可信化）：统一 store 抽象 get/set/delete/has/values
// ---------------------------------------------------------------------------
// 设计原则：
//  1. 默认实现 = 内存 Map，行为与改造前**完全一致**（离线可测、同进程单例共享、同步语义不变）。
//  2. 可选云数据库：仅当环境变量 CLOUD_DB_ENABLED=true 且 wx-server-sdk 云数据库可用时，
//     以「内存为同步真值 + 异步写穿云数据库集合」方式接入；任何失败静默降级内存，
//     绝不阻断业务主流程，也绝不改变任何 handler 的同步返回结构。
//  3. 生产开启步骤（部署方执行，本骨架不自动开启）：
//     a) 云函数配置环境变量 CLOUD_DB_ENABLED=true；
//     b) 云开发环境创建同名集合：priceCache / claimStore / watchStore / historyStore /
//        favoriteStore / entityStore / claimRequestStore / mergeDecisionStore / analyticsStore；
//     c) 对应函数 package.json 增加 wx-server-sdk 依赖并重新部署；
//     d) 冷启动后如需读回历史数据，在入口 await <store>.hydrate()（默认不自动调用）。
//     当前 package.json 保持零依赖，故线上默认仍走内存，此处只预留清晰接入口。
// ---------------------------------------------------------------------------
const _state = (globalThis.__goeatCloudState = globalThis.__goeatCloudState || {});
const CLOUD_DB_ENABLED = process.env.CLOUD_DB_ENABLED === 'true';
const MSG_SEC_CHECK_ENABLED = process.env.MSG_SEC_CHECK_ENABLED === 'true';

/** 云数据库 doc _id 不允许 `|` 等特殊字符，统一哈希成安全 id；_key 保留原值供 hydrate 回填。 */
function safeDocId(key) {
  try {
    return crypto.createHash('md5').update(String(key)).digest('hex');
  } catch (_e) {
    return `k${String(key).replace(/[^a-zA-Z0-9]/g, '').slice(0, 24)}`;
  }
}

/**
 * Set/Map 显式编解码（P1-1）：云数据库 JSON 序列化会把 Set/Map 写成 {}，
 * 回填后 .has/.size/.keys 语义丢失会导致收藏损坏/500。写穿时打类型标记转数组，
 * hydrate 读回时重建，内存态仍保留原生 Set/Map，行为与改造前一致。
 */
function encodeStoreValue(value) {
  if (value instanceof Set) return { __goeatType: 'Set', values: Array.from(value) };
  if (value instanceof Map) return { __goeatType: 'Map', entries: Array.from(value.entries()) };
  return value;
}
function decodeStoreValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (value.__goeatType === 'Set' && Array.isArray(value.values)) return new Set(value.values);
    if (value.__goeatType === 'Map' && Array.isArray(value.entries)) {
      const m = new Map();
      for (const pair of value.entries) {
        if (Array.isArray(pair) && pair.length >= 2) m.set(pair[0], pair[1]);
      }
      return m;
    }
  }
  return value;
}
/** 兜底归一：陈旧/异常收藏值（含云回填的 {} 或数组）一律转成 Set，杜绝无 .has/.size。 */
function asSet(value) {
  if (value instanceof Set) return value;
  const s = new Set();
  if (Array.isArray(value)) for (const v of value) s.add(v);
  return s;
}

/** 内存 store：完全等价于改造前的 Map 语义，复用 globalThis 同名 Map 保持同进程共享。 */
function createMemoryStore(namespace) {
  const map = (_state[namespace] = _state[namespace] || new Map());
  return {
    namespace,
    backend: 'memory',
    get(key) { return map.get(key); },
    set(key, value) { map.set(key, value); return this; },
    delete(key) { return map.delete(key); },
    has(key) { return map.has(key); },
    values() { return map.values(); },
    keys() { return map.keys(); },
    entries() { return map.entries(); },
    get size() { return map.size; },
    clear() { map.clear(); },
  };
}

/**
 * 云写穿 store：同步读写仍走内存（真值），异步 best-effort 持久化到云数据库集合。
 * 开关关闭 / 无 SDK / 集合不可用时，返回对象与内存 store 行为逐方法一致（透明降级）。
 */
function createCloudStore(namespace, memory) {
  const store = {
    namespace,
    backend: 'memory',
    get(key) { return memory.get(key); },
    set(key, value) { return memory.set(key, value); },
    delete(key) { return memory.delete(key); },
    has(key) { return memory.has(key); },
    values() { return memory.values(); },
    keys() { return memory.keys(); },
    entries() { return memory.entries(); },
    get size() { return memory.size; },
    clear() { memory.clear(); },
    hydrate: async () => ({ hydrated: 0, namespace, skipped: true }),
  };

  if (!CLOUD_DB_ENABLED || !cloud || typeof cloud.database !== 'function') return store;

  let collection = null;
  try {
    const db = cloud.database();
    if (db && typeof db.collection === 'function') collection = db.collection(namespace);
  } catch (_e) {
    collection = null;
  }
  if (!collection) return store;

  store.backend = 'cloud-write-through';

  const persist = (op, key, value) => {
    // 异步写穿：失败静默，不打印任何字段；失败不影响内存真值与任何返回值。
    try {
      const docId = safeDocId(key);
      let p = null;
      if (op === 'delete') {
        p = typeof collection.doc === 'function'
          ? collection.doc(docId).remove()
          : collection.where({ _key: String(key) }).remove();
      } else {
        const payload = { _key: String(key), value: encodeStoreValue(value) };
        p = typeof collection.doc === 'function'
          ? collection.doc(docId).set({ data: payload })
          : collection.add({ data: payload });
      }
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_e) {
      /* 写穿失败静默降级，不落任何敏感字段 */
    }
  };

  store.set = (key, value) => {
    const r = memory.set(key, value);
    persist('set', key, value);
    return r;
  };
  store.delete = (key) => {
    const r = memory.delete(key);
    persist('delete', key);
    return r;
  };
  // 生产钩子：冷启动后 await store.hydrate() 可将集合记录回填内存；默认不自动调用。
  store.hydrate = async (opts = {}) => {
    let hydrated = 0;
    try {
      const limit = Number.isInteger(opts.limit) ? opts.limit : 1000;
      const res = await collection.limit(limit).get();
      const docs = res && Array.isArray(res.data) ? res.data : [];
      for (const d of docs) {
        if (d && typeof d._key === 'string') {
          memory.set(d._key, decodeStoreValue(d.value));
          hydrated += 1;
        }
      }
    } catch (_e) {
      /* 读回失败静默降级内存 */
    }
    return { hydrated, namespace };
  };
  return store;
}

/** 统一入口：优先云写穿存储，任何异常都降级为内存 store。 */
function createStore(namespace) {
  try {
    return createCloudStore(namespace, createMemoryStore(namespace));
  } catch (_e) {
    return createMemoryStore(namespace);
  }
}

// 每个 index.js 内联一份 runtime，故用 globalThis 单例让同进程内的云函数共用状态
// （本地离线冒烟/同进程调用成立）；生产环境每个云函数独立进程，内存态各自隔离，
// 需持久化时按上方说明开启云数据库写穿。
const priceCache = createStore('priceCache'); // merchantId -> { value, expiresAt }
const claimStore = createStore('claimStore'); // openid|couponId -> UserCoupon（幂等账本）
const watchStore = createStore('watchStore'); // openid|merchantId -> { threshold, subscribed, ts }
const historyStore = createStore('historyStore'); // openid -> Array<{merchantId,scene,time,ts}>
const favoriteStore = createStore('favoriteStore'); // openid -> Set<merchantId>
const entityStore = createStore('entityStore'); // entityId -> Merchant 主体（认领/绑定/合并/拆分）
const claimRequestStore = createStore('claimRequestStore'); // entityId -> 认领申请（凭证已摘要）
const mergeDecisionStore = createStore('mergeDecisionStore'); // pairId -> 人工裁决结果（审计留痕）
const analyticsStore = createStore('analyticsStore'); // 埋点记录 id -> {event,ts,params,openid}（§7.7）
const phoneStore = createStore('phoneStore'); // openid -> {phoneMask,countryCode,ts}（§8.1 手机号绑定真值）
const channelAuthStore = createStore('channelAuthStore'); // openid|platform -> {state,authorizedAt}（§8.2 渠道授权真值）
const consentStore = createStore('consentStore'); // openid -> {locationConsent:boolean,ts}（§8.1/§8.3 用户授权真值）
const splitAuditStore = (_state.splitAuditStore = _state.splitAuditStore || []); // 拆分审计

/**
 * 云冷启动 hydrate 批量入口（P2-6）：generate.js 入口模板对有状态函数先 await 所需 store，
 * 幂等（重复调用只回填一次，skip 标记），任何失败静默降级内存，绝不阻断业务。
 * 仅当云写穿后端开启时才真正读回集合；内存后端直接返回 hydrated:0。
 */
const _hydratedNamespaces = new Set();
async function hydrateStores(names) {
  const out = { hydrated: 0, namespaces: [] };
  for (const name of Array.isArray(names) ? names : []) {
    if (_hydratedNamespaces.has(name)) continue;
    try {
      // 从模块作用域按名字取 store（避免暴露 storeRegistry 常量表）
      let store = null;
      switch (name) {
        case 'priceCache': store = priceCache; break;
        case 'claimStore': store = claimStore; break;
        case 'watchStore': store = watchStore; break;
        case 'historyStore': store = historyStore; break;
        case 'favoriteStore': store = favoriteStore; break;
        case 'entityStore': store = entityStore; break;
        case 'claimRequestStore': store = claimRequestStore; break;
        case 'mergeDecisionStore': store = mergeDecisionStore; break;
        case 'analyticsStore': store = analyticsStore; break;
        case 'phoneStore': store = phoneStore; break;
        case 'channelAuthStore': store = channelAuthStore; break;
        case 'consentStore': store = consentStore; break;
        default: break;
      }
      if (!store || typeof store.hydrate !== 'function') continue;
      const r = await store.hydrate();
      _hydratedNamespaces.add(name);
      out.namespaces.push(name);
      out.hydrated += (r && Number.isInteger(r.hydrated)) ? r.hydrated : 0;
    } catch (_e) {
      /* 单个 store hydrate 失败静默，不影响其余 store 与业务 */
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------
class BizError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BizError';
    this.code = Number.isInteger(code) ? code : 500;
  }
}

/** 统一包络：成功 {code:0,data}；失败 {code:非零int,message}。 */
async function wrap(handler, event) {
  try {
    const input = event && typeof event === 'object' ? { ...event } : {};
    // 身份闭环：云上下文可用时，以 getWXContext().OPENID 为准覆盖客户端自报的 event.openid，
    // 防止冒用他人身份（claimCoupons/claimMerchant/bindPlatformEntry 等均为有状态操作）。
    // 仅当无云上下文（本地/CI 降级）时才使用 event.openid，保持离线冒烟可跑。
    if (cloud && typeof cloud.getWXContext === 'function') {
      try {
        const ctx = cloud.getWXContext();
        const real = ctx && typeof ctx.OPENID === 'string' && ctx.OPENID.length > 0 ? ctx.OPENID : null;
        if (real) {
          input.openid = real;
        }
      } catch (_e) {
        // 取不到云上下文：降级到 mock 路径（event.openid），不抛异常、不打印敏感字段
      }
    }
    const data = await handler(input);
    return { code: 0, data };
  } catch (err) {
    const code = err && Number.isInteger(err.code) ? err.code : 500;
    const message = String((err && err.message) || err || 'internal error');
    return { code, message };
  }
}

function loadFixture(name) {
  // 每次读盘：夹具体积很小，更新后立即生效，且便于 QA 直接改夹具复测
  const filePath = path.join(FIXTURES_DIR, name);
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseBudget(budget) {
  if (!budget || typeof budget !== 'string') return null;
  const s = budget.replace(/[¥￥\s]/g, '');
  // '<20' 必须解析为严格小于 20，不能当作 >=20（与 services/cloud.js matchBudget 同口径）
  let m = /^[<＜](\d+)$/.exec(s);
  if (m) return { low: -Infinity, high: Number(m[1]), lt: true };
  m = /^(\d+)-(\d+)$/.exec(s);
  if (m) {
    // 端点有序化：'100-50' 这类录入倒挂按 [50,100] 处理，避免匹配结果静默为空
    const lo = Number(m[1]);
    const hi = Number(m[2]);
    return { low: Math.min(lo, hi), high: Math.max(lo, hi), lt: false };
  }
  m = /^(\d+)\+?$/.exec(s);
  if (m) return { low: Number(m[1]), high: Infinity, lt: false };
  return null;
}

/** 凭证摘要：只存「hash 前 8 字符 + 长度」，绝不存原文（敏感字段脱敏）。 */
function digestEvidence(evidence) {
  if (typeof evidence !== 'string' || evidence.length === 0) return '';
  const hash = crypto.createHash('sha256').update(evidence).digest('hex').slice(0, 8);
  return `${hash}|len=${evidence.length}`;
}

function newEntityId() {
  try {
    return `e-${crypto.randomUUID().slice(0, 12)}`;
  } catch (_e) {
    return `e-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }
}

// ---------------------------------------------------------------------------
// 聚合去重引擎（CONTRACT §4）
// ---------------------------------------------------------------------------

/** 名称归一化：去空格、去括号内容、去「店/分店」后缀、去连接符。 */
function normalizeName(name) {
  let s = typeof name === 'string' ? name : '';
  s = s.replace(/[\s\u3000]/g, '');
  s = s.replace(/[（(][^）)]*[）)]/g, '');
  s = s.replace(/(分店|连锁店|店)$/u, '');
  s = s.replace(/[·•\-—_]/g, '');
  return s.toLowerCase();
}

/** 地址归一化：去空格与常见行政前缀，保留门牌信息。 */
function normalizeAddress(addr) {
  let s = typeof addr === 'string' ? addr : '';
  s = s.replace(/[\s\u3000]/g, '');
  s = s.replace(/中华人民共和国|北京市|市/g, '');
  s = s.replace(/[（(][^）)]*[）)]/g, '');
  s = s.replace(/[·•\-—_号]/g, '');
  return s.toLowerCase();
}

/** 字符二元组 Dice 相似度，适合中文短名称/地址。 */
function diceCoefficient(a, b) {
  const x = typeof a === 'string' ? a : '';
  const y = typeof b === 'string' ? b : '';
  if (x === y) return 1;
  if (!x || !y) return 0;
  const bigrams = (s) => {
    const out = [];
    for (let i = 0; i < s.length - 1; i += 1) out.push(s.slice(i, i + 2));
    return out;
  };
  const A = bigrams(x);
  const B = bigrams(y);
  if (A.length === 0 || B.length === 0) return 0;
  const counts = new Map();
  for (const g of A) counts.set(g, (counts.get(g) || 0) + 1);
  let overlap = 0;
  for (const g of B) {
    const c = counts.get(g) || 0;
    if (c > 0) {
      overlap += 1;
      counts.set(g, c - 1);
    }
  }
  return (2 * overlap) / (A.length + B.length);
}

/**
 * 计算两条 MerchantSource/Merchant 的实体相似度。
 * 强标识：licenseNo 一致 / (phone 一致且名称相似>=0.9) / 平台 ID 映射命中 -> confidence=1.0。
 * 弱标识：名称 0.45 + 地址 0.25 + 距离(<=100m) 0.2 + 品类一致 0.1。
 * 防线：名称>=0.9 但距离>1km 时封顶 0.919，绝不自动合并。
 */
function computeConfidence(a, b) {
  const sa = a && typeof a === 'object' ? a : {};
  const sb = b && typeof b === 'object' ? b : {};
  const nameSim = diceCoefficient(normalizeName(sa.name), normalizeName(sb.name));
  const addressSim = diceCoefficient(normalizeAddress(sa.address), normalizeAddress(sb.address));

  const coords = [sa.lat, sa.lng, sb.lat, sb.lng].map(Number);
  const coordsOk = coords.every(isFiniteNumber);
  const distanceM = coordsOk ? haversineMeters(coords[0], coords[1], coords[2], coords[3]) : Infinity;

  const norm = (v) => (typeof v === 'string' ? v.replace(/\s/g, '') : '');
  // 脱敏值（含 *，如 9111**********001 / 138****8801）可能在不同商家间碰撞成同一占位串，
  // 不能作为强标识参与精确匹配；只有完整未脱敏值一致才算强标识。
  const usable = (v) => !!v && !v.includes('*');
  const licenseA = norm(sa.licenseNo);
  const licenseB = norm(sb.licenseNo);
  const phoneA = norm(sa.phone);
  const phoneB = norm(sb.phone);
  const licenseMatch = !!(usable(licenseA) && usable(licenseB) && licenseA === licenseB);
  const phoneMatch = !!(usable(phoneA) && usable(phoneB) && phoneA === phoneB);
  const platformIdMatch = !!(sa.platformMerchantId && sa.platformMerchantId === sb.platformMerchantId);
  const strongIdMatch = licenseMatch || (phoneMatch && nameSim >= 0.9) || platformIdMatch;

  const categoryMatch = (!sa.category || !sb.category || sa.category === sb.category);

  let confidence;
  if (strongIdMatch) {
    // 强标识一致但坐标齐全且相距 >1km 时，大概率是同牌照的不同门店/录入错误，
    // 不能无视距离防线直接自动合并：封顶 0.919 进人工裁决（与 §4「名称同且距离>1km 一律不自动合并」同口径）。
    confidence = (coordsOk && distanceM > 1000) ? 0.919 : 1.0;
  } else {
    const distanceScore = distanceM <= 100 ? 1 : (distanceM <= 1000 ? 0.5 : 0);
    confidence = nameSim * 0.45 + addressSim * 0.25 + distanceScore * 0.2 + (categoryMatch ? 0.1 : 0);
    if (nameSim >= 0.9 && distanceM > 1000) confidence = Math.min(confidence, 0.919);
    confidence = Math.round(confidence * 1000) / 1000;
  }

  const decision = confidence >= AUTO_MERGE_THRESHOLD
    ? 'auto_merge'
    : (confidence >= MANUAL_REVIEW_THRESHOLD ? 'manual_review' : 'keep_separate');

  return {
    confidence,
    decision,
    signals: {
      nameSim: Math.round(nameSim * 1000) / 1000,
      addressSim: Math.round(addressSim * 1000) / 1000,
      distanceM: Number.isFinite(distanceM) ? Math.round(distanceM) : null,
      categoryMatch,
      strongIdMatch,
    },
  };
}

/** 来源并集去重：同平台+平台ID 视为同一条，高 trustLevel（数字小）优先。 */
function dedupeSources(sources) {
  const byKey = new Map();
  for (const s of Array.isArray(sources) ? sources : []) {
    if (!s || typeof s !== 'object') continue;
    const key = s.platformMerchantId
      ? `${s.platform}|${s.platformMerchantId}`
      : `${s.platform}|${s.name}|${s.address}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...s });
    } else if ((s.trustLevel || 9) < (prev.trustLevel || 9)) {
      byKey.set(key, { ...s, mergedFrom: [...(s.mergedFrom || []), prev.platformMerchantId].filter(Boolean) });
    }
  }
  return Array.from(byKey.values());
}

/** 对商家列表做默认 auto 去重；>=0.92 才合并，写 mergedFrom 可回滚。 */
function dedupeMerchants(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const m = { ...raw };
    let merged = false;
    for (let i = 0; i < out.length; i += 1) {
      const r = computeConfidence(out[i], m);
      if (r.decision === 'auto_merge') {
        const keep = out[i];
        out[i] = {
          ...keep,
          ...m,
          mergedFrom: [...(keep.mergedFrom || []), ...(m.mergedFrom || []), m.id || m.entityId].filter(Boolean),
          sources: dedupeSources([...(keep.sources || []), ...(m.sources || [])]),
          confidence: Math.max(isFiniteNumber(keep.confidence) ? keep.confidence : 0, r.confidence),
        };
        merged = true;
        break;
      }
    }
    if (!merged) out.push(m);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 比价引擎（口径源：增补口径 §2 / PM 裁决：服务端重算为唯一真值）
// ---------------------------------------------------------------------------

/** 报价深链白名单：example.com（夹具）与 5 个平台域名均允许。 */
function isAllowedQuoteUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (host === 'example.com' || host.endsWith('.example.com')) return true;
    return PLATFORM_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch (_e) {
    return false;
  }
}

/** 平台绑定入口白名单：仅 5 个平台域名。 */
function isAllowedPlatformUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return PLATFORM_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
  } catch (_e) {
    return false;
  }
}

/** 服务端二次校验单条报价；返回 {quote, valid}。 */
function sanitizeQuote(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { quote: null, valid: false };

  const priceValid = isFiniteNumber(raw.price) && raw.price >= 0;
  const faceRaw = raw.couponFaceValue;
  const faceValid = faceRaw === undefined || faceRaw === null ||
    (isFiniteNumber(faceRaw) && faceRaw >= 0);
  const channel = CHANNEL_ORDER.includes(raw.channel) ? raw.channel : null;

  const price = priceValid ? raw.price : 0;
  const couponFaceValue = faceValid ? (faceRaw || 0) : 0;
  const afterCouponPrice = Math.max(price - couponFaceValue, 0);

  const whitelisted = isAllowedQuoteUrl(raw.url);
  const updatedMs = typeof raw.updatedAt === 'string' ? Date.parse(raw.updatedAt) : NaN;
  const stale = Number.isFinite(updatedMs) && (now - updatedMs) > STALE_THRESHOLD_MS;

  const quote = {
    id: typeof raw.id === 'string' ? raw.id : '',
    merchantId: typeof raw.merchantId === 'string' ? raw.merchantId : '',
    channel: channel || '',
    channelName: channel ? CHANNEL_NAME[channel] : (raw.channelName || ''),
    productName: typeof raw.productName === 'string' ? raw.productName : '',
    price,
    originalPrice: isFiniteNumber(raw.originalPrice) && raw.originalPrice >= 0 ? raw.originalPrice : price,
    perPerson: raw.perPerson === true,
    couponFaceValue,
    couponId: typeof raw.couponId === 'string' && raw.couponId.length > 0 ? raw.couponId : null,
    afterCouponPrice,
    url: whitelisted ? raw.url : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(now).toISOString(),
    source: ['openapi', 'merchant_report', 'public_page'].includes(raw.source) ? raw.source : 'public_page',
    needsCheck: raw.needsCheck === true,
    stale,
  };

  if (!whitelisted && typeof raw.url === 'string' && raw.url.length > 0) quote.deepLinkBlocked = true;
  if (!priceValid) {
    quote.needsCheck = true;
    quote.validationError = 'invalid_price';
  }
  if (!faceValid) {
    quote.needsCheck = true;
    quote.validationError = 'invalid_coupon_face_value';
  }
  return { quote, valid: priceValid && faceValid && !!channel };
}

/** 报价对齐固定 5 槽：大众点评/美团/淘宝/抖音/快手，缺失为 null。 */
function alignToFiveSlots(quotes) {
  const slots = new Array(CHANNEL_ORDER.length).fill(null);
  if (!Array.isArray(quotes)) return slots;
  for (const raw of quotes) {
    if (!raw || typeof raw !== 'object') continue;
    const idx = CHANNEL_ORDER.indexOf(raw.channel);
    if (idx === -1) continue;
    if (slots[idx] === null) slots[idx] = raw; // 同渠道重复仅取第一条
  }
  return slots;
}

/**
 * 纯函数：比价摘要重算。
 * 夹具预存的 bestPrice/bestQuote/stale 一律忽略，只把 quotes 当数据源。
 */
function computePriceSummary(quotes, options = {}) {
  const now = isFiniteNumber(options.now) ? options.now : Date.now();
  const rating = isFiniteNumber(options.rating) ? options.rating : 0;
  const aligned = alignToFiveSlots(quotes);

  const entries = aligned.map((raw, idx) => {
    const { quote, valid } = sanitizeQuote(raw, now);
    return { quote, valid, idx };
  });

  const outputQuotes = entries.map((e) => e.quote);
  const usable = entries.filter((e) => e.valid && e.quote && !e.quote.needsCheck);
  const pricedValues = entries.filter((e) => e.valid && e.quote).map((e) => e.quote.price);

  let bestEntry = null;
  if (usable.length > 0) {
    const hasCoupon = (e) => e.quote.couponFaceValue > 0;
    usable.sort((a, b) => {
      if (a.quote.afterCouponPrice !== b.quote.afterCouponPrice) {
        return a.quote.afterCouponPrice - b.quote.afterCouponPrice;
      }
      if (hasCoupon(a) !== hasCoupon(b)) return hasCoupon(a) ? -1 : 1;
      // 并列再比评分：报价自带 rating 优先，否则用商家评分
      const ar = isFiniteNumber(a.quote.rating) ? a.quote.rating : rating;
      const br = isFiniteNumber(b.quote.rating) ? b.quote.rating : rating;
      if (ar !== br) return br - ar;
      return a.idx - b.idx; // 稳定回退：渠道固定顺序
    });
    bestEntry = usable[0];
  }

  const bestQuote = bestEntry ? bestEntry.quote : null;
  const bestPrice = bestQuote ? bestQuote.afterCouponPrice : null;
  const marketAvgPrice = pricedValues.length > 0
    ? Math.round((pricedValues.reduce((a, b) => a + b, 0) / pricedValues.length) * 100) / 100
    : 0;
  const maxPrice = pricedValues.length > 0 ? Math.max(...pricedValues) : 0;
  const maxSaving = Number.isFinite(bestPrice)
    ? Math.round((maxPrice - bestPrice) * 100) / 100
    : 0;
  const savingRate = maxPrice > 0 && Number.isFinite(bestPrice)
    ? `${(Math.round((maxSaving / maxPrice) * 1000) / 10).toFixed(1)}%`
    : '0.0%';
  const stale = entries.some((e) => e.quote && e.quote.stale === true);
  const noData = outputQuotes.every((q) => q === null);

  return { quotes: outputQuotes, bestQuote, bestPrice, marketAvgPrice, maxSaving, savingRate, stale, noData };
}

// ---------------------------------------------------------------------------
// 云函数 handler（15 个）
// ---------------------------------------------------------------------------

/** getMerchants：地理+业务过滤、默认 auto 去重、分页 v1.2 兼容字段。 */
function getMerchants(params = {}) {
  const { lat, lng, scene, category, includeSources, includeBindings } = params;
  const filters = params.filters && typeof params.filters === 'object' ? params.filters : {};
  const dedupMode = params.dedupMode === 'raw' ? 'raw' : 'auto';
  const radius = isFiniteNumber(filters.radius) ? filters.radius
    : (isFiniteNumber(params.radius) ? params.radius : undefined);
  const minRating = isFiniteNumber(filters.minRating) ? filters.minRating
    : (isFiniteNumber(params.minRating) ? params.minRating : undefined);
  const budgetRange = parseBudget(filters.budget || params.budget);

  let limit = params.limit === undefined ? 12 : Number(params.limit);
  if (!Number.isInteger(limit) || limit < 1) limit = 12;
  if (limit > 20) limit = 20; // 最大 20
  let offset = params.offset === undefined ? 0 : Number(params.offset);
  if (!Number.isInteger(offset) || offset < 0) offset = 0;

  const fixture = loadFixture('merchants.json');
  let all = (fixture.data && Array.isArray(fixture.data.list))
    ? fixture.data.list.map((m) => ({ ...m }))
    : [];

  // 来源夹具按 mergedInto 反查，供 includeSources 聚合展示
  const sourcesFixture = loadFixture('merchant-sources.json');
  const byEntity = new Map();
  for (const s of (sourcesFixture.data.sources || [])) {
    if (!s.mergedInto) continue;
    if (!byEntity.has(s.mergedInto)) byEntity.set(s.mergedInto, []);
    byEntity.get(s.mergedInto).push({ ...s });
  }

  const distanceFor = (m) => {
    // 夹具自带 distance（米）为权威口径；缺失时用 lat/lng 实时 haversine
    if (isFiniteNumber(m.distance)) return m.distance;
    if ([lat, lng, m.lat, m.lng].every(isFiniteNumber)) {
      return haversineMeters(lat, lng, m.lat, m.lng);
    }
    return Infinity;
  };

  all = all.filter((m) => {
    if (scene && m.scene !== scene) return false;
    if (category && m.category !== category) return false;
    if (isFiniteNumber(minRating) && !(m.rating >= minRating)) return false;
    if (budgetRange) {
      const inLow = budgetRange.low === -Infinity ? true : m.avgPrice >= budgetRange.low;
      const inHigh = budgetRange.high === Infinity ? true : (budgetRange.lt ? m.avgPrice < budgetRange.high : m.avgPrice <= budgetRange.high);
      if (!(inLow && inHigh)) return false;
    }
    if (isFiniteNumber(radius) && distanceFor(m) > radius) return false;
    // 营业状态过滤：休息中不返回；即将营业保留（v1.1 口径）
    if (m.status !== '营业中' && m.status !== '即将营业') return false;
    return true;
  });

  if (dedupMode === 'auto') all = dedupeMerchants(all);

  const list = all.map((m) => {
    const out = { ...m };
    if (includeSources === true) {
      out.sources = dedupeSources([...(m.sources || []), ...(byEntity.get(m.id) || [])]);
    }
    if (includeBindings === true) {
      const entity = entityStore.get(m.id) || entityStore.get(m.entityId);
      out.bindings = entity && Array.isArray(entity.bindings) ? entity.bindings : [];
    }
    return out;
  });

  return { list: list.slice(offset, offset + limit), total: list.length };
}

/** getWeather：天气夹具直出。 */
function getWeather(_params = {}) {
  return loadFixture('weather.json').data;
}

/** recordHistory：幂等 openid+merchantId+time，保留 90 天。 */
function recordHistory(params = {}) {
  const { openid, merchantId, scene, time } = params;
  if (!openid || !merchantId) return { ok: false };
  const now = Date.now();
  const list = historyStore.get(openid) || [];
  // P2-5：先确定最终写入的 time，再据此构造幂等键，避免省略 time 时
  // 键用 merchantId| 而写入生成 ISO 串导致重复写。
  const finalTime = time || new Date(now).toISOString();
  const key = `${merchantId}|${finalTime}`;
  const idx = list.findIndex((h) => `${h.merchantId}|${h.time || ''}` === key);
  if (idx === -1) {
    list.push({ merchantId, scene, time: finalTime, ts: now });
  }
  const cutoff = now - HISTORY_TTL_MS;
  const kept = list.filter((h) => !isFiniteNumber(h.ts) || h.ts >= cutoff);
  historyStore.set(openid, kept);
  return { ok: true };
}

/** getRecommend：夹具基线 + 收藏品类加权（history/favorites 加权）。 */
function getRecommend(params = {}) {
  const base = loadFixture('recommend.json').data;
  let categories = Array.isArray(base.categories) ? base.categories.slice() : [];
  let weights = Array.isArray(base.weights) ? base.weights.slice() : [];
  const { openid } = params;

  if (openid) {
    const favs = asSet(favoriteStore.get(openid));
    if (favs.size > 0) {
      const merchants = loadFixture('merchants.json').data.list || [];
      const favCats = merchants.filter((m) => favs.has(m.id)).map((m) => m.category);
      categories = categories.map((c, i) => {
        if (favCats.includes(c)) weights[i] = (isFiniteNumber(weights[i]) ? weights[i] : 0) + 0.1;
        return c;
      });
      const sum = weights.reduce((a, b) => a + b, 0) || 1;
      weights = weights.map((w) => Math.round((w / sum) * 1000) / 1000);
    }
  }
  return { categories, weights };
}

/** toggleFavorite：幂等切换，返回切换后的收藏态。 */
function toggleFavorite(params = {}) {
  const { openid, merchantId } = params;
  if (!openid || !merchantId) return { favorited: false };
  // 先归一为原生 Set（兼容云回填的 {} / 数组），再 write-through，序列化由 store 层负责。
  const favs = asSet(favoriteStore.get(openid));
  if (favs.has(merchantId)) favs.delete(merchantId);
  else favs.add(merchantId);
  favoriteStore.set(openid, favs);
  return { favorited: favs.has(merchantId) };
}

/** comparePrices：读夹具 -> 二次校验 -> 服务端重算 -> 写 PriceCache(TTL30min)。 */
function comparePrices(params = {}) {
  const merchantId = params.merchantId;
  if (!merchantId) throw new BizError(400, 'merchantId required');

  const cacheKey = `${CACHE_PREFIX}${merchantId}`;
  const cached = priceCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  if (cached) priceCache.delete(cacheKey);

  const fixture = loadFixture('quotes.json');
  const entry = fixture.data && fixture.data[merchantId];
  const rawQuotes = entry && Array.isArray(entry.quotes) ? entry.quotes : [];

  // 评分用于券后价并列时「优先评分高」tie-break
  let rating = 0;
  try {
    const merchant = (loadFixture('merchants.json').data.list || []).find((m) => m.id === merchantId);
    if (merchant && isFiniteNumber(merchant.rating)) rating = merchant.rating;
  } catch (_e) {
    rating = 0;
  }

  const summary = computePriceSummary(rawQuotes, { now: Date.now(), rating });
  const result = { merchantId, ...summary };
  priceCache.set(cacheKey, { value: result, expiresAt: Date.now() + CACHE_TTL_MS });
  return result;
}

/** 本地缓存失效（供 claimCoupons 同进程调用）。 */
function invalidatePriceCacheLocal(merchantId) {
  if (!merchantId) return;
  priceCache.delete(`${CACHE_PREFIX}${merchantId}`);
}

/** invalidatePriceCache：失效该商家摘要缓存，下次 comparePrices 强制重算。 */
function invalidatePriceCache(params = {}) {
  if (params.merchantId) invalidatePriceCacheLocal(params.merchantId);
  return { ok: true };
}

/** UserCoupon 构造：绝不包含券码 code。 */
function buildUserCoupon(openid, coupon, claimTime) {
  return {
    openid,
    couponId: coupon.id,
    id: coupon.id, // 兼容页面按 c.id 合并卡包（couponId 为权威字段）
    channel: coupon.channel,
    status: 'claimed',
    claimTime,
    source: 'auto',
    merchantId: coupon.merchantId === undefined ? null : coupon.merchantId,
  };
}

/**
 * claimCoupons 三条件（云函数侧以 event 为准）：
 *  1. openid 存在；2. autoClaimEnabled === true（默认关闭）；3. 逐渠道授权。
 * 幂等键 openid+coupon.id；失败静默不阻断；券码不落日志/返回体。
 */
async function claimCoupons(params = {}) {
  const { openid, channels } = params;
  const result = { newCoupons: [], alreadyClaimed: [], partialUnauthorized: [] };

  // 条件 1+2：缺 openid 或开关默认关闭时，静默返回空
  if (!openid || typeof openid !== 'string' || openid.length === 0) return result;
  if (params.autoClaimEnabled !== true) return result;

  const fixture = loadFixture('coupons.json');
  // 授权渠道以服务端夹具为准（生产接 DB），忽略客户端自报的 authorizedChannels，
  // 防止调用方自报授权绕过逐渠道校验。客户端 channels 仅表示「想领哪些渠道」的候选。
  const authorized = Array.isArray(fixture.data.authorizedChannels)
    ? fixture.data.authorizedChannels
    : [];

  const requested = Array.isArray(channels) && channels.length > 0 ? channels : ALL_CHANNELS.slice();
  const okChannels = [];
  const noChannels = [];
  for (const ch of requested) {
    if (ch === 'platform') {
      if (requested.includes('platform')) okChannels.push(ch); // 平台券仅显式请求时领取
      continue;
    }
    if (authorized.includes(ch)) okChannels.push(ch);
    else if (!noChannels.includes(ch)) noChannels.push(ch);
  }
  result.partialUnauthorized = noChannels;
  if (okChannels.length === 0) return result;

  const available = Array.isArray(fixture.data.available) ? fixture.data.available : [];
  const nowIso = new Date().toISOString();
  const touchedMerchants = new Set();

  for (const coupon of available) {
    try {
      if (!okChannels.includes(coupon.channel)) continue;
      if (coupon.status && coupon.status !== 'unclaimed') continue;
      const key = `${openid}|${coupon.id}`;
      if (claimStore.has(key)) {
        result.alreadyClaimed.push(coupon.id);
        continue;
      }
      const userCoupon = buildUserCoupon(openid, coupon, nowIso);
      claimStore.set(key, userCoupon);
      result.newCoupons.push(userCoupon);
      if (userCoupon.merchantId) touchedMerchants.add(userCoupon.merchantId);
    } catch (_e) {
      // 单券失败静默：不记录任何敏感字段，不阻断其余券
    }
  }

  // 成功回写：领券后失效相关商家比价缓存（本进程直接失效 + 生产 best-effort 调云函数）
  for (const merchantId of touchedMerchants) {
    try {
      invalidatePriceCacheLocal(merchantId);
    } catch (_e) {
      /* silent */
    }
    try {
      if (cloud && typeof cloud.callFunction === 'function') {
        await cloud.callFunction({ name: 'invalidatePriceCache', data: { merchantId } });
      }
    } catch (_e) {
      /* 跨函数调用失败静默，不阻断领券 */
    }
  }
  return result;
}

/** watchPrice：订阅/取消降价提醒（幂等）。 */
function watchPrice(params = {}) {
  const { openid, merchantId, threshold, action = 'subscribe' } = params;
  if (!openid || !merchantId) return { ok: false, subscribed: false };
  const key = `${openid}|${merchantId}`;
  if (action === 'unsubscribe') {
    watchStore.delete(key);
    return { ok: true, subscribed: false };
  }
  const t = isFiniteNumber(threshold) ? threshold : 0;
  const existing = watchStore.get(key);
  watchStore.set(key, { threshold: t, subscribed: true, ts: existing ? existing.ts : Date.now() });
  return { ok: true, subscribed: true };
}

// ---- 商家体系 6 个云函数 -------------------------------------------------

const PROFILE_FIELDS = [
  'name', 'category', 'scene', 'distance', 'avgPrice', 'rating', 'status',
  'image', 'tags', 'openHours', 'address', 'lat', 'lng', 'reason', 'verified',
];

function pickProfile(src) {
  const out = {};
  for (const key of PROFILE_FIELDS) {
    if (src[key] !== undefined) out[key] = src[key];
  }
  return out;
}

/** 取已存在主体；若 entityId 命中夹具商家则构建内存主体（兼容 v1.1 id）。 */
function getOrBuildEntity(entityId) {
  if (!entityId) return null;
  const existing = entityStore.get(entityId);
  if (existing) return existing;
  const merchant = (loadFixture('merchants.json').data.list || []).find((m) => m.id === entityId);
  if (!merchant) return null;
  const entity = {
    ...merchant,
    entityId,
    claimState: 'unclaimed',
    verified: false,
    sources: [],
    bindings: [],
    mergedFrom: [],
  };
  entityStore.set(entityId, entity);
  return entity;
}

/**
 * 主体归属守卫（P1-2 / P2-4，lead §8.7 裁决口径）：
 * 仅 claimState ∈ {pending_review, claimed} 且 owner 一致可操作；
 * unclaimed / suspended 一律拒绝；owner 缺失视为不可确认归属，拒绝。
 * owner 取 entity.ownerOpenid || claimRequestStore.get(entityId).openid，与调用方一致。
 */
function assertEntityOwner(entityId, openid) {
  const entity = entityStore.get(entityId);
  if (!entity) throw new BizError(404, 'entity not found');
  if (entity.claimState !== 'pending_review' && entity.claimState !== 'claimed') {
    throw new BizError(403, 'entity not claimable in current state');
  }
  const claimReq = claimRequestStore.get(entityId);
  const owner = entity.ownerOpenid || (claimReq && claimReq.openid);
  if (!owner || owner !== openid) throw new BizError(403, 'not entity owner');
  return entity;
}

/** upsertMerchantProfile：新建主体 or 更新已认领主体；未认领主体不可改，且只有归属人可改。 */
function upsertMerchantProfile(params = {}) {
  const { openid, entityId } = params;
  if (!openid) throw new BizError(401, 'openid required');

  if (entityId) {
    // P2-4：放宽为 pending_review/claimed + owner 一致；owner 缺失/不符拒绝，杜绝越权改资料。
    const entity = assertEntityOwner(entityId, openid);
    const updated = {
      ...entity,
      ...pickProfile(params),
      id: entity.id || entityId,
      entityId,
      updatedAt: new Date().toISOString(),
    };
    entityStore.set(entityId, updated);
    return { entityId, claimState: updated.claimState };
  }

  const id = newEntityId();
  const entity = {
    ...pickProfile(params),
    id,
    entityId: id,
    claimState: 'unclaimed',
    verified: false,
    sources: [],
    bindings: [],
    mergedFrom: [],
    ownerOpenid: openid,
    createdAt: new Date().toISOString(),
  };
  entityStore.set(id, entity);
  return { entityId: id, claimState: 'unclaimed' };
}

/** claimMerchant：认领已有主体或申请新建；一律 pending_review，凭证只存摘要。 */
function claimMerchant(params = {}) {
  const { openid, entityId, evidence, newProfile } = params;
  if (!openid) throw new BizError(401, 'openid required');

  let id = entityId;
  let entity;
  // 兼容页面平铺提交：无 entityId/newProfile 时用平铺字段构造 newProfile
  const flatProfile = params.name !== undefined ? {
    name: params.name, category: params.category, address: params.address
  } : null;
  const profile = newProfile && typeof newProfile === 'object' ? newProfile : flatProfile;
  if (!id && profile) {
    id = newEntityId();
    entity = {
      ...pickProfile(profile),
      id,
      entityId: id,
      claimState: 'pending_review',
      verified: false,
      sources: [],
      bindings: [],
      mergedFrom: [],
      ownerOpenid: openid,
      createdAt: new Date().toISOString(),
    };
    entityStore.set(id, entity);
  } else {
    entity = getOrBuildEntity(id);
    if (!entity) throw new BizError(404, 'entity not found');
    const existingReq = claimRequestStore.get(id);
    const owner = entity.ownerOpenid || (existingReq && existingReq.openid);
    // 状态/所有权守卫：已认领(claimed)/冻结(suspended)不可再被认领，
    // 已被他人认领或已有他人待审申请时拒绝，禁止把主体降级为 pending_review 或覆盖原申请人。
    if (entity.claimState === 'claimed' || entity.claimState === 'suspended') {
      throw new BizError(409, 'entity not claimable in current state');
    }
    if (owner && owner !== openid) {
      throw new BizError(403, 'entity already claimed by another user');
    }
    if (entity.claimState === 'pending_review' && existingReq) {
      // 本人重复认领：幂等返回，不覆盖凭证摘要与时间
      return { entityId: id, claimState: 'pending_review' };
    }
    entity.claimState = 'pending_review';
    entity.ownerOpenid = openid;
    entityStore.set(id, entity);
  }

  claimRequestStore.set(id, {
    entityId: id,
    openid,
    claimState: 'pending_review',
    evidence: digestEvidence(evidence),
    ts: Date.now(),
  });
  return { entityId: id, claimState: 'pending_review' };
}

/** bindPlatformEntry：深链白名单校验 + 进 pending_verify；凭证摘要化。 */
function bindPlatformEntry(params = {}) {
  const { openid, entityId, platform, url, evidence } = params;
  if (!openid) throw new BizError(401, 'openid required');
  if (!entityId) throw new BizError(400, 'entityId required');
  if (!ALL_CHANNELS.includes(platform)) throw new BizError(400, 'unsupported platform');
  if (!isAllowedPlatformUrl(url)) throw new BizError(400, 'url not in whitelist');

  // P1-2：禁止 getOrBuildEntity 自动建主体；仅 pending_review/claimed + owner 一致可绑定，
  // 无主/未认领/冻结主体一律 403，杜绝任意 openid 凭空建主体挂深链。
  assertEntityOwner(entityId, openid);
  const entity = entityStore.get(entityId);
  const binding = {
    platform,
    url,
    bindState: 'pending_verify',
    verifiedAt: null,
    evidence: digestEvidence(evidence),
  };
  const rest = Array.isArray(entity.bindings) ? entity.bindings.filter((b) => b.platform !== platform) : [];
  entity.bindings = rest.concat([binding]);
  entityStore.set(entityId, entity);
  return binding;
}

/** listMergeCandidates：只读候选池，按 confidence 区间过滤，a/b 换成 MerchantSource 实体。 */
function listMergeCandidates(params = {}) {
  const cmin = isFiniteNumber(params.confidenceMin) ? params.confidenceMin : 0;
  const cmax = isFiniteNumber(params.confidenceMax) ? params.confidenceMax : 1;
  let limit = params.limit === undefined ? 12 : Number(params.limit);
  if (!Number.isInteger(limit) || limit < 1) limit = 12;
  if (limit > 50) limit = 50;
  let offset = params.offset === undefined ? 0 : Number(params.offset);
  if (!Number.isInteger(offset) || offset < 0) offset = 0;

  const fixture = loadFixture('merchant-sources.json');
  const sources = Array.isArray(fixture.data.sources) ? fixture.data.sources : [];
  const findSource = (id) => sources.find((s) => s.platformMerchantId === id || s.id === id) ||
    { platform: 'public_page', platformMerchantId: id, source: 'public_page', capturedAt: null };

  const list = (Array.isArray(fixture.data.candidates) ? fixture.data.candidates : [])
    .filter((c) => isFiniteNumber(c.confidence) && c.confidence >= cmin && c.confidence <= cmax)
    .map((c) => {
      const decision = mergeDecisionStore.get(c.pairId);
      return {
        ...c,
        a: findSource(c.a),
        b: findSource(c.b),
        state: decision ? decision.state : (c.state || 'pending'),
      };
    })
    .sort((x, y) => y.confidence - x.confidence);

  return { list: list.slice(offset, offset + limit), total: list.length };
}

/** resolveMerge 的副作用：仅裁决为 merge 时才写主体，写 mergedFrom 可回滚。 */
function applyMergeDecision(candidate, result) {
  const fixture = loadFixture('merchant-sources.json');
  const sources = Array.isArray(fixture.data.sources) ? fixture.data.sources : [];
  const sa = sources.find((s) => s.platformMerchantId === candidate.a) || {};
  const sb = sources.find((s) => s.platformMerchantId === candidate.b) || {};
  const target = (sa.trustLevel || 9) <= (sb.trustLevel || 9) ? sa : sb;
  const entityId = target.mergedInto || target.platformMerchantId || newEntityId();
  const entity = getOrBuildEntity(entityId) || {
    id: entityId,
    entityId,
    name: target.name || '',
    claimState: 'unclaimed',
    verified: false,
    sources: [],
    bindings: [],
    mergedFrom: [],
  };
  entity.sources = dedupeSources([...(entity.sources || []), sa, sb]);
  entity.mergedFrom = [...(entity.mergedFrom || []), candidate.a, candidate.b].filter(Boolean);
  entity.confidence = 1.0;
  entity.updatedAt = new Date().toISOString();
  entityStore.set(entityId, entity);
  result.entityId = entityId;
}

/** resolveMerge：冻结双方不改写直到裁决；裁决三选一并留痕。 */
function resolveMerge(params = {}) {
  const { pairId, outcome, operator } = params;
  if (!pairId) throw new BizError(400, 'pairId required');
  if (!['merge', 'keep-separate', 'both-source'].includes(outcome)) {
    throw new BizError(400, 'invalid outcome');
  }
  const fixture = loadFixture('merchant-sources.json');
  const candidate = (fixture.data.candidates || []).find((c) => c.pairId === pairId);
  if (!candidate) throw new BizError(404, 'candidate not found');

  const existing = mergeDecisionStore.get(pairId);
  if (existing) return { ok: true, result: existing }; // 幂等

  const state = outcome === 'merge' ? 'merged'
    : (outcome === 'keep-separate' ? 'kept_separate' : 'both_source');
  const result = {
    pairId,
    outcome,
    state,
    a: candidate.a,
    b: candidate.b,
    confidence: candidate.confidence,
    operator: typeof operator === 'string' ? operator : '',
    ts: new Date().toISOString(),
  };
  if (outcome === 'merge') applyMergeDecision(candidate, result);
  mergeDecisionStore.set(pairId, result);
  return { ok: true, result };
}

/** splitEntity：按 sourceIds 拆出独立主体，误合并回滚并留痕。 */
function splitEntity(params = {}) {
  const { entityId, sourceIds, operator } = params;
  if (!entityId || !Array.isArray(sourceIds) || sourceIds.length === 0) {
    throw new BizError(400, 'entityId and sourceIds required');
  }
  const entity = getOrBuildEntity(entityId);
  if (!entity) throw new BizError(404, 'entity not found');

  const fixture = loadFixture('merchant-sources.json');
  const allSources = Array.isArray(fixture.data.sources) ? fixture.data.sources : [];
  const remaining = Array.isArray(entity.sources) ? entity.sources.slice() : [];
  const newEntities = [];

  for (const sid of sourceIds) {
    const src = allSources.find((s) => s.platformMerchantId === sid || s.id === sid) ||
      remaining.find((s) => s.platformMerchantId === sid || s.id === sid);
    if (!src) continue;
    const nid = `${entityId}-split-${String(sid).replace(/[^a-zA-Z0-9]/g, '').slice(-8)}`;
    const split = {
      id: nid,
      entityId: nid,
      name: src.name || entity.name || '',
      category: entity.category,
      scene: entity.scene,
      address: src.address || entity.address,
      lat: isFiniteNumber(src.lat) ? src.lat : entity.lat,
      lng: isFiniteNumber(src.lng) ? src.lng : entity.lng,
      distance: entity.distance,
      avgPrice: entity.avgPrice,
      rating: entity.rating,
      status: entity.status || '营业中',
      claimState: 'unclaimed',
      verified: false,
      sources: [{ ...src, mergedInto: null }],
      bindings: [],
      mergedFrom: [],
      createdAt: new Date().toISOString(),
    };
    entityStore.set(nid, split);
    newEntities.push(split);
    const idx = remaining.findIndex((s) => (s.platformMerchantId === sid) || (s.id === sid));
    if (idx >= 0) remaining.splice(idx, 1);
  }

  entity.sources = remaining;
  entity.mergedFrom = (entity.mergedFrom || []).filter((x) => !sourceIds.includes(x));
  entity.updatedAt = new Date().toISOString();
  entityStore.set(entityId, entity);
  splitAuditStore.push({
    entityId,
    sourceIds,
    operator: typeof operator === 'string' ? operator : '',
    ts: new Date().toISOString(),
    splitEntityIds: newEntities.map((e) => e.entityId),
  });
  return { ok: true, entities: [entity, ...newEntities] };
}

// ---------------------------------------------------------------------------
// 新增云函数 handler（§7.2，共 6 个）
// ---------------------------------------------------------------------------

/** 分页参数统一收敛：limit 默认/上限由调用方给定，offset 非负整数。 */
function normalizePaging(params, defaultLimit, maxLimit) {
  let limit = params.limit === undefined ? defaultLimit : Number(params.limit);
  if (!Number.isInteger(limit) || limit < 1) limit = defaultLimit;
  if (limit > maxLimit) limit = maxLimit;
  let offset = params.offset === undefined ? 0 : Number(params.offset);
  if (!Number.isInteger(offset) || offset < 0) offset = 0;
  return { limit, offset };
}

/** 加载商家夹具列表（浅拷贝，避免 handler 间互相污染）。 */
function loadMerchantList() {
  const fixture = loadFixture('merchants.json');
  return (fixture.data && Array.isArray(fixture.data.list)) ? fixture.data.list.map((m) => ({ ...m })) : [];
}

/**
 * searchMerchants（§7.2）：服务端关键字搜索。
 * 对 name/tags/category/address 做小写不敏感子串匹配；scene 可选过滤；
 * 沿用 getMerchants 的默认 auto 去重与字段结构（不额外做地理/预算/营业状态过滤）。
 */
function searchMerchants(params = {}) {
  const { keyword, scene } = params;
  const { limit, offset } = normalizePaging(params, 12, 20);
  let all = loadMerchantList();

  const needle = typeof keyword === 'string' ? keyword.trim().toLowerCase() : '';
  if (needle) {
    all = all.filter((m) => {
      const fields = [m.name, m.category, m.address, ...(Array.isArray(m.tags) ? m.tags : [])];
      return fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(needle));
    });
  }
  if (scene && typeof scene === 'string') all = all.filter((m) => m.scene === scene);

  all = dedupeMerchants(all); // 默认 auto 去重，与 getMerchants 一致
  return { list: all.slice(offset, offset + limit), total: all.length };
}

/** getFavorites（§7.2）：favoriteStore(Set) 为真值，映射 merchants.json 商家；缺 openid 返回空。 */
function getFavorites(params = {}) {
  const { openid } = params;
  const { limit, offset } = normalizePaging(params, 12, 20);
  if (!openid || typeof openid !== 'string') return { list: [], total: 0 };
  const favs = favoriteStore.get(openid);
  if (!favs || typeof favs.size !== 'number' || favs.size === 0) return { list: [], total: 0 };

  const byId = new Map(loadMerchantList().map((m) => [m.id, m]));
  const list = [];
  for (const id of favs.keys()) {
    const m = byId.get(id);
    if (m) list.push(m);
  }
  return { list: list.slice(offset, offset + limit), total: list.length };
}

/** §7.7 埋点事件白名单（14 项）。 */
const ANALYTICS_EVENTS = [
  'app_launch',
  'scene_select',
  'spin_start',
  'spin_result',
  'merchant_view',
  'compare_view',
  'best_price_click',
  'coupon_auto_claimed',
  'coupon_claim',
  'favorite_toggle',
  'filter_apply',
  'search_query',
  'share_click',
  'price_watch_subscribe',
];
/** 埋点 params 中必须剔除的敏感字段（§1.5 / §7.7）。 */
const ANALYTICS_SENSITIVE_KEYS = ['code', 'phone', 'licenseNo', 'evidence'];

/**
 * P2-3：递归 sanitation —— 白名单事件参数中所有层级（含数组内对象）的
 * code/phone/licenseNo/evidence 键一律剔除，防止嵌套 meta.code 泄漏入库。
 * 敏感键匹配大小写不敏感；非 plain object 的数组逐项处理，标量原样保留。
 */
function sanitizeAnalyticsParams(input, depth) {
  const d = depth || 0;
  if (d > 12) return undefined;
  if (input === null || typeof input !== 'object') return input; // 标量原样保留
  if (Array.isArray(input)) return input.map((v) => sanitizeAnalyticsParams(v, d + 1));
  const out = {};
  for (const k of Object.keys(input)) {
    if (ANALYTICS_SENSITIVE_KEYS.some((s) => s.toLowerCase() === k.toLowerCase())) continue;
    const cleaned = sanitizeAnalyticsParams(input[k], d + 1);
    if (cleaned !== undefined) out[k] = cleaned;
  }
  return out;
}

/**
 * trackEvent（§7.2）：event 必须在白名单内，否则静默 ok；
 * params 含 code/phone/licenseNo/evidence 一律剔除；写 analyticsStore，任何失败静默 ok。
 * v2.0：增加 ops-service /api/track 代理（POST {event,ts,params}），失败静默 ok 不阻断；
 * 不回传 openid，后端负责递归敏感字段过滤。
 */
async function trackEvent(params = {}) {
  const { openid, event, ts } = params;
  if (!ANALYTICS_EVENTS.includes(event)) return { ok: true }; // 非白名单静默丢弃

  // P2-3：递归剔除敏感键，禁止 params.meta.code / params.items[0].phone 等嵌套泄漏入库。
  const safeParams = sanitizeAnalyticsParams(params.params);
  const eventTs = isFiniteNumber(ts) ? ts : Date.now();

  // 既有降级路径：本地 analyticsStore 始终写入，代理失败不影响主流程。
  try {
    const dkey = `${openid || ''}|${event}|${eventTs}|${Math.random().toString(16).slice(2)}`;
    analyticsStore.set(dkey, {
      event,
      ts: eventTs,
      openid: typeof openid === 'string' ? openid : '',
      params: safeParams,
    });
  } catch (_e) {
    /* 埋点失败静默，不落日志、不影响主流程 */
  }

  // ops-service 代理：静默写入，不抛错、不阻断、不回传 openid。
  try {
    await backendRequest('POST', `${backendBase('ops')}/api/track`, {
      event,
      ts: eventTs,
      params: safeParams === undefined ? null : safeParams,
    });
  } catch (_e) {
    /* 遥测失败静默，保持 {ok:true} */
  }
  return { ok: true };
}

/**
 * checkContent（§7.2）：无 msgSecCheck 凭据一律降级放行 {pass:true,degraded:true}。
 * 预留 cloud.openapi.security.msgSecCheck 调用骨架，默认（MSG_SEC_CHECK_ENABLED !== 'true'）不走；
 * v2.0：增加 ops-service /api/content/check 代理（POST {text}）；不可达 / 非认证（degraded 包络）
 * 一律降级放行 {pass:true,degraded:true}，只有后端明确 source==='real' && degraded===false 才采信真实裁决
 * （risky→pass:false 拦截）。绝不伪造真实放行。text 绝不落日志、不进任何返回字段。
 */
async function checkContent(params = {}) {
  const text = typeof params.text === 'string' ? params.text : '';
  const enabled = MSG_SEC_CHECK_ENABLED === true && cloud
    && cloud.openapi && cloud.openapi.security
    && typeof cloud.openapi.security.msgSecCheck === 'function';

  if (enabled && text.length > 0) {
    try {
      const res = await cloud.openapi.security.msgSecCheck({ content: text, version: 2, scene: 1 });
      const result = res && (res.result || res.data || res);
      const label = result && isFiniteNumber(result.label) ? result.label : undefined;
      const suggest = result && (result.suggest || (Array.isArray(result.label) ? result.label[0] : undefined));
      // P3-7：suggest==='review' 视同降级放行，仅 risky/非白名单值拦截。
      if (suggest === undefined || suggest === 'pass' || suggest === 0 || suggest === 'review') {
        const degraded = suggest === 'review';
        return { pass: true, degraded, ...(label !== undefined ? { label } : {}) };
      }
      return { pass: false, degraded: false, ...(label !== undefined ? { label } : {}) };
    } catch (_e) {
      // 审核服务失败一律降级放行，不打印 text / 异常内容
      return { pass: true, degraded: true };
    }
  }

  // v2.0 兜底：ops-service 内容安全适配器代理（仅非空文本），失败/非认证一律降级放行。
  if (text.length > 0) {
    try {
      const res = await backendRequest('POST', `${backendBase('ops')}/api/content/check`, { text });
      const data = unwrapBackendEnvelope(res);
      if (data && typeof data.pass === 'boolean') {
        const label = isFiniteNumber(data.label) ? data.label : undefined;
        const real = data.source === 'real' && data.degraded === false;
        if (real) {
          // 真实裁决：risky→pass:false 拦截；否则真实放行，不伪造 degraded。
          return { pass: data.pass === true, degraded: false, ...(label !== undefined ? { label } : {}) };
        }
        // 后端自身降级（无凭据/fixture）→ 一律降级放行，不伪造真实态
        return { pass: true, degraded: true };
      }
    } catch (_e) {
      /* 代理失败降级放行，不打印 text / 异常内容 */
    }
  }
  // 默认路径：无凭据 / 文本为空 / 开关关闭 / 代理不可达，统一降级放行
  return { pass: true, degraded: true };
}

/** getPriceWatchList（§7.2）：读 watchStore 真值，缺 openid 返回空。 */
function getPriceWatchList(params = {}) {
  const { openid } = params;
  if (!openid || typeof openid !== 'string') return { list: [] };
  const list = [];
  try {
    for (const [key, value] of watchStore.entries()) {
      if (typeof key !== 'string' || !key.startsWith(`${openid}|`) || !value) continue;
      const merchantId = key.slice(openid.length + 1);
      list.push({
        merchantId,
        threshold: isFiniteNumber(value.threshold) ? value.threshold : (value.price || null),
        subscribed: value.subscribed === true,
        ts: isFiniteNumber(value.ts) ? value.ts : (value.createdAt || null),
      });
    }
  } catch (_e) {
    return { list: [] };
  }
  return { list };
}

/**
 * getAnalytics（§7.2）：运营只读聚合，返回 Array<{event,ts,count?}>。
 * 按 event 分组聚合（同事件累计 count，ts 取最近一次）；event 可选过滤，limit 上限 50。
 * 不回传 openid / params 内任何敏感字段，只暴露运营聚合所需最小集合。
 * v2.0：优先读 ops-service /api/analytics（GET，带 event/limit/offset），不可达 / 空包络读本地
 * analyticsStore 降级；后端字段 lastTs 归一化为 ts；对外结构恒为 {list,total}。
 */
async function getAnalytics(params = {}) {
  const { event } = params;
  const { limit, offset } = normalizePaging(params, 20, 50);

  // 归一 + 过滤 + 分页：后端与本地共用，保证对外结构一致（只暴露 event/ts/count）。
  function shape(items) {
    const byEvent = new Map();
    try {
      for (const value of items) {
        if (!value || !value.event) continue;
        if (event && typeof event === 'string' && value.event !== event) continue;
        const prev = byEvent.get(value.event);
        const rawTs = isFiniteNumber(value.ts) ? value.ts
          : (isFiniteNumber(value.lastTs) ? value.lastTs : 0);
        const count = isFiniteNumber(value.count) ? value.count : 1;
        if (!prev) {
          byEvent.set(value.event, { event: value.event, ts: rawTs, count });
        } else {
          prev.count += count;
          if (rawTs > prev.ts) prev.ts = rawTs;
        }
      }
    } catch (_e) {
      return { list: [], total: 0 };
    }
    const all = Array.from(byEvent.values()).sort((a, b) => b.ts - a.ts);
    return { list: all.slice(offset, offset + limit), total: all.length };
  }

  // v2.0：ops-service 代理优先，不可达 / 空包络回本地 analyticsStore。
  try {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (event && typeof event === 'string') query.set('event', event);
    const res = await backendRequest('GET', `${backendBase('ops')}/api/analytics?${query}`);
    const data = unwrapBackendEnvelope(res);
    if (data && Array.isArray(data.list)) {
      return shape(data.list);
    }
  } catch (_e) {
    /* 代理失败读本地降级 */
  }

  // 既有降级路径：读本地 analyticsStore。
  try {
    return shape(analyticsStore.values());
  } catch (_e) {
    return { list: [], total: 0 };
  }
}

// ---------------------------------------------------------------------------
// v2.0 A 线新增 handler（CONTRACT §8.5，签名冻结）
// 设计红线（§8.0）：接口/凭据未就绪一律降级，绝不伪造真实手机号/商家/报价/定位。
// 后端代理：按服务分端口（price 3101 / merchant 3102 / auth 3201 / geo 3202 / ops 3203 / data 3204 / consent 3205），
// 分服务 env（BACKEND_{SERVICE}_URL，如 BACKEND_PRICE_URL）优先、统一 BACKEND_BASE_URL 兜底；
// 应答包络 {code:0,data}，非 0 或不可达时返回降级态并带 source/degraded 标识。
// ---------------------------------------------------------------------------

/** 后端服务默认端口映射（§9：无效单例 3100 已废弃，按服务分端口）。 */
const BACKEND_SERVICE_PORT = {
  price: 3101,
  merchant: 3102,
  auth: 3201,
  geo: 3202,
  ops: 3203,
  data: 3204,
  consent: 3205,
};

/**
 * 后端服务基址：分服务 env 优先，统一 BACKEND_BASE_URL 兜底，最后按服务分端口。
 * v2.0 云上兜底：真实云开发环境（有 wx-server-sdk 且拿到 WXContext）默认直连
 * 已部署的公网后端（CLOUD_BACKEND_HOST，见下方常量），免去逐函数手配 env；本地/CI 无 SDK 时仍连 127.0.0.1，
 * 保证离线对拍门禁与 shim 结构一致。任何 env 配置始终优先于此兜底。
 */
const CLOUD_BACKEND_HOST = 'http://39.96.117.42';
function backendBase(service) {
  const specific = process.env[`BACKEND_${String(service || '').toUpperCase()}_URL`];
  if (typeof specific === 'string' && specific.length > 0) return specific.replace(/\/+$/, '');
  const base = process.env.BACKEND_BASE_URL;
  if (typeof base === 'string' && base.length > 0) return base.replace(/\/+$/, '');
  const port = BACKEND_SERVICE_PORT[String(service || '')] || 3100;
  // 真实云函数环境：默认公网后端；本地/CI：维持 127.0.0.1（离线可测、对拍一致）。
  if (cloud) return `${CLOUD_BACKEND_HOST}:${port}`;
  return `http://127.0.0.1:${port}`;
}

/** 零依赖 HTTP(S) JSON 请求；任何异常/非 2xx/超时一律 resolve(null)，绝不抛错阻断业务。 */
function backendRequest(method, url, body, timeoutMs) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(url);
    } catch (_e) {
      resolve(null);
      return;
    }
    const lib = target.protocol === 'https:' ? https : http;
    const payload = body === undefined || body === null ? null : JSON.stringify(body);
    const req = lib.request(target, {
      method: String(method || 'GET').toUpperCase(),
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
      timeout: isFiniteNumber(timeoutMs) ? timeoutMs : 1200,
    }, (res) => {
      const status = res.statusCode || 0;
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (raw.length < 1e6) raw += chunk;
      });
      res.on('end', () => {
        if (status < 200 || status >= 300) {
          resolve(null);
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch (_e) {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    if (payload) req.write(payload);
    req.end();
  });
}

/** 解包后端 {code:0,data} 包络；非 0 包络返回 null。 */
function unwrapBackendEnvelope(res) {
  if (!res || typeof res !== 'object') return null;
  if (res.code !== 0) return null;
  return res.data && typeof res.data === 'object' ? res.data : null;
}

/** 手机号脱敏：前 3 后 4，中间 ****（不足 7 位全遮蔽）。 */
function maskPhone(phone) {
  const s = String(phone == null ? '' : phone).replace(/\D/g, '');
  if (s.length < 7) return '****';
  return `${s.slice(0, 3)}****${s.slice(-4)}`;
}

/**
 * getPhoneNumber（§8.5）：code 来自 button；优先 cloud.openapi.phonenumber.getPhoneNumber 解密，
 * 后端 auth-service /api/phone/decrypt 代理兜底。
 * 成功返回 {phone?,countryCode,phoneMask?,source,degraded}：
 *  - openapi 直连解密拿到明文 → source:'real',degraded:false，带 phone（兼容 services/auth.js 旧口径）+ phoneMask；
 *  - 自有后端解密（§9.5，认证完成）只回脱敏号 → source:'real',degraded:false，带 phoneMask（明文不出服务端红线）；
 *  - 未认证/失败 → {code:503,message:'authentication required'}，绝不生成假手机号/假脱敏号。
 * 入参 code 为微信一次性凭证，绝不落日志/返回体。
 */
async function getPhoneNumber(params = {}) {
  const code = typeof params.code === 'string' ? params.code : '';
  // 1) 微信官方 openapi 解密（依赖微信认证凭据，云环境具备时用）
  if (cloud && cloud.openapi && cloud.openapi.phonenumber
      && typeof cloud.openapi.phonenumber.getPhoneNumber === 'function' && code) {
    try {
      const res = await cloud.openapi.phonenumber.getPhoneNumber({ code });
      const data = res && (res.result || res.data || res);
      const info = data && (data.phoneInfo || data);
      const phone = info && (info.purePhoneNumber || info.phoneNumber);
      if (phone) {
        const digits = String(phone).replace(/\D/g, '');
        const phoneMask = digits.length >= 7
          ? `${digits.slice(0, 3)}****${digits.slice(-4)}`
          : maskPhone(phone);
        return {
          phone: String(phone),
          phoneMask,
          countryCode: String(info.countryCode || '86'),
          source: 'real',
          degraded: false,
        };
      }
    } catch (_e) {
      /* 认证未就绪/解密失败：继续尝试后端代理，最后统一 503 降级 */
    }
  }
  // 2) 自有后端 auth-service 代理兜底（§9.5：openapi 不通时走此路）
  if (code) {
    const res = await backendRequest('POST', `${backendBase('auth')}/api/phone/decrypt`, { code });
    const data = unwrapBackendEnvelope(res);
    if (data && data.state === 'auth_required') return { code: 503, message: 'authentication required' };
    // 安全红线（§8.0/§9.2）：自有服务端只回脱敏号，明文绝不出服务端。
    // 认证完成时 data.state==='bound' 且 data.source==='real'，phoneMask 为真值；绝不伪造。
    const bound = data && data.state === 'bound' && data.source === 'real';
    const phoneMask = data && typeof data.phoneMask === 'string' && /\d{3}\*{4}\d{4}/.test(data.phoneMask)
      ? data.phoneMask
      : null;
    const phone = data && (data.purePhoneNumber || data.phoneNumber || data.phone);
    if (bound && phoneMask) {
      // 仅透传服务端已脱敏的真值；不构造/猜测明文 phone 字段。
      return {
        phoneMask,
        countryCode: String((data && data.countryCode) || '86'),
        source: 'real',
        degraded: false,
      };
    }
    // 兼容历史直连接口：若后端明确返回明文（且非 auth_required），按真实脱敏后再回。
    if (phone && !bound) {
      const digits = String(phone).replace(/\D/g, '');
      if (digits.length >= 7) {
        return {
          phone: String(phone),
          phoneMask: `${digits.slice(0, 3)}****${digits.slice(-4)}`,
          countryCode: String((data && data.countryCode) || '86'),
          source: 'real',
          degraded: false,
        };
      }
    }
  }
  // 3) 未认证/未就绪/失败：统一 503，绝不伪造
  return { code: 503, message: 'authentication required' };
}

/**
 * bindPhone（§8.5）：服务端绑定 openid↔phone；phone 脱敏返回；
 * openid 一律取 wrap 注入的上下文值，不采信客户端入参。
 * 成功写 phoneStore，失败降级 {bound:false,phoneMask:'',degraded:true}。
 */
async function bindPhone(params = {}) {
  const { openid, code } = params;
  if (!openid) return { bound: false, phoneMask: '', degraded: true };
  if (typeof code === 'string' && code.length > 0) {
    const res = await backendRequest('POST', `${backendBase('auth')}/api/phone/bind`, { openid, code });
    const data = unwrapBackendEnvelope(res);
    if (data) {
      const phone = data.phoneNumber || data.phone || data.purePhoneNumber;
      const phoneMask = data.phoneMask || maskPhone(phone);
      phoneStore.set(openid, { phoneMask, countryCode: String((data && data.countryCode) || '86'), ts: Date.now() });
      return { bound: true, phoneMask };
    }
  }
  // 后端未就绪：读取已有绑定（若此前已绑定过），否则降级
  const existing = phoneStore.get(openid);
  if (existing && existing.phoneMask) return { bound: true, phoneMask: existing.phoneMask, degraded: true };
  return { bound: false, phoneMask: '', degraded: true };
}

/**
 * getProfile（§8.5）：聚合只读 —— openid + phoneMask + channels + locationConsent。
 * 后端 /api/profile 可达时以其为真值；否则用本地 store 聚合，不伪造手机号/授权。
 */
async function getProfile(params = {}) {
  const { openid } = params;
  if (!openid) return { openid: '', channels: [], locationConsent: false, degraded: true };
  let channels = [];
  let phoneMask;
  let locationConsent = false;
  const res = await backendRequest('GET', `${backendBase('auth')}/api/profile?openid=${encodeURIComponent(openid)}`);
  const data = unwrapBackendEnvelope(res);
  if (data) {
    phoneMask = data.phoneMask;
    channels = Array.isArray(data.channels) ? data.channels : [];
    locationConsent = data.locationConsent === true;
  } else {
    // 本地 store 聚合：渠道真值来自 channelAuthStore，顺带同步一份进本地
    const CHANNEL_FALLBACK = ALL_CHANNELS.map((platform) => {
      const v = channelAuthStore.get(`${openid}|${platform}`);
      const state = (v && v.state) || 'unauthorized';
      return { platform, state, ...(v && v.authorizedAt ? { authorizedAt: v.authorizedAt } : {}) };
    });
    channels = CHANNEL_FALLBACK;
    const c = consentStore.get(openid);
    locationConsent = !!(c && c.locationConsent === true);
  }
  const bound = phoneStore.get(openid);
  if (!phoneMask && bound && bound.phoneMask) phoneMask = bound.phoneMask;
  const out = { openid, channels, locationConsent };
  if (phoneMask) out.phoneMask = phoneMask;
  if (!data) out.degraded = true;
  return out;
}

/**
 * channelAuthState（§8.5）：读后端授权真值。
 * 权威源 = consent-service（3205，node:sqlite 持久化，grant/deny 真值，§9）；
 * 兼容回退 price-service 内存态（老部署未启用 consent 时）；末级降级本地 channelAuthStore。
 * 后端标记 degraded 时如实透传（UI 显示降级，绝不冒充 real）；state ∈ §8.2，不伪造授权。
 */
async function channelAuthState(params = {}) {
  const { openid } = params;
  if (!openid) return { list: ALL_CHANNELS.map((platform) => ({ platform, state: 'unauthorized' })), degraded: true };

  // ① 权威真值：consent-service /api/state（SQLite 持久化，source:'real'/degraded 如实返回）
  const consent = unwrapBackendEnvelope(
    await backendRequest('GET', `${backendBase('consent')}/api/state?openid=${encodeURIComponent(openid)}`)
  );
  if (consent && Array.isArray(consent.list)) {
    return {
      list: consent.list,
      ...(consent.degraded === true ? { degraded: true } : {}),
    };
  }

  // ② 兼容回退：price-service 内存授权态（老部署）
  const price = unwrapBackendEnvelope(
    await backendRequest('GET', `${backendBase('price')}/api/channels/state?openid=${encodeURIComponent(openid)}`)
  );
  if (price && Array.isArray(price.list)) return { list: price.list };

  // ③ 末级降级：本地内存 channelAuthStore（状态已在 §8.2 枚举内，不伪造授权）
  const list = ALL_CHANNELS.map((platform) => {
    const v = channelAuthStore.get(`${openid}|${platform}`);
    const state = (v && v.state) || 'unauthorized';
    return { platform, state, ...(v && v.authorizedAt ? { authorizedAt: v.authorizedAt } : {}) };
  });
  return { list, degraded: true };
}

/**
 * startChannelAuth（§8.5）：发起授权引导，返回 {state:'authorizing',authUrl?,message?}；
 * 走 price-service /api/channels/authorize；未就绪时返回 authorizing + message（无 authUrl），绝不持有凭据。
 */
async function startChannelAuth(params = {}) {
  const { openid, platform } = params;
  if (!ALL_CHANNELS.includes(platform)) throw new BizError(400, 'unsupported platform');
  if (!openid) throw new BizError(401, 'openid required');
  const res = await backendRequest('POST', `${backendBase('price')}/api/channels/authorize`, { openid, platform });
  const data = unwrapBackendEnvelope(res);
  if (data && data.state === 'authorizing') {
    channelAuthStore.set(`${openid}|${platform}`, { state: 'authorizing', requestedAt: Date.now() });
    return { state: 'authorizing', ...(data.authUrl ? { authUrl: data.authUrl } : {}), ...(data.message ? { message: data.message } : {}) };
  }
  // 后端未就绪：授权引导降级，明确 message，不伪造 authUrl/凭据
  channelAuthStore.set(`${openid}|${platform}`, { state: 'authorizing', requestedAt: Date.now() });
  return { state: 'authorizing', message: '授权引导暂不可用，请稍后重试', degraded: true };
}

/**
 * reverseGeocode（§8.5）：自有后端 geo-service 代理；失败降级放行
 * {address:'定位解析暂不可用',degraded:true,source:'fixture'}，绝不拼第三方 key/伪造真实地址。
 */
async function reverseGeocode(params = {}) {
  const { latitude, longitude } = params;
  if (!isFiniteNumber(latitude) || !isFiniteNumber(longitude)) {
    return { address: '定位解析暂不可用', city: '', district: '', degraded: true, source: 'fixture' };
  }
  const url = `${backendBase('geo')}/api/reverse-geocode?lat=${encodeURIComponent(String(latitude))}&lng=${encodeURIComponent(String(longitude))}`;
  const res = await backendRequest('GET', url);
  const data = unwrapBackendEnvelope(res);
  if (data && typeof data.address === 'string') {
    return {
      address: data.address,
      city: String(data.city || ''),
      district: String(data.district || ''),
      ...(Array.isArray(data.nearbyMerchantIds) ? { nearbyMerchantIds: data.nearbyMerchantIds } : {}),
      source: data.source === 'real' ? 'real' : 'fixture',
      ...(data.degraded ? { degraded: true } : {}),
    };
  }
  return { address: '定位解析暂不可用', city: '', district: '', degraded: true, source: 'fixture' };
}

/**
 * merchantProxy（§8.5）：自有后端 merchant-service 代理，入参 {action,params}；
 * 返回 {source:'real'|'fixture',data}；后端不可达时降级 fixtures 并强制标 source:'fixture'。
 * 绝不返回伪造 source:'real'。
 */
async function merchantProxy(params = {}) {
  const { action } = params;
  const body = params.params && typeof params.params === 'object' ? params.params : {};
  let pathname = '';
  let query = '';
  switch (action) {
    case 'getMerchants':
    case 'listMerchants':
      pathname = '/api/merchants';
      query = ['scene', 'keyword', 'limit', 'offset'].filter((k) => body[k] !== undefined)
        .map((k) => `${k}=${encodeURIComponent(String(body[k]))}`).join('&');
      break;
    case 'getMerchant':
    case 'merchantDetail':
      if (body.merchantId || body.id) {
        pathname = `/api/merchants/${encodeURIComponent(String(body.merchantId || body.id))}`;
      }
      break;
    case 'merchantSources':
      if (body.merchantId || body.id) {
        pathname = `/api/merchants/${encodeURIComponent(String(body.merchantId || body.id))}/sources`;
      }
      break;
    case 'search':
      pathname = '/api/search';
      query = ['keyword', 'scene', 'limit', 'offset'].filter((k) => body[k] !== undefined)
        .map((k) => `${k}=${encodeURIComponent(String(body[k]))}`).join('&');
      break;
    default:
      break;
  }
  if (pathname) {
    const url = `${backendBase('merchant')}${pathname}${query ? `?${query}` : ''}`;
    const res = await backendRequest('GET', url);
    const data = unwrapBackendEnvelope(res);
    if (data) {
      return { source: data.source === 'real' ? 'real' : 'fixture', data };
    }
  }
  // 降级：只读 fixtures，强制 source:'fixture' + degraded
  let fixture = {};
  try {
    if (action === 'getMerchants' || action === 'listMerchants' || action === 'search') {
      const list = loadFixture('merchants.json').data.list || [];
      const limit = isFiniteNumber(body.limit) ? Math.min(Math.max(body.limit, 0), 20) : 12;
      fixture = { list: list.slice(0, limit), total: list.length, degraded: true };
    } else {
      fixture = { list: [], total: 0, degraded: true };
    }
  } catch (_e) {
    fixture = { list: [], total: 0, degraded: true };
  }
  return { source: 'fixture', data: fixture };
}

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------
module.exports = {
  // 包络与常量
  wrap, BizError, cloud, FIXTURES_DIR,
  CHANNEL_ORDER, CHANNEL_NAME, ALL_CHANNELS,
  AUTO_MERGE_THRESHOLD, MANUAL_REVIEW_THRESHOLD,
  // 工具/引擎（QA 可直接单测）
  loadFixture, isFiniteNumber, haversineMeters, parseBudget, digestEvidence,
  normalizeName, normalizeAddress, diceCoefficient, computeConfidence, dedupeSources, dedupeMerchants,
  isAllowedQuoteUrl, isAllowedPlatformUrl, sanitizeQuote, alignToFiveSlots, computePriceSummary,
  buildUserCoupon, invalidatePriceCacheLocal,
  // 持久化适配层（R3，QA 可直接断言 store 后端/开关）
  createStore, createMemoryStore, createCloudStore, analyticsStore, hydrateStores,
  CLOUD_DB_ENABLED, MSG_SEC_CHECK_ENABLED, ANALYTICS_EVENTS,
  // 21 个走共享运行时的 handler（原 15 + §7.2 新增 6）
  getMerchants, getWeather, recordHistory, getRecommend, toggleFavorite,
  comparePrices, claimCoupons, invalidatePriceCache, watchPrice,
  upsertMerchantProfile, claimMerchant, bindPlatformEntry,
  listMergeCandidates, resolveMerge, splitEntity,
  searchMerchants, getFavorites, trackEvent, checkContent, getPriceWatchList, getAnalytics,
  // v2.0 A 线新增 7 个（§8.5，签名冻结）
  getPhoneNumber, bindPhone, getProfile, channelAuthState,
  startChannelAuth, reverseGeocode, merchantProxy,
};
