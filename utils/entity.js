'use strict';

/**
 * goeat 实体解析 / 去重打分（CONTRACT.md §7.4）。
 *
 * 本文件是 cloudfunctions/_shared/runtime.js:321-470（normalizeName / normalizeAddress /
 * diceCoefficient / computeConfidence / dedupeSources / dedupeMerchants）的**离线同款移植**，
 * 仅供小程序端离线展示使用；权威真值在服务端，二者返回值须逐字段一致（§7.4）。
 *
 * 决策 band（冻结枚举）：'auto_merge' | 'manual_review' | 'keep_separate'。
 * 门槛：≥0.92 自动合并；0.70–0.92 人工裁决冻结双方；<0.70 不合并。
 *
 * 纯函数、无 wx/Node 依赖，小程序端与 Node 测试均可引用。
 */

var AUTO_MERGE_THRESHOLD = 0.92;
var MANUAL_REVIEW_THRESHOLD = 0.70;

function isFiniteNumber(v) {
  return typeof v === 'number' && isFinite(v);
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

/** 名称归一化：去空格、去括号内容、去「店/分店/连锁店」后缀、去连接符（与 runtime.js:322 同款）。 */
function normalizeName(name) {
  var s = typeof name === 'string' ? name : '';
  s = s.replace(/[\s\u3000]/g, '');
  s = s.replace(/[（(][^）)]*[）)]/g, '');
  s = s.replace(/(分店|连锁店|店)$/, '');
  s = s.replace(/[·•\-—_]/g, '');
  return s.toLowerCase();
}

/** 地址归一化：去空格与常见行政前缀，保留门牌信息（与 runtime.js:332 同款）。 */
function normalizeAddress(addr) {
  var s = typeof addr === 'string' ? addr : '';
  s = s.replace(/[\s\u3000]/g, '');
  s = s.replace(/中华人民共和国|北京市|市/g, '');
  s = s.replace(/[（(][^）)]*[）)]/g, '');
  s = s.replace(/[·•\-—_号]/g, '');
  return s.toLowerCase();
}

/** 字符二元组 Dice 相似度（与 runtime.js:diceCoefficient 同款，适合中文短名称/地址）。 */
function diceCoefficient(a, b) {
  var x = typeof a === 'string' ? a : '';
  var y = typeof b === 'string' ? b : '';
  if (x === y) return 1;
  if (!x || !y) return 0;
  function bigrams(s) {
    var out = [];
    for (var i = 0; i < s.length - 1; i += 1) out.push(s.slice(i, i + 2));
    return out;
  }
  var A = bigrams(x);
  var B = bigrams(y);
  if (A.length === 0 || B.length === 0) return 0;
  var counts = Object.create(null);
  A.forEach(function (g) { counts[g] = (counts[g] || 0) + 1; });
  var overlap = 0;
  B.forEach(function (g) {
    var c = counts[g] || 0;
    if (c > 0) { overlap += 1; counts[g] = c - 1; }
  });
  return (2 * overlap) / (A.length + B.length);
}

/** 球面距离（米），与 runtime.js:haversineMeters 同款。 */
function haversineMeters(lat1, lng1, lat2, lng2) {
  var R = 6371000;
  function toRad(d) { return (d * Math.PI) / 180; }
  var dLat = toRad(lat2 - lat1);
  var dLng = toRad(lng2 - lng1);
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * 计算两条 MerchantSource/Merchant 的实体相似度。
 * 强标识：licenseNo 完整一致 / (phone 完整一致且 nameSim≥0.9) / platformMerchantId 一致 → 基础 1.0；
 *   坐标齐全且距离 >1000m 时封顶 0.919（不自动合并）。
 * 弱标识：0.45*nameSim + 0.25*addressSim + 0.2*distanceScore + (categoryMatch?0.1:0)；
 *   distanceScore 阶梯：≤100m→1，≤1000m→0.5，否则 0（不是线性）；结果四舍五入 3 位。
 * 逐字段对齐 runtime.js:374-426（CONTRACT §7.4）。
 */
function computeConfidence(a, b) {
  var sa = a && typeof a === 'object' ? a : {};
  var sb = b && typeof b === 'object' ? b : {};
  var nameSim = diceCoefficient(normalizeName(sa.name), normalizeName(sb.name));
  var addressSim = diceCoefficient(normalizeAddress(sa.address), normalizeAddress(sb.address));

  var coords = [sa.lat, sa.lng, sb.lat, sb.lng].map(Number);
  var coordsOk = coords.every(isFiniteNumber);
  var distanceM = coordsOk ? haversineMeters(coords[0], coords[1], coords[2], coords[3]) : Infinity;

  var norm = function (v) { return typeof v === 'string' ? v.replace(/\s/g, '') : ''; };
  // 脱敏值（含 *）可能在不同商家间碰撞成同一占位串，不能作为强标识（与 runtime.js 同口径）。
  var usable = function (v) { return !!v && v.indexOf('*') === -1; };
  var licenseA = norm(sa.licenseNo);
  var licenseB = norm(sb.licenseNo);
  var phoneA = norm(sa.phone);
  var phoneB = norm(sb.phone);
  var licenseMatch = !!(usable(licenseA) && usable(licenseB) && licenseA === licenseB);
  var phoneMatch = !!(usable(phoneA) && usable(phoneB) && phoneA === phoneB);
  var platformIdMatch = !!(sa.platformMerchantId && sa.platformMerchantId === sb.platformMerchantId);
  var strongIdMatch = licenseMatch || (phoneMatch && nameSim >= 0.9) || platformIdMatch;

  var categoryMatch = (!sa.category || !sb.category || sa.category === sb.category);

  var confidence;
  if (strongIdMatch) {
    // 强标识一致但坐标齐全且相距 >1km：封顶 0.919 进人工裁决，不自动合并。
    confidence = (coordsOk && distanceM > 1000) ? 0.919 : 1.0;
  } else {
    var distanceScore = distanceM <= 100 ? 1 : (distanceM <= 1000 ? 0.5 : 0);
    confidence = nameSim * 0.45 + addressSim * 0.25 + distanceScore * 0.2 + (categoryMatch ? 0.1 : 0);
    if (nameSim >= 0.9 && distanceM > 1000) confidence = Math.min(confidence, 0.919);
    confidence = round3(confidence);
  }

  var decision = confidence >= AUTO_MERGE_THRESHOLD
    ? 'auto_merge'
    : (confidence >= MANUAL_REVIEW_THRESHOLD ? 'manual_review' : 'keep_separate');

  return {
    confidence: confidence,
    decision: decision,
    signals: {
      nameSim: round3(nameSim),
      addressSim: round3(addressSim),
      distanceM: isFiniteNumber(distanceM) ? Math.round(distanceM) : null,
      categoryMatch: categoryMatch,
      strongIdMatch: strongIdMatch
    }
  };
}

/**
 * 兼容旧调用形态的便捷函数：给定已算好的 signals 返回弱标识置信度（数字）。
 * 算法与 computeConfidence 的打分段同口径（阶梯 distanceScore + 0.919 封顶），供离线展示。
 * 权威逐字段结果请直接用 computeConfidence(a,b)。
 */
function weightedConfidence(signals) {
  var s = signals || {};
  var strong = !!s.strongIdMatch;
  var name = isFiniteNumber(s.nameSim) ? Math.max(0, Math.min(1, s.nameSim)) : 0;
  var address = isFiniteNumber(s.addressSim) ? Math.max(0, Math.min(1, s.addressSim)) : 0;
  var distanceM = s.distanceM;
  var hasDistance = isFiniteNumber(distanceM);
  var category = !!s.categoryMatch;

  if (strong) return (hasDistance && distanceM > 1000) ? 0.919 : 1.0;

  var distanceScore = !hasDistance ? 0 : (distanceM <= 100 ? 1 : (distanceM <= 1000 ? 0.5 : 0));
  var score = name * 0.45 + address * 0.25 + distanceScore * 0.2 + (category ? 0.1 : 0);
  if (name >= 0.9 && hasDistance && distanceM > 1000) score = Math.min(score, 0.919);
  return Math.max(0, Math.min(1, round3(score)));
}

/** 决策 band（冻结枚举 'auto_merge'|'manual_review'|'keep_separate'）。 */
function decision(confidence) {
  var c = Number(confidence);
  if (!isFinite(c)) return 'keep_separate';
  if (c >= AUTO_MERGE_THRESHOLD) return 'auto_merge';
  if (c >= MANUAL_REVIEW_THRESHOLD) return 'manual_review';
  return 'keep_separate';
}

/** 来源并集去重：同平台+平台ID 视为同一条，高 trustLevel（数字小）优先（runtime.js:429）。 */
function dedupeSources(sources) {
  var byKey = Object.create(null);
  (Array.isArray(sources) ? sources : []).forEach(function (s) {
    if (!s || typeof s !== 'object') return;
    var key = s.platformMerchantId
      ? s.platform + '|' + s.platformMerchantId
      : s.platform + '|' + s.name + '|' + s.address;
    var prev = byKey[key];
    if (!prev) {
      byKey[key] = Object.assign({}, s);
    } else if ((s.trustLevel || 9) < (prev.trustLevel || 9)) {
      byKey[key] = Object.assign({}, s, {
        mergedFrom: (s.mergedFrom || []).concat(prev.platformMerchantId ? [prev.platformMerchantId] : [])
      });
    }
  });
  return Object.keys(byKey).map(function (k) { return byKey[k]; });
}

/** 对商家列表做默认 auto 去重；≥0.92 才合并，写 mergedFrom 可回滚（runtime.js:447）。 */
function dedupeMerchants(list) {
  var out = [];
  (Array.isArray(list) ? list : []).forEach(function (raw) {
    var m = Object.assign({}, raw);
    var merged = false;
    for (var i = 0; i < out.length; i += 1) {
      var r = computeConfidence(out[i], m);
      if (r.decision === 'auto_merge') {
        var keep = out[i];
        out[i] = Object.assign({}, keep, m, {
          mergedFrom: (keep.mergedFrom || []).concat(m.mergedFrom || [], m.id || m.entityId ? [m.id || m.entityId] : []),
          sources: dedupeSources((keep.sources || []).concat(m.sources || [])),
          confidence: Math.max(isFiniteNumber(keep.confidence) ? keep.confidence : 0, r.confidence)
        });
        merged = true;
        break;
      }
    }
    if (!merged) out.push(m);
  });
  return out;
}

module.exports = {
  AUTO_MERGE_THRESHOLD: AUTO_MERGE_THRESHOLD,
  MANUAL_REVIEW_THRESHOLD: MANUAL_REVIEW_THRESHOLD,
  isFiniteNumber: isFiniteNumber,
  normalizeName: normalizeName,
  normalizeAddress: normalizeAddress,
  diceCoefficient: diceCoefficient,
  haversineMeters: haversineMeters,
  computeConfidence: computeConfidence,
  weightedConfidence: weightedConfidence,
  decision: decision,
  dedupeSources: dedupeSources,
  dedupeMerchants: dedupeMerchants
};
