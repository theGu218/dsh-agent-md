import type { MemoryEntry, MemoryState } from './types.js'

export const MANAGED_MARK = '<!-- dsh-agent-md:managed v1 -->'
export const TURN_RE = /^<!--\s*dsh-agent-md:turn\s+(\d+)\s*-->$/
export const META_RE = /<!--\s*m:([A-Za-z0-9]{1,16})\s+w(\d+)(?:\s+(lock))?(?:\s+u(\d+))?(?:\s+t(\d+))?\s*-->/
export const TASK_SECTION_RE = /任务|待办|task|todo/i
export const ARCHIVE_SECTION_RE = /归档|archive/i
/** 每次返回全新对象：共享的空 state 会被写入方的 push 污染，多会话下串内容。 */
export const emptyState = (): MemoryState => ({ entries: [], freeText: [], turn: 0 })

/** 克隆一份 state 再改：update 可能在校验失败时拒绝，不能污染 readState 的缓存对象。 */
export const cloneState = (state: MemoryState): MemoryState => ({
  entries: state.entries.map((entry) => ({ ...entry, continuation: [...(entry.continuation || [])] })),
  freeText: [...state.freeText],
  turn: state.turn || 0,
})

export function clampWeight(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 3
  return Math.max(1, Math.min(3, Math.round(n)))
}

/**
 * 证据质量检查：拒绝"我做了"式自述，要求出现可核对信号（数字/命令/路径/输出）。
 * 判断正确性没法保证，但至少让"完成"必须落到可复核的东西上。
 */
export const SELF_CLAIM_RE = /^(我)?(已经|已)?(完成|做完|改好|搞定|处理完|弄好|写好)了?[。.!！\s]*$/i
export function checkEvidence(evidence: string): string | undefined {
  const text = evidence.trim()
  if (text === '') return '标记完成必须提供 evidence：写"做了什么 → 看到什么"，例如 `wc -l data/eval.jsonl` → 30。'
  if (SELF_CLAIM_RE.test(text)) {
    return '这是自述而不是证据。请写可核对的内容："做了什么 → 看到什么"，例如 `npm test` → 21 passed。'
  }
  if (text.length < 6) return 'evidence 太短，写清"做了什么 → 看到什么"（命令、输出、行数、路径）。'
  const hasSignal = /[0-9]|`|\/|\\|通过|输出|结果|passed|failed|行数|条|项|HTTP|exit|提交|commit/i.test(text)
  // R1：含"我/已经/大概"的自述口吻且无强可核对信号（命令/exit码/测试计数/路径/哈希）→ 拒绝。
  const strongSignal = /`[^`]+`|exit\s*(code\s*)?\d|\d+\s*(passed|failed|tests?|行)|[\/\\][\w.\-]+|[0-9a-f]{7,40}|HTTP\s*\d{3}/i.test(text)
  if (/我|已经|大概/.test(text) && !strongSignal) {
    return '这是自述口吻且无可核对信号。请写"做了什么 → 看到什么"（命令、exit 码、测试计数、路径或哈希）。'
  }
  if (!hasSignal) {
    return 'evidence 里没有可核对的东西（数字、命令、路径或输出）。请写"做了什么 → 看到什么"。'
  }
  return undefined
}

export const META_RE_G = new RegExp(META_RE.source, 'g')
/** 取行内最后一个元数据注释（真实 meta 在行尾）；正文里混入的伪 meta 不会被误认。 */
export function lastMeta(line: string): RegExpExecArray | null {
  META_RE_G.lastIndex = 0
  let m: RegExpExecArray | null
  let last: RegExpExecArray | null = null
  while ((m = META_RE_G.exec(line)) !== null) last = m
  return last
}

/** 单行字段校验：拒绝换行（多行会破坏 serialize/parse 往返一致）。 */
export function singleLineProblem(value: string, field: string): string | undefined {
  if (/[\r\n]/.test(value)) return field + ' 必须是单行文本，不能含换行；请压缩成一行（多行内容会破坏记忆文件结构）。'
  return undefined
}

export function parse(text: string): MemoryState {
  const entries: MemoryEntry[] = []
  const freeText: string[] = []
  let kind: 'fact' | 'task' = 'fact'
  let archived = false
  let current: MemoryEntry | null = null
  let turn = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '')
    if (line.trim() === '') {
      current = null
      continue
    }
    if (line.trim() === MANAGED_MARK) continue
    const turnMark = TURN_RE.exec(line.trim())
    if (turnMark !== null) {
      turn = Number(turnMark[1])
      continue
    }
    if (/^#\s/.test(line)) {
      current = null
      continue
    }
    const heading = /^##\s+(.*)$/.exec(line)
    if (heading) {
      archived = ARCHIVE_SECTION_RE.test(heading[1])
      kind = TASK_SECTION_RE.test(heading[1]) ? 'task' : 'fact'
      current = null
      continue
    }
    // 条目下的缩进字段：理由 / 验收 / 证据
    if (current !== null && /^\s+/.test(line)) {
      const field = /^\s*(理由|验收|证据)\s*[:：]\s*(.*)$/.exec(line)
      if (field !== null) {
        if (field[1] === '理由') current.reason = field[2].trim()
        else if (field[1] === '验收') current.acceptance = field[2].trim()
        else current.evidence = field[2].trim()
        continue
      }
      current.continuation.push(line)
      continue
    }
    const meta = lastMeta(line)
    if (meta === null) {
      current = null
      freeText.push(line)
      continue
    }
    const body = line.slice(0, meta.index).replace(/^-\s+/, '').replace(/\s+$/, '')
    const doneMatch = /^\[( |x|X)\]\s*/.exec(body)
    const done = doneMatch !== null && doneMatch[1].toLowerCase() === 'x'
    const content = (doneMatch === null ? body : body.slice(doneMatch[0].length)).trim()
    if (content === '') {
      current = null
      continue
    }
    current = {
      id: meta[1].toLowerCase(),
      kind: archived ? (doneMatch === null ? 'fact' : 'task') : kind,
      text: content,
      weight: clampWeight(meta[2]),
      done,
      archived,
      acceptance: '',
      evidence: '',
      reason: '',
      lock: meta[3] === 'lock',
      uses: meta[4] === undefined ? 0 : Number(meta[4]),
      lastUsed: meta[5] === undefined ? 0 : Number(meta[5]),
      continuation: [],
    }
    entries.push(current)
  }
  return { entries, freeText, turn }
}

export function serialize(state: MemoryState): string {
  const active = state.entries.filter((entry) => !entry.archived)
  const archived = state.entries.filter((entry) => entry.archived)
  const facts = active.filter((entry) => entry.kind === 'fact')
  const tasks = active.filter((entry) => entry.kind === 'task')
  const out = ['# agent.md · 项目记忆', '', MANAGED_MARK, `<!-- dsh-agent-md:turn ${state.turn || 0} -->`, '', '## 事实与约束', '']
  const lines = (entry: MemoryEntry): string[] => {
    let meta = `<!--m:${entry.id} w${entry.weight}`
    if (entry.lock) meta += ' lock'
    if (entry.uses > 0) meta += ` u${entry.uses}`
    if (entry.lastUsed > 0) meta += ` t${entry.lastUsed}`
    meta += '-->'
    const result = [
      `- ${entry.kind === 'task' ? (entry.done ? '[x] ' : '[ ] ') : ''}${entry.text} ${meta}`,
    ]
    if (entry.reason) result.push(`  理由：${entry.reason}`)
    if (entry.kind === 'task' && entry.acceptance) result.push(`  验收：${entry.acceptance}`)
    if (entry.evidence) result.push(`  证据：${entry.evidence}`)
    for (const raw of entry.continuation || []) result.push(raw)
    return result
  }
  for (const entry of facts) out.push(...lines(entry))
  out.push('', '## 任务', '')
  for (const entry of tasks) out.push(...lines(entry))
  if (archived.length > 0) {
    out.push('', '## 归档（不注入；agentmd_update archive=false 可恢复）', '')
    for (const entry of archived) out.push(...lines(entry))
  }
  if (state.freeText.length > 0) {
    out.push('', '## 手写笔记', '')
    for (const raw of state.freeText) out.push(raw)
  }
  out.push('')
  return out.join('\n')
}

// ---------------------------------------------------------------- 注入渲染

export function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max) + '…'
}

/** 从 ContentBlock[] 取 text 块（DSH 消息内容结构：{type:"text",text}）。 */
export function blocksText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const b of content) {
    if (b !== null && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string' && b.text !== '') parts.push(b.text)
  }
  return parts.join('\n')
}

/** 从真实 DSH 会话事件取对话文本。事件为 {type, data}：
 * user/message → data.content；assistant/message → data.message.content（+ stream 文本）。
 * 只取用户/助手消息，排除 system/developer（含本插件注入的记忆，避免自指）。 */
interface DshMessageLike { content?: unknown }
interface DshEventLike { type?: string, data?: { content?: unknown, message?: DshMessageLike, stream?: Array<{ texts?: unknown }> } }
export function eventText(ev: unknown): string {
  if (ev === null || typeof ev !== 'object') return ''
  const e = ev as DshEventLike
  const type = e.type
  if (type !== 'user/message' && type !== 'assistant/message') return ''
  const data = e.data ?? {}
  const message: DshMessageLike = type === 'user/message' ? data : (data.message ?? {})
  let text = blocksText(message.content)
  if (text === '' && Array.isArray(data.stream)) {
    const parts: string[] = []
    for (const rec of data.stream) {
      if (rec && Array.isArray(rec.texts)) {
        for (const t of rec.texts) if (typeof t === 'string') parts.push(t)
      }
    }
    text = parts.join('')
  }
  return text
}
