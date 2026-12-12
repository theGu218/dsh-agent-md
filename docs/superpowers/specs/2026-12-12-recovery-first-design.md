# dsh-plan-md 恢复导向修复设计（讨论稿）

日期：2026-12-12
状态：**已实施**（用户 2026-12-13 认可 5 决策点 + 方向 A）。R1–R6 已落地并发 1.3.0，并入主设计稿 final-5；真实宿主 E2E 验证死循环已治（docs/evidence/2026-12-13-v1.3.0-recovery-host-e2e.md）。
背景版本：v1.2.0
触发：用户真实使用中，模型陷入"写不进 → 绕开 → 被锁死"死循环（§1）。

## 1. 问题与根因（诚实复盘）

现象：模型 propose 带 w4 约束被拒（W4_NO_USER_EVIDENCE）→ 改用原生工具直接改 plan.md → 插件检测"工具外修改"置 blocked → 仍写不进那条 w4 → 死循环；模型还手改 state.json 填假哈希，越搞越乱。

根因（设计层面，非仅模型行为）：
1. **拒绝无出口**：门禁 fail-closed 只返回错误码，不告诉模型合法下一步，把它逼向绕开。
2. **w4 校验脆**：必须逐字匹配用户原话，轻微格式差异即误拒；且无降级出口。
3. **blocked 无引导**：恢复路其实存在（revise 可从 blocked 恢复，已核对状态机），但注入/错误没告诉模型，它误以为是死路。
4. **外部修改一刀切 blocked**：检测本身对，但没给"接受手改 / 重置"的合法出口。
5. **无安全重置**：模型只能手改 state.json 自救，反而造成 corruption。
6. **反思**：1.2.0 增加就绪门槛 = 更多拒绝面，却没配套恢复路，加剧死循环。**只加卡不加出口，等于训练模型绕过插件。**

## 2. 设计原则转向

- 核心承诺仍硬卡：不能自批、w4 需用户证据、完成需证据、一次一块。这些不松。
- **但每次拒绝必须给合法出口**（fail 带 hint）；每个受限状态必须有引导恢复路。
- happy path 要顺：让"走正道"比"绕开"更省事。
- 反绕开立规：严禁手改 plan.md / state.json；卡住走 revise / acknowledgeEdit / resetSession / 求助。

## 3. 具体设计

### R1 拒绝即带出口（hint 机制）
- fail() 返回增加 hint 字段；工具 output schema 增加 hint；模型可见。
- 各门禁出口文案（示例）：
  - W4_NO_USER_EVIDENCE → "w4 需用户逐字原话。出口：附用户真说过的原话；或降为 w3 附违反后果理由。勿绕开插件改文件。"
  - APPROVE_NOT_READY → "未就绪：{缺项}。出口：澄清阻塞问题 / checkAssumption 体检关键前提；就绪后再请批准。"
  - NOT_PROPOSED（blocked）→ "当前 blocked。出口：planmd_revise 重提计划可解除；或 acknowledgeEdit 接受手改。"
  - 其余拒绝同理附出口。
- 规则注入：被拒按 hint 走合法路径。

### R2 w4 匹配规范化 + 降级出口 + 使用澄清
- checkWeight 比对前对 quote 与用户消息做空白规范化（折叠连续空白、去首尾），减少误拒；仍要求是真实用户消息的子串（不弱化"真实原话"承诺，不做语义模糊匹配）。
- 规则澄清：w4 仅用于"用户明确强调的核心要求"；重要但非用户强调 → w3 附理由。减少滥用 w4。
- 降级出口由 R1 hint 给出。

### R3 blocked 恢复引导
- renderInjection：status=blocked 时置顶"如何解除"块：
  "计划被暂停。合法恢复：① planmd_revise 重提计划（回到 proposed 重批）；② 若因手改被锁，acknowledgeEdit 接受手改并重批；③ 实在坏了 resetSession 重置（需用户同意）。勿手改文件。"

### R4 外部修改：保留检测 + 给合法出口
- 保留"工具外修改 → blocked"检测（安全信号不动）。
- 新增 planmd_update.acknowledgeEdit：承认当前 plan.md 手改内容为新契约——重算 contractHash、递增 planVersion、经 contract-change→revising→proposed，要求用户重新批准。把"手改"纳入合法轨道（重批），而非逼模型绕开。
- 仅当存在哈希不符时可用；记录 changeLog。

### R5 安全重置
- 新增 planmd_update.resetSession（需 userQuote 真实用户证据）：原子重置本会话 plan.md + state.json 为初始空状态，清读取记录。给模型合法自救路，杜绝手改 state.json。
- 需用户同意（毁历史，属高风险动作）。

### R6 反绕开规则强化
- rules.ts 增："严禁绕开插件直接改 plan.md / state.json；被拒按 hint 走；卡住用 revise / acknowledgeEdit / resetSession 或向用户求助。绕开会被锁且更难恢复。"

## 4. 工具面与状态机影响
- planmd_update 增 acknowledgeEdit / resetSession 两个动作（仍 9 工具，不新增工具名）。
- fail 结构 + output schema 增 hint。
- 状态机复用现有事件（contract-change / revising / revise-done）；resetSession 回 none。无新状态。
- 契约哈希算法不变（acknowledgeEdit 重算用现有 normalizeContract）。

## 5. 验收补充（可测）
- G22：W4_NO_USER_EVIDENCE 拒绝返回含降级出口 hint。
- G23：blocked 注入含恢复引导。
- G24：blocked + 手改 → acknowledgeEdit → proposed 且哈希一致。
- G25：resetSession 无用户证据拒绝；有证据重置为初始态。
- G26：空白差异的 w4 原话规范化后匹配通过。
- G27：规则含反绕开条款。

## 6. 实施分期与风险
- 一期（恢复机制，低风险）：R1 hint + R3 引导 + R6 规则 + R2 规范化。假宿主测试即可背书。
- 二期（新动作，中风险）：R4 acknowledgeEdit + R5 resetSession。需测试 + 真实宿主 E2E（重置 / 接受手改路径）。
- 风险：acknowledgeEdit 接受手改 w4（source=manual）→ 仍须用户重批，主权不失；resetSession 需用户证据防模型擅自清计划。
- 版本：1.3.0（行为变更，E2E 背书）。

## 7. 需并入主设计稿的条目（评审后 final-5）
- §0 增铁律：拒绝必须给合法出口；严禁绕开插件改文件。
- §6.3 外部修改：补 acknowledgeEdit 合法接受路径。
- §7 planmd_update：补 acknowledgeEdit / resetSession。
- §5.2 w4：补空白规范化匹配 + 降级出口 + 使用澄清。
- §8 注入：补 blocked 恢复引导。
- §12 补 G22–G27。

## 8. 待评审决策点
1. acknowledgeEdit 接受手改后强制重批（而非直接生效）——认可？
2. resetSession 需用户原话证据——认可？
3. w4 仅空白规范化（不做语义模糊匹配，保住"真实原话"承诺）——认可？
4. 外部修改仍自动 blocked（只加出口、不弱化检测）——认可？
5. 分两期、发 1.3.0——认可？