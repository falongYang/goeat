#!/usr/bin/env node
/**
 * 页面静态完整性门禁（lead 独占写域 tests/）。
 * 用途：多 agent 并行改页面后的集成验收，检查：
 *   1. 所有页面 .js 语法（node --check）
 *   2. 所有页面 .wxml 标签栈平衡
 *   3. WXML 上绑定的 bind/catch handler 在同名 .js 中均有定义
 *   4. 页面 .js 内无 wx.navigateTo/switchTab/redirectTo/reLaunch 直跳（须走 services/nav.js）
 *   5. 报告 .wxss 中的硬编码颜色/字号（报告项，不作为硬门禁，避免既有代码误报）
 *
 * 退出码：有硬失败则 1，否则 0。报告项不计入失败。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PAGES = path.join(ROOT, 'pages');
const failures = [];
const reports = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : [p];
  });
}

const all = walk(PAGES);
const jsFiles = all.filter((f) => f.endsWith('.js')).sort();
const wxmlFiles = all.filter((f) => f.endsWith('.wxml')).sort();
const wxssFiles = all.filter((f) => f.endsWith('.wxss')).sort();
const rel = (f) => path.relative(ROOT, f);

// 1. node --check
for (const f of jsFiles) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
  } catch (e) {
    failures.push(`${rel(f)} node --check 失败: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
  }
}
console.log(`[js-syntax] ${jsFiles.length} 文件检查完成`);

// 2. WXML 标签栈平衡 + 3. handler 绑定
const EVENT_RE = /\b(?:bind|catch)[:]?([a-zA-Z][\w:-]*)\s*=\s*"([^"]+)"/g;
for (const f of wxmlFiles) {
  const s = fs.readFileSync(f, 'utf8');

  // 标签栈。自闭合 / void 元素不入栈；闭合匹配用 raw.indexOf('</')===0（/^\// 会误判属性里的斜杠）
  const tagRe = /<\/?([a-zA-Z][\w-]*)/g;
  let m;
  const stack = [];
  let balanced = true;
  while ((m = tagRe.exec(s))) {
    const raw = m[0];
    if (raw.indexOf('</') === 0) {
      const name = raw.slice(2);
      if (stack[stack.length - 1] === name) stack.pop();
      else {
        failures.push(`${rel(f)} 标签闭合错位: </${name}> 但栈顶为 ${stack[stack.length - 1]}`);
        balanced = false;
        break;
      }
    } else {
      // 找到该标签的 '>' 位置（简单扫描，属性值内的 '>' 在本项目 WXML 中不存在）
      const gt = s.indexOf('>', m.index);
      if (gt < 0) break;
      const selfClose = /\/\s*$/.test(s.slice(m.index, gt));
      if (!selfClose) stack.push(m[1]);
    }
  }
  if (balanced && stack.length) {
    failures.push(`${rel(f)} 标签未闭合: ${stack.join(',')}`);
  }

  // handler 绑定必须存在于同名 js
  const js = fs.readFileSync(f.replace(/\.wxml$/, '.js'), 'utf8');
  let hm;
  const seen = new Set();
  while ((hm = EVENT_RE.exec(s))) {
    const name = hm[2].trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const declared = new RegExp(`(^|[\\s,{])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[:(]`).test(js);
    if (!declared) failures.push(`${rel(f)} handler "${name}" 在同名 .js 中未定义`);
  }
}
console.log(`[wxml] ${wxmlFiles.length} 文件标签/绑定检查完成`);

// 4. 禁止直跳
const DIRECT_NAV = /wx\.(navigateTo|switchTab|redirectTo|reLaunch)\s*\(/;
for (const f of jsFiles) {
  s: {
    const s = fs.readFileSync(f, 'utf8');
    s.split('\n').forEach((line, i) => {
      if (DIRECT_NAV.test(line)) failures.push(`${rel(f)}:${i + 1} 直接跳转（须走 services/nav.js）: ${line.trim()}`);
    });
  }
}
console.log('[nav] 直跳检查完成');

// 5. 报告项：真正的硬编码颜色/字号（var(--x, #fallback) 属于合规令牌用法，不算硬编码）
function stripVarFallbacks(line) {
  // 去掉 var(...) 整体（含嵌套），剩下的 #hex / font-size:<n>rpx 才是裸硬编码
  let out = line;
  let prev;
  do {
    prev = out;
    out = out.replace(/var\([^)]*\)/g, '');
  } while (out !== prev);
  return out;
}
for (const f of wxssFiles) {
  const s = fs.readFileSync(f, 'utf8');
  s.split('\n').forEach((line, i) => {
    const bare = stripVarFallbacks(line);
    if (/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/.test(bare) || /font-size:\s*\d+rpx/.test(bare)) {
      reports.push(`${rel(f)}:${i + 1} ${line.trim()}`);
    }
  });
}

console.log('\n=== 结果 ===');
if (reports.length) {
  console.log(`[报告-非门禁] 硬编码颜色/字号 ${reports.length} 处（前 20 条）:`);
  reports.slice(0, 20).forEach((r) => console.log('  ' + r));
}
if (failures.length) {
  console.log(`\n[FAIL] ${failures.length} 项:`);
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('\n[PASS] 页面静态完整性门禁全部通过');
