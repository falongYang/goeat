App({
  globalData: {
    openid: '',
    scene: '吃什么',
    chainId: 'cloud1-d3gzwwnnub56d09f9', // goeat 云环境 ID（2026-12-10 确认）
    // 筛选条件（pages/filter 写入，转盘/商家列表读取）
    // 单位口径：radius 用 km（与 pages/filter 滑块一致），调用云函数时页面换算为米。
    filter: { people: '不限', budget: '不限', radius: 5, minRating: 3 },
    // 自动领券开关（用户授权，默认关）
    autoClaim: false,
    systemInfo: null
  },
  onLaunch() {
    try {
      this.globalData.systemInfo = wx.getSystemInfoSync();
    } catch (e) {
      this.globalData.systemInfo = null;
    }
    // 初始化云开发：云环境可用时走云端 15 个云函数，失败静默降级到本地 shim
    try {
      var cloudSvc = require('./services/cloud.js');
      cloudSvc.initCloud(this.globalData.chainId);
    } catch (e) {
      // 云开发不可用（如未开通/开发者工具未登录）时静默降级
    }
    // 埋点：app_launch（fire-and-forget，失败静默，不阻断云初始化/主流程）
    try {
      require('./services/track.js').track('app_launch', {});
    } catch (e) {
      // 埋点不可用静默忽略
    }
  }
});
