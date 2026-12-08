import type { MemoryEntry, MemoryState } from './types.js'
import { effectiveWeight, bigrams, relevanceScore } from './scoring.js'
import { clip } from './format.js'

export function renderInjection(state: MemoryState, file: string, maxChars: number, turn: number, decayTurns: number, w3Limit: number, lockLimit: number, ctxText: string, maxEntries: number): string {
  const active = state.entries.filter((entry) => !entry.archived)
  const archivedCount = state.entries.length - active.length
  const eff = (entry: MemoryEntry) => effectiveWeight(entry, turn, decayTurns)
  // 相关度：与当前对话二元组重叠 ≥0.35 标 🎯，同权重时排前（权重仍优先）。
  const ctxGrams = typeof ctxText === 'string' && ctxText !== '' ? bigrams(ctxText) : null
  const hotSet = new Set<string>()
  if (ctxGrams !== null) {
    for (const entry of active) if (relevanceScore(entry.text, ctxGrams) >= 0.35) hotSet.add(entry.id)
  }
  const hot = (entry: MemoryEntry) => hotSet.has(entry.id)
  // R4：条目数安全阀——超 maxEntries 按（权重,最近引用）优先保留，其余折叠计数。
  let shown = active
  let entryFold = 0
  if (maxEntries > 0 && active.length > maxEntries) {
    const prio = [...active].sort((a, b) => eff(b) - eff(a) || (b.lastUsed || 0) - (a.lastUsed || 0))
    shown = prio.slice(0, maxEntries)
    entryFold = active.length - maxEntries
  }
  const pending = shown.filter((entry) => entry.kind === 'task' && !entry.done)
  const done = shown.filter((entry) => entry.kind === 'task' && entry.done)
  const facts = shown.filter((entry) => entry.kind === 'fact')
  pending.sort((a, b) => eff(b) - eff(a) || (hot(b) ? 1 : 0) - (hot(a) ? 1 : 0))
  facts.sort((a, b) => eff(b) - eff(a) || (hot(b) ? 1 : 0) - (hot(a) ? 1 : 0))
  const mark = (entry: MemoryEntry) => (entry.lock ? ' 🔒' : '') + (eff(entry) < entry.weight ? ' ↓' : '') + (hot(entry) ? ' 🎯' : '')
  const w3count = active.filter((entry) => entry.weight === 3).length
  const lockCount = active.filter((entry) => entry.lock).length
  // 智能截断：超限时按有效档位逐级折叠（0 全量 → 1 折低档 → 2 压中档 → 3 压高档），
  // 而不是盲目砍尾巴——高权重约束最后才被牺牲。
  const build = (level: number) => {
    const body = []
    if (w3count > w3Limit) {
      body.push(`⚠ w3 条目 ${w3count} 条偏多：重评是否都影响正确性，次要的降权`, '')
    }
    if (lockCount > lockLimit) {
      body.push(`⚠ 锁定条目 ${lockCount} 条偏多：锁应留给用户锚点，请用户确认是否解锁次要条目（解锁需用户手改文件）`, '')
    }
    const shownPending = level >= 1 ? pending.filter((entry) => eff(entry) >= 2) : pending
    if (pending.length > 0) {
      body.push('### 进行中任务')
      for (const entry of shownPending) {
        const w = eff(entry)
        const flag = entry.acceptance ? '' : '（⚠ 未定验收）'
        let text = entry.text
        if (w < 2) text = clip(text, 80)
        else if (level >= 3) text = clip(text, 120)
        else if (level >= 2 && w === 2) text = clip(text, 60)
        body.push(`- [${entry.id}] ${text}${flag}${mark(entry)}`)
        if (w >= 2 && entry.acceptance && !(level >= 2 && w === 2)) {
          body.push(`  验收：${clip(entry.acceptance, 80)}`)
        }
      }
      if (shownPending.length < pending.length) {
        body.push(`- …还有 ${pending.length - shownPending.length} 条低档任务已折叠（agentmd_read 看全文）`)
      }
      body.push('')
    }
    if (done.length > 0) {
      body.push(`### 已完成 ${done.length} 条`)
      for (const entry of done.slice(0, 5)) {
        const flag = entry.weight >= 2 ? '（⚠ 已完成未降权）' : ''
        body.push(`- [${entry.id}] ${clip(entry.text, 40)}${flag}${entry.lock ? ' 🔒' : ''}`)
      }
      if (done.length > 5) body.push(`- …还有 ${done.length - 5} 条`)
      body.push('')
    }
    const shownFacts = level >= 1 ? facts.filter((entry) => eff(entry) >= 2) : facts
    if (facts.length > 0) {
      body.push('### 事实与约束')
      for (const entry of shownFacts) {
        const w = eff(entry)
        let text = entry.text
        if (w < 2) text = clip(text, 160)
        else if (level >= 3) text = clip(text, 120)
        else if (level >= 2 && w === 2) text = clip(text, 60)
        body.push(`- [${entry.id}] ${text}${mark(entry)}`)
      }
      if (shownFacts.length < facts.length) {
        body.push(`- …还有 ${facts.length - shownFacts.length} 条低档事实已折叠（agentmd_read 看全文）`)
      }
      body.push('')
    }
    if (archivedCount > 0) {
      body.push(`### 已归档 ${archivedCount} 条（不注入；用 agentmd_read 可查，agentmd_update archive=false 可恢复）`, '')
    }
    if (entryFold > 0) {
      body.push(`### 另有 ${entryFold} 条超出 maxEntries 未注入（agentmd_read 看全文；建议归档过时条目）`, '')
    }
    if (body.length === 0) {
      body.push('（当前会话的记忆为空；遇到重要内容时用 `agentmd_write` 记录。）', '')
    }
    return ['## agent.md · 当前记忆（自动注入）', `文件：${file}`, '', ...body].join('\n')
  }
  if (!(maxChars > 0)) return build(0)
  for (let level = 0; level <= 3; level++) {
    const text = build(level)
    if (text.length <= maxChars) return text
  }
  const suffix = '\n…（已达配置的注入上限，用 `agentmd_read` 查看全部）'
  const body = build(3)
  return maxChars > suffix.length ? body.slice(0, maxChars - suffix.length) + suffix : body.slice(0, maxChars)
}

export function renderFull(state: MemoryState, file: string, turn: number, decayTurns: number): string {
  const out = [`路径：${file}`, '']
  const active = state.entries.filter((entry) => !entry.archived)
  const archived = state.entries.filter((entry) => entry.archived)
  const describe = (entry: MemoryEntry) => {
    const w = effectiveWeight(entry, turn, decayTurns)
    const effStr = w !== entry.weight ? `→有效${w}` : ''
    out.push(
      `- [${entry.id}] w${entry.weight}${effStr}${entry.lock ? ' 🔒锁定' : ''}${entry.done ? ' 已完成' : ''}${entry.kind === 'task' && entry.acceptance === '' ? ' ⚠未定验收' : ''} ${entry.text}`,
    )
    if (entry.reason) out.push(`    理由：${entry.reason}`)
    if (entry.kind === 'task' && entry.acceptance) out.push(`    验收：${entry.acceptance}`)
    if (entry.evidence) out.push(`    证据：${entry.evidence}`)
    for (const raw of entry.continuation || []) out.push(raw)
    if (entry.lastUsed > 0) out.push(`    引用：${entry.uses} 次 · 最近 T${entry.lastUsed}`)
  }
  const kinds = [
    ['task', '任务'],
    ['fact', '事实与约束'],
  ]
  for (const [kind, label] of kinds) {
    const items = active.filter((entry) => entry.kind === kind)
    out.push(`## ${label}（${items.length} 条）`)
    for (const entry of items) describe(entry)
    out.push('')
  }
  if (archived.length > 0) {
    out.push(`## 归档（${archived.length} 条，不注入；archive=false 可恢复）`)
    for (const entry of archived) describe(entry)
    out.push('')
  }
  if (state.freeText.length > 0) {
    out.push('## 手写笔记', ...state.freeText, '')
  }
  return out.join('\n')
}

/** 项目共识层渲染：跨会话共享的事实/约束/决定，排在会话记忆之前。事实不降档。 */
export function renderProject(state: MemoryState, w3Limit: number, lockLimit: number, maxEntries: number): string {
  const facts = state.entries.filter((entry) => !entry.archived && entry.kind === 'fact')
  if (facts.length === 0) return ''
  facts.sort((a, b) => b.weight - a.weight)
  const lines = ['### 项目共识（跨会话共享 · project.md）']
  // R5：项目层接入稀缺提示 + 条目上限，不再单调全量注入。
  const w3 = facts.filter((e) => e.weight === 3).length
  const lk = facts.filter((e) => e.lock).length
  if (w3 > w3Limit) lines.push(`⚠ 项目共识 w3 ${w3} 条偏多：重评是否都影响正确性`, '')
  if (lk > lockLimit) lines.push(`⚠ 项目共识锁定 ${lk} 条偏多：锁应留给用户锚点`, '')
  const shown = maxEntries > 0 && facts.length > maxEntries ? facts.slice(0, maxEntries) : facts
  for (const entry of shown) {
    lines.push(`- [${entry.id}] ${clip(entry.text, 160)}${entry.lock ? ' 🔒' : ''}`)
  }
  if (shown.length < facts.length) lines.push(`- …还有 ${facts.length - shown.length} 条项目共识未注入（agentmd_read 看全文）`)
  lines.push('')
  return lines.join('\n')
}

// ---------------------------------------------------------------- 插件主体
