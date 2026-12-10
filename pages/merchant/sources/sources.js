// pages/merchant/sources/sources.js
// 商家来源聚合与去重展示页（v1.3：loading/empty/error 三态 + 重试 + nav 跳转）
// 唯一口径源：/Users/loganyang/project_idea/goeat/CONTRACT.md §2.1 / §2.2 / §2.3 / §3 / §4 / §6.3 / §6.4

// v1.3 统一跳转服务（CONTRACT §6.3）
var nav = require('../../../services/nav.js');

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

// 平台中文名映射（页面内常量）
const PLATFORM_LABELS = {
  dianping: '大众点评',
  meituan: '美团',
  taobao: '淘宝',
  douyin: '抖音',
  kuaishou: '快手',
  self_reported: '商家自报'
};

// source 口径文案（CONTRACT §1.6）：openapi / merchant_report / public_page
const SOURCE_LABELS = {
  openapi: '官方开放平台',
  merchant_report: '商家提供',
  public_page: '公开信息'
};

// bindState 文案（CONTRACT §2.3）
const BIND_STATE_LABELS = {
  unbound: '未绑定',
  pending_verify: '待核验',
  verified: '已核验',
  rejected: '已驳回'
};

const CLAIM_STATE_LABELS = {
  unclaimed: '未认领',
  claimed: '已认领',
  pending_review: '待审核',
  suspended: '已暂停'
};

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
      platformLabel: PLATFORM_LABELS[s.platform] || s.platform || '未知平台',
      sourceText: SOURCE_LABELS[s.source] || s.source || '未知来源',
      trustLevel: s.trustLevel,
      platformMerchantId: s.platformMerchantId || ''
    };
  });
  var bindings = (m.bindings || []).map(function (b) {
    return {
      platformLabel: PLATFORM_LABELS[b.platform] || b.platform || '未知平台',
      bindStateText: BIND_STATE_LABELS[b.bindState] || b.bindState || '未知状态',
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
    claimStateText: CLAIM_STATE_LABELS[m.claimState] || m.claimState || '—'
  };
}

Page({
  data: {
    merchants: [],
    total: 0,
    // 三态（CONTRACT §6.3）：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'loading',
    errorMsg: '',
    // 待裁决候选数占位：调用成功才显示，失败隐藏
    showCandidateCount: false,
    pendingCandidateCount: 0
  },

  onLoad: function () {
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
  loadMerchants: function (done) {
    var self = this;
    this.setData({ loadState: 'loading', errorMsg: '' });
    var p;
    try {
      p = callFunction('getMerchants', buildQuery());
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '加载失败', icon: 'none' });
      this.setData({ loadState: 'error', errorMsg: (err && err.message) || '加载失败，请重试' });
      if (done) done();
      return;
    }
    Promise.resolve(p).then(function (res) {
      var list = (res && res.list) || [];
      self.setData({
        merchants: list.map(mapMerchant),
        total: (res && res.total) || list.length,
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
