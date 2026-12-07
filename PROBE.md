# DSH Host 接口探测记录（路线图第 1 项）

> 目的：弄清 `systemPrompt.section` 回调的真实语义、轮次计数口径、历史是否可访问，
> 为 `decayTurns` 调参与后续路线图（#3 隐式引用、#11 相关性）提供依据。
> 方法：阅读 DSH 开源代码（<https://github.com/deepseek-ai/deepseek-harness>）+ plur.ai 博客，
> 属源码阅读结论。v0.8.1 补充：直接检索本机真实安装 `D:/DSHraness/resources/app.asar` 证实事件结构（见 §5）。

## 1. section 回调语义

- `systemPrompt.section({ name, order, text })`：`text` 可为 `string` 或
  `(context: AssembleContext) => string`，**同步**回调。
- 调用时机：**每次装配**（each proposed step，在 `agent/pre-step` 之前）都会调用。
- 重试复用装配结果，**不重新调用**回调。
- 装配做差量：trimmed text 与已提交版本比较，相同则不发送（但回调仍会执行）。

## 2. 关键口径：装配步 ≠ 用户轮

轮次钟数的是**装配步**，不是用户对话轮。一个用户轮里若含工具循环，会产生多个装配步。
因此 `decayTurns=12` 实际对应的用户轮数更少。已在 RULES_TEXT 与 README 注明；
若想按"用户轮"口径降档，应把 `decayTurns` 调大。

## 3. 历史可访问（v0.8.1 经真实 app.asar 证实，修正早期猜测）

- **Session 挂在 `agent.session`**（源码 `ownsSession: this.agent.session === session`）。
  `Session` 类有 `header` / `id` / `snapshotEvents(fromSeq?, toSeq?)`（同步，返回 `SessionEvent[]`）。
- `ctx.get('sessions').get(id)` 返回 **controller record**（带 `.agent` / `.ownsSession`），
  **不是 Session**，没有 `.snapshotEvents()`。早期"SessionStore.get→Session"猜测有误。
- 可靠路径：`agent.session.snapshotEvents()`（v0.8.1 已改用，附 sessions.get 解包兜底）。
- **#3 隐式引用 / #11 相关性** 技术可行，但早期 `eventText` 按猜测结构解析 → 对真实事件全返回空 →
  项7 曾是死代码；v0.8.1 按真实结构修复（见 §5）。

## 4. 对本项目的影响（v0.6 已落地）

- 轮次钟经文件 `turn` 标记**跨重启持久化**（懒恢复基线）。
- 父子会话共享一份文件，**只有父会话装配推进轮次**，避免双速降档。
- `decayTurns` 调参须理解"装配步"口径。


## 5. 真实事件结构（v0.8.1，app.asar 源码证实）

会话事件统一为 `{ type, data }`。消息相关类型：

| type | data 结构 | 文本位置 |
| --- | --- | --- |
| `user/message` | `UserMessage`（data 即消息） | `data.content[]` |
| `assistant/message` | `{turn, step, message, stream[]}` | `data.message.content[]` + `data.stream[].texts` |
| `system/message` | `{turn, step, message}` | `data.message.content[]`（含本插件注入记忆，**排除避免自指**） |
| `developer/message` | `{turn, step, message}` | `data.message.content[]` |

- `content` 是 `ContentBlock[]`，文本块 `{type:'text', text}`（DSH 内部 `textOf` 同款）。
- `AssistantStreamRecord` 文本在 `texts: string[]`（`type:'text-chunks'`）。
- 本插件 `eventText` 只取 `user/message` + `assistant/message`，排除 system/developer。
- **验证状态**：解析逻辑已用真实结构冒烟覆盖（124 项）；`agent.session.snapshotEvents` 路径经源码证实。
  活体 DSH 运行时最终确认仍待观察（相关条目应出现 🎯）。
