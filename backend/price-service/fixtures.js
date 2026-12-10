'use strict';

/**
 * 降级数据源：只读 data/fixtures/*.json（§9.2）。
 * 无凭据/未授权时从这里取报价与券/授权夹具，并强制标 source:'fixture'。
 * 本模块只读，不写任何夹具文件。
 *
 * 路径解析优先级：
 *   1) 服务自身目录 data/fixtures（随服务单独部署时）
 *   2) 项目根目录 data/fixtures（本地开发/直接运行时）
 */
const fs = require('node:fs');
const path = require('node:path');

const CANDIDATE_DIRS = [
  path.join(__dirname, 'data', 'fixtures'),
  path.join(__dirname, '..', '..', 'data', 'fixtures'),
];

function resolveFixturesDir() {
  for (const dir of CANDIDATE_DIRS) {
    try {
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch (_e) {
      // continue
    }
  }
  return null;
}

const FIXTURES_DIR = resolveFixturesDir();

function load(name) {
  if (!FIXTURES_DIR) return null;
  try {
    const text = fs.readFileSync(path.join(FIXTURES_DIR, `${name}.json`), 'utf8');
    const parsed = JSON.parse(text);
    return parsed && parsed.code === 0 && parsed.data ? parsed.data : parsed;
  } catch (_e) {
    return null;
  }
}

const quotes = load('quotes');
const coupons = load('coupons');
const merchants = load('merchants');

/** 指定商家的原始夹具报价数组；无则返回 null。 */
function quotesFor(merchantId) {
  if (!merchantId || !quotes) return null;
  const entry = quotes[merchantId];
  return entry && Array.isArray(entry.quotes) ? entry.quotes : null;
}

/** 关键词跨商家检索报价（merchantId 缺省时的兜底）。 */
function searchQuotes(keyword) {
  const kw = String(keyword || '').trim().toLowerCase();
  if (!kw || !quotes) return [];
  const out = [];
  const seen = new Set();
  for (const merchantId of Object.keys(quotes)) {
    const list = quotes[merchantId] && quotes[merchantId].quotes;
    if (!Array.isArray(list)) continue;
    for (const q of list) {
      if (!q || seen.has(q.id)) continue;
      const hay = `${q.productName || ''} ${q.channelName || ''} ${q.channel || ''}`.toLowerCase();
      if (hay.includes(kw)) {
        seen.add(q.id);
        out.push(q);
      }
    }
  }
  return out;
}

function merchantById(merchantId) {
  if (!merchantId || !merchants || !Array.isArray(merchants.list)) return null;
  return merchants.list.find((m) => m && m.id === merchantId) || null;
}

function couponData() {
  return coupons || {};
}

module.exports = {
  FIXTURES_DIR,
  quotes,
  coupons,
  merchants,
  quotesFor,
  searchQuotes,
  merchantById,
  couponData,
};
