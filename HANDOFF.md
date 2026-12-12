# dsh-plan-md 交接文档

日期：2026-12-09（v1.0.0 发布更新）
状态：v1.3.1 已发布（止血热修：缓存隔离/w0 同步/partial 重启/范围 4 盲区/验收防呆/往返/损坏关闭/规范化，93 测试 + 真机 E2E）。剩余增强见 §6。

## 1. 项目现状

- 项目由 dsh-agent-md（会话记忆插件）重构为 **dsh-plan-md（执行合同插件）**。
- npm：`@thegu218/dsh-plan-md@1.3.1` 已发布；旧包 `@thegu218/dsh-agent-md` 已 deprecated。
- tag：`plan-md-v1.3.1`（新 tag 统一加 `plan-md-` 前缀）；里程碑 GitHub Release：v1.0.0 / v1.1.0 / v1.2.0 / v1.3.0（1.0.1、1.3.1 补丁版不发 Release）。
- 仓库已改名 `theGu218/dsh-plan-md`；本地 remote、package.json repository/homepage/bugs、package-lock 均已同步。
- CI：GitHub Actions ubuntu+windows 全绿；测试 = 52 项 plan（node:test）。
- 入口：`dist/index.js` 导出 plan 插件（name=dsh-plan-md，工具 planmd_*，目录 .planmd/）。
- **旧实现已于 1.0.0 退役**：legacy-index 与 clock/host/render/rules/scoring/store/tools 已删，旧冒烟移除；保留 `src/format.ts` + `src/types.ts`（import_legacy 必需）与 `src/util.ts` + `src/verify.ts`（新实现复用）。
- 1.0.1 修复空 quote / manual 伪造 / 无锁写；1.1.0 修复时序量纲 / 状态机接线 / lite 统计 / reopen，并补 diag 与真实宿主 E2E 证据。CHANGELOG [1.0.0] Known issues 所列缺口均已闭合。

## 2. 必读文档（按优先级）

1. `AGENTS.md` —— 项目指令：任务前必读设计稿。
2. `docs/superpowers/specs/2026-12-09-dsh-plan-md-design.md` —— **已定版设计稿（唯一权威）**。
3. `docs/superpowers/specs/2026-12-09-v1.0.x-fix-proposals.md` —— 修复与优化方案讨论稿（待评审，未定版）。
4. `docs/superpowers/plans/2026-12-09-plan-md-refactor.md` + `2026-12-09-m0-host-probe.md` + 本地 `PROBE-PLAN.md`（gitignore）—— 实施计划与 M0 探测结论。
5. README / CHANGELOG / ARCHITECTURE（已重写为 plan-md 结构）。

## 3. 代码结构

`src/plan/` 16 模块：types / contract / format / paths / store / state / weights / lifecycle / evidence / scope / tools / plan-host / render / rules / index / legacy。
复用旧基础设施：format.ts + types.ts（旧格式解析，仅供导入）、util.ts（有界 Map）、verify.ts（白名单命令）。

关键机制：
- 契约区/运行区分离；planHash 只覆盖契约区（w0 块除外），状态迁移不失效批准。
- 读取记录只认 planmd_read，进程重启失效；assemblyStep 持久化于 state.json。
- 批准校验真实用户原话 + 时序 + 版本；w4 必须用户证据且自动锁。
- 范围合同 + git 基线差量比对；非 git 降级 unverified。
- 证据 L1/L2/L3；纯 L3 只能 done-unverified，不进 w0。
- w0 观察期默认 10 步，清理留 tombstone；w4/lock 不自动删。
- lite：活动块排斥、累计文件 >4 强制 full、验收冻结。
- 子代理仅 planmd_read。
- ✅ 原门禁缺口已全部闭合（1.0.1 + 1.1.0）；1.2.0 补 A+B 就绪门槛/只读体检/反催。E2E 证据见 docs/evidence/（1.1.0 与 1.2.0）；复现脚本 tools/e2e/host-e2e.mjs；配套软约束模板 docs/templates/AGENTS-for-dsh.md。

## 4. 约定

- 原子小 commit；每版 tag + npm publish；GitHub Release 只发里程碑。
- git 推送遇 502/52/空回复要重试，并核对远端与本地一致。
- 先讨论设计确认再实现；一小块一小块做，做完自审 + 提交推送 + CI，再继续。
- 设计稿改动需自审（残留扫描/编号/一致性）并提示用户评审。
- 始终简体中文回复。

## 5. 手动动作状态

1. ✅ GitHub 仓库改名 + 本地 remote + package.json + lock 同步（1.0.0 完成）。
2. ✅ 里程碑 Release：plan-md-v1.0.0。
3. 可选：本机 desktop profile 切换：
   ```powershell
   dsh plugin --profile desktop remove dsh-agent-md
   dsh plugin --profile desktop add @thegu218/dsh-plan-md
   ```

## 6. 下一步

节奏：
- ✅ 1.0.1：低风险加固（空 quote / manual / 无锁写 / CI 打包 / 禁止动作说明）。
- ✅ 1.1.0：行为变更（时序基准 / 状态机接线 / lite 统计 / reopen / diag）+ 真实宿主 E2E。
- ✅ 1.2.0：A+B 就绪门槛 + 关键前提只读体检 + 反催促 + 真实宿主 E2E。
- ✅ 1.3.0：恢复导向（拒绝给出口 / acknowledgeEdit / resetSession / 反绕开）+ 真实宿主 E2E，治死循环。
- ✅ 1.3.1：止血热修（P0-1/2/3 闭环、P1-1 范围盲区、P1-2 验收防呆、P2-1/2/3 健壮性），93 测试 + 真机 E2E。
- 待办（方向 A：先用一阵再评估）：宿主级硬拦截原生工具（治"绕开插件乱干"，需探测 DSH 拦截点）；CI 方案 B 确定性 provider E2E；注入预算实测。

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
- tsc 不清理 dist：退役文件残留会随包发布（1.0.0 已加 prebuild 清洁）。

## 9. 常用命令

```powershell
npm run check / npm test / npm run build
npm publish            # prepublishOnly 自动 build
git push origin main --tags   # 失败重试并核对
```