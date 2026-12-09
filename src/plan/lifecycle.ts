import type { PlanState, Chunk, Weight } from './types.js'
import type { RuntimeState } from './store.js'

/** 进入 w0（spec §5.5）：必须 done 且有 L1/L2 证据；保留原权重与保护标记。 */
export function enterW0(chunk: Chunk, step: number, retention: number): string | null {
  if (chunk.status !== 'done') return 'NOT_DONE'
  if (!chunk.evidence.some((e) => e.level === 'L1' || e.level === 'L2')) return 'NO_OBJECTIVE_EVIDENCE'
  chunk.prevWeight = chunk.weight
  chunk.protected = chunk.weight === 4 || chunk.protected === true
  chunk.weight = 0
  chunk.cleanupStep = step + retention
  return null
}

/** 清理到期且无回归的 w0 块；删除详情留 tombstone；保护项/手写不删。 */
export function cleanupW0(state: PlanState, rt: RuntimeState, step: number): string[] {
  const removed: string[] = []
  const keep: Chunk[] = []
  for (const c of state.chunks) {
    const due = c.weight === 0 && c.cleanupStep !== undefined && step >= c.cleanupStep
    const referenced = (rt.liteStats.files ?? []).includes(c.id)
    if (due && !c.protected && !referenced && c.status === 'done') {
      const ev = c.evidence[c.evidence.length - 1]
      state.changeLog.push(c.id + ' 已清理：完成于 assemblyStep ' + (ev?.atStep ?? '?') + '，清理于 assemblyStep ' + step + '，证据摘要：' + (ev?.summary ?? '无'))
      removed.push(c.id)
    } else keep.push(c)
  }
  state.chunks = keep
  return removed
}

/** reopen w0 项：恢复原权重、观察期清零；只剩 tombstone 的项无法恢复（返回 null）。 */
export function reopenW0(state: PlanState, chunkId: string): Chunk | null {
  const c = state.chunks.find((x) => x.id === chunkId)
  if (c === undefined || c.weight !== 0) return null
  c.weight = (c.prevWeight ?? 1) as Weight
  c.status = 'pending'
  c.repairCount = 0
  delete c.cleanupStep
  delete c.prevWeight
  return c
}
