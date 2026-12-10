/* pages/mine/mine.js —— 我的：登录/openid、自动领券开关、收藏、卡包、认领 */
const app = getApp();

// v1.3 §6.1：身份统一走 services/auth.js（内含 globalData→云函数→稳定 mock 与 TTL/并发合并）。
const auth = require('../../services/auth.js');
// v1.3 §6.3：跳转统一走 services/nav.js（tabBar 页自动 switchTab）。
const nav = require('../../services/nav.js');

// R4：埋点服务由 shared-utils agent 新增（services/track.js），此处 try/catch 兼容未就绪场景。
function track(event, params) {
  try {
    const t = require('../../services/track.js');
    const fn = (t && (t.track || t.trackEvent)) || (typeof t === 'function' ? t : null);
    if (typeof fn === 'function') fn(event, params || {});
  } catch (e) { /* 埋点失败静默，不阻断主流程（§7.7） */ }
}

function toast(t) { wx.showToast({ title: String(t || '操作失败').slice(0, 20), icon: 'none' }); }

/* ---------- A线 §8.1-§8.3 服务守卫：未落地一律降级，不伪造数据 ---------- */
// auth.getPhone(code)、providers 渠道状态机、location 定位均由 shared-utils agent 建设；
// 未就绪时页面显示明确的降级态（auth_required / 暂无数据待授权 / 定位暂不可用）。
function authSvc() {
  try {
    var a = require('../../services/auth.js');
    return a && typeof a.getPhone === 'function' ? a : null;
  } catch (e) { return null; }
}
function providersSvc() {
  try {
    var p = require('../../services/providers.js');
    return p && typeof p.getChannelAuthState === 'function' ? p : null;
  } catch (e) { return null; }
}
function locationSvc() {
  try {
    var l = require('../../services/location.js');
    return l && typeof l.getPosition === 'function' ? l : null;
  } catch (e) { return null; }
}
var PLATFORM_LABELS = {
  dianping: '大众点评', meituan: '美团', taobao: '淘宝',
  douyin: '抖音', kuaishou: '快手'
};
// 渠道状态 → 展示文案：只展示服务端返回状态，未授权/后端未就绪显示降级。
var CHANNEL_STATE_TEXT = {
  unauthorized: '待授权', authorizing: '授权中', authorized: '已授权',
  denied: '已拒绝', expired: '已过期'
};

/** 判断是否为体验模式 mock openid（§7.6.1，前缀 mock-openid-）。 */
function isMockOpenid(id) { return typeof id === 'string' && id.indexOf('mock-openid-') === 0; }

/** openid 脱敏：保留前 6 后 4，中间 ****（如 oabcde****wxyz）。 */
function maskOpenid(id) {
  const s = typeof id === 'string' ? id : '';
  if (s.length <= 10) return s;
  return s.slice(0, 6) + '****' + s.slice(-4);
}

/** 诊断摘要：只保留字段结构与 errMsg、code 长度，绝不回显凭证 value（code/encryptedData/iv）。仅进 console。 */
function diagDetail(detail) {
  if (!detail) return 'detail=undefined';
  var keys = Object.keys(detail);
  var parts = [];
  if (detail.errMsg) parts.push('errMsg=' + String(detail.errMsg));
  parts.push('keys=[' + keys.join(',') + ']');
  if (typeof detail.code === 'string') parts.push('code.len=' + detail.code.length);
  else parts.push('code=' + (detail.code == null ? 'null' : typeof detail.code));
  return parts.join(' | ');
}

/**
 * 把 getPhoneNumber 回调归类成用户可读的降级提示；绝不暴露技术细节或伪造成功态。
 * no permission = 平台/账号层拒绝（模拟器能力限制、主体不符或未开通「获取手机号」），
 * 不是用户取消，也不是代码 bug。返回 { hint, steps }；返回 null 表示无需提示（用户取消/调用成功）。
 * steps 是用户可在界面上照做的自助引导（真机预览路径），不是技术细节。
 */
function phoneHintFromDetail(detail) {
  if (!detail) return { hint: '未获取到授权结果，请重试', steps: [] };
  var err = typeof detail.errMsg === 'string' ? detail.errMsg : '';
  if (err.indexOf('deny') >= 0) return null; // 用户主动取消，由 toast 统一提示
  if (err.indexOf('no permission') >= 0 || err.indexOf('has no permission') >= 0) {
    return {
      hint: '手机号授权需在微信真机 + 已认证账号下使用（开发者工具模拟器不支持）',
      steps: [
        '① 点右上角「···」→「预览」',
        '② 用手机微信扫码打开小程序',
        '③ 在手机上点击授权；若仍失败请联系管理员开通「获取手机号」能力'
      ]
    };
  }
  if (err) return { hint: '手机号授权暂不可用，请稍后重试', steps: [] };
  if (!detail.code && !detail.encryptedData) return { hint: '未获取到手机号凭证，请重试', steps: [] };
  return null;
}

/** 同步自动领券开关到 globalData 与本地存储（键 goeat_auto_claim）。 */
function persistAutoClaim(val) {
  if (app && app.globalData) app.globalData.autoClaim = !!val;
  try { wx.setStorageSync('goeat_auto_claim', !!val); } catch (err) { /* 忽略 */ }
}

Page({
  data: {
    openid: '',
    openidMask: '',
    isMock: false,
    loggedIn: false,
    autoCoupon: false,
    favoriteCount: 0,
    couponCount: 0,
    // v1.3 §6.3 三态：'loading' | 'empty' | 'error' | 'ready'
    loadState: 'ready',
    // A线 §8.1 手机号绑定：'none'(可点击授权) | 'bound' | 'auth_required'(上次授权未完成，可重试) | 'failed'
    // 认证完成后初始必须为 'none'：若初始为 auth_required，按钮 disabled 会造成永远无法授权的死锁。
    phoneState: 'none',
    phoneMask: '',
    phoneHint: '',
    phoneHintSteps: [],
    // A线 §8.2 渠道授权状态（服务端驱动，默认降级）
    channels: [],
    channelsState: 'loading', // loading | ready | degraded
    // A线 §8.3 定位授权引导
    locationConsent: false,
    locationText: '定位暂不可用'
  },

  onLoad: function () {
    // R4：恢复自动领券开关（新键优先，兼容旧键 goeat_auto_coupon）。
    let auto = false;
    try {
      const v = wx.getStorageSync('goeat_auto_claim');
      auto = (typeof v === 'boolean') ? v : !!wx.getStorageSync('goeat_auto_coupon');
    } catch (e) { auto = false; }
    this.setData({ autoCoupon: auto });
    persistAutoClaim(auto);
  },

  onShow: function () {
    this.refreshCounts();
    if (app && app.globalData && app.globalData.openid) {
      const id = app.globalData.openid;
      this.setData({ openid: id, openidMask: maskOpenid(id), isMock: isMockOpenid(id), loggedIn: true });
      this.loadProfile(id);
    } else {
      // 未登录：无 openid 可查渠道，降级为五平台「待授权」，避免 channelsState 永久停在 loading。
      this._degradeChannels();
    }
  },

  // §8.1 用户资料聚合 + §8.2 渠道状态：统一走服务端，失败降级，绝不伪造。
  loadProfile: function (openid) {
    const self = this;
    const svc = providersSvc();
    if (!svc) {
      // 后端未就绪：渠道一律「暂无数据/待授权」降级，不伪造授权状态。
      self._degradeChannels();
      return;
    }
    if (!openid) { self._degradeChannels(); return; }
    this.setData({ channelsState: 'loading' });
    Promise.resolve(svc.getChannelAuthState(openid)).then(function (res) {
      if (!res || res.degraded || !Array.isArray(res.list) || !res.list.length) { self._degradeChannels(); return; }
      const raw = res.list;
      const channels = raw.map(function (c) {
        const state = CHANNEL_STATE_TEXT[c.state] ? c.state : 'unauthorized';
        return {
          platform: c.platform,
          label: PLATFORM_LABELS[c.platform] || c.platform || '未知渠道',
          state: state,
          stateText: CHANNEL_STATE_TEXT[state],
          authorizedAt: c.authorizedAt || ''
        };
      });
      self.setData({ channels: channels, channelsState: 'ready' });
    }).catch(function () { self._degradeChannels(); });
  },

  _degradeChannels: function () {
    const list = Object.keys(PLATFORM_LABELS).map(function (p) {
      return { platform: p, label: PLATFORM_LABELS[p], state: 'unauthorized', stateText: '待授权', authorizedAt: '' };
    });
    this.setData({ channels: list, channelsState: 'degraded' });
  },

  // 降级态「重试」：有 openid 重新拉服务端真值；未登录保持降级，不伪装授权。
  onChannelRetry: function () {
    const id = (app && app.globalData && app.globalData.openid) || this.data.openid;
    if (!id) { toast('请先登录后再查看渠道授权'); return; }
    this.loadProfile(id);
  },

  // §8.1 手机号授权：拿到 code 调 auth.getPhone(code)，按 state 展示，绝不显示假手机号。
  onGetPhone: function (e) {
    const self = this;
    const detail = e && e.detail;
    // 完整诊断只进 console（不落盘、不回显给 UI）；界面只显示归类后的友好提示与自助步骤。
    console.log('[goeat][getPhone] diag =', diagDetail(detail));
    const hintInfo = phoneHintFromDetail(detail);
    if (!detail || (detail.errMsg && detail.errMsg.indexOf('deny') >= 0)) {
      // 用户主动取消授权：回到可重试态，清掉旧提示，不锁死按钮。
      this.setData({ phoneState: 'none', phoneMask: '', phoneHint: '', phoneHintSteps: [] });
      toast('已取消授权，可重试');
      return;
    }
    const code = detail.code || detail.encryptedData || '';
    if (!code) {
      // 平台/账号层拒绝（如 no permission）或凭证缺失：降级为可解释提示 + 自助步骤，保持可重试。
      this.setData({
        phoneState: 'none', phoneMask: '',
        phoneHint: (hintInfo && hintInfo.hint) || '未获取到手机号凭证，请重试',
        phoneHintSteps: (hintInfo && hintInfo.steps) || []
      });
      return;
    }
    // 已拿到凭证：清掉旧的降级提示再走绑定。
    this.setData({ phoneHint: '', phoneHintSteps: [] });
    const a = authSvc();
    if (!a) {
      // auth.getPhone 未落地：保持可重试态，绝不生成假手机号。
      this.setData({ phoneState: 'none', phoneMask: '' });
      toast('绑定服务暂不可用，请重试');
      return;
    }
    Promise.resolve(a.getPhone(code)).then(function (r) {
      const state = r && r.state;
      if (state === 'bound') {
        self.setData({ phoneState: 'bound', phoneMask: (r && r.phoneMask) || '' });
      } else {
        // auth_required / failed / 未知：一律不展示假手机号，保持可重试态，不锁死按钮。
        self.setData({ phoneState: 'none', phoneMask: '' });
        toast('绑定未成功，请重试');
      }
    }).catch(function () {
      self.setData({ phoneState: 'none', phoneMask: '' });
      toast('手机号绑定失败，请重试');
    });
  },

  // §8.2 去授权：走 providers 状态机发起，未就绪显示降级提示，不伪造授权。
  onChannelAuth: function (e) {
    const self = this;
    const platform = e && e.currentTarget && e.currentTarget.dataset.platform;
    if (!platform) return;
    const svc = providersSvc();
    const openid = (app && app.globalData && app.globalData.openid) || this.data.openid;
    if (!svc || typeof svc.startChannelAuth !== 'function') {
      toast('渠道授权暂不可用，请稍后再试');
      return;
    }
    Promise.resolve(svc.startChannelAuth(openid, platform)).then(function (r) {
      if (r && r.degraded) { toast('渠道授权暂不可用，请稍后再试'); return; }
      if (r && r.authUrl) {
        // 仅展示后端返回的授权地址/说明，前端不持有凭据。
        wx.showModal({ title: '去授权', content: r.message || ('请前往 ' + (PLATFORM_LABELS[platform] || platform) + ' 完成授权：' + r.authUrl), showCancel: false });
      } else {
        toast((r && r.message) || '渠道授权引导暂不可用');
      }
    }).catch(function () { toast('渠道授权暂不可用，请稍后再试'); });
  },

  // §8.3 定位授权引导：走 location 服务真实定位，失败降级，绝不伪造地址。
  onLocationAuth: function () {
    // 防重入：连续点击「重新定位」会并发 wx.getLocation 与逆地理编码，
    // 旧请求晚到会覆盖新结果。进行中直接忽略重复点击；用序号兜底丢弃过期响应。
    if (this._locating) return;
    this._locating = true;
    const seq = (this._locSeq || 0) + 1;
    this._locSeq = seq;
    const self = this;
    const finish = function () { self._locating = false; };
    const svc = locationSvc();
    if (!svc) {
      this.setData({ locationText: '定位暂不可用', locationConsent: false });
      toast('定位暂不可用');
      finish();
      return;
    }
    Promise.resolve(svc.getPosition()).then(function (pos) {
      if (seq !== self._locSeq) return; // 过期响应，丢弃（避免覆盖新一次定位结果）
      if (!pos || pos.denied) {
        self.setData({ locationText: '定位暂不可用', locationConsent: false });
        toast('定位授权未开启');
        finish();
        return;
      }
      self.setData({ locationConsent: true });
      if (typeof svc.resolveLocation === 'function') {
        return Promise.resolve(svc.resolveLocation(pos)).then(function (r) {
          if (seq !== self._locSeq) return; // 过期响应，丢弃
          if (r && !r.degraded && (r.address || r.city || r.district)) {
            self.setData({ locationText: r.address || r.city || r.district });
          } else {
            self.setData({ locationText: '定位暂不可用' });
          }
          finish();
        });
      }
      finish();
    }).catch(function () {
      if (seq !== self._locSeq) return; // 过期响应，丢弃
      self.setData({ locationText: '定位暂不可用', locationConsent: false });
      finish();
    });
  },

  refreshCounts: function () {
    let fav = 0;
    try {
      const set = wx.getStorageSync('goeat_favorites') || {};
      fav = Object.keys(set).length;
    } catch (e) { /* 忽略 */ }
    let coupons = 0;
    try {
      // 新键优先，兼容旧键 goeat_my_coupons。
      let c = wx.getStorageSync('goeat_user_coupons');
      if (!c) c = wx.getStorageSync('goeat_my_coupons');
      coupons = (c || []).length;
    } catch (e) { /* 忽略 */ }
    this.setData({ favoriteCount: fav, couponCount: coupons });
  },

  onLogin: function () {
    const self = this;
    // R4：埋点 app_launch（try/catch 兼容，不阻断登录）。
    track('app_launch');
    // auth.getOpenid() 内部已吞掉所有失败并降级为稳定 mock，永不 reject。
    auth.getOpenid().then(function (id) {
      if (app && app.globalData) app.globalData.openid = id;
      self.setData({
        openid: id,
        openidMask: maskOpenid(id),
        isMock: isMockOpenid(id),
        loggedIn: true,
        loadState: 'ready'
      });
      // mock 时提示「体验模式已开启」，真实 openid 提示「登录成功」。
      wx.showToast({
        title: isMockOpenid(id) ? '体验模式已开启' : '登录成功',
        icon: 'success'
      });
    });
  },

  onAutoCoupon: function (e) {
    const val = !!e.detail.value;
    this.setData({ autoCoupon: val });
    persistAutoClaim(val);
  },

  onWallet: function () { nav.toWallet(); },

  onFavorites: function () {
    // U6：修复为进入「我的收藏」新页（nav.toFavorites，shared-utils agent 新增）。
    // 兼容未就绪场景：缺失时回退到商家列表，避免死控件。
    if (typeof nav.toFavorites === 'function') nav.toFavorites();
    else nav.toMerchantList();
  },

  onClaim: function () { nav.toClaim(); }
});
