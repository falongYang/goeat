/**
 * goeat · v2.0 自有后端服务契约冒烟测试（CONTRACT.md §9）
 * 运行：node tests/test_backend_contract.js
 *
 * 口径：测试独立于实现，只按 §9.2–§9.5 冻结签名断言。
 * - 服务未启动 / 不可达 → 标记 SKIP 并说明，绝不谎报 PASS（未验证即未知）。
 * - 已启动的服务按契约包络 {code:0,data}、source/degraded 标识、服务端重算公式逐项验证。
 * - 服务地址可用环境变量覆盖：PRICE_URL / MERCHANT_URL / AUTH_URL / GEO_URL / OPS_URL。
 */
const assert = require('assert');

const URLS = {
  price: process.env.PRICE_URL || 'http://127.0.0.1:3101',
  merchant: process.env.MERCHANT_URL || 'http://127.0.0.1:3102',
  auth: process.env.AUTH_URL || 'http://127.0.0.1:3201',
  geo: process.env.GEO_URL || 'http://127.0.0.1:3202',
  ops: process.env.OPS_URL || 'http://127.0.0.1:3203',
};

const results = { pass: 0, fail: 0, skip: 0 };
const fails = [];

async function request(base, path, opts) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 3000);
  try {
    const resp = await fetch(base + path, { ...opts, signal: ctl.signal });
    const text = await resp.text();
    let body;
    try { body = JSON.parse(text); } catch (_) { body = { _raw: text }; }
    return { status: resp.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function ok(cond, msg) {
  if (!cond) throw new Error(msg);
}

// 探测服务：在线返回 true，不可达返回 false（记 SKIP）
async function probe(name, base) {
  try {
    const r = await request(base, '/health');
    if (r.status === 200 && r.body && r.body.code === 0 && r.body.data && r.body.data.ok === true) {
      return true;
    }
    // 服务连上了但 /health 不合契约 —— 这是真失败，不是 SKIP
    throw new Error('/health 未返回 {code:0,data:{ok:true}}：' + JSON.stringify(r.body).slice(0, 200));
  } catch (e) {
    if (e.name === 'AbortError' || /ECONNREFUSED|fetch failed|socket hang up/i.test(e.message)) {
      results.skip++;
      console.log('SKIP  ' + name + ' 未启动/不可达（' + base + '）');
      return false;
    }
    throw e;
  }
}

async function check(label, fn) {
  try {
    await fn();
    results.pass++;
    console.log('PASS  ' + label);
  } catch (e) {
    results.fail++;
    fails.push(label + ' → ' + e.message);
    console.log('FAIL  ' + label + ' → ' + e.message);
  }
}

async function testPrice() {
  if (!(await probe('price-service', URLS.price))) return;
  await check('price /api/quotes 包络 + source 标识', async () => {
    const r = await request(URLS.price, '/api/quotes?merchantId=m001');
    ok(r.body.code === 0, 'code!=0');
    ok(Array.isArray(r.body.data.list), '缺 data.list 数组');
    ok(['real', 'fixture'].includes(r.body.data.source), 'source 非法：' + r.body.data.source);
    if (r.body.data.source === 'fixture') ok(r.body.data.degraded === true, 'fixture 必须 degraded:true');
  });
  await check('price /api/compare 服务端重算公式自洽', async () => {
    const r = await request(URLS.price, '/api/compare?merchantId=m001');
    const d = r.body.data;
    ok(r.body.code === 0 && d, '包络错');
    // §2.4 merchantPriceSummary 必填 8 字段（冻结 sufood api.contract.json v1.1.0 line 66）：
    // needsCheck 是 PriceQuote 级属性（line 61），不在 summary 顶层，不得在顶层强求。
    for (const k of ['merchantId', 'quotes', 'bestQuote', 'bestPrice', 'marketAvgPrice', 'maxSaving', 'savingRate', 'stale']) {
      ok(k in d, '缺字段 ' + k);
    }
    ok(['real', 'fixture'].includes(d.source), 'source 非法');
    // 券后价 = max(price - couponFaceValue, 0)；needsCheck=true 的报价不参与最优价竞争
    if (Array.isArray(d.quotes) && d.quotes.length) {
      const usable = d.quotes.filter((q) => q && q.needsCheck !== true);
      if (usable.length) {
        const after = usable.map((q) => Math.max(q.price - (q.couponFaceValue || 0), 0));
        const min = Math.min(...after);
        ok(Math.abs(min - d.bestPrice) < 0.01, 'bestPrice 与券后最低价不符：' + min + ' vs ' + d.bestPrice);
      }
    }
    if (typeof d.savingRate === 'string') ok(/^\d+(\.\d)?%$/.test(d.savingRate), 'savingRate 应为 1 位小数百分比字符串');
  });
  await check('price /api/channels/state 五平台枚举', async () => {
    const r = await request(URLS.price, '/api/channels/state?openid=test');
    ok(r.body.code === 0 && Array.isArray(r.body.data.list), '包络/结构错');
    const platforms = r.body.data.list.map((x) => x.platform);
    for (const p of ['dianping', 'meituan', 'taobao', 'douyin', 'kuaishou']) {
      ok(platforms.includes(p), '缺平台 ' + p);
    }
    for (const x of r.body.data.list) {
      ok(['unauthorized', 'authorizing', 'authorized', 'denied', 'expired'].includes(x.state), 'state 非法：' + x.state);
    }
  });
}

async function testMerchant() {
  if (!(await probe('merchant-service', URLS.merchant))) return;
  await check('merchant /api/merchants 包络 + 字段集 + 状态过滤', async () => {
    const r = await request(URLS.merchant, '/api/merchants?limit=20');
    const d = r.body.data;
    ok(r.body.code === 0 && Array.isArray(d.list) && Number.isInteger(d.total), '包络错');
    ok(['real', 'fixture'].includes(d.source), 'source 非法');
    ok(d.list.length <= 20, 'limit 未封顶 20');
    for (const m of d.list) {
      ok(m.status !== '休息中', '休息中商家进入列表：' + m.id);
      ok(m.id && typeof m.name === 'string', 'Merchant 缺 id/name');
    }
  });
  await check('merchant /api/merchants/:id/sources 数组', async () => {
    const list = (await request(URLS.merchant, '/api/merchants?limit=1')).body.data.list;
    if (!list.length) return; // 空列表不证伪，跳过深层
    const r = await request(URLS.merchant, '/api/merchants/' + encodeURIComponent(list[0].id) + '/sources');
    // §9 通用降级规则：数据接口须承载 source/degraded，故 data 是包络对象而非裸数组；
    // 云函数代理层 runtime.js:1772-1775 原样透传 data 并从 data.source 提取，印证包络口径。
    ok(r.body.data && Array.isArray(r.body.data.list), 'sources.list 非数组');
    ok(['real', 'fixture'].includes(r.body.data.source), 'sources 缺合法 source');
  });
}

async function testAuth() {
  if (!(await probe('auth-service', URLS.auth))) return;
  await check('auth /api/phone/decrypt 无凭据不返回 phone', async () => {
    const r = await request(URLS.auth, '/api/phone/decrypt', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'fake' }),
    });
    const d = r.body.data || r.body;
    ok(!('phone' in d) && !('phoneMask' in d), '降级响应泄漏 phone/phoneMask');
    const degraded = d.degraded === true || d.state === 'auth_required';
    ok(degraded, '无凭据未标记 degraded/auth_required');
  });
  await check('auth /api/profile 未绑定无 phoneMask + 渠道五平台', async () => {
    const r = await request(URLS.auth, '/api/profile?openid=never-bound-' + Date.now());
    const d = r.body.data;
    ok(r.body.code === 0 && d, '包络错');
    ok(!('phoneMask' in d), '未绑定却返回 phoneMask');
    ok(Array.isArray(d.channels) && d.channels.length === 5, '渠道非五平台');
    ok(['real', 'fixture'].includes(d.source), 'source 非法');
  });
}

async function testGeo() {
  if (!(await probe('geo-service', URLS.geo))) return;
  await check('geo /api/reverse-geocode 无 key 返回 §8.3 降级体', async () => {
    const r = await request(URLS.geo, '/api/reverse-geocode?lat=22.54&lng=114.06');
    const d = r.body.data;
    ok(r.body.code === 0 && d, '包络错');
    ok(typeof d.address === 'string' && d.address.length > 0, '缺 address');
    ok(['real', 'fixture'].includes(d.source), 'source 非法');
    if (d.source === 'fixture') {
      ok(d.degraded === true, 'fixture 必须 degraded:true');
    }
  });
}

async function testOps() {
  if (!(await probe('ops-service', URLS.ops))) return;
  await check('ops /api/content/check 降级放行 + 敏感键剔除', async () => {
    const r = await request(URLS.ops, '/api/content/check', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '好吃', meta: { code: 'SECRET', phone: '13800138000' } }),
    });
    const d = r.body.data;
    ok(r.body.code === 0 && d, '包络错');
    ok(typeof d.pass === 'boolean', 'pass 非布尔');
    const s = JSON.stringify(r.body);
    ok(!s.includes('SECRET') && !s.includes('13800138000'), '响应泄漏敏感字段');
  });
  await check('ops /api/analytics 不回传 openid', async () => {
    const r = await request(URLS.ops, '/api/analytics');
    ok(r.body.code === 0, '包络错');
    const s = JSON.stringify(r.body);
    ok(!/"openid"/.test(s), 'analytics 回传 openid');
  });
}

async function run() {
  if (typeof fetch !== 'function') {
    console.log('SKIP  Node 版本过低（需 >=18 内置 fetch），无法运行 HTTP 冒烟');
    return;
  }
  await testPrice();
  await testMerchant();
  await testAuth();
  await testGeo();
  await testOps();
  console.log('\n=== 汇总 === PASS ' + results.pass + ' / FAIL ' + results.fail + ' / SKIP ' + results.skip);
  if (fails.length) {
    console.log('失败项：\n - ' + fails.join('\n - '));
    process.exitCode = 1;
  }
}
run().catch((e) => { console.error('test_backend_contract.js 异常：', e.message); process.exit(1); });
