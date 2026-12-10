'use strict';

/**
 * 商家实体解析 / 去重打分（CONTRACT.md §7.4，权威在服务端）。
 *
 * 本文件内联自 cloudfunctions/_shared/runtime.js 的 computeConfidence 系列纯函数，
 * 口径逐字段对齐 §7.4（替换 §4 弱标识口径）：
 *   - nameSim / addressSim 用字符二元组 Dice 系数；
 *   - 弱标识 = nameSim*0.45 + addressSim*0.25 + distanceScore*0.2 + (categoryMatch?0.1:0)；
 *   - distanceScore: ≤100m→1, ≤1000m→0.5, 否则 0；
 *   - 强标识一致→1.0，但坐标齐全且 >1000m 封顶 0.919；
 *   - 脱敏值（含 *）不作强标识；
 *   - ≥0.92 auto_merge / 0.70–0.92 manual_review / <0.70 keep_separate。
 * 零依赖，仅供本服务内部使用，不改任何他人写域。
 */

const AUTO_MERGE_THRESHOLD = 0.92;
const MANUAL_REVIEW_THRESHOLD = 0.70;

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

/** 名称归一化：去空白、去括号内容、去「店/分店/连锁店」后缀、去连接符。 */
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
 * 计算两条 MerchantSource/Merchant 的实体相似度（§7.4，权威重算）。
 * 返回 { confidence, decision, signals:{nameSim,addressSim,distanceM,categoryMatch,strongIdMatch} }。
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
  // 脱敏值（含 *）可能在不同商家间碰撞成同一占位串，不能作为强标识。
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
    // 强标识一致但坐标齐全且相距 >1km 时封顶 0.919，不自动合并。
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

module.exports = {
  AUTO_MERGE_THRESHOLD,
  MANUAL_REVIEW_THRESHOLD,
  isFiniteNumber,
  haversineMeters,
  normalizeName,
  normalizeAddress,
  diceCoefficient,
  computeConfidence,
};
