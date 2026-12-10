/* pages/share/share.js —— 决策海报（CONTRACT §7.5 / §6.3 三态） */
const app = getApp();
const nav = require('../../services/nav.js');
const util = require('../../services/util.js');

function call(name, data) {
  let cloud;
  try {
    cloud = require('../../services/cloud.js');
  } catch (e) {
    return Promise.reject(new Error('services/cloud.js 尚未就绪'));
  }
  return Promise.resolve(cloud.callFunction(name, data));
}

function toast(title) {
  wx.showToast({ title: String(title || '操作失败').slice(0, 20), icon: 'none' });
}

// Canvas 2D 绘制上下文无法读取 WXSS 的 var(--*) 令牌，故在此集中声明与 §7.8 令牌表等值的调色板。
// 这是样式层之外唯一的主题色字面量来源，值严格对齐 app.wxss 令牌表，便于统一维护。
var CANVAS_PALETTE = {
  primary: '#FF6B35',   // --primary
  ink: '#1F2430',       // --ink
  ink2: '#6B7280',      // --ink-2
  ink3: '#9BA3AF',      // --ink-3
  line: '#F0E6DC',      // --line
  bg: '#FFFFFF',        // --card
  gold: '#F59E0B'       // --color-gold
};

function trackEvent(event, params) {
  try {
    const t = require('../../services/track.js');
    if (t && typeof t.track === 'function') t.track(event, params || {});
  } catch (e) { /* 埋点静默 */ }
}

Page({
  data: {
    merchant: null,
    loadState: 'loading', // loading | empty | error | ready
    reasonText: '',
    distanceText: '',
    bestText: ''
  },

  onLoad: function (query) {
    const id = (query && query.id) || '';
    if (id) {
      this.loadMerchant(id);
    } else {
      // 无 id：用 activeMerchant 兜底；没有则提示引导
      const m = (app && app.globalData && app.globalData.activeMerchant) || null;
      if (m) {
        this.applyMerchant(m);
      } else {
        this.setData({ loadState: 'empty' });
      }
    }
  },

  loadMerchant: function (id) {
    const self = this;
    const seq = (this._seq || 0) + 1;
    this._seq = seq;
    this.setData({ loadState: 'loading' });
    // 契约无按 id 单独取商家的云函数；同 detail.js 用 getMerchants 后按 id 找。
    call('getMerchants', { limit: 100, offset: 0 }).then(function (res) {
      if (seq !== self._seq) return;
      const list = (res && Array.isArray(res.list)) ? res.list : [];
      const m = list.find(function (x) { return String(x.id) === String(id); });
      if (m) self.applyMerchant(m);
      else {
        const local = (app && app.globalData && app.globalData.activeMerchant);
        if (local && String(local.id) === String(id)) self.applyMerchant(local);
        else self.setData({ loadState: 'error' });
      }
    }).catch(function () {
      if (seq !== self._seq) return;
      const local = (app && app.globalData && app.globalData.activeMerchant);
      if (local && String(local.id) === String(id)) self.applyMerchant(local);
      else self.setData({ loadState: 'error' });
    });
  },

  applyMerchant: function (m) {
    const reasons = Array.isArray(m.reason) ? m.reason : (m.reason ? [m.reason] : []);
    const ps = m.priceSummary || {};
    this.setData({
      merchant: m,
      loadState: 'ready',
      reasonText: reasons.length ? reasons[0] : '这家值得一试，就它了！',
      distanceText: util.formatDistance(m.distance),
      bestText: ps.bestPrice ? ('券后 ¥' + ps.bestPrice + ' · 省 ¥' + (ps.maxSaving || 0)) : ''
    });
    trackEvent('share_click', { merchantId: m.id, entry: 'poster' }, 'tools_open');
  },

  onRetry: function () {
    const id = this.data.merchant && this.data.merchant.id;
    if (id) this.loadMerchant(id);
    else this.setData({ loadState: 'empty' });
  },

  // P2-1：Canvas 2D 真实绘制海报 → canvasToTempFilePath → 保存相册（CONTRACT §7.5）。
  onSavePoster: function () {
    const self = this;
    const m = this.data.merchant;
    if (!m) { toast('暂无可保存的海报'); return; }
    wx.showLoading({ title: '生成海报…' });
    wx.createSelectorQuery().select('#posterCanvas').fields({ node: true, size: true }).exec(function (res) {
      if (!res || !res[0] || !res[0].node) {
        wx.hideLoading();
        toast('海报画布未就绪，请重试');
        return;
      }
      try {
        self._drawPoster(res[0].node, m, function (err, tempPath) {
          wx.hideLoading();
          if (err || !tempPath) { toast('海报生成失败，请重试'); return; }
          wx.saveImageToPhotosAlbum({
            filePath: tempPath,
            success: function () { toast('海报已保存到相册'); },
            fail: function (e) {
              // 用户拒绝相册授权是预期降级，不视为异常。
              var msg = (e && e.errMsg) || '';
              toast(msg.indexOf('deny') >= 0 || msg.indexOf('auth') >= 0 ? '请允许保存到相册' : '保存失败，请重试');
            }
          });
        });
      } catch (e) {
        wx.hideLoading();
        toast('海报生成失败，请重试');
      }
    });
  },

  // 使用 Canvas 2D 绘制一张 600×900 的决策海报，回调返回临时图片路径。
  _drawPoster: function (canvas, m, cb) {
    const ctx = canvas.getContext('2d');
    if (!ctx) { cb(new Error('no ctx')); return; }
    const W = 600, H = 900, dpr = (wx.getSystemInfoSync && wx.getSystemInfoSync().pixelRatio) || 2;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.scale(dpr, dpr);
    // 背景
    ctx.fillStyle = CANVAS_PALETTE.bg;
    ctx.fillRect(0, 0, W, H);
    // 顶部品牌条
    ctx.fillStyle = CANVAS_PALETTE.primary;
    ctx.fillRect(0, 0, W, 140);
    ctx.fillStyle = CANVAS_PALETTE.bg;
    ctx.font = 'bold 44px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('🍽️ SUFOOD 决策海报', W / 2, 90);
    // 商家名
    ctx.fillStyle = CANVAS_PALETTE.ink;
    ctx.font = 'bold 60px sans-serif';
    this._fitText(ctx, String(m.name || ''), W / 2, 250, W - 60);
    // 评分/人均/距离
    ctx.fillStyle = CANVAS_PALETTE.gold;
    ctx.font = '30px sans-serif';
    ctx.fillText('⭐ ' + (m.rating || '') + ' · 人均 ¥' + (m.avgPrice || '') + ' · ' + this.data.distanceText, W / 2, 320);
    // 品类/最优价
    ctx.fillStyle = CANVAS_PALETTE.ink2;
    ctx.font = '28px sans-serif';
    ctx.fillText(((m.category || '') + (this.data.bestText ? ' · ' + this.data.bestText : '')), W / 2, 375);
    // 分隔线
    ctx.strokeStyle = CANVAS_PALETTE.line;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(40, 420); ctx.lineTo(W - 40, 420); ctx.stroke();
    // 推荐理由标题
    ctx.fillStyle = CANVAS_PALETTE.primary;
    ctx.font = 'bold 28px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('💡 推荐理由', 40, 480);
    // 推荐理由正文（自动折行）
    ctx.fillStyle = CANVAS_PALETTE.ink;
    ctx.font = '34px sans-serif';
    this._wrapText(ctx, this.data.reasonText || '这家值得一试，就它了！', 40, 540, W - 80, 52, 5);
    // 底部
    ctx.fillStyle = CANVAS_PALETTE.ink3;
    ctx.font = '28px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('— 选择困难症终结者 —', W / 2, 860);
    // 导出临时图片
    wx.canvasToTempFilePath({
      canvas: canvas,
      x: 0, y: 0, width: W * dpr, height: H * dpr,
      destWidth: W, destHeight: H,
      success: function (r) { cb(null, r.tempFilePath); },
      fail: function (e) { cb(e); }
    }, this);
  },

  // 单行自适应字号，超宽则缩小。
  _fitText: function (ctx, text, x, y, maxWidth) {
    var size = 60;
    ctx.textAlign = 'center';
    while (ctx.measureText(text).width > maxWidth && size > 30) {
      size -= 4;
      ctx.font = 'bold ' + size + 'px sans-serif';
    }
    ctx.fillText(text, x, y);
  },

  // 简单按字符折行（中文场景足够）。
  _wrapText: function (ctx, text, x, y, maxWidth, lineHeight, maxLines) {
    var line = '', count = 0;
    for (var i = 0; i < text.length; i++) {
      var test = line + text[i];
      if (ctx.measureText(test).width > maxWidth && line) {
        ctx.fillText(line, x, y + count * lineHeight);
        line = text[i];
        count++;
        if (count >= maxLines) return;
      } else {
        line = test;
      }
    }
    if (line) ctx.fillText(line, x, y + count * lineHeight);
  },

  onBack: function () {
    nav.back(1);
  }
});
