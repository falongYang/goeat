/**
 * goeat · v1.3 页面接线静态检查
 * 运行：node tests/test_auth_nav_wiring.js
 * 检查：页面不再内联重复 openid 实现；跳转统一走 services/nav.js。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

async function run() {
  const pages = [
    'pages/index/index.js', 'pages/mine/mine.js', 'pages/wallet/wallet.js',
    'pages/claim/claim.js'
  ];
  pages.forEach((f) => {
    const src = read(f);
    assert.ok(!/function getOpenid\s*\(/.test(src), f + ' 不内联 getOpenid 实现');
    assert.ok(/services\/auth\.js/.test(src), f + ' 引用 services/auth.js');
  });

  const navPages = [
    'pages/index/index.js', 'pages/mine/mine.js', 'pages/merchant/detail/detail.js',
    'pages/merchant/list/list.js', 'pages/reason/reason.js', 'pages/claim/claim.js'
  ];
  navPages.forEach((f) => {
    const src = read(f);
    assert.ok(/services\/nav\.js/.test(src), f + ' 引用 services/nav.js');
    assert.ok(!/wx\.navigateTo\s*\(/.test(src), f + ' 不再直接 wx.navigateTo');
    assert.ok(!/wx\.switchTab\s*\(/.test(src), f + ' 不再直接 wx.switchTab');
  });

  // ==== 行为断言：静态引用之外，验证接线后的真实服务行为 ====
  // 1) auth：页面拿到的 auth.getOpenid 在 wx 可用时能返回云函数真实 openid
  const savedWx = global.wx;
  let gotOpenid = null;
  global.wx = {
    cloud: { init() {}, callFunction(o) { gotOpenid = o; o.success({ result: { code: 0, data: { openid: 'wired-oid' } } }); } },
    getStorageSync() { return null; },
    setStorageSync() {}
  };
  try {
    const authPath = path.join(root, 'services/auth.js');
    delete require.cache[require.resolve(authPath)];
    delete global.getApp; // 确保不走 globalData 分支，验证云接线
    const auth = require(authPath);
    const oid = await auth.getOpenid();
    assert.strictEqual(oid, 'wired-oid', 'auth.getOpenid 经云函数返回真实 openid');
    assert.ok(gotOpenid && gotOpenid.name === 'getOpenid', '调用的是 getOpenid 云函数');
  } finally {
    if (savedWx === undefined) delete global.wx; else global.wx = savedWx;
  }

  // 2) nav：页面拿到的 nav 服务，tabBar 页 switchTab、非 tabBar 页 navigateTo（真实调用 wx）
  const savedWx2 = global.wx;
  const navCalls = [];
  global.wx = {
    switchTab: (o) => navCalls.push(['switchTab', o.url]),
    navigateTo: (o) => navCalls.push(['navigateTo', o.url])
  };
  try {
    const navPath = path.join(root, 'services/nav.js');
    delete require.cache[require.resolve(navPath)];
    const nav = require(navPath);
    nav.toIndex();    // tabBar
    nav.toDetail('x'); // 非 tabBar
    assert.deepStrictEqual(navCalls,
      [['switchTab', '/pages/index/index'], ['navigateTo', '/pages/merchant/detail/detail?id=x']],
      'nav 接线后分流正确');
  } finally {
    if (savedWx2 === undefined) delete global.wx; else global.wx = savedWx2;
  }

  console.log('test_auth_nav_wiring.js: PASS (' + pages.length + ' 页统一 auth, ' + navPages.length + ' 页统一 nav, 行为断言通过)');
}
Promise.resolve(run()).catch((e) => { console.error('test_auth_nav_wiring.js: FAIL', e.message); process.exit(1); });
