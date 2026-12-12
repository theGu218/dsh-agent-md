# dsh-plan-md 设计稿

日期：2026-12-09  
状态：已定版（2026-12-09）  
来源：由 dsh-agent-md v0.10.0 重构讨论形成

## 0. 前置铁律（唯一权威）

本节是插件内部最高优先级规则。其余章节为展开说明；若表述冲突，以本节为准。

1. 任务前必须通过 planmd_read 读取当前会话 plan.md；注入摘要不算已读。
2. 无计划或未批准，不执行任务；lite 也必须留最小计划记录。
3. 批准必须来自真实用户意图，并绑定当前计划版本；模型不能自批。lite 以用户原始指令为批准证据，是本条显式例外。
4. w4 是用户核心要求，自动锁定；模型不能降权、解锁或擅自删除。
5. 用户手改优先于模型；契约区变更必须重新确认。
6. 一次只执行一个活动块；完成必须有证据。
7. 第一版不硬拦截 DSH 原生执行工具；原生绕过采用强提示与事后检测。
8. 不做类似插件兼容、集成或冲突仲裁适配。
9. 计划未就绪（存在阻塞问题或关键前提未通过只读体检）不得进入待批准/批准；模型不得催促用户批准（§5.6）。
10. 门禁拒绝必须返回合法出口（hint）；严禁绕开插件直接改 plan.md/state.json，卡住走 revise/acknowledgeEdit/resetSession 或求助（§5.7）。

## 1. 背景

dsh-agent-md 已解决“会话记忆遗忘”的问题：每会话一份记忆文件，每次模型请求注入，并用工具层约束权重、验收、证据和归档。

新的问题不是“记不住”，而是 DSH 执行力太强：用户还没说清楚功能，模型就开始执行；任务一口气做完，缺少分块验收和计划对照。

dsh-plan-md 的目标是把插件从“记忆维护”重构为“执行合同维护”：

> 先澄清，再计划；用户批准后分块执行；每块自验并对照 plan.md；偏航时暂停或重新批准。

## 2. 目标与非目标

### 目标

1. 在关键需求不清楚时，先澄清，不直接执行。
2. 生成用户可读、可改的结构化 plan.md。
3. 计划必须经过真实用户批准，模型不能自批。
4. 批准后自动逐块执行，但同一时间只有一个活动块。
5. 每块完成必须有可核对证据，并对照验收标准。
6. 用户明确强调的核心要求拥有最高权重 w4，并自动锁定。
7. 每个会话计划独立；项目级约束可共享。
8. CI/CD 覆盖状态机、真实宿主集成、打包安装和发布门禁。

### 非目标

1. 不做通用项目管理工具。
2. 不替代 DSH 自身权限系统。
3. 第一版不硬拦截 DSH 原生执行工具；原生绕过采用强提示与检测，宿主拦截仅作为未来增强。
4. 不自动把旧 agent-md 任务迁移成已批准计划。
5. 不引入运行时第三方依赖。
6. 不做类似任务/计划/todo 插件的兼容、集成或冲突仲裁适配。

### 2.1 最高优先级前置规则：任务前必读 plan.md

任何任务开始前，必须先读取当前会话 plan.md。该规则是插件内部最高优先级前置动作。

1. plan.md 不存在：先澄清或创建草案，不执行任务。
2. plan.md 存在但未 approved：不执行任务，先请求用户批准。
3. plan.md 存在且 approved：只执行当前合法 chunk。
4. 模型不得以“任务简单”“用户催促”“已有记忆”为由跳过读取计划。
5. 启动块前必须校验当前计划已被读取；契约区变更后，旧读取记录失效，必须重新读取。
6. 该优先级仅指插件内部规则，不覆盖 DSH 系统/开发者安全指令。
7. 第一版对 DSH 原生执行工具采用强提示，不承诺硬拦截；宿主拦截只作为未来增强。
8. lite 小任务可免独立草案批准，但仍必须读取或创建最小 plan.md 记录，并以用户原始指令作为批准证据。
## 3. 核心产品流程

```text
用户请求
  → 读取当前会话 plan.md（最高优先级前置动作）
  → 提取目标 / 约束 / 歧义
  → 阻塞性歧义：提问，保持 clarifying
  → 非阻塞歧义：写入可见假设
  → 生成 plan.md 草案，进入 proposed
  → 用户批准，进入 approved
  → 启动一个依赖已满足的 chunk
  → 执行当前 chunk
  → 自验：验收 / 范围 / 计划一致性
  → 通过：记录证据，进入下一块
  → 失败：最多范围内自修 2 次
  → 仍失败 / 超范围 / 计划错误 / 高风险：暂停
  → 全部必要块完成：completed
```

## 4. 状态机

### 4.1 计划状态

```text
none         无计划文件，尚未创建执行合同
clarifying   需求澄清中，存在阻塞性问题或尚未形成草案
proposed     草案已生成，等待用户批准
approved     用户已批准，可以启动执行块
executing    正在执行或验证某个块
revising     契约区发生变更，需要重新批准
blocked      自验失败、偏航、外部冲突、高风险或用户临时变更暂停
completed    所有必要块完成并有证据
```

### 4.2 计划转换

| 当前状态 | 事件 | 下一状态 |
| --- | --- | --- |
| clarifying | 阻塞性问题清空，草案含目标与块验收 | proposed |
| proposed | 插件校验到真实用户批准消息，且绑定当前计划版本 | approved |
| proposed | 用户手改 status=approved | approved，来源 manual |
| approved | 启动合法 chunk | executing |
| executing | 当前块验证通过且还有必要块 | executing |
| executing | 所有必要块完成 | completed |
| executing | 契约区变更 / 计划错误 | revising |
| executing | 自修 2 次仍失败 / 超范围 / 高风险 / 外部冲突 / 用户临时变更 | blocked |
| revising | 修订完成，等待重新批准 | proposed |
| revising | 出现新的阻塞性歧义 | clarifying |
| blocked | 用户处理后继续执行 | executing |
| blocked | 用户处理后需要改计划 | revising |
| blocked | 用户处理后需要澄清 | clarifying |
| none | 创建草案或开始澄清 | clarifying / proposed |
| executing | 出现新阻塞性歧义 | clarifying |
| approved | 用户手改契约区 | revising |
| proposed | 用户提出新阻塞问题 | clarifying |
| completed | reopen w0 项或用户恢复任务 | executing / revising |
| approved | lite 单步完成且证据通过 | completed |
| none/clarifying/proposed/approved/completed | lite 记录写入（lite-approve） | approved |
| executing | 启动下一合法块（start） | executing |
| 任意非 blocked 状态 | 检测到工具外契约修改（external-edit） | blocked |

模型工具不能直接把计划写成 approved。用户手改 approved 视为用户显式批准，但必须记录来源为 manual。

非法转移一律拒绝，并返回当前合法目标状态集合。全部转移经 state.ts 矩阵强制（planEvent/chunkEvent），非法转移失败关闭。propose/revise 自执行/批准等态经 contract-change→revising→revise-done 回到 proposed；lite 仅允许 none/clarifying/proposed/approved/completed 态写入（executing/revising/blocked 拒绝 LITE_STATUS_INVALID）。verifying 为 verify_chunk 锁内瞬态（内存进入、终态原子落盘），不单独持久化。外部修改检测仅在非 blocked 态触发，避免重复变更记录。契约修订（propose/revise/acknowledgeEdit）使计划离开执行态时，active/verifying 块经 interrupt 转 partial 并释放旧 frozen；重批后 planmd_start_chunk 可重启 partial 块（resume→active，重建基线，保留证据与自修计数）。

revising 不直接到 approved；修订后必须回到 proposed，再走用户批准。这是有意设计，确保关键变更重新批准。

计划级备注：计划可进入 completed 但含 done-unverified 块；注入必须标注“含未验证块”，用户可要求补验。

### 4.2.1 契约区、运行区、版本与读取记录

#### 契约区

契约区参与 planVersion / planHash / 批准绑定 / 读取记录失效：

```text
目标
非目标
已确认约束（含权重与 lock 标记）
假设区全部正文
块 id / 验收 / 范围 / 例外 / 禁止动作 / 依赖
```

假设区整体属于契约区，不由模型自判。执行中新增或修改假设构成契约变更，需暂停并重新确认。

#### 运行区

运行区不参与契约哈希，不触发批准失效：

```text
status
mode
当前活动块
assemblyStep
自修计数
证据
done-unverified 标记
tombstone
变更记录
轻量任务记录
```

status 迁移、mode 切换、证据写入、w0 清理计数均不得导致旧批准失效。否则 approve 会自锁。

#### 契约哈希规范化

planHash 覆盖契约区全部正文，含用户手写行。规范化规则：

1. 按固定字段顺序序列化：目标 → 非目标 → 已确认约束 → 假设 → 块定义。
2. 块按 id 排序。
3. 去除首尾与连续空白。
4. 托管注释的语法不计入，但其语义字段（权重、lock、deps、范围等）计入。
5. 用户手写正文计入。
6. 运行区字段一律不计入。

#### 版本标识

```text
planId：会话计划稳定 id
planVersion：仅契约区变更时递增
planHash：契约区规范化内容哈希（含手写行）
```

planId / planVersion / planHash 写入 plan.md 元数据。批准绑定当前 planVersion / planHash。只有契约区变更才使旧批准和旧读取记录失效。

#### 读取记录

1. 只有 planmd_read 工具调用产生读取记录；注入摘要不算已读。
2. 读取记录写入 .planmd/<session>/state.json。
3. 记录绑定 planId + planVersion + planHash。
4. 契约区变更后旧读取记录失效；运行区变更不失效。
5. 进程重启后读取记录失效，需重新 planmd_read。
6. 读取记录失效时，恢复序列为：注入提示 → planmd_read → 继续；不要求重新批准，除非 planVersion 变化。
7. 子代理继承父会话读取记录，但不能替代父会话批准。

#### 子代理工具权限矩阵

| 工具 | 父会话 | 子代理 |
| --- | --- | --- |
| planmd_read | 允许 | 允许 |
| planmd_propose | 允许 | 拒绝 |
| planmd_approve | 允许 | 拒绝 |
| planmd_revise | 允许 | 拒绝 |
| planmd_update | 允许 | 拒绝 |
| planmd_start_chunk | 允许 | 拒绝 |
| planmd_verify_chunk | 允许 | 拒绝 |
| planmd_project_update | 允许 | 拒绝 |
| planmd_import_legacy | 允许 | 拒绝 |

子代理越权调用一律拒绝，错误码 SUBAGENT_NOT_AUTHORIZED。子代理可在父当前活动块范围内执行原生工具，并回传证据供父会话调用 verify。

#### 计数器

统一使用持久化 assemblyStep，写入 state.json。w0 保留期、自修计数、清理计数均按 assemblyStep 计。重启不丢计数，但读取记录失效。

### 4.3 块状态

```text
pending    未开始
active     当前执行中
verifying  当前自验中
done       已完成且有可核对证据
done-unverified  模型自报完成，但缺少插件客观证据
partial    用户临时变更中断，保留已完成部分
blocked    失败或偏航暂停
skipped    经用户确认跳过
```

约束：

1. 同一时间最多一个块处于 active 或 verifying 之一；verifying 仍占用唯一活动位。
2. 依赖未 done 的块不能启动；done-unverified 可满足依赖，但注入常驻未验证警告。
3. done 必须有证据。
4. skipped 必须来自用户确认或用户手改，模型不能擅自跳过必要块。
5. 块失败自修计数默认上限 2；超过后进入 blocked。
6. 启动块前必须已有当前计划读取记录；契约区变更后需重新读取。
7. verifying 失败可回到 active 自修；自修计数块级持久化。
8. blocked 恢复不自动清零自修计数；需用户显式重置。
9. partial 可经用户决定回到 active、pending 或 skipped。

### 4.4 执行模式：lite / full

权重判断重要性，执行模式判断流程开销。两者独立。

#### full

默认模式。需要澄清、草案、用户批准、分块执行、逐块自验。

#### lite

小修改模式。免独立草案批准和分块，但仍必须读取或创建最小 plan.md 记录，并保留目标、验收、批准来源和证据。

lite 必须全部满足：

1. 目标明确，无阻塞性歧义。
2. 范围局部：预计影响 1–2 个文件，或一个明确局部位置。
3. 可逆：非删除、覆盖、迁移、发布、数据库变更等不可逆动作。
4. 低风险：不涉及安全、鉴权、支付、用户数据、公开接口兼容。
5. 验收简单：可直接检查结果、跑一个测试或检查一个文件。
6. 不改已批准计划的契约区。
7. 用户未要求完整计划、分块或确认。

任一条件不满足，升级 full。

lite 兜底硬校验：

1. lite 判定与逐条门槛自评必须写入 plan.md，可事后审计。
2. 范围由基线比对事后硬校验；超范围立即升级 full 并记录违规。
3. 检测到删除/覆盖/迁移类不可逆 diff，立即升级 full。
4. lite 不得用于变更 w3/w4 约束、公开接口或跨文件 >2 的任务。
5. w4 用户小请求可以 lite 完成，但不得借 lite 修改 w4 约束本身。
6. mode 属运行区；lite 记录写入非契约区，不触发契约区重新批准。
7. 已有 full 计划不得借 lite 绕过其活动块或契约区变更。
8. 计划存在 active / verifying 块时，planmd_propose(mode=lite) 直接拒绝，错误码 LITE_BLOCKED_BY_ACTIVE_CHUNK。
9. 连续 lite 累计影响文件数 > 4 时强制 full；注入动态区显示 lite 累计次数与累计影响文件数。
10. lite 记录写入后验收标准冻结，只允许追加证据；修改验收必须新建记录并重新通过 lite 门槛。

#### lite 流程

```text
读取 plan.md
  → 判定 lite 门槛
  → 写入非契约区轻量任务记录：mode=lite、目标、验收、批准来源、w4 约束引用
  → 用户原始指令作为批准证据，直接进入 approved
  → 执行单步修改
  → 自验轻量记录中的验收标准并记录证据
  → completed
```

lite 执行中若发现范围扩大、风险升高、契约区变更或阻塞性歧义，立即暂停并升级 full/revising。

#### 模式与权重示例

| 任务 | 权重 | 模式 |
| --- | --- | --- |
| 用户明确要求改一个按钮文案（w4 小请求，不触碰 w4 约束本身） | w4 | lite |
| 修一个错别字 | w1 | lite |
| 重构状态机 | w3 | full |
| 改公开 API 参数 | w3 | full |
| 删除旧数据 | w3/w4 | full |
| 用户要求“先给计划” | 任意 | full |
### 4.5 chunk 范围合同与基线比对

每个 full chunk 必须声明范围合同，用于客观检测偏航。

#### 范围合同字段

```text
允许范围：文件或 glob，例如 src/plan/**、tests/plan/**
例外：可自动变更的生成文件/锁文件，例如 package-lock.json
禁止动作：删除文件、改公开 API、发布、不可逆迁移等
验收方式：命令、测试、文件检查或可核对输出
```

#### 基线比对流程

```text
planmd_start_chunk
  → 记录基线：git HEAD + 工作区状态；非 git 环境记录有限文件快照/mtime
  → 执行当前块
planmd_verify_chunk
  → 计算实际改动文件
  → 对照允许范围与例外
  → 命中禁止动作或超出范围：进入 blocked，要求用户确认或修订计划
  → 范围内且验收通过：记录证据，块 done
```

#### 边界

1. 第一版不硬拦截原生编辑工具；范围合同用于事后检测和暂停。
2. 非 git 目录无法可靠 diff 时，降级为范围警告，不假装精确检测。
3. 范围本身属于契约区；批准后扩大范围必须 revising 并重新批准。
4. lite 小任务可自动推断最小范围，例如用户指定文件；发现扩散立即升级 full。
5. 例外必须显式写入计划，不能由模型临时自定。
6. 禁止动作分两类：可自动检测的文件删除（forbidden 含「删除文件」字面量时启用）与提示级语义动作（改公开 API、发布等，第一版不自动检测）。forbidden 数组混装 glob 与语义字符串的现状须显式说明；结构拆分（globs/actions）为后续增强。
### 4.6 用户插话与临时变更

用户临时修改需求时，用户意图优先于当前执行。

#### 触发暂停的用户输入

```text
等等 / 先别动 / 停一下 / 取消 / 不要这个功能 / 改成另一种方案 / 补充关键约束
```

只要用户输入改变目标、范围、约束、验收标准，或明确要求停止，当前工作立即暂停。

#### 处理流程

```text
执行中收到用户临时变更
  → 停止当前 chunk
  → 当前块标记 blocked，原因 user-change
  → 保留已完成部分和证据，不自动回滚
  → 重新和用户讨论方案
  → 修订 plan.md：目标 / 约束 / 假设 / 块 / 范围 / 验收
  → 契约区变更进入 revising/proposed，等待重新批准
  → 重新批准后继续、跳过或重排剩余块
```

#### 规则

1. 用户临时变更优先于自动逐块执行。
2. 已改代码不自动删除或回滚；记录 partial 状态，由用户决定保留、修改或撤销。
3. 剩余块必须重新检查依赖和范围；失效块不能继续执行。
4. 删除或跳过必要块必须用户确认。
5. lite 执行中发生临时变更，升级 full 并重新讨论。
6. 若用户只是询问进度且不改变方案，可回答进度；是否暂停由是否影响当前执行判断。不确定时保守暂停。
## 5. 权重与重要性

### 5.1 四档权重

| 权重 | 含义 | 判定 |
| --- | --- | --- |
| w4 | 用户明确强调的核心要求 | 必须用户原话证据或用户手改；自动 lock |
| w3 | 违反会导致验收失败或严重损害 | 必须写违反后果理由 |
| w2 | 违反会明显返工或降低质量 | 可恢复，但影响结果 |
| w1 | 偏好、润色、可延期项 | 不影响核心验收 |
| w0 | 已完成待清理区 | 不参与执行排序；观察期满且无回归后清理 |

### 5.2 w4 用户主权档

1. w4 只能来自真实用户消息证据，或用户手改 plan.md / project.md。
2. 模型工具写 w4 时必须传用户原话，插件校验其来自最近 user/message。
3. w4 自动锁定。
4. 模型不能降权、解锁或擅自归档 w4。
5. w4 不闲置降档。
6. 用户可修改或解除 w4。
7. 手改 w4 立即生效，不需要二次确认；但记录 source=manual、修改前后 diff、assemblyStep、契约哈希。
8. 任何 w4 权重或 lock 变更一律视为契约区变更：暂停当前块并进入 revising，重新批准后继续。
9. 模型侧降权、解锁或删除 w4 一律拒绝。
10. 工具层一律拒绝 source=manual 参数（MANUAL_SOURCE_RESERVED）；manual 来源只能由装配期外部修改检测（用户手改文件）路径认定，模型不得经工具参数自称手改。
11. w4 原话匹配做空白规范化（折叠连续空白、去首尾）后比对，仍须为真实用户消息子串，不做语义模糊匹配。
12. w4 仅用于用户明确强调的核心要求；重要但非用户强调者写 w3 附理由。w4 证据不足时合法出口：附真实原话或降 w3，不得绕开插件。

### 5.3 要求与约束

要求、约束、假设中的关键项不自动降档。长期未推进可以显示警告，但不降低权重。已完成或过时项可归档，但必须保留可追溯记录。

### 5.4 执行块排序

执行顺序不只看权重：

```text
1. 依赖未完成的块不能执行
2. 用户锁定 / w4 块优先
3. 高权重、高风险、影响验收的块优先
4. 同优先级时，与当前上下文相关的块排前
5. 已完成块折叠，但保留证据
```

权重决定重要性，依赖决定能不能做，相关性只辅助排序。相关性排序接线暂缓：orderReadyChunks 的 relevance 参数保留但调用方不传；旧 scoring 模块已退役，如需启用须先实现轻量相关性源。

### 5.5 已完成清理生命周期（w0）

w0 是已完成待清理区，不是执行权重，不参与执行排序。

#### 生命周期

```text
任务完成
  → 证据 / 验收 / 范围通过
  → 非保护项降为 w0
  → 注入折叠，仅显示待清理计数
  → 观察 completedRetentionSteps 步（assemblyStep），默认 10
  → 无 reopen / 无失败 / 无最近引用 / 用户未保留
  → 删除详情，保留 tombstone
```

#### 进入 w0 条件

1. 块状态 done；done-unverified 不满足本条件。
2. 验收标准通过。
3. 范围检查通过。
4. 有 L1/L2 客观证据；纯 L3 不得进入 w0。
5. 开启真实验收时，需相应 verify / 测试 / 审查证据通过。

#### 自动删除条件

必须同时满足：

1. 观察期满。
2. 没有 reopen。
3. 没有新的验证失败。
4. 没有最近引用（暂缓：当前缺少可靠引用源，liteStats.files 为文件路径不得与块 id 混比；该条件在实现中暂不生效，待引入真实引用源后恢复）。
5. 用户没有手动保留。
6. 不是默认保护项。

默认保护项：w4 / lock 不自动删除，除非用户确认或显式配置。

自动清理只删除插件托管标记块；用户手写行一律保留。非 git 或 scopeCheck=unverified 的块不得自动清理。

#### tombstone

删除详情后，在变更记录保留最小追溯行：

```text
- C2 已清理：完成于 assemblyStep 18，清理于 assemblyStep 28，证据摘要：npm test 42 passed
```

#### reopen

w0 项若被用户 reopen、验证失败或发现 bug：

1. 恢复为活动任务。
2. 恢复原权重或重新评估。
3. 观察期清零。
4. 必要时进入 revising。
5. 已清理只剩 tombstone 的项不能恢复原块定义；reopen 只能基于 tombstone 重建新块。

#### 豁免

长期约束 / 事实 / 项目核心要求不因“完成”进入 w0。只有可完成功能或任务块可进入 w0。

#### 配置与触发

```text
completedRetentionSteps: 10
```

观察期按装配步计，持久化，重启不丢。清理检查可在读取/装配/工具写入路径懒触发；实际删除必须加文件锁。注入本身只渲染待清理计数，不频繁写文件。
## 5.6 就绪门槛与关键前提体检（v1.2.0，A+B）

目标：开工前把要求理清楚；模型不得催促批准；关键前提先验证再承诺。

### 就绪门槛

计划"就绪"当且仅当：
1. 无阻塞性问题（openQuestions 为空）；
2. 所有标记 critical 的假设都已通过只读体检（status=confirmed）。

未就绪的计划只能停在 clarifying，不得进入 proposed/approved。propose/revise 按就绪判定路由；approve 二次校验就绪。注入摘要在未就绪时列出缺项，并提示"先澄清/验证，不要催批准"。

### 关键前提（critical 假设）

1. 凡涉及环境/工具链/依赖/外部条件能否满足的假设，必须标 critical。
2. critical 假设批准前必须用只读探针验证；体检状态与证据存运行区（state.json.assumptionChecks），不改契约哈希，验证不失效批准。
3. confirmed 必须探针 exit 0；探针失败强制 disproven。disproven/unverified 的 critical 假设使计划不就绪。
4. critical 分类由模型标注（规则要求环境类必标）；插件强制"标了必须验过"。分类诚实性属软约束。

### 只读体检探针

1. 仅允许白名单工具的只读检查：node/npm/python/python3/py/git/java/go/rustc/cargo/dotnet 的版本/帮助参数，以及 where/which 查存在。
2. 严禁安装、改环境、任意参数；非白名单或非只读参数一律拒绝（PROBE_*）。
3. 探针无 shell、超时 10s、输出有界；exit code 与输出作为客观证据。
4. 体检不需要 allowVerify（只读安全）；与 chunk 验收命令（allowVerify  gated）分离。

### 反催促

注入规则明确：批准由用户主动给出；呈现计划后安静等待；未就绪时下一步是澄清/验证而非请求开工。lite 小改不走体检（保持轻量）。

## 5.7 恢复导向：拒绝给出口与反绕开（v1.3.0）

原则：核心承诺仍硬卡，但每次拒绝必须给合法出口，每个受限状态必须有引导恢复路；让走正道比绕开更省事。

1. hint 机制：工具拒绝返回 hint 字段，给出合法下一步（如 W4_NO_USER_EVIDENCE → 附真实原话或降 w3）。
2. w4 匹配空白规范化（§5.2-11）减少误拒；降级出口由 hint 给出。
3. blocked 恢复引导：注入置顶"如何解除"（revise / acknowledgeEdit / resetSession）。
4. acknowledgeEdit：接受工具外手改为新契约，重算哈希、递增版本、回 proposed 重批（§6.3-7）。
5. resetSession：需用户原话证据，原子重置本会话 plan.md+state.json 为初始态。
6. 反绕开规则：严禁手改 plan.md/state.json；被拒按 hint 走；卡住走合法恢复或求助。

## 6. 文件布局与格式

### 6.1 路径

```text
<工作目录>/.planmd/project.md
<工作目录>/.planmd/<session-id>/plan.md
<工作目录>/.planmd/<session-id>/state.json
```

state.json 存放运行区状态：读取记录、assemblyStep、自修计数、scopeCheck 标记、lite 累计统计。state.json 写入必须与 plan.md 共用同一文件写锁，原子写。装配路径（section 回调）为同步上下文，采用同步试锁：锁被工具占用时本轮只渲染不落盘，装配步推进/外部修改暂停/w0 清理推迟到下次装配重试；任何路径不得无锁写。

project.md 只放项目事实、约束、决定，不放任务、块、执行状态或完成证据。

每个会话拥有独立 plan.md。子会话跟随父会话计划，避免同一任务拆成多份执行合同。

session-id 必须清洗为安全路径段：

1. 白名单字符：字母、数字、短横线、下划线。
2. 长度上限 64；超出截断并追加短哈希。
3. Windows 保留名（CON/PRN/AUX/NUL/COM1 等）映射为安全前缀。
4. 大小写不敏感碰撞时追加短哈希后缀。
5. 清洗结果不得为 project / session-project 等保留名。

### 6.2 plan.md 结构

```md
# plan.md · 会话执行计划

<!-- dsh-plan-md:managed v1 -->
<!--p:plan-abc123 status=proposed mode=full planVersion=1 planHash=H1 assemblyStep=12-->

## 目标
- ...

## 非目标
- ...

## 已确认约束
- 每个窗口必须独立。 <!--r:r1 w4 lock source=user quote="..."-->

## 假设
- 小歧义由模型决策，但必须写入本区。 <!--a:a1-->

## 待澄清
- 无阻塞性问题。

## 分块计划
- [ ] C1 建立计划状态机 <!--c:c1 w3 status=pending-->
  验收：未批准不能进入执行；批准必须校验用户消息。
  范围：src/plan/**、tests/plan/**
  例外：package-lock.json
- [ ] C2 分块执行与自验 <!--c:c2 w2 status=pending deps=c1-->
  验收：同一时间只有一个 active chunk；完成必须有证据。

## 已完成待清理（w0）
- [x] C0 示例已完成块 <!--c:c0 w0 status=done cleanupStep=28-->
  证据：npm test 42 passed

## 完成证据
- C1：...

## 变更记录
- assemblyStep 12：生成草案，等待用户批准。
```

### 6.3 手改规则

1. 用户改正文、约束、假设、验收标准：插件尊重并保留。
2. 用户手动 approved：视为用户显式批准，记录 manual。
3. 用户改目标、范围、关键约束、验收标准：计划进入 revising 或 blocked，需要重新确认。
4. 用户手动标 done 但无证据：尊重用户决定，但注入显示未验证警告。
5. 插件不能吃掉手写内容。
6. 检测到工具外修改时，比对契约区全文哈希（含手写行），而非仅托管标记；契约变更必须暂停并要求确认。
7. 工具外手改的合法接受路径：planmd_update.acknowledgeEdit 重算契约哈希、递增版本、回到 proposed 要求用户重新批准（仅当存在哈希不符时可用）；不得以手改绕过重批。

### 6.4 子代理与项目 w4

子代理：

1. 子代理跟随父会话 plan.md，不创建独立执行合同。
2. 子代理可读取父计划，并在父当前活动块范围内执行。
3. 批准、契约区修订、启动新块、标记完成由父会话控制。
4. 子代理不能自批计划，不能绕过父计划状态。

项目 w4：

1. project.md 中的 w4 约束跨窗口生效。
2. 必须记录来源：用户原话、来源会话，或用户手改。
3. 任何会话的模型都不能降权、解锁或擅自归档项目 w4。
4. 仅本会话偏好写入会话 plan.md；项目级约束写入 project.md。
5. 项目 w4 优先于会话 w4；会话只能收紧，不能放宽项目约束。
6. project.md 关键变更后，活跃会话在下次访问时暂停并重新确认。
7. 项目 w4 证据随 project.md 保存原话、来源会话和时间。
## 7. 工具面

第一版采用显式动作工具，便于状态机硬校验。

| 工具 | 作用 |
| --- | --- |
| planmd_read | 任务前必读：读取当前会话计划或项目约束全文 |
| planmd_propose | 创建或更新草案；支持 mode=full/lite；mode 属运行区；契约区变更触发 revising；full 不能自批，lite 以用户原始指令为批准证据 |
| planmd_approve | 提交用户批准原话与意图说明；校验真实 user/message、时序、当前计划版本；自然语言同意可算批准 |
| planmd_revise | 契约区修订；记录原因、影响、受影响块；进入 revising/proposed |
| planmd_update | 非契约区留痕更新，如进度、说明、证据补充；不能改目标、约束、验收、块范围。checkAssumption 对 critical 假设做只读体检（§5.6），写运行区证据，就绪后自动 clarifying→proposed。acknowledgeEdit 接受工具外手改并重批（§6.3-7）；resetSession 需用户原话证据重置会话（§5.7） |
| planmd_start_chunk | 启动一个依赖满足的块；要求计划 approved、无活动块，并记录范围基线 |
| planmd_verify_chunk | 记录证据等级与自验结果；比对范围基线；L1/L2 通过可 done，纯 L3 为 done-unverified，失败/超范围则计数或 blocked。传 liteId 时验证 lite 记录：累计实际影响文件入 liteStats，超声明范围/不可逆删除或累计超限升级 full（需重新批准）。allowVerify=false 时显式传 verify 一律拒绝 VERIFY_DISABLED，不静默标 done |
| planmd_project_update | 写入项目事实/约束/决定；项目 w4 必须用户证据；关键变更触发会话重新确认 |
| planmd_import_legacy | 显式导入旧 agent-md 的事实/约束/决定；不自动迁移任务状态；导入项最高 w3 |

工具通用要求：

1. 所有写操作必须经过文件锁和原子写。
2. 拿不到工作目录时失败关闭。
3. w4 写入必须校验用户证据。
4. 批准必须校验用户证据、时序和当前计划版本；历史不可用时批准失败，而不是静默降级。
5. 完成证据分级；纯模型自述只能 done-unverified，不得进入 w0。
6. 契约区变更不能绕过 revising。
7. 启动块前必须校验当前计划已被读取；关键变更后读取记录失效。
8. lite 必须通过全部小任务门槛；任一条件不满足则升级 full。
9. full chunk 必须有范围合同；超范围或命中禁止动作时暂停，不硬拦原生工具。
10. 完成块进入 w0 后按保留期懒清理；删除留 tombstone；w4/lock 默认不自动删。
11. lite 受活动块排斥、累计文件门禁与验收冻结约束。

### 7.1 批准证据与意图判定

批准看用户意图，不要求固定关键词。

以下自然语言只要表达“希望执行当前方案”，都可算批准：

```text
可以 / 行 / 好 / 继续 / 按这个做 / B吧 / ok / go ahead
```

插件校验：

1. quote 必须来自真实 user/message，不能来自 assistant/system/developer。
2. quote 必须发生在当前计划草案提出之后：时序基准为草案生成时宿主历史的最大事件序号（seqBaseline），批准消息的事件序号必须严格大于该基准；事件序号与装配步（assemblyStep）是不同量纲，不得混用。
3. approve 必须绑定当前 planId / planVersion / planHash。
4. 草案契约区变更后，旧批准失效，必须重新批准。
5. 模型需说明批准意图；若用户消息明显与执行当前计划无关，不得冒充批准。
6. 历史不可用时，批准失败关闭，不静默降级。
7. 草案时历史事件序号不可用（seqBaseline < 0）时，工具批准失败关闭（APPROVE_BASELINE_UNAVAILABLE）；用户可重新 propose 或走手改 approved 路径。

语义意图无法由插件完全判定；第一版采用“真实消息 + 时序 + 版本绑定 + 模型意图说明 + 强提示”。

历史不可用时：

1. 工具批准失败关闭。
2. 唯一合法降级路径是用户手改 status=approved，来源 manual。
3. 注入必须显式提示该手动批准路径。
4. manual 批准记录修改时间、契约区哈希和 diff 摘要。
## 8. 宿主适配与注入

### 8.1 宿主适配

沿用 dsh-agent-md 的 host 收口原则：DSH 私有接口只放在 host 适配层。

需要复用或改造：

1. 会话解析与父会话跟随。
2. 工作目录解析。
3. 最近历史读取。
4. 用户消息证据校验。
5. 可观测降级日志。

相关性读取可以降级；批准和 w4 证据校验不可静默降级。

### 8.2 原生工具边界：强提示 + 检测

第一版不硬拦截 DSH 原生 shell / edit / write 等执行工具。

策略：

1. 注入最高优先级规则：任务前必读 plan.md，未批准不执行。
2. planmd_* 插件工具保持硬门禁。
3. 检测 plan.md 外部修改；关键变更进入冲突/暂停，要求确认。
4. 对原生工具绕过，第一版以强提示和事后纠偏为主，不承诺完全阻止。
5. 文档明确说明：这不是沙箱，不能保证拦住所有原生执行。

宿主 pre-step / tool-call 拦截点可作为未来增强探测，不作为第一版发布门槛。

### 8.3 注入内容

固定规则 section：

1. 任何任务前先读取当前会话 plan.md。
2. 先澄清关键歧义。
3. 未批准不能执行。
4. 一次只执行一个块。
5. 完成必须有证据。
6. w4 是用户核心要求，模型不能降权或绕过。

动态计划 section：

1. 当前计划状态与执行模式（lite/full）。
2. 阻塞性问题。
3. w4 / lock 约束。
4. 当前活动块及验收标准。
5. 下一批依赖满足的候选块。
6. 未验证、冲突、w3 稀缺、自修次数、lite 累计次数与累计影响文件数等警告。
7. 项目共享约束摘要。
8. 计划 blocked 时的合法恢复引导（revise / acknowledgeEdit / resetSession）。

注入预算沿用 maxPromptChars 思路。注入只承担提示与摘要，不替代 planmd_read 全文读取。

折叠优先级：

1. w4 / lock 约束
2. 当前活动块验收
3. 阻塞性问题
4. 其余约束与候选块
5. 已完成统计

### 8.4 类似插件冲突策略

第一版不做任何类似插件的兼容、集成、同步或冲突仲裁适配。

原则：

1. 只写自己的 `.planmd/`，不读写其他插件文件。
2. 工具名统一 `planmd_*`，避免通用工具名冲突。
3. 不全局拦截其他插件工具，不自动禁用其他插件。
4. 注入权威声明：执行批准、分块、验收以 plan.md 为准；其他任务/计划/todo 清单仅作展示或参考。
5. 不主动检测类似插件，不承诺穷举兼容。
6. 用户自行决定安装、停用或选择其他插件；本插件不做跨插件权威仲裁。
## 9. 自验与偏航

每块自验包含：

1. 验收检查：acceptance 是否满足。
2. 范围检查：基于 start_chunk 基线比对实际改动，是否超出 chunk 允许范围。
3. 计划检查：目标、约束、假设、依赖是否被违反。

失败策略：

1. 当前块范围内最多自动修复 2 次。
2. 不能降低验收标准以通过验证。
3. 不能扩大修改范围。
4. 计划本身错误：进入 revising。
5. 新阻塞性歧义：回到 clarifying。
6. 高风险或不可逆操作：暂停。
7. 自修 2 次仍失败：进入 blocked。
8. 用户临时变更：立即暂停当前块，重新讨论并修订 plan.md，关键变更重新批准。

证据必须分级：L1/L2 可标记 done；纯 L3 自述不得标记 done，只能 done-unverified。

可选真实验收命令沿用 allowVerify 安全模型：白名单裸命令、无 shell、超时、非沙箱风险提示。

### 9.1 证据等级

证据分为三级，决定块能否 done 以及能否进入 w0。

| 等级 | 来源 | 内容 | 可达状态 |
| --- | --- | --- | --- |
| L1 | 插件自证 | git diff 摘要、变更文件列表/哈希、基线比对结果 | 可 done，作为客观范围/变更证据 |
| L2 | 插件执行白名单命令 | argv、exit code、stdout 尾部摘要与哈希 | 可 done，作为功能验收证据 |
| L3 | 模型自报字符串 | 声称命令与结果，但插件未执行/未计算 | 只能 done-unverified，不得进入 w0 |

规则：

1. 纯 L3 不得标记完全 done，注入显示未验证警告。
2. w0 自动清理要求至少 L1；功能验收块建议 L2。
3. allowVerify 默认关闭；开启后 L2 沿用白名单裸命令、无 shell、超时、非沙箱风险提示。
4. 非 git 环境无法生成 L1 范围证据时，scopeCheck=unverified，不得进入 w0 自动清理。
5. 禁止动作中，删除文件/越界路径可自动检测；改公开 API 等语义动作只能依赖验收命令或模型自报，必须标注检测级别。

## 10. 迁移与版本

### 10.1 新包

```text
npm 包：@thegu218/dsh-plan-md
插件 id：plan-md
工具前缀：planmd_
文件目录：.planmd/
```

旧 dsh-agent-md 保留为历史包，可标记 deprecated 并指向新包。

### 10.2 旧数据

1. 新插件不自动读取 .agentmd/。
2. planmd_import_legacy 只导入事实、约束、决定。
3. 旧任务不自动变成已批准计划。
4. 旧任务如需进入新计划，必须作为草案重新澄清和批准。
5. 旧文件保留在磁盘，不自动删除。

### 10.3 版本

新包从 0.1.0 开始。每个版本原子小 commit、tag、npm publish。GitHub Release 只发里程碑。git 推送遇 502 重试并核对远端与本地一致。

## 11. CI/CD

### 11.1 PR 门禁

1. 静态层：tsc strict、build、基础格式/lint。
2. 状态机层：任务前必读、批准意图/时序/版本绑定、w4、锁、块唯一活动、依赖、证据、revising、手改、自修上限、lite/full 判定与升级、范围合同与基线比对、用户临时变更暂停、w0 保留期/清理/reopen/tombstone。
3. 宿主集成层：真实 DSH headless 加载插件，验证 section、工具注册、会话隔离。PR 不依赖真实模型 API；批准/w4 证据校验用确定性事件夹具覆盖。完整行为 E2E 放在夜间/发布前。
4. 打包层：npm pack，临时 profile 安装 tarball，检查 dist、locale、patch、exports，并真实加载。
5. 平台矩阵：Ubuntu + Windows；Node 22 为基线，可增加 Node 24。

### 11.2 夜间 / 发布前验证

真实模型 E2E：模糊需求 → 澄清 → 草案 → 用户批准 → 分块执行 → 自验 → 完成。可用真实 API secret，但不作为普通 PR 的唯一门禁。

### 11.3 发布门禁

```text
tag → CI 全绿 → npm publish → 里程碑 GitHub Release
```

CI 不绿不发布。发布包必须通过安装验证。

### 11.4 真实宿主验证落地策略

目标方案 B：确定性测试 provider + DSH headless E2E。

```text
PR 使用脚本化用户/模型响应
  → 真实 DSH 加载插件
  → 跑澄清 / 草案 / 批准 / 分块 / 自验流程
  → 不依赖真实模型 API、费用或随机输出
```

底线方案 A：若 M0 证明 B 第一版不可行，则 PR 至少包含：

```text
tsc / build
状态机与规则单元测试
host 适配层确定性事件夹具
npm pack + 临时 profile 安装
DSH 配置/入口/插件加载探测
```

完整真实模型 E2E 放到夜间或发布前，且作为发布门禁。

M0 必须探测：

1. 临时 profile 能否安装 tarball 并加载插件。
2. headless 能否不跑真实模型就完成插件加载/工具注册验证。
3. 是否能接入确定性测试 provider。
4. 批准/w4 证据能否用构造事件夹具覆盖。

若 B 不可行，必须记录原因并采用 A；不得因此取消发布前真实 E2E。
## 12. 验收标准

设计实现完成后，至少满足。保证级别：H=工具层硬门禁；P=注入强提示；D=事后检测。v1 不硬拦截原生工具，不得将 P/D 误读为系统级保证。

1. 真实 DSH 能加载 dsh-plan-md。
2. 模糊需求会先产生阻塞性问题，而不是直接执行。
3. 模型无法自批计划。
4. w4 无用户证据会被拒绝。
5. 模型不能降低或解锁 w4。
6. 未 approved 不能通过插件工具启动块。
7. 同一时间只有一个活动块。
8. 块完成必须有 L1/L2 证据；纯 L3 只能 done-unverified。
9. 契约区变更会进入 revising 并暂停执行。
10. 用户手改 plan.md 不被插件吃掉。
11. 自验失败最多自修 2 次，随后暂停。
12. 会话计划独立，项目约束共享。
13. 旧约束可显式导入，旧任务不自动迁移。
14. CI 覆盖状态机、宿主集成、打包安装和发布门禁。
15. 任务开始前未读取 plan.md 时：start_chunk 拒绝（G03，H）；原生工具绕过由注入强提示纠正（G13，P）。
16. 符合 lite 门槛的小修改可免独立批准和分块，但仍留最小计划记录与证据。
17. lite 执行中范围扩大或风险升高时，会暂停并升级 full。
18. full chunk 超范围或命中禁止动作时，会基于基线比对暂停并要求确认。
19. 非 git 环境无法可靠比对时，降级为范围警告。
20. 自然语言批准可通过，但旧消息、非用户消息、计划变更后的旧批准会被拒绝。
21. 用户临时变更会暂停当前块，保留 partial 状态，重新讨论并修订 plan.md。
22. 不读写其他插件文件，不注册通用工具名，不做类似插件兼容适配。
23. 发布前必须存在真实宿主 E2E 证据链：PR 确定性 E2E 或夜间/发布前真实模型 E2E。
24. 子代理跟随父计划，不能自批或推进父计划关键状态。
25. 项目 w4 跨窗口生效，模型不能降权或解锁。
26. 完成块可进入 w0 折叠观察，默认 10 轮后满足条件自动清理。
27. w0 清理保留 tombstone；w4/lock 默认不自动删除；长期约束不进 w0。
28. w0 项 reopen 或验证失败时恢复活动状态并清零观察期。
29. 存在活动块时 lite 被拒绝；连续 lite 累计影响文件数 > 4 强制 full。
30. lite 验收标准写入后冻结，只允许追加证据。
31. 假设区属契约区；执行中新增假设触发重新确认。
32. 手改 w4 权重/lock 视为契约变更，暂停并重新批准。
33. 存在阻塞问题或未体检通过的 critical 假设时，propose/revise 停在 clarifying，approve 拒绝（APPROVE_NOT_READY）。
34. critical 假设体检：非白名单/非只读探针拒绝（PROBE_*）；探针 exit≠0 不得 confirmed；体检通过且无阻塞问题后自动进入 proposed。
35. 体检状态/证据存运行区，不改契约哈希；lite 不走体检。
36. 门禁拒绝返回合法出口 hint（如 w4 降级 w3）。
37. blocked 注入含恢复引导。
38. acknowledgeEdit 接受工具外手改：重算哈希、递增版本、回 proposed 重批；无手改时拒绝。
39. resetSession 需用户原话证据，重置 plan.md+state.json 为初始态。
40. w4 原话匹配空白规范化（仍须真实用户子串）。
41. 规则含反绕开条款。


### 12.1 关键门禁可测矩阵

| 编号 | 级别 | 前置 | 操作 | 可观察结果 |
| --- | --- | --- | --- | --- |
| G01 | H | proposed 计划 | approve 使用 assistant 消息 quote | 拒绝，status 仍 proposed |
| G02 | H | 批准 v1 后契约区变更 v2 | 用旧 quote approve | 拒绝，版本过期 |
| G03 | H | 无 planmd_read 记录 | start_chunk | 拒绝 PLAN_NOT_READ |
| G04 | H | 契约区变更后未重读 | start_chunk | 拒绝 PLAN_READ_STALE |
| G05 | H | 已有 active/verifying 块 | start 另一块 | 拒绝 ACTIVE_CHUNK_EXISTS |
| G06 | H | 依赖块未 done | start 下游块 | 拒绝 DEPS_UNMET |
| G07 | H | 仅 L3 自报证据 | verify_chunk | done-unverified，不进 w0 |
| G08 | H | 基线后越界修改 | verify_chunk | blocked，报告越界文件 |
| G09 | H | 模型尝试降权/解锁 w4 | update/revise | 拒绝 W4_IMMUTABLE_BY_MODEL |
| G10 | H | 无用户证据写 w4 | propose/project_update | 拒绝 W4_NO_USER_EVIDENCE |
| G11 | H | 子代理调用 start/approve | 工具调用 | 拒绝 SUBAGENT_NOT_AUTHORIZED |
| G12 | D | 工具外修改契约区 | 下次访问 | 暂停/冲突提示，要求重新确认 |
| G13 | P | 未读计划直接原生执行 | 注入规则 | 强提示纠正，不承诺阻止 |
| G14 | H | w0 托管块保留期满且无回归 | 懒清理 | 删除详情，保留 tombstone，手写行保留 |
| G15 | H | 存在 active/verifying 块 | propose(mode=lite) | 拒绝 LITE_BLOCKED_BY_ACTIVE_CHUNK |
| G16 | H | lite 基线后超范围或不可逆 diff | verify | 升级 full，记录违规 |
| G17 | D | 历史不可用 | 用户手改 status=approved | manual 批准生效，记录时间/哈希/diff，注入提示该路径 |
| G18 | H | 项目 w4 与会话条目冲突 | 会话尝试放宽 | 拒绝，项目 w4 优先 |
| G19 | H | session-id 含 Windows 保留名/大小写碰撞 | 创建会话目录 | 清洗为安全不碰撞路径 |
| G20 | H | 连续 lite 累计影响文件 > 4 | propose(mode=lite) | 强制 full |
| G21 | H | lite 记录已写入 | 修改其验收标准 | 拒绝，只允许追加证据 |
| G22 | H | w4 缺用户证据 | propose/revise | 拒绝 W4_NO_USER_EVIDENCE，返回含降级出口 hint |
| G23 | D | 计划 blocked | 注入 | 含合法恢复引导 |
| G24 | H | blocked + 工具外手改 | acknowledgeEdit | 重算哈希→proposed，哈希一致，需重批 |
| G25 | H | resetSession | 无/有用户证据 | 无证据拒绝；有证据重置初始态 |
| G26 | H | w4 原话含空白差异 | propose | 规范化后匹配通过 |
| G27 | P | 规则注入 | 检查 | 含反绕开条款 |

## 13. 实施阶段建议

M0：宿主探测与规格确认。验证 headless 加载、历史证据读取、外部修改检测边界、CI 真实宿主验证方案 B/A 可行性；原生工具拦截只作为未来增强探测。

M1：核心格式、存储、状态机、lite/full 模式、批准意图/版本绑定、权重、w0 生命周期、工具门禁。

M2：注入、分块执行、范围合同、基线比对、自验、手改冲突、用户临时变更、偏航暂停。

M3：项目层、旧数据导入、CI 分层、打包安装验证、发布流水线。

每个阶段独立可测，不一次性大爆炸重构。

## 修订记录

| 版本 | 日期 | 关键变更 |
| --- | --- | --- |
| v1 | 2026-12-09 | 初稿：B 方案核心决策（澄清/批准/分块/w4/lite/范围合同/w0/CI） |
| v2 | 2026-12-09 | 采纳一轮评审：状态机封闭、证据三级、读取记录载体、项目写工具、w0 生命周期、前置铁律 |
| v3 | 2026-12-09 | 采纳二轮评审：契约区/运行区拆分修复批准自锁、lite/读取记录交互、子代理权限、门禁矩阵 |
| final | 2026-12-09 | 采纳三轮评审定版：7 处必修、lite 累计门禁与验收冻结、假设入契约区、w4 权重/lock 契约化、删 keyRegionHash |
| final-2 | 2026-12-09 | 采纳 1.0.x 方案讨论稿（1.0.1 部分）：§5.2-10 manual 信任边界、§6.1 装配同步试锁、§4.5-6 禁止动作检测边界 |
| final-3 | 2026-12-09 | 采纳 1.0.x 方案讨论稿（1.1.0 部分）：§7.1 时序基准=事件 seq、§4.2 矩阵补全与强制接线、lite 状态门禁与验证/累计接线（§7）、verifying 瞬态、external-edit 事件、§5.5 最近引用暂缓、§5.4 相关性暂缓 |
| final-4 | 2026-12-12 | 采纳 A+B 体验优化（1.2.0）：§0-9 就绪/反催铁律、新增 §5.6 就绪门槛与关键前提只读体检、§7 planmd_update.checkAssumption、§12-33/34/35 验收 |
| final-5 | 2026-12-13 | 采纳恢复导向修复（1.3.0）：§0-10 拒绝给出口/反绕开、§5.2-11/12 w4 规范化与降级、§6.3-7 acknowledgeEdit、§7 resetSession、§8.3-8 blocked 恢复引导、§12-36~41 与 G22~G27 |
| final-5.1 | 2026-12-13 | v1.3.1 止血：§4.2 契约修订 active→partial 重批重启、§7 verify 防呆（VERIFY_DISABLED）；P0-1/2 缓存隔离与 w0 读取同步、P1-1 范围盲区、P2-1/2/3 健壮性（实现层，不改哈希/Schema） |
