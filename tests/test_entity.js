/**
 * goeat · 商家实体去重口径单元测试（对应 CONTRACT.md §4）
 * 运行：node tests/test_entity.js
 */
const assert = require('assert');

// 被测口径：与云函数/实体模块独立实现，锁死契约
function normalizeName(s) {
  return String(s || '').replace(/[（）()\[\]\s]/g, '').replace(/(分店|店)$/, '').toLowerCase();
}
function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({length: m + 1}, (_, i) => [i].concat(new Array(n).fill(0)));
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
    dp[i][j] = Math.min(dp[i-1][j]+1, dp[i][j-1]+1, dp[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
  return dp[m][n];
}
function nameSim(a, b) { a = normalizeName(a); b = normalizeName(b); const mx = Math.max(a.length, b.length); return mx ? +((mx - levenshtein(a, b)) / mx).toFixed(4) : 0; }
function weighted({ nameSim: ns, addressSim: as, distanceM, categoryMatch, strongIdMatch }) {
  if (strongIdMatch) return 1.0;
  const d = distanceM <= 100 ? 1 : distanceM >= 1000 ? 0 : +(1 - (distanceM - 100) / 900).toFixed(4);
  return +(0.35*(ns||0) + 0.25*(as||0) + 0.2*d + 0.1*(categoryMatch?1:0)).toFixed(4);
}
function band(confidence) { return confidence >= 0.92 ? 'auto-merge' : confidence >= 0.70 ? 'pending' : 'no-merge'; }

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
