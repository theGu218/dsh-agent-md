import { existsSync } from 'node:fs'
import { cloneState, checkEvidence, singleLineProblem, clip } from './format.js'
import { renderFull } from './render.js'
import type { Store } from './store.js'
import type { Clock } from './clock.js'
import type { Host } from './host.js'

/** 工具层：五个模型工具，承载全部硬门槛。依赖 store/clock/host/verify。 */
export function createTools(opts: {
  store: Store, clock: Clock, host: Host,
  verify: { runVerify: (v: unknown, cwd: string) => Promise<{ ok: boolean, message?: string, evidence?: string }> },
  decayTurns: number,
  limits: { MAX_TEXT: number, MAX_ACCEPTANCE: number, MAX_EVIDENCE: number, MAX_REASON: number },
}) {
  const { store, clock, host, verify, decayTurns, limits } = opts
  const { MAX_TEXT, MAX_ACCEPTANCE, MAX_EVIDENCE, MAX_REASON } = limits
  const TOOL_OUTPUT = {
    schema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        message: { type: 'string' },
      },
      required: ['message'],
      additionalProperties: true,
    },
    render: (_args: unknown, value: any) => [
      { type: 'text', text: typeof value.message === 'string' ? value.message : '（无输出）' },
    ],
  }

  const DEFINITIONS = [
    {
      name: 'agentmd_write',
      description:
        '把一条重要内容写进当前会话的 agent.md。kind=fact（事实/约束/偏好/决定）或 task（任务/要求）。weight 必填（1–3）：影响正确性且不可重查=3（必须附 reason 一行理由），影响风格或次要=2，备忘=1；不再默认 3。写 task 必须给 acceptance（验收标准），否则拒绝。用户明确说重要/禁止的条目可传 lock=true 锁定（模型只能升权不能降权）。写入前先看注入内容，同一件事用 agentmd_update 修改而不是重复新增。',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['fact', 'task'], description: 'fact=事实/约束，task=任务/要求' },
          text: { type: 'string', description: '要记住的内容，一两句话，能独立读懂' },
          weight: { type: 'integer', enum: [1, 2, 3], description: '重要程度，必填：3 最重要（需附 reason），2 次要，1 备忘' },
          reason: { type: 'string', description: 'weight=3 时必填：一行理由，为什么影响正确性、为什么不可重查' },
          acceptance: { type: 'string', description: '验收标准（kind=task 时必填）：写清"什么现象出现算完成"' },
          lock: { type: 'boolean', description: '锁定（用户锚点）：true 后模型只能升权不能降权，解锁需用户手改文件' },
          scope: { type: 'string', enum: ['session', 'project'], description: '记忆层：session=本会话（默认），project=跨会话项目共识（只记事实/约束/决定）' },
        },
        required: ['kind', 'text', 'weight'],
        additionalProperties: false,
      },
      async execute(args: any, exec: any) {
        const input = args !== null && typeof args === 'object' ? args : {}
        // 单行字段校验：换行会破坏记忆文件结构（P1-1）。
        for (const [k, v] of [['text', input.text], ['reason', input.reason], ['acceptance', input.acceptance]]) {
          if (typeof v === 'string') { const p = singleLineProblem(v, k); if (p !== undefined) return { ok: false, message: p } }
        }
        const kind = input.kind === 'task' ? 'task' : 'fact'
        if (input.scope === 'project' && kind === 'task') {
          return { ok: false, message: '项目共识层（project.md）只记事实/约束/决定；任务请写在会话层（scope=session）。' }
        }
        const text = typeof input.text === 'string' ? input.text.trim() : ''
        if (text === '') return { ok: false, message: 'text 不能为空。' }
        if (text.length > MAX_TEXT) {
          return { ok: false, message: `text 太长（${text.length} 字），请压缩到 ${MAX_TEXT} 字以内。` }
        }
        const acceptance = typeof input.acceptance === 'string' ? input.acceptance.trim() : ''
        if (kind === 'task' && acceptance === '') {
          return { ok: false, message: '写任务必须提供 acceptance（验收标准）：写清"什么现象出现算完成"，否则这条任务无法判定是否完成。' }
        }
        if (acceptance.length > MAX_ACCEPTANCE) {
          return { ok: false, message: `acceptance 太长（${acceptance.length} 字），请压缩到 ${MAX_ACCEPTANCE} 字以内。` }
        }
        const weight = input.weight
        if (!Number.isInteger(weight) || weight < 1 || weight > 3) {
          return { ok: false, message: 'weight 必填且为 1–3 的整数：影响正确性且不可重查=3，影响风格或次要=2，备忘=1。不再默认 3，请显式选择。' }
        }
        const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
        if (weight === 3 && reason.length < 4) {
          return { ok: false, message: 'weight=3 必须附 reason（一行理由）：说明为什么影响正确性、为什么不可重查。写不出就降为 2。' }
        }
        if (reason.length > MAX_REASON) {
          return { ok: false, message: `reason 太长（${reason.length} 字），请压缩到 ${MAX_REASON} 字以内。` }
        }
        const { cwd, file } = host.toolContext(exec, input.scope)
        if (cwd === '') return { ok: false, message: '拿不到当前会话的工作目录，无法定位记忆文件。' }
        return store.withFileLock(file, () => {
          const state = store.readState(file)
          const id = store.newId(state.entries)
          const lock = input.lock === true
          state.entries.push({
            id,
            kind,
            text,
            weight,
            done: false,
            archived: false,
            acceptance: kind === 'task' ? acceptance : '',
            evidence: '',
            reason,
            lock,
            uses: 0,
            lastUsed: Math.max(1, clock.currentTurn(file)),
            continuation: [],
          })
          store.saveState(file, state)
          return {
            ok: true,
            message: `已写入${kind === 'task' ? '任务（含验收标准）' : '事实'} [${id}]（权重 ${weight}${lock ? '，已锁定' : ''}${weight === 3 ? '，附理由' : ''}）→ ${file}`,
          }
        })
      },
    },
    {
      name: 'agentmd_update',
      description:
        '按 id 修改条目：改写内容、补验收/理由、调整权重、标记完成、锁定/归档。标 done=true 必须给可核对 evidence（自述会被拒），并自动降权到 1（锁定条目除外）。lock=true 锁定（模型只能升权不能降权）；解锁需用户手改文件，工具拒绝 lock=false。archive=true 归档（不再注入、可恢复），archive=false 恢复。标完成前自检：用户来验收会看到什么？能证明验收标准吗？还有没做完的吗？',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '条目 id（注入内容里方括号中的短串）' },
          text: { type: 'string', description: '新的内容（可选）' },
          acceptance: { type: 'string', description: '验收标准（可选，给旧任务补上）' },
          reason: { type: 'string', description: 'w3 理由（可选，补充或修改）' },
          weight: { type: 'integer', enum: [1, 2, 3], description: '新权重（可选；锁定条目只能升不能降；done=true 且不传时自动降 1）' },
          done: { type: 'boolean', description: '是否已完成（可选；true 时必须给 evidence）' },
          evidence: { type: 'string', description: '完成证据（done=true 时必填）：写"做了什么 → 看到什么"' },
          lock: { type: 'boolean', description: 'true=锁定（用户锚点）；false 会被拒绝，解锁请用户手改文件' },
          archive: { type: 'boolean', description: '归档（true=不再注入但可恢复；false=恢复）。归档前会要求已有完成证据' },
          scope: { type: 'string', enum: ['session', 'project'], description: '记忆层：session（默认）或 project' },
          verify: { type: 'object', description: '真实验收命令（需配置 allowVerify=true）：{command, args}。done=true 时执行，exit 0 才算完成，输出自动作为证据。', properties: { command: { type: 'string', description: '白名单里的裸命令名，如 npm/node/git' }, args: { type: 'array', items: { type: 'string' }, description: '命令参数（无 shell）' } }, required: ['command'], additionalProperties: false },
        },
        required: ['id'],
        additionalProperties: false,
      },
      async execute(args: any, exec: any) {
        const input = args !== null && typeof args === 'object' ? args : {}
        const id = typeof input.id === 'string' ? input.id.trim().toLowerCase() : ''
        if (id === '') return { ok: false, message: 'id 不能为空。' }
        // 单行字段校验：换行会破坏记忆文件结构（P1-1）。
        for (const [k, v] of [['text', input.text], ['acceptance', input.acceptance], ['reason', input.reason], ['evidence', input.evidence]]) {
          if (typeof v === 'string') { const p = singleLineProblem(v, k); if (p !== undefined) return { ok: false, message: p } }
        }
        const { cwd, file } = host.toolContext(exec, input.scope)
        if (cwd === '') return { ok: false, message: '拿不到当前会话的工作目录。' }
        // 执行命令前先确认条目存在，避免无效调用触发命令副作用（P2-2）。
        const preEntry = store.readState(file).entries.find((item) => item.id === id)
        if (preEntry === undefined) {
          return { ok: false, message: `没有 id 为 ${id} 的条目。用 agentmd_read 查看现有 id。` }
        }
        // 真实验收命令（可选）：在锁外执行，避免长时间命令占用文件锁。
        let verifiedEvidence = ''
        let fingerprint = ''
        if (input.verify !== undefined) {
          if (input.done !== true) return { ok: false, message: 'verify 需配合 done=true：先跑命令，exit 0 才标完成。' }
          fingerprint = preEntry.text + '\u0000' + preEntry.acceptance
          const vr = await verify.runVerify(input.verify, cwd)
          if (!vr.ok) return { ok: false, message: vr.message }
          verifiedEvidence = vr.evidence ?? ''
        }
        return store.withFileLock(file, () => {
          const state = cloneState(store.readState(file))
          const entry = state.entries.find((item) => item.id === id)
          if (entry === undefined) {
            return { ok: false, message: `没有 id 为 ${id} 的条目。用 agentmd_read 查看现有 id。` }
          }
          // 并发窗口：验收期间内容/验收标准被改 → 旧证据不再对应，拒绝（P2-2）。
          if (input.verify !== undefined && entry.text + '\u0000' + entry.acceptance !== fingerprint) {
            return { ok: false, message: '验收命令执行期间该任务的内容或验收标准被修改，旧证据已不对应。请重新验收。' }
          }
          if (typeof input.text === 'string' && input.text.trim() !== '') {
            if (input.text.trim().length > MAX_TEXT) {
              return { ok: false, message: `text 太长，请压缩到 ${MAX_TEXT} 字以内。` }
            }
            entry.text = input.text.trim()
          }
          if (typeof input.acceptance === 'string' && input.acceptance.trim() !== '') {
            if (input.acceptance.trim().length > MAX_ACCEPTANCE) {
              return { ok: false, message: `acceptance 太长，请压缩到 ${MAX_ACCEPTANCE} 字以内。` }
            }
            entry.acceptance = input.acceptance.trim()
          }
          if (typeof input.reason === 'string' && input.reason.trim() !== '') {
            if (input.reason.trim().length > MAX_REASON) {
              return { ok: false, message: `reason 太长，请压缩到 ${MAX_REASON} 字以内。` }
            }
            entry.reason = input.reason.trim()
          }
          // 锁定先处理：lock=true 上锁；lock=false 拒绝（解锁只能用户手改文件）。
          if (typeof input.lock === 'boolean') {
            if (input.lock) {
              entry.lock = true
            } else {
              return { ok: false, message: '解锁请用户手动编辑文件移除 lock 标记；工具不允许模型自行解锁。' }
            }
          }
          const evidence = verifiedEvidence !== '' ? verifiedEvidence : (typeof input.evidence === 'string' ? input.evidence.trim() : '')
          if (evidence.length > MAX_EVIDENCE) {
            return { ok: false, message: `evidence 太长，请压缩到 ${MAX_EVIDENCE} 字以内。` }
          }
          if (evidence !== '') entry.evidence = evidence
          if (input.weight !== undefined) {
            if (!Number.isInteger(input.weight) || input.weight < 1 || input.weight > 3) {
              return { ok: false, message: 'weight 必须是 1–3 的整数（与 write 一致，不再静默钳制）。' }
            }
            const nw = input.weight
            if (entry.lock && nw < entry.weight) {
              return { ok: false, message: `已锁定条目只能升权不能降权（当前 w${entry.weight}）。确需降权请用户手动编辑文件移除 lock。` }
            }
            entry.weight = nw
          }
          if (typeof input.done === 'boolean' && input.done) {
            if (entry.kind === 'fact') {
              return { ok: false, message: 'fact 条目没有"完成"概念（约束长期有效）；被推翻请用 archive=true 归档或 forget 删除。' }
            }
            const problem = checkEvidence(entry.evidence)
            if (problem !== undefined) return { ok: false, message: problem }
            entry.done = true
            // 完成即降权；锁定条目豁免；结论仍被依赖时由调用方显式传 weight=2 覆盖。
            if (input.weight === undefined && !entry.lock) entry.weight = 1
          } else if (typeof input.done === 'boolean') {
            entry.done = input.done
          }
          if (typeof input.archive === 'boolean') {
            if (input.archive && !entry.done) {
              const problem = checkEvidence(entry.evidence)
              if (problem !== undefined) {
                return { ok: false, message: '归档前先确认完成：' + problem + ' 如果确实做完了，先 done=true 并给出证据再归档。' }
              }
              entry.done = true
              if (!entry.lock && entry.weight > 1) entry.weight = 1
            }
            entry.archived = input.archive
          }
          // 终态校验：w3 必须附 reason，覆盖 w2→w3 等状态迁移（P2-1）。
          if (entry.weight === 3 && entry.reason.trim().length < 4) {
            return { ok: false, message: 'w3 条目必须附 reason（一行理由，≥4 字）：为什么影响正确性、为什么不可重查。请在本次 update 提供 reason，或降为 w2。' }
          }
          store.saveState(file, state)
          return {
            ok: true,
            message: `已更新 [${id}]：权重 ${entry.weight}${entry.lock ? '，🔒锁定' : ''}${entry.done ? '，已完成（附证据）' : ''}${entry.archived ? '，已归档（不注入，可恢复）' : ''}`,
          }
        })
      },
    },
    {
      name: 'agentmd_forget',
      description:
        '按 id 从 agent.md 删除一条已经过时、被推翻或不再相关的条目。仍在起作用的结论建议先降权（agentmd_update weight=1）或归档，而不是直接删。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '条目 id' },
          scope: { type: 'string', enum: ['session', 'project'], description: '记忆层：session（默认）或 project' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      async execute(args: any, exec: any) {
        const input = args !== null && typeof args === 'object' ? args : {}
        const id = typeof input.id === 'string' ? input.id.trim().toLowerCase() : ''
        if (id === '') return { ok: false, message: 'id 不能为空。' }
        const { cwd, file } = host.toolContext(exec, input.scope)
        if (cwd === '') return { ok: false, message: '拿不到当前会话的工作目录。' }
        return store.withFileLock(file, () => {
          const state = store.readState(file)
          const index = state.entries.findIndex((item) => item.id === id)
          if (index < 0) return { ok: false, message: `没有 id 为 ${id} 的条目。` }
          const removed = state.entries[index]
          // R7：条目下的手写续行保留到 freeText，不随条目一并删除。
          if (removed.continuation && removed.continuation.length > 0) state.freeText.push(...removed.continuation)
          state.entries.splice(index, 1)
          store.saveState(file, state)
          return { ok: true, message: `已删除 [${removed.id}]：${clip(removed.text, 60)}` }
        })
      },
    },
    {
      name: 'agentmd_read',
      description:
        '读取当前会话 agent.md 的全部条目（注入内容可能被截断或降权折叠，需要看全文、理由、锁定与引用记录时用它）。',
      parameters: { type: 'object', properties: { scope: { type: 'string', enum: ['session', 'project'], description: '记忆层：session（默认）或 project（跨会话项目共识）' } }, additionalProperties: false },
      async execute(args: any, exec: any) {
        const input = args !== null && typeof args === 'object' ? args : {}
        const { cwd, file } = host.toolContext(exec, input.scope)
        if (cwd === '') return { ok: false, message: '拿不到当前会话的工作目录。' }
        if (!existsSync(file)) {
          return { ok: true, message: `还没有 ${file}。需要时用 agentmd_write 创建。` }
        }
        const state = store.readState(file)
        return { ok: true, message: renderFull(state, file, clock.currentTurn(file), decayTurns) }
      },
    },
    {
      name: 'agentmd_touch',
      description:
        '上报本轮实际引用/依赖了哪些记忆条目（传 ids 数组）。被引用的条目闲置降档会回升；长期不引用则注入时自动降档（🔒 锁定者豁免）。每轮用到记忆时调它，让权重由使用事实而非一次性自述决定。',
      parameters: {
        type: 'object',
        properties: {
          ids: { type: 'array', items: { type: 'string' }, description: '本轮用到的条目 id 列表' },
          scope: { type: 'string', enum: ['session', 'project'], description: '记忆层：session（默认）或 project' },
        },
        required: ['ids'],
        additionalProperties: false,
      },
      async execute(args: any, exec: any) {
        const input = args !== null && typeof args === 'object' ? args : {}
        const ids = Array.isArray(input.ids)
          ? input.ids.map((x: unknown) => (typeof x === 'string' ? x.trim().toLowerCase() : '')).filter((x: string) => x !== '')
          : []
        if (ids.length === 0) return { ok: false, message: 'ids 不能为空，传本轮用到的条目 id。' }
        const { cwd, file } = host.toolContext(exec, input.scope)
        if (cwd === '') return { ok: false, message: '拿不到当前会话的工作目录。' }
        return store.withFileLock(file, () => {
          const state = store.readState(file)
          const turn = Math.max(1, clock.currentTurn(file))
          const touched = []
          for (const id of ids) {
            const entry = state.entries.find((item) => item.id === id)
            if (entry !== undefined) {
              entry.lastUsed = turn
              entry.uses = (entry.uses || 0) + 1
              touched.push(id)
            }
          }
          if (touched.length === 0) return { ok: false, message: '没有匹配的条目 id。用 agentmd_read 查看现有 id。' }
          store.saveState(file, state)
          return { ok: true, message: `已上报引用 [${touched.join(', ')}]（T${turn}），闲置降档回升。` }
        })
      },
    },
  ]
  return { TOOL_OUTPUT, DEFINITIONS }
}
