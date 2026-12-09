# dsh-plan-md

**给 DeepSeek Harness（DSH）用的执行合同插件。**

DSH 执行力太强：用户还没说清楚功能就开始动手，任务一口气做完，缺少分块验收。dsh-plan-md 把执行变成一份可核对的合同：

```text
先澄清 → 生成 plan.md 草案 → 用户批准 → 分块执行 → 每块自验对照计划 → 下一块或暂停
```

每个会话一份 `.planmd/<session-id>/plan.md`，用户可直接查看、修改；项目级约束共享于 `.planmd/project.md`。

## 核心规则

1. **任务前必读**：任何任务前必须 `planmd_read`；注入摘要不算已读。
2. **批准来自用户**：`planmd_approve` 校验真实用户原话 + 时序 + 计划版本；模型不能自批。
3. **一次一个活动块**：依赖满足才能启动；完成必须 `planmd_verify_chunk` 附证据。
4. **w4 用户主权**：用户明确强调的核心要求自动锁定，模型不能降权/解锁/删除。
5. **关键变更重批**：目标/约束/假设/验收/范围/依赖变更 → revising → 重新批准。
6. **用户临时变更**：立即暂停当前块，重新讨论修订计划。
7. **偏航检测**：范围合同 + 基线差量比对，越界暂停；非 git 降级警告。

## 权重

| 档 | 含义 |
| --- | --- |
| w4 | 用户明确核心要求（用户证据 + 自动锁） |
| w3 | 违反导致验收失败/严重损害（必须理由） |
| w2 | 明显返工/质量下降 |
| w1 | 偏好/润色/可延期 |
| w0 | 已完成待清理（默认观察 10 步，无回归后清理留 tombstone） |

## lite / full

- **full**：默认，澄清/批准/分块。
- **lite**：1–2 文件局部、明确、可逆、低风险小修改；免独立批准（用户原始指令为证据），但仍留最小记录；活动块存在时拒绝，累计影响文件 > 4 强制 full，验收写入后冻结。

## 证据分级

- **L1** 插件自证（diff/基线比对）→ 可 done。
- **L2** 插件执行白名单命令（exit code/输出）→ 可 done。
- **L3** 模型自报 → 只能 done-unverified，不得进 w0。

## 安装

要求 DSH + Node ≥ 22。

```bash
dsh plugin --profile desktop add @thegu218/dsh-plan-md
```

## 工具

`planmd_read / propose / approve / revise / update / start_chunk / verify_chunk / project_update / import_legacy`

子代理仅可 `planmd_read`；其余由父会话控制。

## 配置

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| memoryDir | .planmd | 存放目录（绝对路径忽略） |
| maxPromptChars | 0 | 注入预算，超限按 w4 > 当前块验收 > 阻塞问题 > 其余折叠 |
| completedRetentionSteps | 10 | w0 观察期（assemblyStep） |
| liteFileLimit | 4 | lite 累计影响文件上限 |
| allowVerify | false | 允许插件执行验收命令（非沙箱，仅信任项目开启） |
| verifyAllowlist | npm,node | 验收命令白名单 |
| verifyTimeoutMs | 30000 | 验收超时 |
| maxFileBytes | 262144 | 文件体积告警阈值 |

## 边界

- 第一版**不硬拦截** DSH 原生执行工具；未读计划/未批准就执行会被强提示纠正与事后检测。
- 不做类似插件兼容/集成/仲裁；执行权威以 plan.md 为准。
- 旧 dsh-agent-md 数据不自动读取；`planmd_import_legacy` 显式导入事实/约束（最高 w3）。
- 范围合同的「禁止动作」当前仅**文件删除**可自动检测（forbidden 含「删除文件」时生效）；其余语义动作（改公开 API、发布等）为提示级约束，靠强提示与人工核对。

## 开发

```bash
npm run build   # tsc
npm run check   # 类型检查
npm test        # 52 项 plan 测试（node:test）
```

设计稿：`docs/superpowers/specs/2026-12-09-dsh-plan-md-design.md`（已定版）。架构：[ARCHITECTURE.md](./ARCHITECTURE.md)（v1.0.0 实现结构）。

## 许可

MIT，见 [LICENSE](./LICENSE)。
