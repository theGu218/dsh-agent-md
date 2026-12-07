# dsh-agent-md · 项目结构大纲（v0.8.0）

> 一句话：给 DeepSeek Harness（DSH）用的**会话级记忆插件**。每个会话一份 md 文件，每次模型请求自动注入；用工具层门槛约束"记什么、算不算完成、权重怎么定"。
>
> 本文件描述项目**现有组成**。行号对应 `index.js`（共 1173 行），便于按图索骥。

---

## 1. 文件清单

| 文件 | 职责 |
| --- | --- |
| `index.js` | 全部 Host 侧逻辑，单文件 1173 行 |
| `cordis.patch.yml` | 向 DSH profile 插入插件行 `id: agent-md` |
| `locale/zh.json`、`locale/en.json` | 插件管理面板的标题与描述 |
| `icon.svg` | 插件图标 |
| `tools/smoke.mjs` | 122 项冒烟测试，用假 ctx 跑，无需运行 DSH |
| `PROBE.md` | DSH Host 接口探测记录（section 语义、装配步口径、历史可访问性） |
| `UNDER_THE_HOOD.md` | 底层逻辑讲解（面向不熟悉 JS 的读者） |
| `package.json` | 元数据、脚本、exports、`dsh.bundle.patch` |
| `README.md` / `CHANGELOG.md` / `LICENSE` / `.gitignore` | 文档与配置 |

---

## 2. index.js 模块地图

### A. 常量与规则（32–128）
- `name` 导出；`execFileAsync`；`boundMap`（37，有界 Map 工具）；`resolveVerifySpawn`（46，Windows npm 解析）
- 默认值与上限：DEFAULT_DIR/MAX_CHARS/MAX_TEXT…；权重反馈 DECAY_TURNS/W3_LIMIT/LOCK_LIMIT；验收 VERIFY_ALLOWLIST/TIMEOUT；安全阀 MAX_CACHE_FILES=256/MAX_TURN_FILES=1024
- 标记与正则：`MANAGED_MARK`、`TURN_RE`（整行锚定）、`META_RE`/`META_RE_G`、段落正则
- `emptyState()`（含 turn:0）、`cloneState`（深拷 continuation/turn）
- `RULES_TEXT`：固定系统提示词

### B. 文件格式（130–285）
- `clampWeight`；`effectiveWeight`（130）：声明 − 闲置降档；锁定/已完成/fact/未跟踪豁免；w3 保底 2
- `checkEvidence`（143）+ `SELF_CLAIM_RE`：证据格式校验
- `lastMeta`（159）：取行尾最后一个 meta；`singleLineProblem`（168）：拒绝换行
- `parse`（173）：md → `{entries, freeText, turn}`；整行锚定标记 + 行尾 meta
- `serialize`（249）：state → md（turn 标记 + 四段 + 理由行 + 续行 + 元数据）

### C. 注入渲染（287–473）
- `clip`（287）；`eventText`（292）；`bigrams`（314）/`relevanceScore`（322）
- `renderInjection`（331）：有效权重排序/详略；🔒/↓/⚠/🎯；稀缺；智能截断（硬切预留后缀）；相关性
- `renderFull`（423）；`renderProject`（461，项目共识块）

### D. 插件主体 `apply(ctx, config)`（475–1087）
- 配置解析：`positive()`；maxChars/decayTurns/w3Limit/lockLimit；allowVerify/verifyAllowlist/verifyTimeout
- Maps：cache/installed/turns/writeLocks/ioWarned；`withFileLock`（498，尾清理）；currentTurn/bumpTurn（有界）
- `runVerify`（517）：白名单 + resolveVerifySpawn + execFile 无 shell + 超时 + 单行证据
- 路径与读写：`fileNameFor`（570，哈希+project 保留名）、`memoryDir`（581，边界）、memoryFile、`projectFile`（599）、sessionKey、isSubagent、`recentContext`（638）、`implicitTouch`（658）、`readState`（676，ENOENT 分类+turn 基线+有界）、`saveState`（708，原子写+turn）、newId
- 会话定位：cwdOf、`toolContext`（752，scope）
- 工具定义：`DEFINITIONS`（775）：write（777）/update（857）/forget（984）/read（1013）/touch（1029）；单行校验；update 预检+指纹+终态 w3 理由；四个写工具包 withFileLock
- 注册：`ctx.inject(['tools'])`

### E. 提示注入与生命周期（1089–1173）
- `sectionFor`（1089）：先 readState 恢复基线再 bumpTurn；项目块+会话块全局预算
- disarm、install、uninstall；事件 agent/created、agent/disposed；补装与 teardown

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
- `npm test` = `node tools/smoke.mjs`（122 项断言，假 ctx）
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
- **往返一致**（v0.8）：单行字段校验 + 行尾 meta + 整行锚定标记，多行/伪 meta 不破坏结构
- **失败关闭**（v0.8）：非 ENOENT 读故障中止写入并告警，防覆盖旧内容
- **全局预算**（v0.8）：最终注入严格 ≤ maxPromptChars（含项目块与极小预算）
- **验收一致**（v0.8）：命令前确认条目 + 指纹比对 + 终态 w3 理由；Windows npm 经 npm-cli.js 无 shell
- **有界资源**（v0.8）：写锁尾清理 + cache/turns 安全阀；文件名哈希防碰撞 + project 保留名 + memoryDir 边界