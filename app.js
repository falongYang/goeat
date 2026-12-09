App({
  globalData: {
    openid: '',
    scene: '吃什么',
    chainId: 'goeat-env', // 云环境 ID，交付前由 lead 替换
    // 筛选条件（pages/filter 写入，转盘/商家列表读取）
    filter: { people: '不限', budget: '不限', radius: 5000, minRating: 3 },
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
  }
});
