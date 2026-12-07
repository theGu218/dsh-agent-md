# dsh-agent-md 底层逻辑讲解

> 面向不熟悉 JavaScript 的读者。按"它干什么 → 怎么跑起来 → 核心怎么实现 → JS 机制扫盲"四层讲清楚。
> 配合 `ARCHITECTURE.md`（结构地图）和 `index.js`（全部代码）看。

## 0. 先建立直觉：这是个什么东西

它是给 DeepSeek Harness（DSH）这个 agent 框架用的**记忆插件**。

打个比方：agent 桌上有一叠便利贴。每次它要开口说话（向模型发请求）之前，插件自动把便利贴贴到它眼前（注入系统提示），于是它不会忘记早先的约束和任务。便利贴分两叠：**会话便利贴**（只属于当前窗口）和**项目共识**（同一项目所有窗口共享）。

插件本身不"思考"，它只做三件事：**把重要内容落到文件**、**每次请求把文件内容塞进提示**、**用规则约束模型怎么记/怎么算完成/怎么定权重**。判断仍由模型做，插件负责让判断有依据、有门槛、可追溯。

## 1. DSH 是怎么把它跑起来的（运行时）

DSH 是插件化的 agent 框架。一个插件就是一个 JS 模块，导出两样东西：`name`（名字）和 `apply(ctx, config)`（安装函数）。DSH 加载插件时调用 `apply`，把 `ctx` 和配置交给它。

`ctx` 是**服务总线**：通过 `ctx.get('服务名')` 拿到宿主提供的能力——

- `tools`：工具注册表。插件把 5 个工具注册进去，模型就能调用它们。
- `systemPrompt`：系统提示装配器。插件装两个 section（段落）：一个固定规则、一个动态记忆。
- `sessions`：会话存储。能拿到会话的工作目录、父子关系、历史事件。
- `agents`：当前活着的 agent 列表。
- `logger`：日志。

插件在 `apply` 里做三件事：

1. **注册工具**：`tools.register({name, description, parameters, execute})`。`parameters` 是 JSON Schema（告诉模型参数长什么样），`execute` 是模型调用时真正跑的函数。
2. **装两个提示 section**：`prompt.section({name, order, text})`。规则段 `text` 是固定字符串；记忆段 `text` 是一个**回调函数** `() => sectionFor(agent)`。
3. **监听事件**：`agent/created` 时给新 agent 装 section，`agent/disposed` 时卸载。

**最关键的一点**：记忆段的 `text` 是函数，DSH 在**每次装配**（准备一次模型请求的每一步）都会调用它。所以记忆永远是最新的——模型不需要"记得去读文件"，文件内容每次都在眼前。

注意"装配步"不等于"用户轮"：一条用户消息若触发工具循环，会产生多次装配。轮次钟数的是装配步（见 `PROBE.md`）。

## 2. 一条记忆的一生（数据流）

写入 → 落盘 → 注入 → 引用 → 降档 → 完成/归档/删除。

- **写入**：模型调 `agentmd_write` → 校验（weight 必填、w3 要 reason、task 要 acceptance）→ `withFileLock` 排队 → `readState` 读文件 → push 一条 entry → `saveState` 原子写。
- **落盘**：state 对象 → `serialize` 成 markdown → 写临时文件 → `rename` 覆盖。先写临时再改名是**原子写**：中途断电也不会留下半个坏文件。
- **注入**：每次装配 `sectionFor` → `readState`（带缓存）→ `renderInjection` 按权重渲染摘要 → 塞进系统提示。
- **引用**：模型调 `agentmd_touch` 上报 ids → 更新 `lastUsed`/`uses` → 降档回升。
- **降档**：长期没被引用的条目，渲染时"有效权重"降低（只改详略，不删条目）。
- **完成**：`done=true` 要给 evidence → 自动降权 → 可归档 → 彻底过时再删除。

## 3. 核心算法怎么实现

### 3.1 文件格式与 parse / serialize

记忆就是一个 markdown 文件。每条条目一行：`- [ ] 内容 <!--m:id wN lock uU tT-->`。元数据藏在 HTML 注释里——人渲染时看不见，插件能解析。

- `parse`：逐行读，识别段落标题（事实/任务/归档/手写笔记）、条目行、缩进字段行（理由/验收/证据/续行），还原成 state 对象。
- `serialize`：把 state 对象按固定格式写回 markdown。
- 为什么用 markdown：人能直接读、能手改，git 能 diff。

### 3.2 权重与降档

- **声明权重**（1–3）：模型写入时选，w3 必须附 reason。
- **有效权重** = 声明 − 闲置降档：`floor(闲置步数 / decayTurns)` 降几档。
- 豁免：锁定、已完成、fact（约束长期有效）、未跟踪引用的旧条目。w3 任务保底 2（不沉底）。
- 降档只改渲染详略，不改声明权重，被引用后回升（**可逆**）。
- 为什么这么设计：防止模型写入时把什么都标 w3；让"使用事实"而非"一次性自述"决定重要性。

### 3.3 智能截断

设了 `maxPromptChars` 且超限时，不盲目砍尾巴，而是逐级折叠：level 0 全量 → 1 折低档(w1) → 2 压中档(w2) → 3 压高档(w3) → 仍超才硬切。**高权重约束最后被牺牲**。

### 3.4 轮次钟

每次父会话装配 +1，按文件计。落盘到文件的 `turn` 标记，重启后恢复基线。父子去重：子代理共享父文件，但只有父会话装配推进轮次，避免双速降档。

### 3.5 写互斥

工具调用可能并发。读-改-写必须排队，否则丢更新。`withFileLock` 给每个文件维护一条 Promise 链，新操作接在上一个后面跑。

### 3.6 相关性与隐式引用

- **相关性**：条目与最近对话的字符二元组重叠 ≥0.35 → 标 🎯，同权重时排前（权重仍优先）。
- **隐式引用**：历史里出现 `[id]` → 刷新该条目 lastUsed（隐式 touch），减少对显式 `agentmd_touch` 的依赖。
- 防御式读历史：`snapshotEvents` 取不到就静默降级，不影响基本记忆。

### 3.7 真实验收命令

`allowVerify` 开启后，`update` 可传 `verify={command,args}`。用 `execFile`（**无 shell**）跑白名单命令，带超时，exit 0 才算完成，真实输出当证据。安全边界：裸命令名、白名单、拒绝路径/空格/shell 语法。

## 4. 你需要懂的 JS 机制（扫盲）

下面这些是读懂 `index.js` 需要的 JS 概念，用大白话解释：

- **模块导出 `export`**：插件把 `name` 和 `apply` 交给 DSH，像一张"登记表"。`import` 则是从别的模块拿东西（如 `node:fs` 的文件读写）。
- **函数与回调**：`text: () => sectionFor(agent)` 是回调——DSH 需要时才调用它。像"留个电话号码，对方回头打给你"。
- **闭包**：`apply` 里定义的函数能记住外层变量（`cache`、`turns`、`cfg`）。像函数随身带的"背包"，里面装着它要用的状态。
- **Map**：键值对容器。`cache.set(file, ...)` 存、`cache.get(file)` 取。像"字典"，按文件名查解析结果。
- **对象与数组**：一条 entry 是对象 `{id, text, weight, ...}`（一张卡片），`entries` 是数组（卡片盒）。
- **解构**：`const { cwd, file } = toolContext(...)` 从返回对象里一次取出两个字段，少写几行。
- **箭头函数**：`(x) => x + 1` 是函数的简写，等价于 `function(x){ return x+1 }`。
- **Promise / async / await**：异步操作（读文件、跑命令）用 `await` 等它完成再继续。`withFileLock` 用 Promise 链把操作排队。`async execute` 表示这个工具函数里有异步等待。
- **正则表达式**：`META_RE = /<!--m:...-->/` 从一行里抽出元数据，像"模板匹配器"。`\d+` 匹配数字，`\s+` 匹配空白。
- **展开与拷贝**：`{...entry}` 复制一张卡片。update 先克隆再改，校验失败就丢弃克隆，不污染缓存（这是 v0.5 修的 #1 bug）。

## 5. 功能 → 代码位置对照

| 功能 | 函数 | 模块 |
| --- | --- | --- |
| 解析/序列化文件 | `parse` / `serialize` | format |
| 有效权重/降档 | `effectiveWeight` | scoring |
| 相关性 | `bigrams` / `relevanceScore` | scoring |
| 证据格式校验 | `checkEvidence` | format |
| 注入渲染/智能截断 | `renderInjection` | render |
| 项目共识渲染 | `renderProject` | render |
| 轮次钟（单一所有者） | `createClock` | clock |
| 写互斥/缓存读/原子写 | `createStore` | store |
| 真实验收命令 | `createVerify` | verify |
| 读历史/隐式引用/工具选层 | `createHost` | host |
| 五个工具 | `createTools` | tools |
| 注入入口/接线 | `sectionFor` / `apply` | index |

## 6. 已知边界（诚实说明）

- **reason / evidence 只能查格式，不能查语义真伪**：模型可能编造看似合理的理由。真实验收命令对"可跑命令验证的任务"部分缓解了这一点，但不是所有记忆都能跑命令验证。
- **相关性是二元组近似，不是语义理解**：它衡量字面重叠，不懂同义词。
- **隐式引用依赖历史可读**：取不到历史时静默降级。
- **轮次钟数装配步，不是用户轮**：调 `decayTurns` 时要理解这个口径。
- **架构**：v0.9.0 起为 TypeScript 多模块（`src/*.ts` → `dist/*.js`），五层单向依赖；早期单文件是起步取舍，需求长大后已拆分。