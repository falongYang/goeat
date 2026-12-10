// pages/claim/claim.js
// 商家认领与平台入口绑定页（v1.3：统一 auth / nav / URL 白名单显式提示）
// 唯一口径源：/Users/loganyang/project_idea/goeat/CONTRACT.md §1.4 / §2.2 / §2.3 / §6.1 / §6.3 / §6.4

// v1.4 统一服务：身份/跳转/枚举/白名单/埋点只走 services/**（CONTRACT §6.1 / §7.7 / §7.8）
var auth = require('../../services/auth.js');
var nav = require('../../services/nav.js');
var cloud = require('../../services/cloud.js');
var util = require('../../services/util.js');

// platformName 唯一实现在 util（CONTRACT §7.8）；这里只保留稳定枚举顺序与中文名（picker 展示用）。
var PLATFORM_KEYS = ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou'];
var PLATFORM_NAMES = PLATFORM_KEYS.map(function (k) { return util.platformName(k); });
// 可选：白名单域名展示串，从 util 的唯一白名单推导，避免两处硬编码口径分裂。
var ALLOWED_DOMAIN_TEXT = (util.ALLOWED_HOSTS || []).filter(function (h) { return h !== 'example.com'; }).join('/');

// CONTRACT §2.1 的分类枚举
const CATEGORIES = ['烧烤', '中餐', '快餐', '面', '小吃', '熟食', '咖啡', '茶饮', '乐园', '公园', '购物', '轰趴', '桌游'];

// 枚举翻译统一走 util（CONTRACT §7.8）：claimStateName / bindStateName；云端白名单为准，前端仅预校验。
var claimStateName = util.claimStateName;
var bindStateName = util.bindStateName;
// isAllowedUrl 唯一实现在 util（含 example.com 夹具占位，CONTRACT §7.8）。
var isAllowedUrl = util.isAllowedUrl;

// services/cloud.js 由 shared-utils 实现，页面按冻结接口调用。
// 不在页面内 import fixtures、也不自行造数（CONTRACT §1.2 / §1.3）。
function callFunction(name, data) {
  if (!cloud || typeof cloud.callFunction !== 'function') {
    return Promise.reject(new Error('云服务未就绪，请稍后重试'));
  }
  return cloud.callFunction(name, data);
}

// 埋点走 services/track.js（CONTRACT §7.7）：try/catch 包裹，失败静默、绝不阻断认领主流程。
function track(event, params) {
  try {
    var svc = require('../../services/track.js');
    if (svc && typeof svc.track === 'function') svc.track(event, params);
  } catch (_e) { /* 静默：埋点失败不影响业务 */ }
}

// URL 前端预校验提示文案（CONTRACT §6.4 / §7.8）；云端白名单仍为最终准绳。
var URL_HINT = '请输入大众点评/美团/淘宝/抖音/快手域名的链接';

Page({
  data: {
    openid: '',
    categories: CATEGORIES,
    categoryIndex: 0,
    categoryText: CATEGORIES[0],
    platformNames: PLATFORM_NAMES,
    platformKeys: PLATFORM_KEYS,
    platformIndex: 0,
    platformText: PLATFORM_NAMES[0],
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
    // 身份获取三态（CONTRACT §6.3）：'loading' | 'ready' | 'error'；非阻塞横幅，不遮挡表单。
    authState: 'loading',
    submitting: false,
    binding: false
  },

  onLoad: function () {
    this.loadIdentity();
  },

  // 身份加载三态：loading 显示提示，ready 静默，error 显示重试（CONTRACT §6.3）
  loadIdentity: function () {
    var self = this;
    this.setData({ authState: 'loading' });
    auth.getOpenid().then(function (openid) {
      self.setData({ openid: openid || '', authState: 'ready' });
    }).catch(function () {
      // auth.js 声明永不 reject；此处仅兜底，绝不自行造 mock openid
      self.setData({ authState: 'error' });
    });
  },

  onRetryIdentity: function () {
    this.loadIdentity();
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
        claimStateText: claimStateName(state) || '已提交',
        claimEntityId: claimedEntityId,
        // 认领成功后回填主体 ID，方便紧接着绑定平台入口
        bindEntityId: self.data.bindEntityId || claimedEntityId
      });
      wx.showToast({ title: '认领已提交，待审核', icon: 'success' });
      // R4 埋点：认领提交成功（merchant_view 为 §7.7 白名单事件；params 不含敏感字段）。
      // track 内部 try/catch，失败静默、不阻断认领主流程。
      track('merchant_view', { action: 'claim_submit', entityId: claimedEntityId });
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

    // 前端 URL 白名单预校验（util 唯一实现，云端白名单为准）：非法则 toast 提示，不提交（CONTRACT §1.4 / §6.4 / §7.8）。
    if (!isAllowedUrl(url)) {
      wx.showToast({ title: URL_HINT, icon: 'none' });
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
        bindStateText: bindStateName(state) || '已提交',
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
