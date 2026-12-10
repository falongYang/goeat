# goeat v1.4 发布交接清单（R1–R4 全阶段）

> 生成时间：2026-12-10 · 口径源：`CONTRACT.md` v1.4（FROZEN-for-parallel-dev）
> 本清单区分五个验收层级：本地 → 仓库 → 云端 → 代码包 → 平台。每层只陈述已验证事实，未验证项明确标注「待操作」。

---

## 1. 版本基线
| 项 | 值 |
|---|---|
| AppID | `wxdeababf4e98c7ed8` |
| 云环境 ID | `cloud1-d3gzwwnnub56d09f9` |
| 仓库 | `https://github.com/falongYang/goeat`（PUBLIC） |
| 分支 | `main` |
| 开发提交 | `fe62234` feat(v1.4)：119 文件，+16969/−574 |
| 文档提交 | `7e12bcc` docs：发布状态更新 |
| 代码包版本 | `v1.4.0`（131.7 KB / 134836 Byte） |

## 2. 本地验证（已通过）
- 7 套回归：`test_auth_nav_wiring` / `test_contract` / `test_entity` / `test_pricing` / `test_services_v13` / `test_shim_cloud_parity` / `test_v14_acceptance` —— **全 PASS**。
- shim↔cloud 9 组对拍：**全 PASS**（comparePrices / toggleFavorite / getAnalytics 等口径一致）。
- `node cloudfunctions/generate.js` 幂等：生成前后 diff 完全一致；22 个云函数 `node --check` 全过。
- 全局 WXML 扫查：14 页 **0 缺失 handler**；3 处 `<input>` 为自闭合误报，非缺陷。
- 云服务冒烟：16 项 ALL PASSED；6 个新 handler 冒烟 12/12。

## 3. 仓库（已推送）
- `fe62234`、`7e12bcc` 均已推送至 `origin/main`。
- 注：本环境访问 GitHub 需走本地代理 `http://127.0.0.1:7897`（直连 443 超时、ICMP 通）。

## 4. 云端（已部署并回读）
- **22 个云函数全量部署**：6 新建 + 16 runtime 刷新，构建包均成功。
- 6 个新建函数回读状态：`searchMerchants` / `getFavorites` / `trackEvent` / `checkContent` / `getPriceWatchList` / `getAnalytics` —— 均 `Active`，运行时 `Nodejs16.13`，timeout 3s。
- 部署过程中命中一次腾讯云「Creating 暂态」报错（新建函数首次部署时被异步创建流程占用），按 SOP 等待状态稳定后重试成功，**非代码错误**。
- CLI 上传时偶发「wait IDE port timeout」（renderer 编译期暂态），等待端口恢复后重试成功。

## 5. 代码包（已上传）
- `v1.4.0` 经微信开发者工具 CLI `upload` 上传成功（体验版/开发版），AppID 校验正确。
- CLI 只能上传体验版/开发版，**不能替代公众平台审核发布**。

---

## 6. 待 lead / 用户操作（CLI 无法代劳）

### 6.1 正式版上线（需人工）
- 在微信公众平台（mp.weixin.qq.com）提交审核，审核通过后发布正式版。
- 提审前建议在体验版做一次真机走查（转盘动画、领券授权、比价、搜索/收藏/分享/降价提醒）。

### 6.2 生产持久化（可选，需决策）
当前线上默认走**内存 store**（同进程有效，冷启动/多实例不共享）。开启云数据库持久化需部署方执行以下步骤（骨架已预留，不自动开启）：
1. 为相关云函数配置环境变量 `CLOUD_DB_ENABLED=true`；
2. 云开发环境创建同名集合：`priceCache`、`claimStore`、`watchStore`、`historyStore`、`favoriteStore`、`entityStore`、`claimRequestStore`、`mergeDecisionStore`、`analyticsStore`；
3. 对应函数 `package.json` 增加 `wx-server-sdk` 依赖并重新部署；
4. 冷启动后如需读回历史数据，在入口 `await <store>.hydrate()`（默认不自动调用）。
- 说明：`runtime.js` 采用「内存为同步真值 + 异步 best-effort 写穿」，任何写穿失败静默降级内存，不改变任何 handler 的同步返回结构。

### 6.3 内容安全 msgSecCheck（可选，需决策）
- `checkContent` 当前默认返回 `{pass:true, degraded:true}`，不阻断业务。
- 开启真实内容审查需：环境变量 `MSG_SEC_CHECK_ENABLED=true` + 云函数具备 `cloud.openapi.security.msgSecCheck` 调用权限（公众平台内容安全接口权限）+ 重新部署。

---

## 7. 回滚方案
- 代码包：公众平台可回退到上一体验版；本地可用 `git revert fe62234` 生成反向提交。
- 云函数：`git checkout 8ea5298 -- cloudfunctions/` 后用 CLI 按 `--names` 重新部署上一版 16 个函数（6 个新建函数需单独下线）。
- 数据：内存 store 无持久数据；若已开启持久化，回滚前先备份对应云数据库集合。

## 8. 边界声明
- 本地测试、云函数部署、代码包上传、GitHub 推送均为可验证的**交付边界**，**均不等同于线上正式版已发布**。
- 线上新功能以公众平台审核发布后的真机复验为最终结论。
