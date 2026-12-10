# goeat 测试套件

## 运行（全量回归门禁）
```bash
cd /Users/loganyang/project_idea/goeat
node tests/test_pricing.js             # 比价公式（券后价/最优价/省钱账本/stale/needsCheck）
node tests/test_entity.js              # 商家实体去重口径（强标识/弱标识/阈值带）
node tests/test_contract.js            # 冻结契约一致性（版本/AppID/15 云函数/10 页/6 夹具）
node tests/test_services_v13.js        # v1.3 服务层（auth/providers/track/nav）
node tests/test_auth_nav_wiring.js     # 身份与导航接线
node tests/test_shim_cloud_parity.js   # 离线 shim ↔ 云端 handler 逐接口对拍（9 组）
node tests/test_v14_acceptance.js      # v1.4 全阶段门禁（契约/页面/云函数/令牌/导航/埋点/夹具）
```

## 口径来源
`CONTRACT.md` 是唯一口径源；测试独立于实现复算契约公式，防止实现与契约漂移。
- §1–§7：v1.4 冻结口径（身份/领券/收藏权威口径、shim↔云对拍、去重权重、设计令牌）
- §8：v2.0 登录体系 / 渠道授权状态机 / 定位 / 真实商家代理 + B 线审计缺陷清单 + 未决项
- §9：v2.0 自有后端服务契约（price-service / merchant-service / be-extra）

## v2.0 集成验收补充（由 lead 在 6 个 agent 全部交付后编写并运行）
集成测试须按契约冻结签名编写，交付前不预设实现细节；覆盖以下门禁：
- **云函数层（cloudfunctions/**）**：`node --check` 全通过；`generate.js` 回读 21 个 index.js `DRIFT:NONE`；
  §8.5 七个新 handler（getPhoneNumber/bindPhone/getProfile/channelAuthState/startChannelAuth/reverseGeocode/merchantProxy）
  导出存在且降级路径带 `source` / `auth_required`；B 线 7 条缺陷修复对拍。
- **服务/工具层（services/** + utils/**）**：`utils/entity.js` 与 §7.4 `computeConfidence` 逐字段对齐
  （强标识 0.919 封顶 / diceCoefficient / decision 枚举）；shim 各分支返回结构与云端一致、
  `source` 标识正确、无伪造 bindings；`claimCoupons` 幂等；`comparePrices` 去 `rating`。
- **页面层（pages/**）**：JS `node --check` 全通过；WXML 标签平衡、handler 全定义；导航全经 nav.js；
  三态齐全；无硬编码主题色；P1-1 分享入口传 id + `activeMerchant` 落地。
- **后端服务（backend/**）**：三服务 `node --check` 全通过；`/health` 可达；核心接口按 §9.3/§9.4 curl 验证；
  `source:'real'|'fixture'` 强制、降级标 `degraded:true`；无明文凭据、无伪造真实数据；三写域 git status 互不重叠。
- **微信开发者工具**：导入项目后编译、预览、真机（微信认证完成后测 getPhoneNumber）。

## 未决项（阻断真实链路，不阻断骨架交付；见 CONTRACT §8.8）
1. 自有后端 API 地址、鉴权、接口文档（用户提供）
2. 微信认证进度（getPhoneNumber 真机依赖）
3. 手机号↔openid 绑定关系权威存储位置
