/* pages/index/index.js —— 转盘首页（原生小程序 + Canvas 2D 自绘转盘） */
const app = getApp();

// 云调用统一入口：页面只依赖 services/cloud.js，不区分 mock/real，也不直接读 fixtures。
function call(name, data) {
  let cloud;
  try {
    cloud = require('../../services/cloud.js');
  } catch (e) {
    return Promise.reject(new Error('services/cloud.js 尚未就绪'));
  }
  return Promise.resolve(cloud.callFunction(name, data));
}

// v1.3 §6.1：身份统一走 services/auth.js（内含 globalData→云函数→稳定 mock 与 TTL/并发合并）。
// 页面内不再重复实现任何 openid 降级逻辑。
const auth = require('../../services/auth.js');
// v1.3 §6.3：所有跳转走 services/nav.js（含 encodeURIComponent 与 tabBar switchTab）。
const nav = require('../../services/nav.js');
// v1.4 §7.8：格式化统一走 services/util.js，不在页面内联/自造格式。
const util = require('../../services/util.js');

function toast(title) {
  wx.showToast({ title: String(title || '操作失败').slice(0, 20), icon: 'none' });
}

// A线/§8.3：定位统一走 services/location.js（getPosition + resolveLocation）。
// 服务未落地或失败一律降级「定位暂不可用」，绝不伪造真实地址。
function locationSvc() {
  try {
    var s = require('../../services/location.js');
    return s && typeof s.getPosition === 'function' ? s : null;
  } catch (e) {
    return null;
  }
}

/* ---------- 埋点 / 跳转 / 加权（v1.4 R4 FP-26、§7.7） ---------- */
// 埋点失败静默、不阻断业务（§7.7）。alias 为白名单内的语义等价事件：
// 任务给定的 filter_change / tools_open 不在当前 14 事件白名单，直接上报会被静默丢弃；
// 故白名单不含原事件名时补报一次 alias，确保数据不丢（契约升位后可只保留原名）。
function trackEvent(event, params, alias) {
  try {
    var t = require('../../services/track.js');
    if (!t || typeof t.track !== 'function') return;
    t.track(event, params || {});
    if (alias && Array.isArray(t.EVENTS) && t.EVENTS.indexOf(event) < 0) {
      t.track(alias, params || {});
    }
  } catch (e) { /* 埋点静默失败，不阻断业务 */ }
}

// nav 新增方法（toSearch/toFavorites/toShare/toWatch）由 shared-utils 补齐；
// 未就绪时不抛错，给友好提示。
function navCall(method) {
  var args = Array.prototype.slice.call(arguments, 1);
  try {
    if (nav && typeof nav[method] === 'function') {
      nav[method].apply(nav, args);
      return true;
    }
  } catch (e) { /* 静默 */ }
  return false;
}

/**
 * 纯函数：按 weights 轮盘赌抽选下标；权重须全为正数，否则等概率回退。
 * 不强制命中，保留随机性（§7.7「偏向推荐」而非指定结果）。
 */
function weightedPick(list, weights) {
  var n = list && list.length;
  if (!n) return -1;
  var ok = Array.isArray(weights) && weights.length === n && weights.every(function (w) {
    return typeof w === 'number' && isFinite(w) && w > 0;
  });
  if (!ok) return Math.floor(Math.random() * n); // 无数据 → 等概率回退
  var total = weights.reduce(function (a, b) { return a + b; }, 0);
  var r = Math.random() * total;
  var acc = 0;
  for (var i = 0; i < n; i++) {
    acc += weights[i];
    if (r < acc) return i;
  }
  return n - 1; // 浮点误差兜底
}

/**
 * 构造权重（R4 FP-26）：基础 1 + 券后价越低加成 + 评分越高轻微加成 + 收藏/历史品类偏好加成。
 * 只读 app.globalData 已存在的真实偏好（recommend 来自 getRecommend=favorites+history、
 * favoriteCategories 来自收藏镜像），不捏造云函数字段；无任何信号时返回 null → 等概率回退。
 */
function buildWeights(list) {
  var n = list.length;
  if (!n) return null;
  var i, m, ps, bp;
  var prefMap = {};
  var hasPref = false;

  var rec = (app && app.globalData && app.globalData.recommend) || {};
  var recCats = Array.isArray(rec.categories) ? rec.categories : [];
  var recWs = Array.isArray(rec.weights) ? rec.weights : [];
  for (i = 0; i < recCats.length; i++) {
    var rw = Number(recWs[i]);
    prefMap[recCats[i]] = (isFinite(rw) && rw > 0) ? rw : 1;
    hasPref = true;
  }
  var favCats = (app && app.globalData && app.globalData.favoriteCategories) || [];
  for (i = 0; i < favCats.length; i++) {
    prefMap[favCats[i]] = (prefMap[favCats[i]] || 0) + 1;
    hasPref = true;
  }

  var prices = [];
  var maxPrice = 0;
  for (i = 0; i < n; i++) {
    m = list[i] || {};
    ps = m.priceSummary || {};
    bp = Number(ps.bestPrice);
    if (isFinite(bp) && bp > 0) { prices.push(bp); if (bp > maxPrice) maxPrice = bp; }
    else prices.push(0);
  }
  var hasPrice = maxPrice > 0;
  if (!hasPref && !hasPrice) return null; // 无推荐信号 → 等概率

  var weights = [];
  for (i = 0; i < n; i++) {
    m = list[i] || {};
    var w = 1;
    if (hasPrice && prices[i] > 0) w += (1 - prices[i] / maxPrice) * 0.5; // 券后价越低加成越高（≤0.5）
    var rating = Number(m.rating);
    if (isFinite(rating) && rating > 0) w += Math.min(rating, 5) / 5 * 0.2; // 评分越高略加成（≤0.2）
    if (m.category && prefMap[m.category]) w += 0.3 * Math.min(prefMap[m.category], 3); // 品类偏好（≤0.9）
    weights.push(w > 0 ? w : 1); // 保证每家权重 > 0
  }
  return weights;
}

const SECTORS = ['#FF6B35', '#FF8A4C', '#FFA62B', '#F7C948', '#10B981', '#06B6A4',
  '#4361EE', '#7C6CF0', '#EC4899', '#F43F5E', '#FB923C', '#FBBF24'];

const SCENES = ['吃什么', '去哪玩', '喝什么', '聚会游'];
const CATEGORIES = ['全部', '烧烤', '中餐', '面', '小吃', '快餐'];

Page({
  data: {
    // A线：默认降级态，不伪造真实地址；真实定位成功后才替换。
    location: '定位暂不可用',
    locationState: 'loading', // loading | ready | denied | error
    scenes: SCENES,
    scene: SCENES[0],
    categories: CATEGORIES,
    category: CATEGORIES[0],
    candidates: [],
    spinning: false,
    weatherText: '🌳 正在获取天气推荐…',
    condText: '加载中…',
    activeMerchant: null,
    // v1.3 §6.3 三态：loading / empty / error
    loadState: 'loading' // 'loading' | 'empty' | 'error' | 'ready'
  },

  onLoad: function () {
    this._rotation = 0;
    this._timer = null;
    this._spinning = false;
    this._ctx = null;
    if (app && app.globalData) {
      if (app.globalData.scene) this.setData({ scene: app.globalData.scene });
    }
    trackEvent('app_launch', { page: 'index' });
    this.loadWeather();
    this.loadLocation();
  },

  // A线/§8.3：真实定位 → 逆地理解析；任何失败降级「定位暂不可用」，绝不伪造地址。
  loadLocation: function () {
    const self = this;
    const svc = locationSvc();
    this.setData({ locationState: 'loading' });
    if (!svc) {
      this.setData({ location: '定位暂不可用', locationState: 'error' });
      return;
    }
    Promise.resolve(svc.getPosition()).then(function (pos) {
      if (!pos || pos.denied) {
        self.setData({ location: '定位暂不可用', locationState: 'denied' });
        return;
      }
      if (typeof svc.resolveLocation !== 'function') {
        // 只有坐标拿不到地址时也不伪造：显示坐标降级态。
        self.setData({ location: '定位暂不可用', locationState: 'error' });
        return;
      }
      return Promise.resolve(svc.resolveLocation(pos)).then(function (r) {
        if (r && r.degraded) {
          self.setData({ location: '定位暂不可用', locationState: 'error' });
          return;
        }
        if (r && (r.address || r.city || r.district)) {
          self.setData({
            location: r.address || r.city || r.district,
            locationState: 'ready'
          });
        } else {
          self.setData({ location: '定位暂不可用', locationState: 'error' });
        }
      });
    }).catch(function () {
      self.setData({ location: '定位暂不可用', locationState: 'error' });
    });
  },

  onShow: function () {
    this.loadMerchants();
    this.updateCondText();
  },

  onUnload: function () { this.stopTimer(); },
  onHide: function () { this.stopTimer(); },

  stopTimer: function () {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this._spinning = false;
    this.setData({ spinning: false });
  },

  /* ---------- 数据加载 ---------- */
  buildQuery: function () {
    const f = (app && app.globalData && app.globalData.filter) || {};
    // U5：最多 16 扇区，每扇 22.5°，保证 drawWheel slice(0,5) 的名字可读。
    const q = { scene: this.data.scene, limit: 16, offset: 0 };
    if (this.data.category && this.data.category !== '全部') q.category = this.data.category;
    if (f.radius) q.radius = f.radius * 1000; // 筛选页存 km，云函数按米比较
    if (f.minRating) q.minRating = f.minRating;
    const budget = f.budgetToken || f.budget;
    if (budget && budget !== '不限') q.budget = budget;
    // U2/§7.2：契约未定义 people→云函数字段，此处不使用 people（不捏造字段）。
    // filter 页人数选项仍可配置、写入 globalData.filter.people，但不上送。
    return q;
  },

  loadMerchants: function () {
    const self = this;
    // 请求序号保护：onShow/切换场景可能并发触发，只接受最后一次请求的结果，避免旧响应覆盖新状态（竞态）。
    const seq = (this._loadSeq || 0) + 1;
    this._loadSeq = seq;
    this.setData({ loadState: 'loading' });
    call('getMerchants', this.buildQuery()).then(function (res) {
      if (seq !== self._loadSeq) return; // 过期响应，丢弃
      const list = (res && res.list) || [];
      self.setData({
        candidates: list,
        loadState: list.length ? 'ready' : 'empty'
      }, function () {
        self.initCanvas();
        self.updateCondText();
      });
    }).catch(function (err) {
      if (seq !== self._loadSeq) return; // 过期响应，丢弃
      self.setData({ candidates: [], activeMerchant: null, loadState: 'error' });
      self.updateCondText();
      toast((err && err.message) || '商家加载失败');
    });
  },

  loadWeather: function () {
    const self = this;
    const info = (app && app.globalData && app.globalData.systemInfo) || {};
    call('getWeather', { lat: 39.9042, lng: 116.2270 }).then(function (res) {
      const advice = (res && res.advice) || {};
      const txt = advice.text || '';
      self.setData({ weatherText: '🌳 ' + txt + (res && res.temp != null ? ' · ' + res.temp + '°C' : '') });
    }).catch(function () {
      self.setData({ weatherText: '🌳 天气信息暂不可用' });
    });
  },

  updateCondText: function () {
    const f = (app && app.globalData && app.globalData.filter) || {};
    const n = this.data.candidates.length;
    // 展示口径与 buildQuery 下发的 budgetToken 对齐：<20 显示「20以下」、100+ 显示「100以上」。
    const BUDGET_LABELS = { '<20': '20以下', '20-50': '20-50', '50-100': '50-100', '100+': '100以上' };
    const token = f.budgetToken || f.budget || '不限';
    const budget = BUDGET_LABELS[token] || token;
    const rating = f.minRating ? ('⭐' + f.minRating + '+') : '⭐不限';
    const radius = f.radius ? (f.radius + 'km') : '不限';
    this.setData({ condText: n + ' 家 · 预算' + budget + ' · ' + rating + ' · ' + radius + ' 内' });
  },

  /* ---------- 交互 ---------- */
  onRetry: function () {
    this.loadMerchants();
    this.loadWeather();
  },

  onSceneTap: function (e) {
    const scene = e.currentTarget.dataset.scene;
    if (app && app.globalData) app.globalData.scene = scene;
    this.setData({ scene: scene, candidates: [] });
    trackEvent('filter_change', { field: 'scene', value: scene }, 'scene_select');
    this.loadMerchants();
  },

  onCategoryTap: function (e) {
    const category = e.currentTarget.dataset.category;
    this.setData({ category: category, candidates: [] });
    trackEvent('filter_change', { field: 'category', value: category }, 'scene_select');
    this.loadMerchants();
  },

  onFilterTap: function () {
    nav.toFilter();
  },

  onListTap: function () {
    nav.toMerchantList(); // tabBar 页由 nav 内部走 switchTab
  },

  /* ---------- 定位条：A线接真实定位，点击重新获取 ---------- */
  onLocationTap: function () {
    this.loadLocation();
    toast('正在重新定位…');
  },

  onToolsTap: function () {
    trackEvent('tools_open', { entry: 'locbar' }, 'share_click');
    // P1-1：带转盘结果 id 进分享页，避免 share?id= 空态。
    // 优先用本页 activeMerchant，页面重载后回退到 app.globalData.activeMerchant。
    var m = this.data.activeMerchant ||
      (app && app.globalData && app.globalData.activeMerchant);
    var id = m && m.id;
    if (!id) {
      toast('请先转一次转盘，再使用聚会工具箱');
      return;
    }
    if (!navCall('toShare', id)) toast('聚会工具箱即将上线');
  },

  onSearchTap: function () {
    if (!navCall('toSearch')) toast('搜索功能即将上线');
  },

  /* ---------- Canvas 2D 转盘 ---------- */
  initCanvas: function (retry) {
    const self = this;
    const attempt = retry || 0;
    wx.createSelectorQuery().select('#wheelCanvas').fields({ node: true, size: true }).exec(function (res) {
      if (!res || !res[0] || !res[0].node) {
        // Canvas 节点偶发未就绪：有限重试 2 次，仍失败则保持「转盘还在初始化」提示。
        if (attempt < 2) {
          setTimeout(function () { self.initCanvas(attempt + 1); }, 150);
        }
        return;
      }
      const canvas = res[0].node;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        if (attempt < 2) setTimeout(function () { self.initCanvas(attempt + 1); }, 150);
        return;
      }
      const dpr = (wx.getSystemInfoSync().pixelRatio) || 1;
      canvas.width = res[0].width * dpr;
      canvas.height = res[0].height * dpr;
      ctx.scale(dpr, dpr);
      self._canvas = canvas;
      self._ctx = ctx;
      self._cssW = res[0].width;
      self._cssH = res[0].height;
      self.drawWheel();
    });
  },

  drawWheel: function () {
    const ctx = this._ctx;
    if (!ctx) return;
    const w = this._cssW, h = this._cssH;
    const cx = w / 2, cy = h / 2;
    const r = Math.min(w, h) / 2 - 6;
    const list = this.data.candidates || [];
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((this._rotation || 0) * Math.PI / 180);

    if (!list.length) {
      ctx.fillStyle = '#F5F7FB';
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#9BA3AF';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = '14px sans-serif';
      ctx.fillText('暂无候选商家', 0, 0);
      ctx.restore();
      return;
    }

    const n = list.length;
    const seg = 2 * Math.PI / n;
    const fontSize = Math.max(10, Math.min(15, Math.floor(r * 0.115)));
    for (let i = 0; i < n; i++) {
      const a0 = -Math.PI / 2 + i * seg;
      const a1 = a0 + seg;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, r, a0, a1);
      ctx.closePath();
      ctx.fillStyle = SECTORS[i % SECTORS.length];
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.save();
      ctx.rotate(-Math.PI / 2 + (i + 0.5) * seg);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold ' + fontSize + 'px sans-serif';
      const name = String((list[i] && list[i].name) || '').slice(0, 5);
      ctx.fillText(name, r - 14, 0);
      ctx.restore();
    }
    ctx.restore();
  },

  onWheelTap: function () { this.spin(); },
  onGoTap: function () { this.spin(); },
  onSpinTap: function () { this.spin(); },

  spin: function () {
    const self = this;
    const list = this.data.candidates || [];
    if (this._spinning) return;
    if (!this._ctx) { toast('转盘还在初始化'); return; }
    if (!list.length) { toast('暂无候选商家，请调整条件'); return; }

    this._spinning = true;
    this.setData({ spinning: true });
    trackEvent('spin_start', { candidates: list.length, scene: this.data.scene });

    // R4 FP-26：券后价/偏好加权抽选（偏向推荐、保留随机性；无信号时等概率回退）。
    const target = weightedPick(list, buildWeights(list));
    const segDeg = 360 / list.length;
    const canonical = (360 - (target + 0.5) * segDeg % 360) % 360;
    const current = ((this._rotation || 0) % 360 + 360) % 360;
    const turns = 5 + Math.floor(Math.random() * 2);
    const delta = ((canonical - current + 360) % 360) + turns * 360;
    const start = this._rotation || 0;
    const end = start + delta;
    const duration = 3200;
    const t0 = Date.now();

    if (this._timer) clearInterval(this._timer);
    this._timer = setInterval(function () {
      const p = Math.min(1, (Date.now() - t0) / duration);
      const eased = 1 - Math.pow(1 - p, 3); // easeOutCubic
      self._rotation = start + (end - start) * eased;
      self.drawWheel();
      if (p >= 1) {
        clearInterval(self._timer);
        self._timer = null;
        self._spinning = false;
        self.setData({ spinning: false }, function () {
          self.finishSpin(list[target]);
        });
      }
    }, 16);
  },

  finishSpin: function (merchant) {
    const self = this;
    if (!merchant) return;
    this.setData({ activeMerchant: merchant });
    // P1-1：转盘结果同步到 globalData，页面重载后聚会工具箱入口仍拿到商家 id。
    if (app && app.globalData) app.globalData.activeMerchant = merchant;
    auth.getOpenid().then(function (openid) {
      return call('recordHistory', {
        openid: openid,
        merchantId: merchant.id,
        scene: self.data.scene,
        time: Date.now()
      });
    }).catch(function () { /* 记录失败不影响结果展示 */ });

    // 埋点 spin_result：非敏感参数（§1.5 / §7.7）。
    trackEvent('spin_result', {
      result: merchant.id,
      scene: this.data.scene,
      weighted: !!(merchant.priceSummary && merchant.priceSummary.bestPrice)
    });

    const content = merchant.name + '\n⭐ ' + merchant.rating + ' · 人均 ¥' + merchant.avgPrice +
      ' · ' + util.formatDistance(merchant.distance) + '\n' +
      (merchant.reason && merchant.reason[0] ? merchant.reason[0] : '就它了！');
    // 单层弹窗：confirm 直接进详情（比价入口已在详情页），cancel 再来一次。
    wx.showModal({
      title: '🎯 就吃这家',
      content: content,
      confirmText: '查看详情',
      cancelText: '再来一次',
      success: function (res) {
        if (res.confirm) self.gotoDetail(merchant); // 去掉 actionSheet 层
        else if (res.cancel) self.spin();
      },
      fail: function () { /* 用户取消 */ }
    });
  },

  gotoDetail: function (m) {
    nav.toDetail(m.id);
  },

  gotoCompare: function (m) {
    nav.toCompare(m.id);
  },

  onReasonTap: function () {
    const m = this.data.activeMerchant;
    if (!m) { toast('请先转一次转盘'); return; }
    nav.toReason(m.id);
  }
});
