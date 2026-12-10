# goeat · 今天吃什么（微信小程序版）

基于 sufood 原型的微信小程序实现，主色「橙意决策」(#FF6B35)。v1.2 新增商家体系与多平台来源聚合去重；v1.3 统一身份/跳转服务层、页面状态三态、三方只读降级适配层。

## 基本信息
- AppID：`wxdeababf4e98c7ed8`
- 工程目录：`/Users/loganyang/project_idea/goeat`
- 仓库：`https://github.com/falongYang/goeat`（PUBLIC）
- 部署：微信云开发（云函数根目录 `cloudfunctions/`）
- 云环境 ID：`cloud1-d3gzwwnnub56d09f9`（`app.js globalData.chainId`，2026-12-10 确认）

## 快速开始
1. 微信开发者工具 → 导入项目 → 选择本目录 → AppID 填上述值。
2. 若未配置云环境，`services/cloud.js` 自动降级读 `data/fixtures/` 内联数据，页面可完整离线体验。
3. 配置云环境：在 `app.js` 把 `chainId` 改为真实环境 ID，并部署 `cloudfunctions/` 下全部云函数。
4. 测试：`node tests/test_pricing.js`、`node tests/test_entity.js`、`node tests/test_contract.js`、`node tests/test_services_v13.js`、`node tests/test_auth_nav_wiring.js`。

## 功能
- 转盘决策：Canvas 2D 扇区 + 旋转动画，按场景/分类筛选候选，中选商家弹窗（详情/比价/再来一次）。
- 商家：列表（分页 20）/详情（评分/营业/来源/平台入口/导航/收藏）/筛选（人数/预算/半径/评分）。
- 比价：5 渠道固定顺序、券后价对比、最优价标星、省钱账本、stale/needsCheck 提示。
- 卡包：自动领券三条件（openid/开关/渠道授权）+ 幂等领券。
- **v1.2 商家体系**：商家认领（pending_review）、平台入口绑定（白名单 URL + pending_verify）、多平台来源聚合去重（强标识 licenseNo/phone 自动合并、弱标识加权评分、≥0.92 自动、0.70–0.92 人工裁决冻结、<0.70 不合并）、mergedFrom 审计 + splitEntity 回滚。
- **v1.3 服务层与交互**：统一 auth（getOpenid 云函数 + 5 分钟缓存 + mock 降级）、统一 nav 跳转封装、页面 loading/empty/error 三态与重试、三方平台只读适配层（无凭据→「暂无数据」，零未授权请求）。

## 目录结构
```
app.js / app.json / app.wxss       # 小程序入口与全局样式
pages/                             # 页面（转盘/商家/筛选/我的/比价/卡包/理由/认领/来源）
services/                          # 云调用封装 + 离线 shim + auth + util（由 shared-utils 实现）
utils/entity.js                    # 实体解析算法
cloudfunctions/                    # 16 个云函数（Node.js，含 v1.3 getOpenid）
data/fixtures/                     # 冻结测试夹具（只读）
tests/                             # 口径回归测试
CONTRACT.md                        # 冻结契约（v1.3，唯一口径源）
docs/v1.2提案-商家体系与多平台聚合去重.md  # 设计提案（sufood 目录）
```

## 口径与约定
详见 `CONTRACT.md`。核心：服务端重算真值；响应包络 `{code:0,data}`；深链仅白名单 5 域名；敏感字段脱敏；误合并 > 漏合并；合并可审计回滚。

## 发布状态
- [x] 云环境已确认：`cloud1-d3gzwwnnub56d09f9`；**22 个云函数已全量部署**（2026-12-10，v1.4 含 6 个新建：searchMerchants/getFavorites/trackEvent/checkContent/getPriceWatchList/getAnalytics，状态均 Active）。
- [x] 代码包 **v1.4.0 已通过 CLI upload 上传**（体验版/开发版，131.7 KB；正式上线需在公众平台提交审核）。
- [x] v1.4 R1–R4 全阶段开发完成并已提交 GitHub（`fe62234`，7 套测试全绿、shim/cloud 9 组对拍 PASS、全局 WXML 0 缺失 handler）。
- [ ] 正式版发布：需在微信公众平台提交审核（CLI 无法代劳，需 lead/用户在 MP 后台操作）。
- [ ] 生产持久化 `CLOUD_DB_ENABLED=true` 与内容安全 `msgSecCheck` 凭据：需 lead/用户决策并配置（当前默认内存 store + 内容审查降级 pass）。
