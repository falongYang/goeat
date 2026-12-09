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

// 简化 openid：优先 services/auth.js，其次 app.globalData.openid，最后 mock 占位。
function getOpenid() {
  let auth = null;
  try { auth = require('../../services/auth.js'); } catch (e) { /* 文件尚未交付时降级 */ }
  if (auth && typeof auth.getOpenid === 'function') {
    return Promise.resolve(auth.getOpenid()).catch(function () {
      return 'mock-openid-' + Date.now();
    });
  }
  return Promise.resolve((app && app.globalData && app.globalData.openid) || 'mock-openid-' + Date.now());
}

function toast(title) {
  wx.showToast({ title: String(title || '操作失败').slice(0, 20), icon: 'none' });
}

const SECTORS = ['#FF6B35', '#FF8A4C', '#FFA62B', '#F7C948', '#10B981', '#06B6A4',
  '#4361EE', '#7C6CF0', '#EC4899', '#F43F5E', '#FB923C', '#FBBF24'];

const SCENES = ['吃什么', '去哪玩', '喝什么', '聚会游'];
const CATEGORIES = ['全部', '烧烤', '中餐', '面', '小吃', '快餐'];

Page({
  data: {
    statusTime: '00:24',
    location: '北京·石景山区',
    scenes: SCENES,
    scene: SCENES[0],
    categories: CATEGORIES,
    category: CATEGORIES[0],
    candidates: [],
    spinning: false,
    weatherText: '🌳 正在获取天气推荐…',
    condText: '加载中…',
    activeMerchant: null
  },

  onLoad: function () {
    this._rotation = 0;
    this._timer = null;
    this._spinning = false;
    this._ctx = null;
    if (app && app.globalData) {
      if (app.globalData.scene) this.setData({ scene: app.globalData.scene });
    }
    this.loadWeather();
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
    const q = { scene: this.data.scene, limit: 100, offset: 0 };
    if (this.data.category && this.data.category !== '全部') q.category = this.data.category;
    if (f.radius) q.radius = f.radius * 1000; // 筛选页存 km，云函数按米比较
    if (f.minRating) q.minRating = f.minRating;
    const budget = f.budgetToken || f.budget;
    if (budget && budget !== '不限') q.budget = budget;
    return q;
  },

  loadMerchants: function () {
    const self = this;
    call('getMerchants', this.buildQuery()).then(function (res) {
      const list = (res && res.list) || [];
      self.setData({ candidates: list }, function () {
        self.initCanvas();
        self.updateCondText();
      });
    }).catch(function (err) {
      self.setData({ candidates: [], activeMerchant: null });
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
    const budget = f.budget || '不限';
    const rating = f.minRating ? ('⭐' + f.minRating + '+') : '⭐不限';
    const radius = f.radius ? (f.radius + 'km') : '不限';
    this.setData({ condText: n + ' 家 · 预算' + budget + ' · ' + rating + ' · ' + radius + ' 内' });
  },

  /* ---------- 交互 ---------- */
  onSceneTap: function (e) {
    const scene = e.currentTarget.dataset.scene;
    if (app && app.globalData) app.globalData.scene = scene;
    this.setData({ scene: scene, candidates: [] });
    this.loadMerchants();
  },

  onCategoryTap: function (e) {
    const category = e.currentTarget.dataset.category;
    this.setData({ category: category, candidates: [] });
    this.loadMerchants();
  },

  onFilterTap: function () {
    wx.navigateTo({ url: '/pages/filter/filter' });
  },

  onListTap: function () {
    wx.switchTab({ url: '/pages/merchant/list/list' });
  },

  /* ---------- Canvas 2D 转盘 ---------- */
  initCanvas: function () {
    const self = this;
    wx.createSelectorQuery().select('#wheelCanvas').fields({ node: true, size: true }).exec(function (res) {
      if (!res || !res[0] || !res[0].node) return;
      const canvas = res[0].node;
      const ctx = canvas.getContext('2d');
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

    const target = Math.floor(Math.random() * list.length);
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
    getOpenid().then(function (openid) {
      return call('recordHistory', {
        openid: openid,
        merchantId: merchant.id,
        scene: self.data.scene,
        time: Date.now()
      });
    }).catch(function () { /* 记录失败不影响结果展示 */ });

    const content = merchant.name + '\n⭐ ' + merchant.rating + ' · 人均 ¥' + merchant.avgPrice +
      ' · ' + merchant.distance + 'm\n' + (merchant.reason && merchant.reason[0] ? merchant.reason[0] : '就它了！');
    wx.showModal({
      title: '🎯 就吃这家',
      content: content,
      confirmText: '查看详情',
      cancelText: '再来一次',
      success: function (res) {
        if (res.confirm) {
          wx.showActionSheet({
            itemList: ['查看详情', '去比价', '再来一次'],
            success: function (s) {
              if (s.tapIndex === 0) self.gotoDetail(merchant);
              else if (s.tapIndex === 1) self.gotoCompare(merchant);
              else self.spin();
            },
            fail: function () { /* 用户取消 */ }
          });
        } else {
          self.spin();
        }
      }
    });
  },

  gotoDetail: function (m) {
    wx.navigateTo({ url: '/pages/merchant/detail/detail?id=' + encodeURIComponent(m.id) });
  },

  gotoCompare: function (m) {
    wx.navigateTo({ url: '/pages/compare/compare?merchantId=' + encodeURIComponent(m.id) });
  },

  onReasonTap: function () {
    const m = this.data.activeMerchant;
    if (!m) { toast('请先转一次转盘'); return; }
    wx.navigateTo({ url: '/pages/reason/reason?merchantId=' + encodeURIComponent(m.id) });
  }
});
