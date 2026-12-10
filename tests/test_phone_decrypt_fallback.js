/**
 * goeat · 手机号自有解密兜底门禁（CONTRACT.md §8.5 / §9.5）
 * 运行：node tests/test_phone_decrypt_fallback.js
 *
 * 背景：openapi 不可用时，getPhoneNumber 应走自有 auth-service /api/phone/decrypt。
 * 该服务端只回脱敏号（phoneMask，明文绝不出服务端，§8.0/§9.2 红线），
 * 云函数必须采信该真值；未认证/降级一律 503，绝不伪造。
 * 本测试用受控假后端覆盖 real/fixture/degraded 三种响应，验证：
 *  1) bound+real → 返回 phoneMask，且无明文 phone 字段、非 503；
 *  2) auth_required → 503，无 phone/phoneMask；
 *  3) 非法 phoneMask（伪造格式）→ 503，绝不采信；
 *  4) 客户端 services/auth.getPhone 采信服务端 phoneMask，拒绝降级态。
 */
const assert = require('assert');
const http = require('node:http');
const path = require('path');
const root = path.join(__dirname, '..');
const runtime = require(path.join(root, 'cloudfunctions/_shared/runtime.js'));

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function run() {
  let pass = 0;
  const saved = process.env.BACKEND_AUTH_URL;

  try {
    // ── 1) 自有解密成功（bound + real），只回脱敏号 ──
    {
      const { server, port } = await listen((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            code: 0,
            data: {
              state: 'bound', phoneMask: '138****8888', countryCode: '86',
              degraded: false, source: 'real',
            },
          }));
        });
      });
      process.env.BACKEND_AUTH_URL = `http://127.0.0.1:${port}`;
      const r = await runtime.getPhoneNumber({ code: 'fake-onetime-code' });
      assert.strictEqual(r.code, undefined, '成功态不应带 code:503');
      assert.strictEqual(r.phoneMask, '138****8888', '采信服务端真值脱敏号');
      assert.strictEqual(r.countryCode, '86', 'countryCode 透传');
      assert.strictEqual(r.source, 'real', 'source:real');
      assert.strictEqual(r.degraded, false, '非降级');
      assert.ok(!('phone' in r), '自有解密绝不回传明文 phone（红线）');
      server.close();
      pass++;
    }

    // ── 2) 未认证降级 → 503，无 phone/phoneMask ──
    {
      const { server, port } = await listen((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          data: { state: 'auth_required', degraded: true, source: 'fixture' },
        }));
      });
      process.env.BACKEND_AUTH_URL = `http://127.0.0.1:${port}`;
      const r = await runtime.getPhoneNumber({ code: 'fake-onetime-code' });
      assert.strictEqual(r.code, 503, '未认证 code=503');
      assert.ok(/authentication required/i.test(r.message), 'auth_required 文案');
      assert.ok(!('phone' in r) && !('phoneMask' in r), '降级不泄漏 phone/phoneMask');
      server.close();
      pass++;
    }

    // ── 3) 伪造格式 phoneMask（不匹配 前3****后4）→ 拒绝，503 ──
    {
      const { server, port } = await listen((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          data: {
            state: 'bound', phoneMask: 'fake-mask', countryCode: '86',
            degraded: false, source: 'real',
          },
        }));
      });
      process.env.BACKEND_AUTH_URL = `http://127.0.0.1:${port}`;
      const r = await runtime.getPhoneNumber({ code: 'fake-onetime-code' });
      assert.strictEqual(r.code, 503, '非法脱敏号一律拒绝 503');
      assert.ok(!('phoneMask' in r), '不采信非法脱敏号');
      server.close();
      pass++;
    }

    // ── 4) 客户端 services/auth.getPhone 采信服务端 phoneMask，拒绝降级 ──
    {
      let received;
      global.wx = {
        cloud: {
          callFunction: function (opts) {
            received = opts;
            // 模拟云端返回的真实包络（自有解密路径）
            opts.success({ result: { code: 0, data: {
              phoneMask: '138****8888', countryCode: '86', source: 'real', degraded: false,
            } } });
          },
        },
      };
      delete require.cache[require.resolve(path.join(root, 'services/auth.js'))];
      const auth = require(path.join(root, 'services/auth.js'));
      const bound = await auth.getPhone('fake-onetime-code');
      assert.strictEqual(received.name, 'getPhoneNumber', '调用正确的云函数');
      assert.strictEqual(bound.state, 'bound', '采信服务端脱敏号 → bound');
      assert.strictEqual(bound.phoneMask, '138****8888', '客户端采用真值脱敏号');

      // 降级态必须拒绝
      global.wx.cloud.callFunction = function (opts) {
        opts.success({ result: { code: 0, data: {
          phoneMask: '138****8888', source: 'fixture', degraded: true,
        } } });
      };
      const degraded = await auth.getPhone('fake-onetime-code');
      assert.strictEqual(degraded.state, 'auth_required', '降级态不采信假脱敏号');
      delete global.wx;
      pass++;
    }
  } finally {
    if (saved === undefined) delete process.env.BACKEND_AUTH_URL;
    else process.env.BACKEND_AUTH_URL = saved;
  }

  console.log('test_phone_decrypt_fallback.js: PASS (' + pass + ' 组)');
}

run().catch((e) => {
  console.error('test_phone_decrypt_fallback.js: FAIL', e.message);
  process.exit(1);
});
