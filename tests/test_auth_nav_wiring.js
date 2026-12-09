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

function run() {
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

  console.log('test_auth_nav_wiring.js: PASS (' + pages.length + ' 页统一 auth, ' + navPages.length + ' 页统一 nav)');
}
try { run(); } catch (e) { console.error('test_auth_nav_wiring.js: FAIL', e.message); process.exit(1); }
