# dsh-plan-md 架构

对应实现：v1.0.0。权威设计见 [设计稿](./docs/superpowers/specs/2026-12-09-dsh-plan-md-design.md)（已定版）；本文只描述当前代码结构，冲突时以设计稿为准。

## 定位与形态

- DSH（DeepSeek Harness）**执行合同插件**，库形态：无独立进程、无 bin、零运行时依赖。
- 入口 `src/index.ts` → `src/plan/index.ts`，导出 `apply(ctx, config)` 与 `name = 'dsh-plan-md'`。
- apply 时注册 9 个 `planmd_*` 工具 + 2 个 system prompt section（固定铁律 order 160 / 动态计划 order 161），跟随 `agent/created` / `agent/disposed` 生命周期安装/卸载。
- 安装：npm 包 + `cordis.patch.yml` 向 DSH profile 插入插件行（`dsh plugin add @thegu218/dsh-plan-md`）。

## 模块分层（src/plan/，16 模块）

单向依赖；宿主耦合全部收口在 plan-host。

| 层 | 模块 | 职责 |
| --- | --- | --- |
| 契约基础 | types.ts | PlanState / Chunk / Constraint 等数据模型 |
| | contract.ts | 契约区规范化 + sha256 planHash + 版本递增（w0 块与运行区不计入） |
| 格式/存储 | format.ts | plan.md ⇄ PlanState 往返（11 区段 + 托管注释） |
| | store.ts | 缓存读、原子写（tmp+rename）、进程内 + 跨进程文件锁、state.json |
| | paths.ts | 会话目录名清洗（白名单 / Windows 保留名 / 大小写碰撞） |
| 规则 | state.ts | 计划/块转换矩阵、启动门禁（已读 / 已批准 / 唯一活动块 / 依赖） |
| | weights.ts | w0–w4 校验、模型降权限制、就绪块排序 |
| | lifecycle.ts | w0 进入 / 懒清理 / tombstone / reopen |
| | scope.ts | glob 匹配、git 基线快照、范围差量比对 |
| | evidence.ts | L1/L2/L3 证据分级 |
| 工具门禁 | tools.ts | 9 个工具与全部硬门禁（最大文件，改动热点） |
| 宿主适配 | plan-host.ts | 唯一接触 DSH 私有接口：会话 / cwd / 子代理判定 / 历史事件 |
| 注入 | rules.ts | 固定注入的铁律文本 |
| | render.ts | 注入摘要渲染与预算折叠 |
| 接线 | index.ts | apply 组装；装配步推进、外部契约修改检测、cleanupW0、section 注册 |
| 导入 | legacy.ts | 旧 agent-md 事实/约束显式导入（最高 w3，任务不迁移） |

复用的旧基础设施（src/plan/ 之外）：`src/verify.ts`（白名单验收命令，execFile 无 shell）、`src/util.ts`（有界 Map）、`src/format.ts` + `src/types.ts`（旧格式解析，仅供 import_legacy 使用）。旧插件入口与其余旧模块已于 v1.0.0 退役（见 CHANGELOG）。

## 两条主链路

### 注入链（每次模型请求）

`sectionFor(agent)`：读 plan.md / state.json → 非子代理 `assemblyStep+1` → 契约哈希比对（不符 = 工具外修改 → blocked + 变更记录）→ `cleanupW0` 懒清理 → 项目共识块先占预算 → 会话块按剩余预算分层折叠（超限硬切并提示 `planmd_read`）。异常记 warn 返回空串，不打断模型请求。

### 工具链（模型调用）

`execute(args, exec)` → 从 `exec.agent` 取上下文（cwd / session / 子代理）→ `withFileLock` → 门禁校验 → 原子写 plan.md + state.json → 返回 `{ok, message, code}`。

关键门禁：读取记录（G03/G04）、批准证据+时序+版本（G01/G02）、唯一活动块（G05）、依赖（G06）、证据分级（G07）、范围基线差量（G08）、w4 不可变（G09/G10）、子代理权限（G11）、lite 门禁（G15/G20/G21）。完整可测矩阵见设计稿 §12.1。

## 数据布局

```text
<工作目录>/.planmd/project.md            项目级事实/约束（跨会话共享）
<工作目录>/.planmd/<session>/plan.md     会话执行合同（用户可读可改）
<工作目录>/.planmd/<session>/state.json  运行态（读取记录/assemblyStep/自修计数/lite 统计/范围基线）
```

- 契约区（目标/非目标/约束/假设/块定义）参与 planHash 与批准绑定；运行区（status/证据/计数等）不参与，状态迁移不失效批准。
- plan.md 与 state.json 共用同一文件写锁；session-id 经 paths.ts 清洗为安全路径段。

## 测试与验证

- `tests/plan/` 7 个文件 52 项（node:test，假宿主）；`npm test` = 清洁构建 + 全部 plan 测试。
- CI：GitHub Actions ubuntu + windows × Node 22（类型检查 + 测试）。
- 真实宿主 E2E（设计稿 §11.4 发布门禁）与 CI 方案 B 建设中；已知门禁实现缺口见 CHANGELOG [1.0.0] Known issues。

## 边界

- 不硬拦截 DSH 原生执行工具：强提示 + 事后检测（范围比对 / 外部修改检测）。
- 非 git 工作区：范围比对降级 unverified，不假装精确检测。
- 不做类似插件的兼容 / 集成 / 冲突仲裁。