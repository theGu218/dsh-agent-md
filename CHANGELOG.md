# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [语义化版本](https://semver.org/lang/zh-CN/)。

## [1.3.1] - 2026-12-13

### Fixed（止血热修：不动哈希算法与工具 Schema，老用户无感升级）

- **P0-1** readPlan 返回深克隆，杜绝失败调用污染内存缓存。
- **P0-2** reopenChunk 补算 planHash；w0 生命周期（enterW0/cleanupW0/reopenW0）同步刷新读取记录，消除 reopen 误锁与跨块 PLAN_READ_STALE（G04 外部手改门禁保留）。
- **P0-3** 契约修订使计划离开执行态时 active/verifying 块转 partial 并释放旧基线；重批后可重启 partial 块，杜绝 ACTIVE_CHUNK_EXISTS 卡死。
- **P1-1** 范围检测补 4 盲区：lite 删文件、期间 git commit 差量、-uall 不折叠新目录、中文路径不转义、子目录 cwd 前缀剥离。
- **P1-2** allowVerify=false 时显式传 verify 一律拒绝 VERIFY_DISABLED，不再静默标 done。
- **P2-1** Markdown 单行折叠 + 注释属性转义，特殊字符/多行往返不损坏。
- **P2-2** state.json 损坏失败关闭不静默覆盖；注入预算负索引修复 + 项目共识占比上限。
- **P2-3** lite/resume/reopen 原话空白规范化全覆盖；非法状态转移返回结构化 STATE_TRANSITION_INVALID + 出口。

### Tests

- 93 项 plan 测试全绿（新增缓存隔离/w0 同步/partial 重启/验收防呆/规范化/往返/损坏关闭/预算/范围 6 场景）。
- 真实 DSH + 模型 E2E：两块计划连续推进，c1 进 w0 后 start c2 无 PLAN_READ_STALE，最终 completed。证据入仓 docs/evidence/。

### Docs

- 主设计稿补 P0-3 partial 重启、P1-2 验收防呆约定（final-5.1）。

### Notes

- 来源：外部 agent 分析，经逐条代码核实后取其精华；P1-3 哈希改动与 P2-4 Schema 留待 v1.4.0（需迁移方案）。

## [1.3.0] - 2026-12-13

### Added

- **恢复导向修复**（设计稿 §5.7，治"写不进→绕开→锁死"死循环）：
  - R1 拒绝即带出口：fail 返回 hint 字段给出合法下一步（如 W4_NO_USER_EVIDENCE → 附真实原话或降 w3）；工具输出渲染含 hint。
  - R3 blocked 恢复引导：注入置顶"如何解除"（revise / acknowledgeEdit / resetSession）。
  - R4 planmd_update.acknowledgeEdit：接受工具外手改为新契约，重算哈希、递增版本、回 proposed 重批（无手改拒绝 NO_EXTERNAL_EDIT）。
  - R5 planmd_update.resetSession：需用户原话证据，原子重置会话 plan.md+state.json 为初始态。
  - R6 反绕开规则（规则 13）：严禁手改 plan.md/state.json；被拒按 hint 走；卡住走合法恢复或求助。

### Changed

- R2 w4 原话匹配空白规范化（折叠连续空白、去首尾）减少误拒，仍须真实用户子串、不做语义模糊；approve 原话匹配同样规范化。
- 规则 5 澄清：w4 仅用于用户明确强调的核心要求；重要但非强调者写 w3 附理由。

### Tests

- 78 项 plan 测试全绿（新增 hint 出口 / w4 规范化 / blocked 引导 / 反绕开 / acknowledgeEdit / resetSession）。
- 真实 DSH + 真实模型 E2E：手改 plan.md 触发 blocked → 模型按注入引导主动 acknowledgeEdit 恢复至 proposed（明确"未手改文件"）；resetSession 凭用户原话重置为 none。死循环打破，证据入仓 docs/evidence/。

### Docs

- 主设计稿 final-5（§0-10、§5.2-11/12、§5.7、§6.3-7、§7、§8.3-8、§12-36~41 / G22~G27）。

### Notes

- 核心承诺不松（不能自批 / w4 需证据 / 完成需证据 / 一次一块），只加合法出口。原生工具硬拦截仍为后续宿主级增强（方向 A：先用一阵再评估）。

## [1.2.0] - 2026-12-12

### Added

- **A+B 就绪门槛与关键前提只读体检**（设计稿 §5.6）：
  - 假设可标 critical（环境/工具链/依赖类必标）；计划"就绪"= 无阻塞问题 + 所有 critical 假设体检 confirmed。
  - 未就绪停在 clarifying；propose/revise 按就绪路由，approve 二次校验（APPROVE_NOT_READY）。
  - planmd_update 新增 checkAssumption：只读探针（白名单工具查版本 / where·which 查存在），严禁安装或改环境；confirmed 必须 exit 0，探针失败强制 disproven；体检通过且无阻塞问题后自动 clarifying→proposed。
  - 体检状态/证据存运行区 assumptionChecks，不改契约哈希（旧计划兼容）。
- **反催促规则**（注入规则 10–12）：不催批准、呈现后安静等待；未就绪先澄清/验证；装软件/改环境/删文件等高风险动作必须先问；调研默认只读、有界。
- 注入摘要在未就绪时列出缺项并提示"先澄清/验证，不要催批准"。

### Tests

- 71 项 plan 测试全绿（新增探针校验/就绪判定/critical 往返/就绪门槛/体检自动就绪/探针失败拒绝）。
- 真实 DSH + 真实模型两轮 headless E2E：critical 假设先只读体检（node --version → v24.21.0 confirmed）→ 自动 proposed、模型不催不装；恢复会话 approve→执行→completed（L1）。证据入仓 docs/evidence/。

### Docs

- 设计稿修订 final-4（§0-9 就绪/反催铁律、§5.6、§7 checkAssumption、§12-33/34/35）。
- 配套 AGENTS.md 模板（docs/templates/AGENTS-for-dsh.md）：软约束层，与插件硬卡互补。

### Notes

- lite 小改不走体检（保持轻量）；critical 分类诚实性属软约束；原生工具硬拦截仍为后续宿主级增强。

## [1.1.0] - 2026-12-09

### Fixed

- **P0-2**：批准时序统一为事件 seq 基线（propose/revise 记录 seqBaseline，approve 要求 m.seq > 基线），基线不可用失败关闭（APPROVE_BASELINE_UNAVAILABLE）；修复事件 seq 与 assemblyStep 量纲混用导致的时序门禁失效开放（设计稿 §7.1）。
- **P1-1**：计划/块状态机矩阵补全并强制接线（planEvent/chunkEvent），非法转移失败关闭；新增 lite-approve / external-edit / start 自环等事件；外部修改检测防重复变更记录（设计稿 §4.2）。
- **P1-2**：lite 声明预期文件 + 基线快照；verify_chunk 支持 liteId 验证 lite 记录，累计实际影响文件入 liteStats，超范围/不可逆（G16）或累计超限（G20）升级 full；修复 lifecycle「最近引用」死检查。
- **P1-3 附带**：prevWeight / protected 序列化往返丢失修复（reopen 恢复原权重的前提）。

### Added

- **P1-3**：planmd_update 新增 reopenChunk 入口（用户原话证据 + w0 恢复 + completed→executing；tombstone 项拒绝并提示新建）。
- **P2-2**：关键事件 diag 有界落盘（最近 50 条），planmd_read 返回近期诊断。
- **P0-4**：真实宿主 E2E 证据链入仓（docs/evidence/）+ 可复用脚本 tools/e2e/host-e2e.mjs，满足设计稿 §11.4 发布门禁。

### Docs

- 设计稿修订 final-3：§7.1 时序基准、§4.2 矩阵接线、§5.4 相关性暂缓、§5.5 最近引用暂缓、§7 lite 验证。
- P2-3 相关性排序明确暂缓（relevance 参数保留不接线）。

### Tests

- 64 项 plan 测试全绿；CI ubuntu + windows + pack 三项绿。
- 真实 DSH + 真实模型两轮 headless E2E：propose（seqBaseline=19 ≫ step=1）→ 恢复会话 approve→read→start→verify→completed，prevWeight=2、L1 证据活体通过。

### Notes

- 确定性 provider E2E（CI 方案 B，PR 级）仍为 1.2.0 增强项；本版发布门禁由发布前真实模型 E2E 满足。

## [1.0.1] - 2026-12-09

### Fixed

- **P0-1**：approve / lite / resume 拒绝空 quote（APPROVE_EMPTY_QUOTE / LITE_NO_USER_EVIDENCE / RESUME_NO_USER_EVIDENCE），堵住空字符串绕过用户证据门禁。
- **P0-3**：工具层一律拒绝 source=manual 参数（MANUAL_SOURCE_RESERVED）；manual 仅认装配期外部修改检测路径，防模型冒充用户手改伪造 w4（设计稿 §5.2-10）。
- **P1-4**：装配维护写入与 planmd_read 读取记录加锁（同步试锁：锁忙时只渲染不落盘，维护推迟到下次装配），消除无锁写丢更新（设计稿 §6.1）。

### Added

- **P2-1**：CI 新增 pack job：npm pack → 临时目录安装 tarball → 断言入口导出与 cordis.patch.yml / locale / icon 齐全（设计稿 §11 打包层）。
- 新增 3 项负例/边界测试（空 quote、manual 伪造、装配锁忙跳过），共 55 项。

### Docs

- **P2-4**：README 与设计稿 §4.5-6 明确「禁止动作」检测边界：仅文件删除自动检测，其余语义动作为提示级。
- 设计稿修订记录 final-2。

### Notes

- 本版为低风险加固。时序量纲（P0-2）、状态机接线（P1-1）、lite 统计（P1-2）、reopen（P1-3）等将在真实宿主 E2E 验证后以 1.1.0 发布。

## [1.0.0] - 2026-12-09

### Changed

- **首个稳定里程碑（工程收尾版）**：插件功能与 0.1.0 相同；本版完成改名收尾并退役旧实现。门禁加固修复将在方案评审后以 1.0.x 发布（见下方 Known issues）。
- 改名收尾：repository / homepage / bugs 指向 `theGu218/dsh-plan-md`；`package-lock.json` 同步新包名与版本（原残留 agent-md@0.8.2）。
- `ARCHITECTURE.md` 重写为 plan-md 执行合同结构；README 同步（测试数量、架构链接）。
- 构建脚本新增 `prebuild` 清洁 `dist`，防止退役代码残留进入发布包。

### Removed

- 退役旧 dsh-agent-md 入口 `src/legacy-index.ts` 及仅被其引用的 7 个旧模块（clock/host/render/rules/scoring/store/tools）；移除 `tools/smoke.mjs`（146 项旧冒烟）与过期文档 `UNDER_THE_HOOD.md`。
- 保留 `src/format.ts` / `src/types.ts`（`planmd_import_legacy` 导入旧数据必需）与 `src/util.ts` / `src/verify.ts`（新实现复用）。

### Tests

- 52 项 plan 测试（node:test）全绿；CI ubuntu + windows 双平台。

### Known issues（将在 1.0.x 修复，方案讨论中）

- approve / lite / resume 的用户原话证据未拒绝空字符串，空 quote 可绕过证据门禁。
- 批准时序比较混用事件 seq 与 assemblyStep 两套量纲，真实会话中时序门禁可能失效开放。
- 约束 `source='manual'` 可被工具参数伪造，绕过 w4 用户证据校验。
- 计划/块状态机矩阵未完全接线：部分转移直接赋值，verifying 态从未进入。
- lite 累计影响文件统计未接线，`LITE_FORCE_FULL` 不会触发；w0 reopen 无工具入口。
- 装配/读取路径存在无锁写；lifecycle「最近引用」检查语义错位（文件路径对比块 id）。
## [0.1.0] - 2026-12-09

### Changed (BREAKING)

- **项目重构为 dsh-plan-md**：从会话记忆插件重构为执行合同插件。包名 `@thegu218/dsh-plan-md`，插件 id `plan-md`，工具前缀 `planmd_`，文件目录 `.planmd/`。
- 入口切换：`dist/index.js` 导出 plan-md；旧实现保留于 `legacy-index.ts` 供回归与导入。

### Added

- 契约区/运行区分离 + planHash 版本绑定（批准/读取记录不因状态迁移失效）。
- 状态机：none/clarifying/proposed/approved/executing/revising/blocked/completed；块含 partial/done-unverified。
- 权重 w0–w4：w4 用户主权档（用户证据+自动锁），w0 已完成观察期清理（tombstone/reopen）。
- lite/full 双模式：lite 小修改免独立批准，活动块排斥/累计文件门禁/验收冻结。
- 9 个工具：read/propose/approve/revise/update/start_chunk/verify_chunk/project_update/import_legacy。
- 证据分级 L1/L2/L3；范围合同 + 基线差量比对；子代理权限矩阵；外部契约修改检测。
- 旧 agent-md 事实/约束显式导入（最高 w3，任务不迁移）。

### Tests

- 52 项 plan 测试（node:test）+ 146 项旧冒烟；真实 DSH headless 全链路活体验证 + tarball 安装验证。

## [0.10.0] - 2026-12-08

### Changed (BREAKING)

- **N3 会话文件命名**：统一 `session-` 前缀（`session-<id>.md`），消除 project / session-project 碰撞。旧命名文件对**普通 id 自动一次性迁移**；保留名（project / session-project）归属歧义不自动迁移，如有请手动改名。

### Fixed

- **R6**：新 id 改 6 位 hex，降低碰撞与隐式引用误触概率。
- **R7**：`forget` 保留条目下手写续行到 freeText，不随条目一并删除。
- **R9**：verify 命令 ENOENT 在 Windows 给平台提示（如 wc 不存在）。
- **R10**：`clock.ensureBaseline` 用 delete+set 统一 LRU 语义。
- **R1**：证据含"我/已经/大概"自述口吻且无强可核对信号（命令/exit 码/测试计数/路径/哈希）→ 拒绝。

### Added

- **S7**：`withFileLock` 加跨进程锁文件（O_EXCL + 重试退避 + 陈旧锁 >10s 回收），进程内 + 跨进程双重互斥；project.md 多进程共享不再丢更新。

### Tests

- 冒烟 136 → 146：新增 R1/R6/R7、N3 碰撞/迁移、S7 并发/锁清理用例。

## [0.9.4] - 2026-12-08

### Added

- **R4 成本阀**：新增 `maxEntries`（默认 60）注入条目数安全阀——超出按（有效权重,最近引用）优先保留，其余折叠为计数行；新增 `maxFileBytes`（默认 256KB）文件体积安全阀，超限限频告警提示归档/清理（不自动删，避免丢记忆）。
- **R5 项目层治理**：`renderProject` 接入 w3/锁定稀缺提示 + `maxEntries` 条目上限，project.md 不再单调全量注入。

### Tests

- 冒烟 132 → 136：新增 maxEntries 折叠/计数、project 稀缺/上限用例。

## [0.9.3] - 2026-12-08

### Changed

- **TS strict 全模块完成**：开启 `strict:true` + `noImplicitAny`，逐模块类型化（format/scoring/render/store/verify/host/tools/index），移除全部 `@ts-nocheck`。类型层不再形同虚设：`npm run check` 现在真有检查力，能在编译期拦字段丢失/隐式 any。宿主私有接口（ctx/agent）用宽松形状或显式 any 描述（DSH 未公开类型）。

### Tests

- 132 项冒烟全程绿；CI 矩阵（ubuntu+windows）验证。

## [0.9.2] - 2026-12-08

### Added

- **CI**：GitHub Actions（`.github/workflows/ci.yml`），push/PR 在 ubuntu+windows × node22 矩阵自动跑 type check + build + 冒烟测试，防回归。

### Changed

- **R2 安全收窄**：verify 默认白名单从 npm/node/git/wc 收窄为 **npm/node**。git（可 push --force/reset --hard 破坏性）与 wc（Windows 不存在）移出默认，如需请显式加入 verifyAllowlist。

### Tests

- 冒烟 130 → 132：新增 git/wc 默认被拒边界用例。

## [0.9.1] - 2026-12-08

### Fixed

- **N1 fact.done 不持久化**：fact 条目没有"完成"概念，update 对 fact 标 done=true 直接拒绝（约束被推翻用 archive/forget）。修复"工具说完成了、文件里却没有"的不一致。
- **N2 update weight 静默钳制**：update 的 weight 改为与 write 一致的严格校验（必须 1–3 整数），不再用 clampWeight 把 2.7/"abc"/null 静默钳成 w3/w1（杜绝"默认 3"回潮）。

### Added

- **往返属性测试**：parse(serialize(state)) 遍历 kind×done×archived×lock 12 组合，断言全字段不变——补上"只测工具返回、不测落盘读回"的方法论盲区。
- **边界测试**：fact 标 done 被拒；update 非法 weight（2.7/abc/null/0/99/-5/{}）全被拒。

### Changed

- **E2 部署文档**：README「本地目录安装」补 `npm install && npm run build` 步骤（v0.9.0 入口为 dist，不构建会加载失败）。

### Tests

- 冒烟 126 → 130 项。

## [0.9.0] - 2026-12-07

### Changed

- **TypeScript 多模块重构**（行为不变，126 测试全程绿）：单文件 index.js（1215 行）拆为 src/ 下 12 个模块，编译到 dist/。五层单向依赖：契约(types)/存储格式(format)/评分(scoring)/渲染(render)/宿主适配(host)，状态由 clock/store 管理，index.ts 仅接线（186 行）。
  - clock.ts：轮次钟单一所有者（R3 根因结构性收口）。
  - store.ts：缓存读/原子写/写互斥/路径/ENOENT 失败关闭。
  - host.ts：收口 DSH 私有接口耦合，可观测降级。
  - verify.ts / tools.ts / rules.ts / util.ts 各归其位。
- 引入 TypeScript 构建（tsc，ES2022/NodeNext）；npm 出口改 dist/index.js，prepublishOnly 自动构建；零运行时依赖保持（typescript/@types/node 仅开发期）。
- 文档（ARCHITECTURE/README/UNDER_THE_HOOD）同步模块化结构，结构图改用模块名（不再写易漂移的行号）。

### Notes

- 内部文档 PROBE.md/CODE_REVIEW.md 已移出仓库（本地保留）。
- 后续：渐进开启 TS strict、补属性测试/CI、真实 DSH 宿主集成验证。

## [0.8.2] - 2026-12-07

### Fixed

- **R3 轮次淘汰回退**（外部分析报告指出，v0.8 的 boundMap 引入）：readState 缓存命中分支也恢复 turn 基线；saveState 取 `max(state.turn, currentTurn)` 杜绝回退；bumpTurn 与缓存命中刷新 LRU 位置（boundMap 改为淘汰最久未用，而非最早插入）。

### Added

- **历史读取可观测降级**：recentContext 每 agent 记一次 info 日志（读到 N 事件 / M 字，或"历史不可用降级"），不再静默吞失败——便于在真实 DSH 直接确认项7 是否生效。

### Changed

- 内部文档 PROBE.md / CODE_REVIEW.md 移出仓库（本地保留 + .gitignore）；公开文档保留 README/CHANGELOG/ARCHITECTURE/UNDER_THE_HOOD。

### Tests

- 冒烟 124 → 126：新增 turn 落盘单调不回退、重启续增回归。

## [0.8.1] - 2026-12-07

### Fixed

- **项7 相关性/隐式引用在真实 DSH 中是死代码**（经检索本机真实 app.asar 证实并修复）：
  - 真实事件为 `{type, data}`（`user/message`→`data.content[]`；`assistant/message`→`data.message.content` + `stream[].texts`）。旧 `eventText` 按猜测结构解析，对真实事件恒返回空。改为按真实结构解析，只取用户/助手消息，排除 system/developer（避免自指注入记忆）。
  - Session 挂在 `agent.session`；`sessions.get(id)` 返回 controller record 而非 Session。`recentContext` 改为优先 `agent.session.snapshotEvents()`，附 sessions.get 解包兜底。
- PROBE.md 更新为已证实的真实事件结构（修正早期猜测）。

### Tests

- 冒烟测试 122 → 124 项：相关性/隐式引用夹具改用真实 DSH 事件结构；新增 system/message 排除、assistant stream 文本专项。

## [0.8.0] - 2026-12-07

### Fixed（依据 CODE_REVIEW.md，全部独立复现后修复）

- **P1-1 多行字段/保留标记破坏往返**：write/update 拒绝 text/reason/acceptance/evidence 含换行；parse 取行尾最后一个元数据注释、managed/turn 标记整行锚定，正文混入伪 meta 不再误判；真实验收多行 stdout 压成单行并按 MAX_EVIDENCE 限长存入证据。
- **P1-2 重启轮次重置**：sectionFor 先 readState 恢复基线再 bumpTurn，重启后首次装配不再把持久化轮次重置为 1。
- **P1-3 maxPromptChars 失效**：硬切预留后缀空间；项目块+会话块统一全局预算，最终注入严格 ≤ maxPromptChars（含极小预算）。
- **P2-1 update 绕过 w3 理由**：update 在 saveState 前对终态校验 w3 必须附 reason，覆盖 w2→w3 状态迁移。
- **P2-2 验收命令副作用/并发窗口**：执行命令前先确认条目存在；记录验收对象指纹，命令期间内容/验收标准被改则拒绝完成。
- **P2-3 Windows npm 验收不可用**：解析 npm-cli.js 用 process.execPath 无 shell 执行（不再 ENOENT/EINVAL）。
- **R2 读失败覆盖旧内容**：readState 区分 ENOENT 与真实 I/O 故障，后者失败关闭并限频告警，避免把故障当空记忆后覆盖。

### Changed

- **P3-1 Map 生命周期**：写锁链结束后清理尾键；cache/turns 加有界安全阀（256/1024）防长生命周期无界增长。
- **R1 文件名加固**：会话 id 含被清洗字符时附加短哈希防碰撞；保留名 project 让位项目共识层（session-project.md）。
- **4.2 memoryDir 边界**：越出工作目录（../）回退默认 .agentmd 并告警。
- **4.1 安全文档**：README 明确 allowVerify 非沙箱，等价于允许模型在工作目录执行代码。

### Tests

- 冒烟测试 102 → 122 项：新增多行/伪 meta 往返、重启两种顺序、全局预算（含极小）、update 终态理由、无效 id 不执行命令、Windows npm 验收、保留名/目录边界回归。

## [0.7.0] - 2026-12-06

### Added

- **双层记忆（project.md）**：新增项目共识层 `<工作目录>/.agentmd/project.md`，同一工作目录所有会话共享，只记事实/约束/决定；五个工具加 `scope` 参数（session/project），注入时项目共识排在最前。新开会话也能继承项目级约束。
- **真实验收命令（verify）**：`agentmd_update` 支持 `verify={command,args}`，`done=true` 时真实执行命令，exit 0 才算完成，真实输出自动作为证据。**默认关闭**（`allowVerify=true` 启用）；裸命令名白名单（`verifyAllowlist`，默认 npm/node/git/wc）+ `execFile` 无 shell + 超时（`verifyTimeoutMs`，默认 30000），拒绝路径/空格/shell 语法。
- **相关性（🎯）**：计算条目与最近对话的字符二元组重叠，≥0.35 标 🎯 并在同权重时排前（权重仍优先）。
- **隐式引用**：最近历史出现 `[id]` 就自动刷新该条目 lastUsed（只改内存缓存，随下次工具落盘），减少对显式 `agentmd_touch` 的依赖。历史读取防御式（同步 snapshotEvents），取不到静默降级。
- `UNDER_THE_HOOD.md`：底层逻辑讲解（面向不熟悉 JS 的读者）。

### Changed

- 注入渲染加入项目共识块与相关性标记；`sectionFor` 读取历史并做隐式续温。
- 配置新增 `allowVerify`、`verifyAllowlist`、`verifyTimeoutMs`。

### Tests

- 冒烟测试 83 → 102 项：新增双层共享/项目层拒任务/scope 读删、验收命令开关/非零退出/白名单/shell 语法拒绝、相关性 🎯/隐式引用续温用例。

## [0.6.0] - 2026-12-06

### Added

- **按文件写互斥**：write/update/forget/touch 的读-改-写经 `withFileLock` 排队，并发工具调用不再丢更新。
- **按权重智能截断**：设 `maxPromptChars` 后超限按有效档位逐级折叠（0 全量 → 1 折低档 → 2 压中档 → 3 压高档），仍超限才硬切；高权重约束最后被牺牲。
- **锁稀缺提示**：活跃锁定条目超过 `lockLimit`（默认 10）时注入出现 `⚠ 锁定条目 N 条偏多`，促请用户重评。配置新增 `lockLimit`。
- **轮次钟持久化**：轮次写进文件 `<!-- dsh-agent-md:turn N -->` 标记，重启后首次读取恢复基线，降档进度跨重启不丢。
- **条目续行保留**：条目下非 理由/验收/证据 的缩进行归入 `continuation`，随条目序列化/解析，不再漂进 `## 手写笔记`。
- `PROBE.md`：DSH Host 接口探测记录（section 回调语义、装配步 vs 用户轮、历史可访问性）。

### Changed

- **闲置降档收紧**：fact 条目豁免降档（约束长期有效）；w3 任务降档保底 2（不沉底）。降档仅作用于已跟踪引用、未锁定、未完成的任务。
- **父子会话轮次去重**：子代理共享父文件，但其装配不推进父文件轮次钟，避免父+子重复计数加速降档。
- 提示词与文档说明轮次钟按模型装配步计（工具循环一轮可能多步），非用户对话轮数。

### Tests

- 冒烟测试 62 → 83 项：新增 fact 豁免、w3 保底、锁稀缺、续行不漂移、轮次落盘/重启恢复、父子去重、智能截断三级与硬切兜底用例。

## [0.5.0] - 2026-12-06

### Added

- **权重必填选档**：`agentmd_write` 的 `weight` 改为必填（1–3），取消默认 3；`weight=3` 必须附 `reason`（一行理由：为什么影响正确性、为什么不可重查），写不出工具拒绝。理由持久化为条目下 `理由：` 行。
- **用户锁（lock）**：`agentmd_write`/`agentmd_update` 支持 `lock=true`；锁定条目模型只能升权不能降权，`done` 也不自动降权。工具拒绝 `lock=false`（解锁只能用户手改文件移除 lock）。手改文件加 lock 同样受保护。元数据扩展为 `<!--m:id wN [lock] [uU] [tT]-->`。
- **引用反馈与闲置降档**：新增第五个工具 `agentmd_touch`（上报本轮引用的 ids）。注入回调充当轮次钟；已跟踪引用、未锁定、未完成的条目闲置满 `decayTurns`（默认 12）轮降一档，被引用后回升。声明权重与有效档位分离，降档只改渲染不删条目（可逆）。注入标记 `↓`=闲置降档、`🔒`=锁定。未跟踪引用的旧/手写条目豁免降档。
- **w3 稀缺提示**：活跃 w3 条目超过 `w3Limit`（默认 5）时，注入出现 `⚠ w3 条目 N 条偏多` 促重评。
- 配置新增 `decayTurns`、`w3Limit`。

### Changed

- `agentmd_read` 与注入摘要显示理由、锁定、引用记录与有效档位。
- 提示词（RULES_TEXT）补充权重必填/理由、用户锁、引用上报、降档与稀缺标记说明。

### Fixed

- **update 拒绝不再污染缓存**：`agentmd_update` 改为先克隆 state 再修改，校验失败时丢弃克隆，被拒的 text/weight 不会留在内存缓存、也不会随后续写入落盘（新增回归测试）。

### Tests

- 冒烟测试 37 → 62 项：新增权重必填、w3 理由、锁定/解锁拒绝、手改锁保护、闲置降档、touch 回升、旧条目豁免、w3 稀缺等用例。

## [0.4.0] - 2026-11-29

### Added

- **证据可复现校验**：`done=true` 的 `evidence` 必须包含可核对信号（数字、命令、路径、输出、提交哈希等）；纯自述（"我改好了"）会被拒绝并提示写"做了什么 → 看到什么"。
- **完成前自检三问**（写入提示词）：用户来验收会看到什么？看到的东西能证明验收标准吗？还有没做完的部分吗？
- **归档模式**：`agentmd_update` 新增 `archive` 参数（true 归档 / false 恢复）。归档条目不再注入，但 `agentmd_read` 仍可查、可恢复；归档前若未完成会要求先给出完成证据。
- 文件格式新增 `## 归档（不注入；archive=false 可恢复）` 区段；解析兼容。

### Changed

- 删除仍是物理删除，但文档与提示词都改为"先归档、观察几轮确认没用再删"。
- 已完成条目未降权时，注入里的 ⚠ 提示保留。

### Tests

- 冒烟测试 37 项：新增自述证据拒绝、归档/恢复、未完成不可归档等用例。

## [0.3.0] - 2026-11-29

### Changed

- **记忆按会话隔离**：路径从「工作目录下共享的 `agent.md`」改为「`<工作目录>/.agentmd/<会话id>.md`」，一个会话一份，互不影响；不同窗口的要求不会串。
- **子会话跟随父会话**：subagent 写入的是父会话的记忆文件（`header.parentSession`），同一任务不会被拆成两份。
- **取消注入字数上限**：`maxPromptChars` 默认 0（不截断）；需要限流时手动配一个正整数，0 或不配就是不限。
- 提示词新增：**多步任务开始前，先把计划写成 task 条目（带验收标准）再逐条执行**。
- 去掉条目数硬上限（200 条），写入不再因条数被拒。

### Fixed

- 修复空状态共享对象被写入污染的问题：文件不存在时写入会把内容推进同一个空 state，导致同一进程内其它会话读到别人的记忆（多会话隔离下必现）。

### Tests

- 冒烟测试 29 项：新增多会话隔离、子会话继承、无截断、旧格式兼容等用例。

## [0.2.0] - 2026-11-19

### Added

- **写任务必须带验收标准**：`agentmd_write` 的 `kind=task` 必须提供 `acceptance`，否则拒绝写入；没有验收标准的任务无法判定完成。
- **完成必须有证据**：`agentmd_update` 的 `done=true` 必须提供 `evidence`（测试/命令结果、产物路径、行数等可核对内容），否则拒绝；“我做了”不算证据。
- **完成自动降权**：`done=true` 且未显式指定权重时，自动把 `weight` 降为 1（结论仍被依赖时显式传 `weight=2`）。
- **注入里的结构化标志**：`⚠ 未定验收`、`⚠ 已完成未降权` 会直接显示在注入摘要里，推动模型处理。
- 文件格式新增条目下的 `验收：` / `证据：` 缩进行；`agent.md` 解析兼容没有这些字段的旧条目。
- 提示词重写：三问测试（10 轮后还影响决定吗？忘了会做错什么？能随时查回来吗？）、该记/不该记清单、权重映射、完成证据等级。

### Changed

- `agentmd_read` 与注入摘要会显示验收标准与证据。
- 冒烟测试从 21 项扩到 30 项，覆盖新约束。

## [0.1.0] - 2026-11-19

### Added

- 项目级 `agent.md` 记忆文件，按会话工作目录定位。
- 四个模型工具：`agentmd_write`、`agentmd_update`、`agentmd_forget`、`agentmd_read`。
- 两个 per-agent 系统提示 section：固定维护规则 + 每次请求重新渲染的记忆摘要。
- 条目带短 id、权重（1–3）与完成标记；注入时按权重排序，低权重条目截断、已完成条目折叠为统计行。
- 注入字符上限（默认 4000，可由 `maxPromptChars` 调整），超出截断并提示用 `agentmd_read` 读全文。
- 手写保护：文件里非条目格式的内容保留在 `## 手写笔记` 段。
- 原子写入（临时文件 + rename）、按 mtime 失效的解析缓存、加载顺序无关的幂等注册。
- 冒烟测试 `tools/smoke.mjs`（21 项断言，无需 DSH 运行环境）。
