# dsh-plan-md 重构 Implementation Plan（阶段滚动）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans。每阶段：TDD → 自审 → check/test → 原子 commit → push（502 重试）→ CI 绿 → 用户审查后再进下一阶段。

**Goal:** 将 dsh-agent-md 重构为计划合同插件 dsh-plan-md（内容先行，改名最后）。

**Architecture:** 并行新建 src/plan/ 领域模块，复用 store/clock/verify/host/util 基础设施；旧入口在 S7 前保持不变，随时可回滚。

**Tech Stack:** TypeScript strict / NodeNext / Node 22 / node:test / node:crypto。

**Spec:** docs/superpowers/specs/2026-12-09-dsh-plan-md-design.md

## Global Constraints

- 零运行时依赖；strict 全开；中文注释。
- 每阶段结束 push 一次；CI（ubuntu+windows）必须绿。
- 不改旧 src/*.ts 行为，直到 S7 切换。
- 包名/仓库名在 S8 才改。

## 阶段划分

### S1 契约类型与规范化哈希
- Create: src/plan/types.ts, src/plan/contract.ts, tests/plan/contract.test.mjs
- 验收：哈希对顺序/空白稳定；手写正文计入；运行区不计入；权重/lock/假设/验收/范围/deps 变更改哈希；版本仅契约变更递增。
- Spec: §4.2.1

### S2 plan.md 格式层
- Create: src/plan/format.ts, tests/plan/format.test.mjs
- 验收：解析/序列化往返；托管标记；手写行保留并计入契约；w0 区/轻量记录区/变更记录区。
- Spec: §6.2/6.3

### S3 存储与 state.json
- Create: src/plan/store.ts, src/plan/paths.ts, tests/plan/store.test.mjs
- 验收：会话目录清洗（Windows 保留名/大小写/长度）；原子写+共用锁；读取记录绑定 planId/version/hash；assemblyStep 持久化；重启读取记录失效。
- Spec: §6.1/4.2.1

### S4 状态机 + 权重 + w0
- Create: src/plan/state.ts, src/plan/weights.ts, src/plan/lifecycle.ts, tests/plan/state.test.mjs
- 验收：完整转换矩阵+非法拒绝；批准版本绑定；w4 证据/锁；依赖排序；w0 观察/清理/tombstone/reopen；自修计数持久化。
- Spec: §4/§5

### S5 工具门禁
- Create: src/plan/tools.ts, src/plan/evidence.ts, src/plan/scope.ts, tests/plan/tools.test.mjs
- 验收：G01–G21 逐条；9 工具；批准 quote 校验；lite 门禁/冻结/累计；范围基线比对；证据 L1/L2/L3；子代理矩阵。
- Spec: §7/§9/§12.1

### S6 注入与宿主接线
- Create: src/plan/render.ts, src/plan/rules.ts, src/plan/index.ts, tests/plan/render.test.mjs
- 验收：折叠优先级；诊断落 state.json；假 ctx 全链路；probe profile headless 冒烟。
- Spec: §8/§11

### S7 切换 + legacy 导入 + CI/pack
- Modify: src/index.ts 入口切换；旧 format 保留为 legacy；CI 分层；npm pack 安装验证。
- 验收：真实 DSH 加载 plan-md；旧约束导入最高 w3；CI 全绿；pack 可安装。
- Spec: §10/§11

### S8 改名与发布（用户确认后）
- 包名 @thegu218/dsh-plan-md；仓库改名；旧包 deprecated；tag v0.1.0 + npm + 里程碑 Release。

## S1 详细任务

### Task 1: 契约哈希测试先行
- [ ] 写 tests/plan/contract.test.mjs（node:test），覆盖验收 8 组断言。
- [ ] 运行 node --test tests/plan/ 确认失败（模块不存在）。
- [ ] 实现 src/plan/types.ts + src/plan/contract.ts。
- [ ] npm run build && node --test tests/plan/ 全绿。
- [ ] npm run check 通过。
- [ ] 自审：对照 §4.2.1 规范化 6 条。
- [ ] commit + push + CI 核对。
