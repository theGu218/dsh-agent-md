import type { PlanState, Chunk, Constraint, Weight } from './types.js'

/** 权重写入校验（spec §5）：w4 必须用户证据/手改；w3 必须理由。 */
export function validateWeight(w: Weight, opts: { reason?: string, source?: Constraint['source'], quote?: string }): string | null {
  if (w === 4) {
    if (opts.source === 'manual') return null
    if (opts.quote !== undefined && opts.quote.trim() !== '') return null
    return 'W4_NO_USER_EVIDENCE'
  }
  if (w === 3 && (opts.reason === undefined || opts.reason.trim() === '')) return 'W3_REASON_REQUIRED'
  return null
}

/** 模型能否降权/解锁：w4 或 lock 一律拒绝。 */
export function modelCanDowngrade(c: Constraint): boolean {
  return c.weight !== 4 && !c.lock
}

/** 就绪块排序（spec §5.4）：依赖门槛 → lock/w4 → 权重 → id。相关性由调用方传入加分。 */
export function orderReadyChunks(state: PlanState, relevance?: Record<string, number>): Chunk[] {
  const ready = state.chunks.filter((c) => c.status === 'pending' && c.deps.every((id) => {
    const d = state.chunks.find((x) => x.id === id)
    return d !== undefined && (d.status === 'done' || d.status === 'done-unverified')
  }))
  return ready.sort((a, b) => {
    const la = a.weight === 4 ? 1 : 0, lb = b.weight === 4 ? 1 : 0
    if (la !== lb) return lb - la
    if (a.weight !== b.weight) return b.weight - a.weight
    const ra = relevance?.[a.id] ?? 0, rb = relevance?.[b.id] ?? 0
    if (ra !== rb) return rb - ra
    return a.id.localeCompare(b.id)
  })
}
