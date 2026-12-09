import { createHash } from 'node:crypto'
import type { PlanState } from './types.js'

/** 空白规范化：连续空白折叠为单空格并去首尾（spec §4.2.1 规范化3）。 */
function norm(s: string): string {
  return s.replace(/\s+/g, ' ').trim()
}

/**
 * 契约区规范化序列化（spec §4.2.1）：
 * 固定字段序 目标→非目标→约束→假设→块；块/约束按 id 排序；
 * 托管注释语法不计入但语义字段（权重/lock/deps/范围等）计入；手写正文计入；
 * 运行区（status/mode/assemblyStep/证据/计数/日志/lite/待澄清）一律不计入。
 */
export function normalizeContract(state: PlanState): string {
  const lines: string[] = []
  lines.push('G:' + state.goal.map(norm).join(' / '))
  lines.push('N:' + state.nonGoals.map(norm).join(' / '))
  const cs = [...state.constraints].sort((a, b) => a.id.localeCompare(b.id))
  for (const c of cs) {
    lines.push('C:' + c.id + '|w' + c.weight + '|' + (c.lock ? 1 : 0) + '|' + norm(c.text))
  }
  const as = [...state.assumptions].sort((a, b) => a.id.localeCompare(b.id))
  for (const a of as) {
    lines.push('A:' + a.id + '|' + norm(a.text))
  }
  // w0 已完成块属运行区生命周期，不参与契约哈希（避免降权/清理触发自锁）。
  const ks = state.chunks.filter((c) => c.weight !== 0).sort((a, b) => a.id.localeCompare(b.id))
  for (const k of ks) {
    const scope = 'allow=' + [...k.scope.allow].sort().map(norm).join(',')
      + '|exc=' + [...k.scope.exceptions].sort().map(norm).join(',')
      + '|for=' + [...k.scope.forbidden].sort().map(norm).join(',')
    lines.push('K:' + k.id + '|w' + k.weight + '|' + norm(k.acceptance) + '|' + scope + '|deps=' + [...k.deps].sort().join(','))
  }
  return lines.join('\n')
}

/** 契约区哈希（含手写正文）；运行区变更不影响。 */
export function contractHash(state: PlanState): string {
  return createHash('sha256').update(normalizeContract(state), 'utf8').digest('hex')
}

/** 仅契约变更时递增 planVersion，并写入当前 planHash。prevHash 为空视为首次。 */
export function withContractVersion(state: PlanState, prevHash: string): PlanState {
  const hash = contractHash(state)
  const version = prevHash !== '' && hash !== prevHash ? state.meta.planVersion + 1 : state.meta.planVersion
  return { ...state, meta: { ...state.meta, planVersion: version, planHash: hash } }
}
