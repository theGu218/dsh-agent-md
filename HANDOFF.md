# dsh-plan-md 交接文档

日期：2026-12-09
状态：S1–S8 完成，v0.1.0 已发布；剩余手动动作与优化项见下。

## 1. 项目现状

- 项目由 dsh-agent-md（会话记忆插件）重构为 **dsh-plan-md（执行合同插件）**。
- npm：`@thegu218/dsh-plan-md@0.1.0` 已发布；旧包 `@thegu218/dsh-agent-md` 已 deprecated。
- tag：`plan-md-v0.1.0`（旧项目占用过 v0.1.0，新 tag 统一加 `plan-md-` 前缀）。
- CI：GitHub Actions ubuntu+windows 全绿；测试 = 52 项 plan（node:test）+ 146 项旧冒烟。
- 入口：`dist/index.js` 导出 plan 插件（name=dsh-plan-md，工具 planmd_*，目录 .planmd/）。
- 旧实现保留于 `src/legacy-index.ts`，旧冒烟跑它防回归；`src/plan/legacy.ts` 负责旧数据导入。

## 2. 必读文档（按优先级）

1. `AGENTS.md` —— 项目指令：任务前必读设计稿。
2. `docs/superpowers/specs/2026-12-09-dsh-plan-md-design.md` —— **已定版设计稿（唯一权威）**，含三轮评审修订与修订记录。
3. `docs/superpowers/plans/2026-12-09-plan-md-refactor.md` —— S1–S8 阶段计划。
4. `docs/superpowers/plans/2026-12-09-m0-host-probe.md` + 本地 `PROBE-PLAN.md`（gitignore）—— M0 宿主探测结论。
5. README / CHANGELOG / ARCHITECTURE（ARCHITECTURE 仍是旧版描述，待优化）。

## 3. 代码结构

`src/plan/` 16 模块：types / contract / format / paths / store / state / weights / lifecycle / evidence / scope / tools / plan-host / render / rules / index / legacy。
复用旧 `util.ts`（有界 Map）、`verify.ts`（白名单命令）。

关键机制：
- 契约区/运行区分离；planHash 只覆盖契约区（w0 块除外），状态迁移不失效批准。
- 读取记录只认 planmd_read，进程重启失效；assemblyStep 持久化于 state.json。
- 批准校验真实用户原话 + 时序 + 版本；w4 必须用户证据且自动锁。
- 范围合同 + git 基线差量比对；非 git 降级 unverified。
- 证据 L1/L2/L3；纯 L3 只能 done-unverified，不进 w0。
- w0 观察期默认 10 步，清理留 tombstone；w4/lock 不自动删。
- lite：活动块排斥、累计文件 >4 强制 full、验收冻结。
- 子代理仅 planmd_read。

## 4. 约定

- 原子小 commit；每版 tag + npm publish；GitHub Release 只发里程碑。
- git 推送遇 502/52/空回复要重试，并核对远端与本地一致。
- 先讨论设计确认再实现；一小块一小块做，做完自审 + 提交推送 + CI，再继续。
- 设计稿改动需自审（残留扫描/编号/一致性）并提示用户评审。
- 始终简体中文回复。

## 5. 剩余手动动作（无权限工具，需用户操作）

1. GitHub 仓库改名 dsh-agent-md → dsh-plan-md（Settings）。改后更新本地 remote URL 与 package.json repository 字段。
2. 里程碑 Release：基于 plan-md-v0.1.0，标题建议 `dsh-plan-md v0.1.0 — 执行合同插件首发`。
3. 本机 desktop profile 切换（可选）：
   ```powershell
   dsh plugin --profile desktop remove dsh-agent-md
   dsh plugin --profile desktop add @thegu218/dsh-plan-md
   ```

## 6. 优化 backlog（不阻塞使用）

- CI 方案 B：确定性测试 provider + headless E2E（当前为 A 底线 + 发布前真实 E2E）。
- 相关性排序接入注入（orderReadyChunks 的 relevance 参数未接线）。
- lite 记录自验路径接 verify_chunk。
- 诊断可观测性增强（logger info 不落盘，考虑写 state.json.diag）。
- ARCHITECTURE.md 更新为 plan-md 结构。

## 7. 探测环境与方法（可复用）

- DSH CLI：`D:/DSHraness/resources/runtime/cli/bin/dsh.cmd`。
- 隔离：`$env:DSH_HOME = "$env:TEMP/dsh-planmd-home"`；已有 profiles：planmd-probe（link 本仓库）、planmd-pack（tarball 安装）。
- 凭证：从 `~/.dsh/.credentials.yaml` 的 refs.DEEPSEEK_API_KEY 提取到环境变量，**不要回显明文**。
- headless 会话存储只落 header，事件不持久化；验证工具注册要让模型实际调用。
- asar 提取：`npx @electron/asar extract-file <app.asar> <路径用反斜杠>`。

## 8. 踩过的坑（勿重复）

- DSH tools.register 强制要求 output.render 函数，缺失则静默不注册。
- 工具执行上下文取 exec.agent，不是 exec 本身。
- 范围比对必须用基线差量，否则启动前已存在的脏文件误报越界。
- 自修计数要持久化（rt.repairs + md repairs=N），否则读盘归零。
- w0 降权/清理不能改契约哈希，否则外部修改检测自锁。
- npm 新包发布后有 staging 延迟（短暂 404/409），等待即可，勿重复发布。
- 探针进程清理时按 Name 过滤，避免命令行自匹配杀掉自身 shell。

## 9. 常用命令

```powershell
npm run check / npm test / npm run build
npm publish            # prepublishOnly 自动 build
git push origin main --tags   # 失败重试并核对
```
