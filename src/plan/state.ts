import type { PlanState, PlanStatus, Chunk, ChunkStatus } from './types.js'
import type { RuntimeState } from './store.js'

/** 计划状态转换矩阵（spec §4.2）；非法转移返回 null。 */
const PLAN_MATRIX: Record<PlanStatus, Partial<Record<string, PlanStatus>>> = {
  none: { draft: 'clarifying', propose: 'proposed', 'lite-approve': 'approved' },
  clarifying: { propose: 'proposed', ambiguity: 'clarifying', 'lite-approve': 'approved', 'external-edit': 'blocked' },
  proposed: { approve: 'approved', ambiguity: 'clarifying', propose: 'proposed', 'contract-change': 'revising', 'lite-approve': 'approved', 'external-edit': 'blocked' },
  approved: { start: 'executing', 'contract-change': 'revising', 'lite-complete': 'completed', 'lite-approve': 'approved', 'external-edit': 'blocked' },
  executing: { 'verify-pass': 'executing', start: 'executing', complete: 'completed', 'contract-change': 'revising', ambiguity: 'clarifying', fail: 'blocked', 'user-change': 'blocked', 'external-edit': 'blocked' },
  revising: { 'revise-done': 'proposed', ambiguity: 'clarifying', 'external-edit': 'blocked' },
  blocked: { resume: 'executing', 'contract-change': 'revising', ambiguity: 'clarifying', 'external-edit': 'blocked' },
  completed: { reopen: 'executing', 'contract-change': 'revising', 'lite-approve': 'approved', 'external-edit': 'blocked' },
}
export function nextPlanStatus(current: PlanStatus, event: string): PlanStatus | null {
  return PLAN_MATRIX[current]?.[event] ?? null
}

/** 块状态转换（spec §4.3）；非法返回 null。 */
const CHUNK_MATRIX: Record<ChunkStatus, Partial<Record<string, ChunkStatus>>> = {
  pending: { start: 'active', skip: 'skipped' },
  active: { verify: 'verifying', interrupt: 'partial', fail: 'blocked' },
  verifying: { verify: 'verifying', pass: 'done', unverified: 'done-unverified', repair: 'active', fail: 'blocked', interrupt: 'partial' },
  done: { reopen: 'pending' },
  'done-unverified': { reopen: 'pending', verify: 'verifying' },
  partial: { resume: 'active', discard: 'pending', skip: 'skipped' },
  blocked: { resume: 'active', discard: 'pending' },
  skipped: {},
}
export function nextChunkStatus(current: ChunkStatus, event: string): ChunkStatus | null {
  return CHUNK_MATRIX[current]?.[event] ?? null
}

/** 就绪判定（spec §5.6）：无阻塞问题 + 所有 critical 假设体检 confirmed。 */
export function planReady(state: PlanState, rt: RuntimeState): { ready: boolean, missing: string[] } {
  const missing: string[] = []
  if (state.openQuestions.length > 0) missing.push('阻塞性问题 ' + state.openQuestions.length + ' 个')
  for (const a of state.assumptions) {
    if (a.critical !== true) continue
    const chk = rt.assumptionChecks[a.id]
    if (chk === undefined || chk.status !== 'confirmed') missing.push('关键前提 [' + a.id + '] ' + a.text + '（' + (chk?.status ?? 'unverified') + '）')
  }
  return { ready: missing.length === 0, missing }
}

/** 唯一活动块（active 或 verifying 之一）。 */
export function activeChunk(state: PlanState): Chunk | undefined {
  return state.chunks.find((c) => c.status === 'active' || c.status === 'verifying')
}

/** 依赖是否满足：done / done-unverified（后者带警告）。 */
export function depsMet(state: PlanState, chunk: Chunk): boolean {
  return chunk.deps.every((id) => {
    const d = state.chunks.find((c) => c.id === id)
    return d !== undefined && (d.status === 'done' || d.status === 'done-unverified')
  })
}

/** 启动块门禁：计划 approved/executing、无活动块、依赖满足、块 pending。 */
export function canStartChunk(state: PlanState, chunkId: string): { ok: boolean, code?: string } {
  if (state.meta.status !== 'approved' && state.meta.status !== 'executing') return { ok: false, code: 'PLAN_NOT_APPROVED' }
  if (activeChunk(state) !== undefined) return { ok: false, code: 'ACTIVE_CHUNK_EXISTS' }
  const chunk = state.chunks.find((c) => c.id === chunkId)
  if (chunk === undefined) return { ok: false, code: 'CHUNK_NOT_FOUND' }
  if (chunk.status !== 'pending' && chunk.status !== 'partial') return { ok: false, code: 'CHUNK_NOT_PENDING' }
  if (!depsMet(state, chunk)) return { ok: false, code: 'DEPS_UNMET' }
  return { ok: true }
}
