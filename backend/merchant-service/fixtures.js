'use strict';

/**
 * 只读夹具加载与字段投影（CONTRACT.md §9.1 / §9.2）。
 * 只读 ../../data/fixtures/*.json，绝不写夹具或他人写域。
 * 字段集严格按 §2.1 Merchant / §2.2 MerchantSource，不注入多余字段。
 */

const fs = require('node:fs');
const path = require('node:path');

const FIXTURES_DIR = path.resolve(__dirname, '..', '..', 'data', 'fixtures');

// §2.1 Merchant 允许字段（含 v1.2 新增项）；transport 用的 source/degraded 不在此列。
const MERCHANT_KEYS = [
  'id', 'entityId', 'name', 'category', 'scene', 'distance', 'avgPrice', 'rating',
  'status', 'image', 'tags', 'openHours', 'address', 'lat', 'lng', 'reason',
  'priceSummary', 'sources', 'bindings', 'verified', 'claimState', 'mergedFrom',
  'confidence',
];

// §2.2 MerchantSource 允许字段。夹具中的 mergedInto 仅用于服务内部归属映射，不对外输出。
const SOURCE_KEYS = [
  'platform', 'platformMerchantId', 'source', 'name', 'address', 'lat', 'lng',
  'phone', 'licenseNo', 'capturedAt', 'trustLevel',
];

function readJson(file) {
  const full = path.join(FIXTURES_DIR, file);
  const raw = fs.readFileSync(full, 'utf8');
  const parsed = JSON.parse(raw);
  // 夹具统一为 {code:0,data:{...}} 包络（§1.1）。
  if (parsed && parsed.code === 0 && parsed.data && typeof parsed.data === 'object') return parsed.data;
  return parsed;
}

function project(obj, keys) {
  const out = {};
  if (!obj || typeof obj !== 'object') return out;
  for (const k of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
  }
  return out;
}

function projectMerchant(m) {
  return project(m, MERCHANT_KEYS);
}

function projectSource(s) {
  return project(s, SOURCE_KEYS);
}

/** 返回 { raw: MerchantSource[](含 mergedInto), clean: MerchantSource[](§2.2) }。 */
function loadSources() {
  const data = readJson('merchant-sources.json');
  const raw = Array.isArray(data.sources) ? data.sources : [];
  return {
    raw,
    clean: raw.map(projectSource),
  };
}

function loadMerchants() {
  const data = readJson('merchants.json');
  const list = Array.isArray(data.list) ? data.list : [];
  return list.map(projectMerchant);
}

function loadCandidates() {
  const data = readJson('merchant-sources.json');
  return Array.isArray(data.candidates) ? data.candidates : [];
}

module.exports = {
  FIXTURES_DIR,
  MERCHANT_KEYS,
  SOURCE_KEYS,
  readJson,
  project,
  projectMerchant,
  projectSource,
  loadMerchants,
  loadSources,
  loadCandidates,
};
