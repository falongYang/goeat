/**
 * goeat · 商家实体去重口径单元测试（对应 CONTRACT.md §4）
 * 运行：node tests/test_entity.js
 */
const assert = require('assert');
const path = require('path');

// 直接 require 被测实现（utils/entity.js），不再维护内联副本，防止实现漂移而测试全绿。
const entity = require(path.join(__dirname, '..', 'utils', 'entity.js'));
const { nameSim, weightedConfidence: weighted, decision: band } = entity;

function run() {
  const sameId = weighted({ nameSim: .5, addressSim: .5, distanceM: 5000, categoryMatch: false, strongIdMatch: true });
  assert.strictEqual(sameId, 1.0, '强标识直接 1.0');
  assert.strictEqual(band(sameId), 'auto-merge');
  const c1 = weighted({ nameSim: nameSim('天印秘烤', '天印秘烤(八角店)'), addressSim: .97, distanceM: 12, categoryMatch: true, strongIdMatch: true }); // licenseNo 一致
  assert.ok(c1 >= 0.92, '强标识应自动合并, got ' + c1);
  assert.strictEqual(band(c1), 'auto-merge');
  const c2 = weighted({ nameSim: nameSim('同名天泰快餐', '天泰快餐'), addressSim: .2, distanceM: 21000, categoryMatch: true, strongIdMatch: false });
  assert.ok(c2 < 0.70, '同名远址不合并, got ' + c2);
  assert.strictEqual(band(c2), 'no-merge');
  const c3 = weighted({ nameSim: nameSim('西山会友中餐厅', '西山会友中餐厅(石景山店)'), addressSim: .7, distanceM: 180, categoryMatch: true, strongIdMatch: false });
  assert.ok(c3 >= 0.70 && c3 < 0.92, '灰区进人工裁决, got ' + c3);
  assert.strictEqual(band(c3), 'pending');
  assert.strictEqual(nameSim('天印秘烤', '天印秘烤(八角店)') > 0.6, true);
  console.log('entity bands', JSON.stringify({c1, c2, c3}));
  console.log('test_entity.js: PASS');
}

try { run(); } catch (e) { console.error('test_entity.js: FAIL', e.message); process.exit(1); }
