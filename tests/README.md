# goeat 测试套件

## 运行
```bash
cd /Users/loganyang/project_idea/goeat
node tests/test_pricing.js      # 比价公式（券后价/最优价/省钱账本/stale/needsCheck）
node tests/test_entity.js       # 商家实体去重口径（强标识/弱标识/阈值带）
node tests/test_contract.js     # 冻结契约一致性（版本/AppID/15 云函数/10 页/6 夹具）
```

## 口径来源
`CONTRACT.md` 是唯一口径源；测试独立于实现复算契约公式，防止实现与契约漂移。

## 集成阶段补充（由 QA 智能体/lead 完成）
- services/cloud.js 离线 shim 的 callFunction 各分支返回结构
- utils/entity.js 与云函数去重结果一致性
- 页面 .js 语法（node --check）
- 微信开发者工具编译（导入项目后预览）
