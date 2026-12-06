# dsh-agent-md · 项目结构大纲（v0.7.0）

> 一句话：给 DeepSeek Harness（DSH）用的**会话级记忆插件**。每个会话一份 md 文件，每次模型请求自动注入；用工具层门槛约束"记什么、算不算完成、权重怎么定"。
>
> 本文件描述项目**现有组成**。行号对应 `index.js`（共 1062 行），便于按图索骥。

---

## 1. 文件清单

| 文件 | 职责 |
| --- | --- |
| `index.js` | 全部 Host 侧逻辑，单文件 1062 行 |
| `cordis.patch.yml` | 向 DSH profile 插入插件行 `id: agent-md` |
| `locale/zh.json`、`locale/en.json` | 插件管理面板的标题与描述 |
| `icon.svg` | 插件图标 |
| `tools/smoke.mjs` | 102 项冒烟测试，用假 ctx 跑，无需运行 DSH |
| `PROBE.md` | DSH Host 接口探测记录（section 语义、装配步口径、历史可访问性） |
| `UNDER_THE_HOOD.md` | 底层逻辑讲解（面向不熟悉 JS 的读者） |
| `package.json` | 元数据、脚本、exports、`dsh.bundle.patch` |
| `README.md` / `CHANGELOG.md` / `LICENSE` / `.gitignore` | 文档与配置 |

---

## 2. index.js 模块地图

### A. 常量与规则（32–93）
- `execFileAsync`（32，promisify(execFile)）、`name` 导出（34）
- 默认值与上限：`DEFAULT_DIR`、`DEFAULT_MAX_CHARS`、`MAX_TEXT/ACCEPTANCE/EVIDENCE/REASON`
- 权重反馈参数：`DEFAULT_DECAY_TURNS=12`（44）、`DEFAULT_W3_LIMIT=5`、`DEFAULT_LOCK_LIMIT=10`
- 验收命令参数：`DEFAULT_VERIFY_ALLOWLIST`（50）、`DEFAULT_VERIFY_TIMEOUT=30000`（51）
- 标记与正则：`MANAGED_MARK`（52）、`TURN_RE`、`META_RE`（含 lock/u/t）、段落正则
- `emptyState()`（含 turn:0）、`cloneState`（深拷 continuation/turn）
- `RULES_TEXT`（67–93）：固定系统提示词

### B. 文件格式（95–245）
- `clampWeight`（95）：权重钳制 1–3
- `effectiveWeight`（106）：声明 − 闲置降档；锁定/已完成/fact/未跟踪豁免；w3 保底 2
- `checkEvidence`（119）+ `SELF_CLAIM_RE`：证据格式校验
- `parse`（133）：md → `{entries, freeText, turn}`；理由/验收/证据/续行、lock/u/t、turn 标记
- `serialize`（209）：state → md（turn 标记 + 四段 + 理由行 + 续行 + 元数据）

### C. 注入渲染（247–431）
- `clip`（247）
- `eventText`（252）：防御式提取历史事件纯文本
- `bigrams`（274）/ `relevanceScore`（282）：字符二元组相关度
- `renderInjection`（291）：按有效权重排序/详略；🔒/↓/⚠/🎯；w3/锁稀缺；智能截断 build(0–3)；相关性 ctxText
- `renderFull`（381）：`agentmd_read` 全文
- `renderProject`（419）：项目共识块（只列事实，不降档）

### D. 插件主体 `apply(ctx, config)`（433–966）
- 配置解析：`positive()`；maxChars/decayTurns/w3Limit/lockLimit；allowVerify/verifyAllowlist/verifyTimeout（442–447）
- 四个 Map：`cache`（449）、`installed`、`turns`（452）、`writeLocks`（455）
- `withFileLock`（456）：按文件读-改-写排队
- `currentTurn`（463）、`bumpTurn`
- `runVerify`（471）：真实验收命令（白名单 + execFile 无 shell + 超时）
- 路径与读写：fileNameFor、memoryDir、memoryFile、`projectFile`（537）、`sessionKey`（541）、`isSubagent`（561）、`recentContext`（576）、`implicitTouch`（596）、`readState`（605，缓存 + turn 基线）、`saveState`（630，原子写 + 盖 turn）、newId
- 会话定位：`cwdOf`（653）、`toolContext`（674，含 scope）
- 工具定义：TOOL_OUTPUT + `DEFINITIONS`（697–966）：write（699）/ update（775）/ forget（883）/ read（912）/ touch（928）；均带 scope；四个写工具包 withFileLock；update 支持 verify
- 注册：`ctx.inject(['tools'])`（968）

### E. 提示注入与生命周期（988–1062）
- `sectionFor`（988）：父装配 bumpTurn + readState + recentContext + implicitTouch + 项目共识 + renderInjection（含 ctxText）
- disarm、`install`（1013）、`uninstall`（1034）
- 事件：`agent/created`（1041）、`agent/disposed`（1044）
- 补装与 teardown：`ctx.inject(['systemPrompt'])`（1050）

---

## 3. 数据模型

### 条目（entry）字段
| 字段 | 含义 |
| --- | --- |
| `id` | 短十六进制 id |
| `kind` | `fact` 或 `task` |
| `text` | 内容（≤2000） |
| `weight` | **声明权重** 1–3（写入必填，w3 需 reason） |
| `reason` | w3 理由（≤300，持久化为 `理由：` 行） |
| `lock` | 用户锁：模型只升不降，done 不自动降权 |
| `done` / `archived` | 完成 / 归档标记 |
| `acceptance` / `evidence` | 验收标准 / 完成证据（各 ≤500） |
| `continuation` | 条目下其它缩进续行（随条目保留，不漂进手写笔记） |
| `uses` / `lastUsed` | 引用次数 / 最近引用轮次（驱动闲置降档） |

**有效权重**（渲染时计算，不持久化）：任务 `effectiveWeight = 声明权重 − floor(闲置装配步 / decayTurns)`；锁定/已完成/fact/未跟踪引用者不降；w3 任务保底 2、其余保底 1。state 另含 `turn`（轮次钟，落盘为 turn 标记）。

### 文件格式（四段）
1. `## 事实与约束`
2. `## 任务`（缩进行 `理由：` / `验收：` / `证据：`）
3. `## 归档（不注入；archive=false 可恢复）`
4. `## 手写笔记`

元数据：`<!--m:id wN [lock] [uU] [tT]-->`；管理标记：`<!-- dsh-agent-md:managed v1 -->`；轮次标记：`<!-- dsh-agent-md:turn N -->`（跨重启恢复基线）。条目下缩进行含 理由/验收/证据 与续行（continuation）。

---

## 4. 数据流

- **写入**：工具 → `toolContext` → `withFileLock`（排队）→ `readState` → push（记录 lastUsed=当前轮）→ `saveState`（盖 turn 章）
- **注入**：每次装配 → `section.text()` → `sectionFor`（仅父会话 bumpTurn）→ `readState`（首读恢复 turn 基线）→ `renderInjection`（按有效权重 + 智能截断）→ 系统提示
- **引用**：`agentmd_touch` → 更新 lastUsed/uses → `saveState` → 下次注入降档回升
- **改 / 删 / 读**：update/forget → 修改 → saveState；read → renderFull

---

## 5. 对外接口

### 五个模型工具
| 工具 | 作用 | 硬门槛 |
| --- | --- | --- |
| `agentmd_write` | 新增 fact/task | weight 必填；w3 需 reason；task 需 acceptance |
| `agentmd_update` | 改内容/权重/完成/锁定/归档 | done 需 evidence；锁定只升不降；拒绝模型解锁 |
| `agentmd_forget` | 物理删除 | 建议先归档 |
| `agentmd_read` | 读全文 | — |
| `agentmd_touch` | 上报本轮引用 ids | ids 非空且匹配 |

### 两个系统提示 section
- `agent-md-rules`（order 160，固定）
- `agent-md-memory`（order 161，每次请求重渲染）

### 两个事件监听
- `agent/created` → install；`agent/disposed` → uninstall

### 配置项
- `memoryDir`（默认 `.agentmd`）
- `maxPromptChars`（默认 0 = 不限）
- `decayTurns`（默认 12，闲置降档周期）
- `w3Limit`（默认 5，w3 稀缺提示阈值）
- `lockLimit`（默认 10，锁稀缺提示阈值）
- `allowVerify`（默认 false，真实验收命令开关）
- `verifyAllowlist`（默认 npm/node/git/wc，命令白名单）
- `verifyTimeoutMs`（默认 30000，命令超时）

---

## 6. 测试与打包

- `npm run check` = `node --check index.js`
- `npm test` = `node tools/smoke.mjs`（102 项断言，假 ctx）
- `package.json`：`exports`、`files`、`dsh.bundle.patch → cordis.patch.yml`

---

## 7. 关键设计约束

- **零外部依赖**：一切走 `ctx`
- **会话隔离** + 子会话随父
- **原子写** + mtime/size 缓存 + 幂等 install
- **工具层硬门槛**：weight 必填 / w3 理由 / acceptance / evidence 格式 / 锁定只升不降 / 归档先于删
- **权重多源**：必填选档（模型）+ 用户锁（人）+ 引用反馈（使用事实），不再纯靠一次性自述
- **降档可逆**：只改渲染不删条目；fact/锁定/手写/旧条目豁免，w3 任务保底 2
- **写互斥**：按文件 `withFileLock` 排队，并发工具调用不丢更新
- **智能截断**：超限按有效档位逐级折叠，高权重最后被牺牲
- **轮次持久化 + 父子去重**：turn 标记跨重启恢复基线；仅父会话装配推进轮次
- **双层记忆**：会话层隔离 + 项目共识层（project.md）跨会话共享，scope 参数选层
- **真实验收（可选）**：allowVerify 开启后白名单命令 execFile 无 shell 执行，exit 0 才完成
- **相关性 + 隐式引用**：二元组重叠标 🎯；历史 [id] 自动续温（防御式读历史，取不到静默降级）