// pages/claim/claim.js
// 商家认领与平台入口绑定页（v1.3：统一 auth / nav / URL 白名单显式提示）
// 唯一口径源：/Users/loganyang/project_idea/goeat/CONTRACT.md §1.4 / §2.2 / §2.3 / §6.1 / §6.3 / §6.4

// v1.3 统一服务：身份与跳转只走 services/**，页面内不再实现 openid 降级（CONTRACT §6.1）
var auth = require('../../services/auth.js');
var nav = require('../../services/nav.js');
var cloud = require('../../services/cloud.js');

// 平台中文名映射（页面内常量，WXML 只展示中文名）
const PLATFORM_LABELS = {
  dianping: '大众点评',
  meituan: '美团',
  taobao: '淘宝',
  douyin: '抖音',
  kuaishou: '快手'
};
const PLATFORM_KEYS = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];
const PLATFORM_NAMES = PLATFORM_KEYS.map(function (k) { return PLATFORM_LABELS[k]; });

// CONTRACT §2.1 的分类枚举
const CATEGORIES = ['烧烤', '中餐', '快餐', '面', '小吃', '熟食', '咖啡', '茶饮', '乐园', '公园', '购物', '轰趴', '桌游'];

// CONTRACT §1.4 深链白名单（域名精确命中或为其子域）
const ALLOWED_DOMAINS = ['dianping.com', 'meituan.com', 'taobao.com', 'douyin.com', 'kuaishou.com'];
const ALLOWED_DOMAIN_TEXT = ALLOWED_DOMAINS.join(' / ');

const CLAIM_STATE_LABELS = {
  unclaimed: '未认领',
  claimed: '已认领',
  pending_review: '待审核',
  suspended: '已暂停'
};
const BIND_STATE_LABELS = {
  unbound: '未绑定',
  pending_verify: '待核验',
  verified: '已核验',
  rejected: '已驳回'
};

// services/cloud.js 由 shared-utils 实现，页面按冻结接口调用。
// 不在页面内 import fixtures、也不自行造数（CONTRACT §1.2 / §1.3）。
function callFunction(name, data) {
  if (!cloud || typeof cloud.callFunction !== 'function') {
    return Promise.reject(new Error('云服务未就绪，请稍后重试'));
  }
  return cloud.callFunction(name, data);
}

// 基础 URL 白名单预校验：必须 http(s) 协议，且 host 精确命中或为白名单域名的子域
function hostAllowed(host) {
  for (var i = 0; i < ALLOWED_DOMAINS.length; i++) {
    var d = ALLOWED_DOMAINS[i];
    if (host === d) return true;
    if (host.length > d.length && host.slice(-(d.length + 1)) === '.' + d) return true;
  }
  return false;
}

function isAllowedUrl(url) {
  if (!url || typeof url !== 'string') return false;
  var lower = url.trim().toLowerCase();
  if (!/^https?:\/\//.test(lower)) return false;
  var match = lower.match(/^https?:\/\/([^\/?#]+)/);
  if (!match) return false;
  var host = match[1].split(':')[0];
  return hostAllowed(host);
}

Page({
  data: {
    openid: '',
    categories: CATEGORIES,
    categoryIndex: 0,
    categoryText: CATEGORIES[0],
    platformNames: PLATFORM_NAMES,
    platformKeys: PLATFORM_KEYS,
    platformIndex: 0,
    platformText: PLATFORM_LABELS.dianping,
    // 认领表单
    name: '',
    address: '',
    entityId: '',
    evidence: '',
    // 绑定表单
    bindEntityId: '',
    bindUrl: '',
    bindEvidence: '',
    // 结果展示
    claimState: '',
    claimStateText: '',
    claimEntityId: '',
    bindState: '',
    bindStateText: '',
    bindUrlDisplay: '',
    // 白名单提示（CONTRACT §1.4 / §6.4）
    allowedDomainText: ALLOWED_DOMAIN_TEXT,
    submitting: false,
    binding: false
  },

  onLoad: function () {
    var self = this;
    auth.getOpenid().then(function (openid) {
      self.setData({ openid: openid || '' });
    }).catch(function () {
      // auth.js 声明永不 reject；此处仅兜底提示，绝不自行造 mock openid
      wx.showToast({ title: '身份获取失败，请重试', icon: 'none' });
    });
  },

  onInput: function (e) {
    var key = e.currentTarget.dataset.key;
    if (!key) return;
    var patch = {};
    patch[key] = e.detail.value;
    this.setData(patch);
  },

  onCategoryChange: function (e) {
    var idx = Number(e.detail.value) || 0;
    this.setData({ categoryIndex: idx, categoryText: CATEGORIES[idx] || CATEGORIES[0] });
  },

  onPlatformChange: function (e) {
    var idx = Number(e.detail.value) || 0;
    this.setData({ platformIndex: idx, platformText: PLATFORM_NAMES[idx] || PLATFORM_NAMES[0] });
  },

  // 认领商家：claimMerchant -> { entityId, claimState: 'pending_review' }
  onClaim: function () {
    var self = this;
    var d = this.data;
    if (d.submitting) return;
    var name = (d.name || '').trim();
    var address = (d.address || '').trim();
    var evidence = (d.evidence || '').trim();
    var entityId = (d.entityId || '').trim();
    if (!name) { wx.showToast({ title: '请填写商家名称', icon: 'none' }); return; }
    if (!address) { wx.showToast({ title: '请填写商家地址', icon: 'none' }); return; }
    if (!evidence) { wx.showToast({ title: '请填写认领凭证摘要', icon: 'none' }); return; }

    this.setData({ submitting: true });
    // 提交时统一取 auth 身份，避免依赖 onLoad 异步回填的 openid（CONTRACT §6.1）
    auth.getOpenid().then(function (openid) {
      var payload = {
        openid: openid,
        name: name,
        category: d.categoryText,
        address: address,
        evidence: evidence
      };
      if (entityId) payload.entityId = entityId; // 已有主体才传，可选
      return callFunction('claimMerchant', payload);
    }).then(function (res) {
      var state = res && res.claimState;
      var claimedEntityId = (res && res.entityId) || entityId || '';
      self.setData({
        claimState: state || '',
        claimStateText: CLAIM_STATE_LABELS[state] || state || '已提交',
        claimEntityId: claimedEntityId,
        // 认领成功后回填主体 ID，方便紧接着绑定平台入口
        bindEntityId: self.data.bindEntityId || claimedEntityId
      });
      wx.showToast({ title: '认领已提交，待审核', icon: 'success' });
    }).catch(function (err) {
      wx.showToast({ title: (err && err.message) || '认领失败，请重试', icon: 'none' });
    }).then(function () {
      self.setData({ submitting: false });
    });
  },

  // 平台入口绑定：bindPlatformEntry -> PlatformBinding
  onBind: function () {
    var self = this;
    var d = this.data;
    if (d.binding) return;
    var url = (d.bindUrl || '').trim();
    var evidence = (d.bindEvidence || '').trim();
    var entityId = ((d.bindEntityId || d.claimEntityId || d.entityId) || '').trim();

    // 前端基础 URL 白名单预校验：非法则显式提示，不提交（CONTRACT §1.4 / §6.4）
    if (!isAllowedUrl(url)) {
      wx.showModal({
        title: '链接不合规',
        content: '仅支持大众点评(dianping.com)、美团(meituan.com)、淘宝(taobao.com)、抖音(douyin.com)、快手(kuaishou.com)官方域名链接，请修正后重试。',
        showCancel: false,
        confirmText: '我知道了'
      });
      return;
    }
    if (!entityId) {
      wx.showToast({ title: '请先认领商家或填写主体 ID', icon: 'none' });
      return;
    }
    if (!evidence) { wx.showToast({ title: '请填写凭证摘要', icon: 'none' }); return; }

    this.setData({ binding: true });
    auth.getOpenid().then(function (openid) {
      return callFunction('bindPlatformEntry', {
        openid: openid,
        entityId: entityId,
        platform: d.platformKeys[d.platformIndex],
        url: url,
        evidence: evidence
      });
    }).then(function (binding) {
      var state = binding && binding.bindState;
      self.setData({
        bindState: state || '',
        bindStateText: BIND_STATE_LABELS[state] || state || '已提交',
        bindUrlDisplay: (binding && binding.url) || url
      });
      wx.showToast({ title: '绑定已提交，待核验', icon: 'success' });
    }).catch(function (err) {
      wx.showToast({ title: (err && err.message) || '绑定失败，请重试', icon: 'none' });
    }).then(function () {
      self.setData({ binding: false });
    });
  },

  // 深链不自动打开外部浏览器，只提供白名单提示 + 复制（CONTRACT §6.3）
  copyUrl: function (e) {
    var url = ((e.currentTarget.dataset.url || this.data.bindUrlDisplay) || '').trim();
    if (!url) { wx.showToast({ title: '暂无可复制的链接', icon: 'none' }); return; }
    wx.setClipboardData({
      data: url,
      success: function () { wx.showToast({ title: '链接已复制', icon: 'success' }); },
      fail: function () { wx.showToast({ title: '复制失败，请长按链接', icon: 'none' }); }
    });
  },

  // 跳转统一走 services/nav.js（CONTRACT §6.3）
  // 来源页按 scene 展示全量聚合结果，不带 id 参数（避免 toSources() 生成空 id 查询串）。
  goSources: function () {
    nav.navigate(nav.PAGES.sources);
  },

  goList: function () {
    nav.toMerchantList();
  }
});
