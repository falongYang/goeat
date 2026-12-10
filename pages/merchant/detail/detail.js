/* pages/merchant/detail/detail.js —— 商家详情：来源/绑定/收藏/比价/导航 */
const app = getApp();
const ALLOWED = ['dianping.com', 'meituan.com', 'taobao.com', 'douyin.com', 'kuaishou.com'];

function call(name, data) {
  let cloud;
  try { cloud = require('../../../services/cloud.js'); } catch (e) {
    return Promise.reject(new Error('services/cloud.js 尚未就绪'));
  }
  return Promise.resolve(cloud.callFunction(name, data));
}
// v1.3 §6.1：身份统一走 services/auth.js；§6.3：跳转统一走 services/nav.js。
const auth = require('../../../services/auth.js');
const nav = require('../../../services/nav.js');
function util() {
  try { return require('../../../services/util.js') || {}; } catch (e) { return {}; }
}
function label(u, fn, fallback) {
  return typeof u[fn] === 'function' ? u[fn] : fallback;
}
function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

// 客户端二次白名单校验（服务端已校验，这里纵深防御，不复制服务端的写操作）。
// 注意：小程序 JS 上下文没有 URL 构造器/DOM，必须用正则解析（与 services/cloud.js 同口径）。
function isAllowedUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  const m = /^(https?):\/\/([^\/?#]+)([^\s]*)$/i.exec(url);
  if (!m) return false;
  let host = m[2].toLowerCase();
  const at = host.lastIndexOf('@');
  if (at !== -1) host = host.slice(at + 1);
  const colon = host.indexOf(':');
  if (colon !== -1) host = host.slice(0, colon);
  return ALLOWED.some(function (d) { return host === d || host.endsWith('.' + d); });
}

Page({
  data: {
    merchant: null,
    sources: [],
    bindings: [],
    favorited: false,
    loading: true,
    // v1.3 §6.3 三态：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'loading',
    priceSummary: null
  },

  onLoad: function (options) {
    this.merchantId = options && options.id;
    if (!this.merchantId) {
      // 缺 id 时不能停在 loading 骨架（compare.js:70-74 同口径），显式转为 error 并提供重试/返回入口。
      this.setData({ loading: false, loadState: 'error' });
      toast('缺少商家参数');
      return;
    }
    try {
      const set = wx.getStorageSync('goeat_favorites') || {};
      this.setData({ favorited: !!set[this.merchantId] });
    } catch (e) { /* 忽略本地存储异常 */ }
    this.load();
  },

  onShow: function () { if (this.data.merchant && !this.data.sources.length) this.load(); },

  load: function () {
    const self = this;
    this.setData({ loading: true, loadState: 'loading' });
    call('getMerchants', {
      limit: 100, offset: 0, includeSources: true, includeBindings: true
    }).then(function (res) {
      const list = (res && res.list) || [];
      const m = list.find(function (x) { return x.id === self.merchantId; });
      if (!m) {
        self.setData({ loading: false, loadState: 'empty' });
        toast('未找到该商家');
        return;
      }
      const u = util();
      const sources = (m.sources || []).map(function (s) {
        return Object.assign({}, s, {
          platformName: label(u, 'platformName', function (p) { return p; })(s.platform),
          sourceName: label(u, 'sourceName', function (s0) { return s0; })(s.source)
        });
      });
      const bindings = (m.bindings || []).map(function (b) {
        return Object.assign({}, b, {
          platformName: label(u, 'platformName', function (p) { return p; })(b.platform),
          bindStateName: label(u, 'bindStateName', function (s) { return s; })(b.bindState)
        });
      });
      self.setData({
        merchant: m,
        sources: sources,
        bindings: bindings,
        priceSummary: m.priceSummary || null,
        loading: false,
        loadState: 'ready'
      });
    }).catch(function (err) {
      self.setData({ loading: false, loadState: 'error' });
      toast((err && err.message) || '详情加载失败');
    });
  },

  onToggleFavorite: function () {
    const self = this;
    auth.getOpenid().then(function (openid) {
      return call('toggleFavorite', { openid: openid, merchantId: self.merchantId });
    }).then(function (res) {
      const fav = !!(res && res.favorited);
      self.setData({ favorited: fav });
      // 本地镜像收藏集合（仅供「我的」页计数展示，真值以服务端为准）。
      try {
        const key = 'goeat_favorites';
        const set = wx.getStorageSync(key) || {};
        if (fav) set[self.merchantId] = true; else delete set[self.merchantId];
        wx.setStorageSync(key, set);
      } catch (e) { /* 本地存储失败不影响主流程 */ }
      wx.showToast({ title: fav ? '已收藏' : '已取消收藏', icon: 'success' });
    }).catch(function (err) {
      toast((err && err.message) || '收藏失败');
    });
  },

  onCompare: function () {
    nav.toCompare(this.merchantId);
  },

  onReason: function () {
    nav.toReason(this.merchantId);
  },

  onNavigate: function () {
    const m = this.data.merchant;
    if (!m || m.lat == null || m.lng == null) { toast('暂无坐标信息'); return; }
    wx.openLocation({
      latitude: m.lat,
      longitude: m.lng,
      name: m.name,
      address: m.address || '',
      scale: 16
    });
  },

  onBindingTap: function (e) {
    const url = e.currentTarget.dataset.url;
    if (!url) { toast('该渠道暂无入口'); return; }
    // 不可信深链不作入口：白名单外的 URL 一律拒绝。
    if (!isAllowedUrl(url)) { toast('渠道链接未通过白名单校验'); return; }
    const self = this;
    wx.showModal({
      title: '打开平台入口',
      content: '即将复制合规链接：' + url,
      confirmText: '复制链接',
      success: function (res) {
        if (!res.confirm) return;
        wx.setClipboardData({
          data: url,
          success: function () { wx.showToast({ title: '链接已复制', icon: 'success' }); }
        });
      }
    });
  },

  onSourcesTap: function () {
    // 商家来源明细页由 merchant-ui 负责，此处仅做入口跳转（不写该目录）。
    nav.toSources(this.merchantId);
  },

  onBack: function () { nav.toMerchantList(); },

  onRetry: function () {
    // 缺 id 的错误态无法通过重试恢复，提供返回入口；有 id 时正常重试加载。
    if (!this.merchantId) { nav.back(1); return; }
    this.load();
  }
});
