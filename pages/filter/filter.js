/* pages/filter/filter.js —— 转盘/商家筛选条件 */
const app = getApp();
// v1.3 §6.3：跳转统一走 services/nav.js。
const nav = require('../../services/nav.js');

const PEOPLE = ['不限', '1人', '2-3人', '3-5人', '6人以上'];
const BUDGETS = ['不限', '20以下', '20-50', '50-100', '100以上'];

Page({
  data: {
    people: PEOPLE,
    budgets: BUDGETS,
    peopleIndex: 0,
    budgetIndex: 0,
    radius: 5,
    minRating: 0
  },

  onLoad: function () {
    const f = (app && app.globalData && app.globalData.filter) || {};
    this.setData({
      peopleIndex: Math.max(0, PEOPLE.indexOf(f.people || '不限')),
      budgetIndex: Math.max(0, BUDGETS.indexOf(f.budget || '不限')),
      radius: f.radius != null ? f.radius : 5,
      minRating: f.minRating != null ? f.minRating : 0
    });
  },

  onShow: function () {},

  onPeople: function (e) { this.setData({ peopleIndex: Number(e.currentTarget.dataset.index) }); },
  onBudget: function (e) { this.setData({ budgetIndex: Number(e.currentTarget.dataset.index) }); },
  onRadius: function (e) { this.setData({ radius: Number(e.detail.value) }); },
  onRating: function (e) { this.setData({ minRating: Number(e.currentTarget.dataset.value) }); },

  onConfirm: function () {
    // UI 标签与云端 matchBudget 口径对齐：<20 / 20-50 / 50-100 / 100+。
    const BUDGET_TOKENS = { '20以下': '<20', '20-50': '20-50', '50-100': '50-100', '100以上': '100+' };
    const budgetLabel = this.data.budgets[this.data.budgetIndex];
    const filter = {
      people: this.data.people[this.data.peopleIndex],
      budget: budgetLabel,
      budgetToken: BUDGET_TOKENS[budgetLabel] || '不限',
      radius: this.data.radius, // km（展示口径），调用云函数时由页面换算为米
      minRating: this.data.minRating
    };
    if (app && app.globalData) app.globalData.filter = filter;
    // 通知列表页刷新（列表页 onShow 检测 _dirty）。
    // P2-6：路由从 nav.PAGES 派生，去前导斜杠后与 page.route 比较，避免硬编码漂移。
    const pages = getCurrentPages();
    const listRoute = (nav.PAGES.merchantList || '').replace(/^\//, '');
    const listPage = listRoute && pages.find(function (p) { return p.route === listRoute; });
    if (listPage) listPage._dirty = true;
    nav.back(1);
  },

  onReset: function () {
    this.setData({ peopleIndex: 0, budgetIndex: 0, radius: 5, minRating: 0 });
  }
});
