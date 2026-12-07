# dsh-agent-md · 项目结构大纲（v0.9.0）

> 一句话：给 DeepSeek Harness（DSH）用的**会话级记忆插件**。每个会话一份 md 文件，每次模型请求自动注入；用工具层硬门槛约束"记什么、算不算完成、权重怎么定"。
>
> v0.9.0 起为 **TypeScript 多模块**架构（`src/*.ts` 编译到 `dist/*.js`）。本文只写模块/函数名，不写行号（避免漂移）。

---

## 1. 文件清单

| 路径 | 职责 |
| --- | --- |
| `src/*.ts` | 源码（12 个模块，见下） |
| `dist/*.js` | 编译产物（npm 发布、DSH 加载；gitignore，发布时构建） |
| `tsconfig.json` | 编译配置（ES2022 / NodeNext） |
| `cordis.patch.yml` | 向 DSH profile 插入插件行 `id: agent-md` |
| `locale/zh.json`、`locale/en.json` | 插件管理面板标题与描述 |
| `icon.svg` | 图标 |
| `tools/smoke.mjs` | 126 项冒烟测试（假 ctx，测 dist） |
| `package.json` | 元数据；exports `.`→`dist/index.js`；`prepublishOnly` 自动构建 |
| `README.md` / `CHANGELOG.md` / `UNDER_THE_HOOD.md` / `LICENSE` | 文档 |

---

## 2. 模块地图（五层单向依赖）

```
types ──┬─> format ──┬─> store ──┐
        ├─> scoring ─┤           ├─> index（接线）
        └─> render <─┘   clock ──┤
                         verify ─┤
                         host ───┤
                         tools ──┘
```

| 模块 | 层 | 职责 | 关键导出 |
| --- | --- | --- | --- |
| `types.ts` | 契约 | MemoryEntry / MemoryState 接口 | 类型 |
| `util.ts` | 工具 | 有界 Map（近似 LRU） | `boundMap` |
| `format.ts` | 存储格式 | md ⇄ state 往返、单行校验、证据格式、事件文本 | `parse` `serialize` `emptyState` `cloneState` `clampWeight` `checkEvidence` `singleLineProblem` `eventText` `clip` |
| `scoring.ts` | 评分（纯） | 有效权重/闲置降档、字符二元组相关性 | `effectiveWeight` `bigrams` `relevanceScore` |
| `render.ts` | 渲染（纯） | 注入摘要/智能截断/相关性标记、项目共识块、全文 | `renderInjection` `renderProject` `renderFull` |
| `clock.ts` | 时钟 | **轮次钟单一所有者**：读取/推进/基线恢复（R3 根因收口） | `createClock` |
| `store.ts` | 存储 | 缓存读、原子写、按文件写互斥、路径解析、ENOENT 失败关闭 | `createStore` |
| `verify.ts` | 验收 | 白名单裸命令、无 shell、超时、Windows npm 解析、证据限长 | `createVerify` |
| `host.ts` | 宿主适配 | 收口 DSH 私有接口：会话解析/历史读取/工具定位、可观测降级 | `createHost` |
| `tools.ts` | 工具 | 五个模型工具，承载全部硬门槛 | `createTools` |
| `rules.ts` | 提示词 | 固定系统提示规则 | `RULES_TEXT` |
| `index.ts` | 接线 | `apply(ctx,config)`：建 clock/store/verify/host/tools，注册工具与 section，监听事件 | `apply` `name` |

**依赖原则**：纯函数层（format/scoring/render）不依赖宿主；store/clock 管状态；host 收口所有 DSH 耦合；index 只接线。

---

## 3. 数据模型

### 条目（MemoryEntry）
`id` · `kind`(fact/task) · `text`(≤2000，禁换行) · `weight`(1–3，w3 需 reason) · `reason` · `lock` · `done`/`archived` · `acceptance`/`evidence`(各≤500) · `continuation`(缩进续行) · `uses`/`lastUsed`(引用反馈)。

### 状态（MemoryState）
`entries[]` · `freeText[]`(手写笔记) · `turn`(轮次钟，落盘为 turn 标记)。

**有效权重**（渲染时算，不持久化）：任务 `声明 − floor(闲置装配步/decayTurns)`；锁定/已完成/fact/未跟踪豁免；w3 任务保底 2。

### 文件格式
四段（事实与约束 / 任务 / 归档 / 手写笔记）+ 元数据 `<!--m:id wN [lock] [uU] [tT]-->`（取行尾最后一个）+ managed/turn 标记（整行锚定）。

---

## 4. 数据流

- **写入**：工具 → `host.toolContext`(选层) → `store.withFileLock`(排队) → `store.readState` → 改 → `store.saveState`(盖 turn + 原子写)。
- **注入**：每次装配 → `sectionFor` → `store.readState`(恢复 turn 基线) → `clock.bump`(仅父会话) → `host.recentContext` → `host.implicitTouch` → `renderProject` + `renderInjection` → 全局预算 → 系统提示。
- **验收**：`update` done=true → 先确认条目 → `verify.runVerify`(锁外执行) → 指纹比对 → 终态 w3 理由校验 → 落盘。

---

## 5. 对外接口

- **五个工具**：write/update/forget/read/touch（均带 `scope: session|project`）。
- **两个 section**：agent-md-rules（order 160 固定）/ agent-md-memory（order 161 动态回调）。
- **两个事件**：agent/created → install；agent/disposed → uninstall。
- **配置**：memoryDir / maxPromptChars / decayTurns / w3Limit / lockLimit / allowVerify / verifyAllowlist / verifyTimeoutMs。

---

## 6. 构建与测试

- `npm run build` = `tsc`（src → dist）
- `npm run check` = `tsc --noEmit`
- `npm test` = 构建 + `node tools/smoke.mjs`（126 项，假 ctx）
- `prepublishOnly` 自动构建；npm 包发 dist。

---

## 7. 关键设计约束

- **零运行时依赖**：typescript/@types/node 仅开发期。
- **会话隔离** + 子会话随父 + **项目共识层**（project.md 跨会话共享）。
- **轮次单一所有者**（clock）+ 跨重启持久化 + 父子去重。
- **原子写** + 写互斥 + ENOENT 失败关闭 + 有界资源。
- **工具层硬门槛**：weight 必填 / w3 理由（含 update 终态）/ acceptance / evidence / 锁定只升不降 / 归档先于删。
- **权重多源**：模型选档 + 用户锁 + 引用反馈 + 相关性。
- **真实验收**（可选）：白名单 + 无 shell + 命令前确认 + 指纹比对；**非沙箱**。
- **可观测降级**：历史不可用记日志，不静默吞失败。
