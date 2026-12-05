# dsh-agent-md · 项目结构大纲（v0.5.0）

> 一句话：给 DeepSeek Harness（DSH）用的**会话级记忆插件**。每个会话一份 md 文件，每次模型请求自动注入；用工具层门槛约束"记什么、算不算完成、权重怎么定"。
>
> 本文件描述项目**现有组成**。行号对应 `index.js`（共 813 行），便于按图索骥。

---

## 1. 文件清单

| 文件 | 职责 |
| --- | --- |
| `index.js` | 全部 Host 侧逻辑，单文件 813 行 |
| `cordis.patch.yml` | 向 DSH profile 插入插件行 `id: agent-md` |
| `locale/zh.json`、`locale/en.json` | 插件管理面板的标题与描述 |
| `icon.svg` | 插件图标 |
| `tools/smoke.mjs` | 62 项冒烟测试，用假 ctx 跑，无需运行 DSH |
| `package.json` | 元数据、脚本、exports、`dsh.bundle.patch` |
| `README.md` / `CHANGELOG.md` / `LICENSE` / `.gitignore` | 文档与配置 |

---

## 2. index.js 模块地图

### A. 常量与规则（29–75）
- `name` 导出（29）
- 默认值与上限：`DEFAULT_DIR`、`DEFAULT_MAX_CHARS`、`MAX_TEXT/ACCEPTANCE/EVIDENCE/REASON`（31–37）
- 权重反馈参数：`DEFAULT_DECAY_TURNS=12`（39）、`DEFAULT_W3_LIMIT=5`（41）
- 文件标记与正则：`MANAGED_MARK`、`META_RE`（含 lock/u/t 捕获）、段落正则（42–45）
- `emptyState()`（47）：每次返回新对象，防多会话串内容
- `RULES_TEXT`（49–75）：固定系统提示词（三问、权重必填+理由、用户锁、引用上报、降档/稀缺标记、验收/证据纪律、归档规则）

### B. 文件格式（77–217）
- `clampWeight`（77）：权重钳制 1–3
- `effectiveWeight`（87）：**有效权重 = 声明权重 − 闲置降档**；锁定/已完成/未跟踪引用者豁免
- `checkEvidence`（99）+ `SELF_CLAIM_RE`（98）：证据格式校验，拒纯自述
- `parse`（113）：md → `{entries, freeText}`，识别 `理由/验收/证据` 缩进行与 lock/u/t 元数据
- `serialize`（182）：state → md（四段 + 理由行 + 扩展元数据）

### C. 注入渲染（219–314）
- `clip`（219）：截断
- `renderInjection`（223）：动态摘要，按**有效权重**排序/详略；标记 🔒/↓/⚠；w3 稀缺提示
- `renderFull`（278）：`agentmd_read` 全文，显示理由、锁定、引用记录、声明→有效档位

### D. 插件主体 `apply(ctx, config)`（316–744）
- 配置解析：`maxChars` / `decayTurns` / `w3Limit`（317–331）
- 三个 Map：`cache`（解析缓存）、`installed`（已装 agent）、`turns`（**轮次钟**）（332–335）
- `currentTurn`（336）、`bumpTurn`（339）：每次注入渲染 +1，按文件计，零新 API
- `log`（343）
- **路径与读写**：`fileNameFor`（358）、`memoryDir`（364）、`memoryFile`（370）、`sessionKey`（374，子会话随父）、`readState`（393，mtime+size 缓存）、`saveState`（416，原子写）、`newId`（428）
- **会话定位**：`cwdOf`（438）、`toolContext`（459）
- **工具定义**：`TOOL_OUTPUT`（466）+ `DEFINITIONS`（481–724）：write（483）/ update（552）/ forget（648）/ read（674）/ touch（689）
- **注册**：`ctx.inject(['tools'])`（726）

### E. 提示注入与生命周期（746–813）
- `sectionFor`（746）：bumpTurn + 渲染注入
- `disarm`（759）、`install`（764，两 section：order 160 规则 / 161 动态记忆）、`uninstall`（785）
- 事件：`agent/created`（792）、`agent/disposed`（795）
- 补装与 teardown：`ctx.inject(['systemPrompt'])`（801）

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
| `uses` / `lastUsed` | 引用次数 / 最近引用轮次（驱动闲置降档） |

**有效权重**（渲染时计算，不持久化）：`effectiveWeight = 声明权重 − floor(闲置轮数 / decayTurns)`，钳制 1–3；锁定/已完成/未跟踪引用者不降。

### 文件格式（四段）
1. `## 事实与约束`
2. `## 任务`（缩进行 `理由：` / `验收：` / `证据：`）
3. `## 归档（不注入；archive=false 可恢复）`
4. `## 手写笔记`

元数据：`<!--m:id wN [lock] [uU] [tT]-->`；管理标记：`<!-- dsh-agent-md:managed v1 -->`。

---

## 4. 数据流

- **写入**：工具 → `toolContext` → `readState` → push（记录 lastUsed=当前轮）→ `saveState`
- **注入**：每次请求 → `section.text()` → `sectionFor`（bumpTurn）→ `readState` → `renderInjection`（按有效权重）→ 系统提示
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

---

## 6. 测试与打包

- `npm run check` = `node --check index.js`
- `npm test` = `node tools/smoke.mjs`（62 项断言，假 ctx）
- `package.json`：`exports`、`files`、`dsh.bundle.patch → cordis.patch.yml`

---

## 7. 关键设计约束

- **零外部依赖**：一切走 `ctx`
- **会话隔离** + 子会话随父
- **原子写** + mtime/size 缓存 + 幂等 install
- **工具层硬门槛**：weight 必填 / w3 理由 / acceptance / evidence 格式 / 锁定只升不降 / 归档先于删
- **权重多源**：必填选档（模型）+ 用户锁（人）+ 引用反馈（使用事实），不再纯靠一次性自述
- **降档可逆**：只改渲染不删条目；手写/旧条目豁免