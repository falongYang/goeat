/**
 * goeat · 商家实体去重口径单元测试（对应 CONTRACT.md §4）
 * 运行：node tests/test_entity.js
 */
const assert = require('assert');
const path = require('path');

// 直接 require 被测实现（utils/entity.js），不再维护内联副本，防止实现漂移而测试全绿。
const entity = require(path.join(__dirname, '..', 'utils', 'entity.js'));
const { weightedConfidence: weighted, decision: band } = entity;
// 权威 computeConfidence 用 diceCoefficient(normalizeName(a), normalizeName(b)) 算 nameSim；
// 老版本导出的 nameSim 已被 P1-1 对齐移除，这里按当前导出的稳定接口重建 helper（兼容旧导出）。
const nameSim = typeof entity.nameSim === 'function'
  ? entity.nameSim
  : (a, b) => entity.diceCoefficient(entity.normalizeName(a), entity.normalizeName(b));

function run() {
  // §7.4 权威口径：强标识一致但坐标齐全且距离 >1000m 时封顶 0.919（不自动合并，进人工裁决）。
  const strongFar = weighted({ nameSim: .5, addressSim: .5, distanceM: 5000, categoryMatch: false, strongIdMatch: true });
  assert.strictEqual(strongFar, 0.919, '强标识+远距离应封顶 0.919');
  assert.strictEqual(band(strongFar), 'manual_review');
  // 强标识一致且距离 <=1000m：不封顶，直接 1.0 自动合并。
  const strongNear = weighted({ nameSim: .5, addressSim: .5, distanceM: 12, categoryMatch: false, strongIdMatch: true });
  assert.strictEqual(strongNear, 1.0, '强标识+近距离应直接 1.0');
  assert.strictEqual(band(strongNear), 'auto_merge');
  const c1 = weighted({ nameSim: nameSim('天印秘烤', '天印秘烤(八角店)'), addressSim: .97, distanceM: 12, categoryMatch: true, strongIdMatch: true }); // licenseNo 一致
  assert.ok(c1 >= 0.92, '强标识应自动合并, got ' + c1);
  assert.strictEqual(band(c1), 'auto_merge');
  const c2 = weighted({ nameSim: nameSim('同名天泰快餐', '天泰快餐'), addressSim: .2, distanceM: 21000, categoryMatch: true, strongIdMatch: false });
  assert.ok(c2 < 0.70, '同名远址不合并, got ' + c2);
  assert.strictEqual(band(c2), 'keep_separate');
  const c3 = weighted({ nameSim: nameSim('西山会友中餐厅', '西山会友中餐厅(石景山店)'), addressSim: .7, distanceM: 180, categoryMatch: true, strongIdMatch: false });
  assert.ok(c3 >= 0.70 && c3 < 0.92, '灰区进人工裁决, got ' + c3);
  assert.strictEqual(band(c3), 'manual_review');
  assert.strictEqual(nameSim('天印秘烤', '天印秘烤(八角店)') > 0.6, true);
  console.log('entity bands', JSON.stringify({strongFar, strongNear, c1, c2, c3}));
  console.log('test_entity.js: PASS');
}

try { run(); } catch (e) { console.error('test_entity.js: FAIL', e.message); process.exit(1); }
