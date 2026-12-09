/**
 * goeat · 冻结契约一致性测试（CONTRACT.md 为唯一口径源）
 * 运行：node tests/test_contract.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

function run() {
  const contract = fs.readFileSync(path.join(root, 'CONTRACT.md'), 'utf8');
  assert.ok(contract.includes('v1.3') || contract.includes('v1.2'), '契约版本为 v1.2+');
  assert.ok(contract.includes('wxdeababf4e98c7ed8'), 'AppID 正确');
  assert.ok(contract.includes('falongYang/goeat'), 'GitHub 仓库正确');

  // 15 个云函数签名齐全
  const requiredFns = ['getMerchants','getWeather','recordHistory','getRecommend','toggleFavorite','comparePrices','claimCoupons','invalidatePriceCache','watchPrice','upsertMerchantProfile','claimMerchant','bindPlatformEntry','listMergeCandidates','resolveMerge','splitEntity','getOpenid'];
  requiredFns.forEach(fn => assert.ok(contract.includes(fn), '契约含云函数 ' + fn));

  // v1.3 服务层文件存在
  ['services/auth.js','services/providers.js','services/nav.js'].forEach(f => {
    assert.ok(fs.existsSync(path.join(root, f)), 'v1.3 服务文件存在: ' + f);
  });

  // 10 个页面在 app.json 注册
  const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  assert.ok(Array.isArray(app.pages) && app.pages.length >= 10, 'app.json 注册 ≥10 页');
  assert.strictEqual(app.tabBar.list.length, 3, '底部 3 个 tab');

  // project.config.json
  const proj = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
  assert.strictEqual(proj.appid, 'wxdeababf4e98c7ed8');
  assert.strictEqual(proj.projectname, 'goeat');
  assert.strictEqual(proj.cloudfunctionRoot, 'cloudfunctions/');

  // fixtures 齐全且 JSON 可解析
  ['merchants','quotes','coupons','weather','recommend','merchant-sources'].forEach(f => {
    const j = JSON.parse(fs.readFileSync(path.join(root, 'data/fixtures', f + '.json'), 'utf8'));
    assert.strictEqual(j.code, 0, f + '.json code=0');
  });

  console.log('test_contract.js: PASS (' + requiredFns.length + ' 云函数, ' + app.pages.length + ' 页, 6 夹具)');
}
try { run(); } catch (e) { console.error('test_contract.js: FAIL', e.message); process.exit(1); }
