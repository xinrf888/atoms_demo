# 明线（Openline）

把 AI 团队的过程，做成看得懂、改得了、能验收的界面。

- 需求文档：`docs/requirements.md`
- 技术架构文档：`docs/architecture.md`
- 决策记录：`docs/adr/`

## 本地开发

```bash
pnpm install
cp .env.example .env.local   # 填入模型配置
pnpm dev                     # http://localhost:3000
```

## 检查

```bash
pnpm check                   # 类型检查、lint、测试
```
