// pages/merchant/sources/sources.js
// 商家来源聚合与去重展示页（v1.3：loading/empty/error 三态 + 重试 + nav 跳转）
// 唯一口径源：/Users/loganyang/project_idea/goeat/CONTRACT.md §2.1 / §2.2 / §2.3 / §3 / §4 / §6.3 / §6.4

// v1.4 统一服务：跳转（CONTRACT §6.3）/ 枚举与格式化唯一实现（CONTRACT §7.8）
var nav = require('../../../services/nav.js');
var util = require('../../../services/util.js');

// claimStateName 由 util 提供；util 暂缺时保留本地兜底，避免枚举口径分裂（CONTRACT §7.8）。
var claimStateName = util.claimStateName || function (s) {
  var m = { unclaimed: '未认领', claimed: '已认领', pending_review: '待审核', suspended: '已停用' };
  return m[s] || s || '—';
};
// trustLevel 统一 L{n}（CONTRACT §7.8）；util.trustLevelLabel 由 shared-utils 提供。
var trustLevelLabel = util.trustLevelLabel || function (n) {
  return (n === 1 || n === 2 || n === 3) ? ('L' + n) : n;
};

// 全局口径：场景与筛选来自 app.globalData（与转盘首页同源），无则回退默认值。
var app = getApp();
var DEFAULT_QUERY = { lat: 39.9, lng: 116.4, scene: '吃什么' };
function buildQuery() {
  var g = (app && app.globalData) || {};
  var q = {
    lat: DEFAULT_QUERY.lat,
    lng: DEFAULT_QUERY.lng,
    scene: g.scene || DEFAULT_QUERY.scene,
    includeSources: true,
    includeBindings: true,
    limit: 20
  };
  var f = g.filter || {};
  // 与转盘首页 buildQuery 同口径：半径 km → 米，评分/预算直接下发。
  if (f.radius) q.radius = f.radius * 1000;
  if (f.minRating) q.minRating = f.minRating;
  var budget = f.budgetToken || f.budget;
  if (budget && budget !== '不限') q.budget = budget;
  return q;
}

// 枚举翻译统一走 services/util.js（CONTRACT §7.8）：platformName/sourceName/bindStateName/claimStateName/trustLevelLabel。
// 页面内不再重复维护映射表，避免 rejected 译法、trustLevel L 前缀等口径分裂。

// services/cloud.js 由 shared-utils 实现，页面按冻结接口调用；不在页面内 import fixtures（CONTRACT §1.3）
function callFunction(name, data) {
  var cloud = null;
  try {
    cloud = require('../../../services/cloud.js');
  } catch (e) {
    cloud = null;
  }
  if (!cloud || typeof cloud.callFunction !== 'function') {
    return Promise.reject(new Error('云服务未就绪，请稍后重试'));
  }
  return cloud.callFunction(name, data);
}

function mapMerchant(m) {
  var sources = (m.sources || []).map(function (s) {
    return {
      platformLabel: util.platformName(s.platform) || '未知平台',
      sourceText: util.sourceName(s.source) || '未知来源',
      // trustLevel 统一 L{n}（CONTRACT §7.8）
      trustLevelText: trustLevelLabel(s.trustLevel),
      platformMerchantId: s.platformMerchantId || ''
    };
  });
  var bindings = (m.bindings || []).map(function (b) {
    return {
      platformLabel: util.platformName(b.platform) || '未知平台',
      // bindState 统一走 util（rejected → 已拒绝，CONTRACT §7.8）
      bindStateText: util.bindStateName(b.bindState) || '未知状态',
      url: b.url || ''
    };
  });
  var mergedFrom = m.mergedFrom || [];
  var confidence = m.confidence;
  return {
    id: m.id || '',
    name: m.name || '',
    category: m.category || '',
    sources: sources,
    bindings: bindings,
    sourceCount: sources.length,
    bindingCount: bindings.length,
    mergedCount: mergedFrom.length,
    mergedFrom: mergedFrom,
    expanded: false,
    confidence: confidence,
    confidenceText: typeof confidence === 'number' ? (confidence * 100).toFixed(1) + '%' : '—',
    verified: !!m.verified,
    verifiedText: m.verified ? '已认领' : '未认领',
    claimStateText: claimStateName(m.claimState) || '—'
  };
}

Page({
  data: {
    merchants: [],
    total: 0,
    // U4：从 detail 页「明细›」跳入时携带的商家 id；有值则只展示该商家来源
    merchantId: '',
    scopedToMerchant: false,
    // 三态（CONTRACT §6.3）：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'loading',
    errorMsg: '',
    // 待裁决候选数占位：调用成功才显示，失败隐藏
    showCandidateCount: false,
    pendingCandidateCount: 0
  },

  // U4：读取 options.id（商家 id）。有 id 时只展示该商家来源，修复与 detail 页的口径分裂。
  onLoad: function (options) {
    var id = '';
    try {
      var o = options || {};
      id = decodeURIComponent(o.id || '');
    } catch (_e) {
      id = (options && options.id) || '';
    }
    id = typeof id === 'string' ? id.trim() : '';
    this.setData({ merchantId: id, scopedToMerchant: !!id });
    this.loadMerchants();
    this.loadCandidates();
  },

  onPullDownRefresh: function () {
    var self = this;
    this.loadMerchants(function () {
      self.loadCandidates();
      wx.stopPullDownRefresh();
    });
  },

  // 错误态重试按钮（CONTRACT §6.3）
  onRetry: function () {
    this.loadMerchants();
    this.loadCandidates();
  },

  // 进入时拉取商家（含来源与绑定），展示由服务端返回的聚合结果，前端不自行合并（CONTRACT §1.2）
  // U4：有 merchantId 时按 id 过滤，只展示该商家来源；无 id 时保持原行为（按 scene 全量）。
  loadMerchants: function (done) {
    var self = this;
    var merchantId = this.data.merchantId || '';
    this.setData({ loadState: 'loading', errorMsg: '' });
    var p;
    try {
      // U4：带 id 时不带 scene/筛选条件（避免目标商家被场景过滤掉），只取聚合字段后按 id 客户端过滤；
      //     无 id 时保持原行为，按 scene + globalData 筛选拉全量。
      var query = merchantId
        ? { includeSources: true, includeBindings: true, limit: 20 }
        : buildQuery();
      p = callFunction('getMerchants', query);
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '加载失败', icon: 'none' });
      this.setData({ loadState: 'error', errorMsg: (err && err.message) || '加载失败，请重试' });
      if (done) done();
      return;
    }
    Promise.resolve(p).then(function (res) {
      var list = (res && res.list) || [];
      // U4：按 id 精确过滤，仅保留该商家的来源聚合结果。
      if (merchantId) {
        list = list.filter(function (m) { return m && m.id === merchantId; });
      }
      self.setData({
        merchants: list.map(mapMerchant),
        total: merchantId ? list.length : ((res && res.total) || list.length),
        loadState: list.length ? 'ready' : 'empty',
        errorMsg: ''
      });
    }).catch(function (err) {
      wx.showToast({ title: (err && err.message) || '加载来源失败', icon: 'none' });
      self.setData({ loadState: 'error', errorMsg: (err && err.message) || '加载来源失败，请重试' });
    }).then(function () {
      if (done) done();
    });
  },

  // 待裁决候选数占位：调用失败则隐藏（运营裁决不在小程序内，§3 listMergeCandidates 只读）
  loadCandidates: function () {
    var self = this;
    var p;
    try {
      p = callFunction('listMergeCandidates', { limit: 100 });
    } catch (err) {
      this.setData({ showCandidateCount: false });
      return;
    }
    Promise.resolve(p).then(function (res) {
      var list = (res && res.list) || [];
      var pending = list.filter(function (c) { return c && c.state === 'pending'; }).length;
      var count = list.length ? pending : ((res && res.total) || 0);
      self.setData({ showCandidateCount: true, pendingCandidateCount: count });
    }).catch(function () {
      self.setData({ showCandidateCount: false });
    });
  },

  // 合并审计展开：显示被合并的原始来源 ID
  toggleMerge: function (e) {
    var idx = Number(e.currentTarget.dataset.index);
    var item = this.data.merchants[idx];
    if (!item) return;
    this.setData({ ['merchants[' + idx + '].expanded']: !item.expanded });
  },

  // 空态引导：跳认领页（统一走 nav，CONTRACT §6.3）
  goClaim: function () {
    nav.toClaim();
  }
});
