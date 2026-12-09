# M0 宿主探测 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在真实 DSH 上验证插件加载、历史证据读取与 CI 可行性，产出 M1 开工决策。

**Architecture:** 只读探测 + 隔离 probe profile；不改现有源码，不写用户会话。探测结论写入 PROBE-PLAN.md（本地保留，gitignore）。

**Tech Stack:** DSH headless CLI、@electron/asar（仅探测期 npx）、Node 22。

**Spec:** docs/superpowers/specs/2026-12-09-dsh-plan-md-design.md §8.1/§11.4/M0

## Global Constraints

- 不修改 src/ 现有代码；探测脚本放临时目录。
- 不读取/打印凭证明文；不写用户现有会话。
- probe profile 命名 planmd-probe，探测后可删除。
- 每任务结束提交探测记录（若产生文档变更）。

---

### Task 1: 读取 headless CLI 入口，确认 profile 隔离方式

**Files:**
- Read: D:/DSHraness/resources/app.asar 内 dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js
- Create: 临时目录 %TEMP%/dsh-planmd-probe/cli.js（提取副本）

- [x] **Step 1: 提取 cli.js**

Run: `npx --yes @electron/asar extract-file "D:/DSHraness/resources/app.asar" "dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"`
Expected: 当前目录生成 cli.js；移动到 %TEMP%/dsh-planmd-probe/。

- [x] **Step 2: 确认 DSH_HOME / profile 解析**

Run: `rg -n "DSH_HOME|profiles|from-default-profile|headless" %TEMP%/dsh-planmd-probe/cli.js`
Expected: 找到 profile 目录解析逻辑；记录是否支持 DSH_HOME 环境变量隔离。

- [x] **Step 3: 记录结论到 PROBE-PLAN.md §1**

### Task 2: 创建隔离 probe profile 并安装本地插件

**Files:**
- Create: $DSH_HOME/profiles/planmd-probe/（或隔离 DSH_HOME 下）

- [x] **Step 1: 从 headless 模板创建 profile**

Run: `& 'D:/DSHraness/resources/runtime/cli/bin/dsh.cmd' --profile planmd-probe --from-default-profile headless --dump-config`
Expected: 生成 profile 并输出组合配置；若失败，记录错误并改用手工创建 package.json。

- [x] **Step 2: 安装本地插件链接**

Run: `& 'D:/DSHraness/resources/runtime/cli/bin/dsh.cmd' plugin --profile planmd-probe add 'link:D:/deepseek_harness/dsh-agent-md'`
Expected: package.json 出现 dsh-agent-md link 依赖。

- [x] **Step 3: 确认 patch 组合含 agent-md**

Run: `& '.../dsh.cmd' --profile planmd-probe --dump-config | rg 'agent-md'`
Expected: 配置树含 agent-md 插件行。

### Task 3: 真实 headless 运行，验证插件加载与项 7 历史读取

**Files:**
- Read: probe 运行 stderr 诊断

- [x] **Step 1: 跑一个最小合成任务**

Run: `& '.../dsh.cmd' --profile planmd-probe --json "回复 ok，不要调用任何工具"`
Expected: 运行成功；stderr/事件流出现 dsh-agent-md 诊断日志。

- [x] **Step 2: 核对项 7 活体证据**

Expected: 日志含“读到 N 条历史事件 / M 字对话文本（相关性/隐式引用生效）”或明确降级原因。记录到 PROBE-PLAN.md §3。

- [x] **Step 3: 若模型调用不可用，记录降级路径**

Expected: 明确 PR CI 能否不依赖真实模型；给出 B/A 决策输入。

### Task 4: 用户证据事件结构可行性

**Files:**
- Read: probe 会话事件或 session.v4 存储

- [x] **Step 1: 确认 user/message 事件含 content[].text**

Expected: 与 PROBE.md §5 一致；approve/w4 quote 校验可基于 snapshotEvents 构造。

- [x] **Step 2: 记录 CI 夹具可行性结论**

### Task 5: 汇总探测报告与 M1 开工决策

**Files:**
- Create: PROBE-PLAN.md（本地保留）

- [x] **Step 1: 写结论：加载/历史/CI B-A 可行性**
- [x] **Step 2: 明确 M1 go/no-go 与风险**
- [x] **Step 3: 提交（若 PROBE-PLAN.md 入库则先调整 gitignore；默认本地保留不提交）**
