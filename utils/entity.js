'use strict';

/**
 * goeat 实体解析 / 去重打分（CONTRACT.md §4 聚合去重口径）。
 * 纯函数，小程序端本地演示与 Node 测试均可引用。
 * 决策 band：≥0.92 自动合并；0.70–0.92 人工裁决（冻结双方）；<0.70 不合并。
 */

var AUTO_MERGE_THRESHOLD = 0.92;
var PENDING_THRESHOLD = 0.70;

/** 名称归一化：与 services/util.js normalizeName 同口径。 */
function normalizeName(s) {
  if (typeof s !== 'string') return '';
  return s
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/(?:分)?店$/, '')
    .toLowerCase();
}

/** 编辑距离（Levenshtein），逐字符。 */
function editDistance(a, b) {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  var prev = new Array(b.length + 1);
  var cur = new Array(b.length + 1);
  for (var j = 0; j <= b.length; j++) prev[j] = j;
  for (var i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (var k = 1; k <= b.length; k++) {
      var cost = a.charAt(i - 1) === b.charAt(k - 1) ? 0 : 1;
      cur[k] = Math.min(cur[k - 1] + 1, prev[k] + 1, prev[k - 1] + cost);
    }
    var t = prev; prev = cur; cur = t;
  }
  return prev[b.length];
}

/** 名称相似度 0–1：1 - 归一化编辑距离 / 较长串长度。 */
function nameSim(a, b) {
  var na = normalizeName(a);
  var nb = normalizeName(b);
  if (na.length === 0 && nb.length === 0) return 1;
  if (na.length === 0 || nb.length === 0) return 0;
  var max = Math.max(na.length, nb.length);
  var d = editDistance(na, nb);
  return Math.max(0, Math.min(1, 1 - d / max));
}

/** 地址相似度 0–1：归一化后编辑距离比值。 */
function addressSim(a, b) {
  function norm(s) {
    if (typeof s !== 'string') return '';
    return s.replace(/[\s\u3000]+/g, '').replace(/北京市|市/g, '').toLowerCase();
  }
  var na = norm(a);
  var nb = norm(b);
  if (na.length === 0 && nb.length === 0) return 1;
  if (na.length === 0 || nb.length === 0) return 0;
  var max = Math.max(na.length, nb.length);
  return Math.max(0, Math.min(1, 1 - editDistance(na, nb) / max));
}

/**
 * 加权置信度 0–1（CONTRACT.md §4.2）。
 * strongIdMatch → 1.0；
 * 否则 0.35*nameSim + 0.25*addressSim + 0.2*distanceFactor(≤100m=1,≥1000m=0)
 *      + 0.1*categoryMatch + 0.1*strongIdFlag。
 */
function weightedConfidence(signals) {
  var s = signals || {};
  var strong = !!s.strongIdMatch;
  if (strong) return 1.0;
  var name = s.nameSim;
  var address = s.addressSim;
  var distanceM = s.distanceM;
  var category = !!s.categoryMatch;
  var n = typeof name === 'number' && isFinite(name) ? Math.max(0, Math.min(1, name)) : 0;
  var a = typeof address === 'number' && isFinite(address) ? Math.max(0, Math.min(1, address)) : 0;
  var distFactor = 0;
  if (typeof distanceM === 'number' && isFinite(distanceM)) {
    if (distanceM <= 100) distFactor = 1;
    else if (distanceM >= 1000) distFactor = 0;
    else distFactor = (1000 - distanceM) / 900; // 100→1, 1000→0 线性
  }
  var score = 0.35 * n + 0.25 * a + 0.2 * distFactor + 0.1 * (category ? 1 : 0) + 0.1 * 0;
  return Math.max(0, Math.min(1, Math.round(score * 1000) / 1000));
}

/** 决策 band：'auto-merge' | 'pending' | 'no-merge'。 */
function decision(confidence) {
  var c = Number(confidence);
  if (!isFinite(c)) return 'no-merge';
  if (c >= AUTO_MERGE_THRESHOLD) return 'auto-merge';
  if (c >= PENDING_THRESHOLD) return 'pending';
  return 'no-merge';
}

module.exports = {
  AUTO_MERGE_THRESHOLD: AUTO_MERGE_THRESHOLD,
  PENDING_THRESHOLD: PENDING_THRESHOLD,
  normalizeName: normalizeName,
  nameSim: nameSim,
  addressSim: addressSim,
  weightedConfidence: weightedConfidence,
  decision: decision
};
