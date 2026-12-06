# DSH Host 接口探测记录（路线图第 1 项）

> 目的：弄清 `systemPrompt.section` 回调的真实语义、轮次计数口径、历史是否可访问，
> 为 `decayTurns` 调参与后续路线图（#3 隐式引用、#11 相关性）提供依据。
> 方法：阅读 DSH 开源代码（<https://github.com/deepseek-ai/deepseek-harness>）+ plur.ai 博客，
> 属源码阅读结论，未做活体探针。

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

## 3. 历史可访问（后续项可行性）

- `ctx.sessions`（SessionStore）→ `session.readEvents()`（异步）/
  `session.snapshotEvents()`（同步，已弃用）。
- `AssembleContext` 带 `.agent`；装配传入 Session / modelSelection / toolSet。
- 这意味着后续 **#3 隐式引用检测**（从历史里识别模型实际用到了哪条记忆）与
  **#11 相关性排序** 技术上可行——属路线图第 7 项，本轮不做。

## 4. 对本项目的影响（v0.6 已落地）

- 轮次钟经文件 `turn` 标记**跨重启持久化**（懒恢复基线）。
- 父子会话共享一份文件，**只有父会话装配推进轮次**，避免双速降档。
- `decayTurns` 调参须理解"装配步"口径。
