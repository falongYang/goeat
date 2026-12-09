# goeat · 今天吃什么（微信小程序版）

基于 sufood 原型的微信小程序实现，主色「橙意决策」(#FF6B35)。v1.2 新增商家体系与多平台来源聚合去重。

## 基本信息
- AppID：`wxdeababf4e98c7ed8`
- 工程目录：`/Users/loganyang/project_idea/goeat`
- 仓库：`https://github.com/falongYang/goeat`（PUBLIC）
- 部署：微信云开发（云函数根目录 `cloudfunctions/`）
- 云环境 ID：`goeat-env`（`app.js globalData.chainId`，交付前由 lead 用真实环境 ID 替换）

## 快速开始
1. 微信开发者工具 → 导入项目 → 选择本目录 → AppID 填上述值。
2. 若未配置云环境，`services/cloud.js` 自动降级读 `data/fixtures/` 内联数据，页面可完整离线体验。
3. 配置云环境：在 `app.js` 把 `chainId` 改为真实环境 ID，并部署 `cloudfunctions/` 下全部云函数。
4. 测试：`node tests/test_pricing.js`、`node tests/test_entity.js`。

## 功能
- 转盘决策：Canvas 2D 扇区 + 旋转动画，按场景/分类筛选候选，中选商家弹窗（详情/比价/再来一次）。
- 商家：列表（分页 20）/详情（评分/营业/来源/平台入口/导航/收藏）/筛选（人数/预算/半径/评分）。
- 比价：5 渠道固定顺序、券后价对比、最优价标星、省钱账本、stale/needsCheck 提示。
- 卡包：自动领券三条件（openid/开关/渠道授权）+ 幂等领券。
- **v1.2 商家体系**：商家认领（pending_review）、平台入口绑定（白名单 URL + pending_verify）、多平台来源聚合去重（强标识 licenseNo/phone 自动合并、弱标识加权评分、≥0.92 自动、0.70–0.92 人工裁决冻结、<0.70 不合并）、mergedFrom 审计 + splitEntity 回滚。

## 目录结构
```
app.js / app.json / app.wxss       # 小程序入口与全局样式
pages/                             # 页面（转盘/商家/筛选/我的/比价/卡包/理由/认领/来源）
services/                          # 云调用封装 + 离线 shim + auth + util（由 shared-utils 实现）
utils/entity.js                    # 实体解析算法
cloudfunctions/                    # 15 个云函数（Node.js）
data/fixtures/                     # 冻结测试夹具（只读）
tests/                             # 口径回归测试
CONTRACT.md                        # 冻结契约（v1.2，唯一口径源）
docs/v1.2提案-商家体系与多平台聚合去重.md  # 设计提案（sufood 目录）
```

## 口径与约定
详见 `CONTRACT.md`。核心：服务端重算真值；响应包络 `{code:0,data}`；深链仅白名单 5 域名；敏感字段脱敏；误合并 > 漏合并；合并可审计回滚。

## 待办（发布前）
- [ ] 用微信开发者工具扫码重新登录（IDE 当前登录态过期，`cloud env list` 报 code 10）。
- [ ] 创建/确认云环境并把 `app.js chainId` 换成真实 ID。
- [ ] 上传全部云函数。
- [ ] CLI upload 发布小程序端（`cli upload --version <ver> --desc <desc>`）。
