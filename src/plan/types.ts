/** 计划状态（spec §4.1）。 */
export type PlanStatus =
  | 'none' | 'clarifying' | 'proposed' | 'approved'
  | 'executing' | 'revising' | 'blocked' | 'completed'

/** 块状态（spec §4.3）。 */
export type ChunkStatus =
  | 'pending' | 'active' | 'verifying' | 'done' | 'done-unverified'
  | 'partial' | 'blocked' | 'skipped'

/** 执行模式（spec §4.4）。 */
export type PlanMode = 'full' | 'lite'

/** 权重档：w0 已完成待清理，w4 用户主权档（spec §5）。 */
export type Weight = 0 | 1 | 2 | 3 | 4

/** 证据等级（spec §9.1）。 */
export type EvidenceLevel = 'L1' | 'L2' | 'L3'

export interface EvidenceRecord {
  level: EvidenceLevel
  summary: string
  argv?: string[]
  exitCode?: number
  outputHash?: string
  atStep: number
}

/** 已确认约束；权重与 lock 属契约区（spec 必修7）。 */
export interface Constraint {
  id: string
  text: string
  weight: Weight
  lock: boolean
  reason: string
  source: 'user' | 'model' | 'manual'
  quote: string
}

/** 假设；正文属契约区（spec T3）；critical 标记关键前提（§5.6），体检状态/证据属运行区。 */
export interface Assumption {
  id: string
  text: string
  critical?: boolean
}

/** 关键前提只读体检记录（运行区，spec §5.6）。 */
export interface AssumptionCheck {
  status: 'unverified' | 'confirmed' | 'disproven'
  command: string
  args: string[]
  exitCode: number
  output: string
  atStep: number
}

/** 范围合同（spec §4.5）。 */
export interface ScopeContract {
  allow: string[]
  exceptions: string[]
  forbidden: string[]
}

/** 执行块；id/验收/范围/例外/禁止/deps/权重属契约区，状态/证据/计数属运行区。 */
export interface Chunk {
  id: string
  title: string
  weight: Weight
  status: ChunkStatus
  acceptance: string
  scope: ScopeContract
  deps: string[]
  evidence: EvidenceRecord[]
  repairCount: number
  /** w0 运行区：清理到期步、原权重、保护标记。 */
  cleanupStep?: number
  prevWeight?: Weight
  protected?: boolean
}

/** 轻量任务记录；运行区，验收写入后冻结（spec T2）。 */
export interface LiteRecord {
  id: string
  goal: string
  acceptance: string
  approvalQuote: string
  evidence: EvidenceRecord[]
  atStep: number
  files: string[]
}

/** 计划元数据；planId/version/hash 契约绑定，status/mode/assemblyStep 运行区。 */
export interface PlanMeta {
  planId: string
  planVersion: number
  planHash: string
  status: PlanStatus
  mode: PlanMode
  assemblyStep: number
}

/** 一份会话计划的状态。 */
export interface PlanState {
  meta: PlanMeta
  goal: string[]
  nonGoals: string[]
  constraints: Constraint[]
  assumptions: Assumption[]
  openQuestions: string[]
  chunks: Chunk[]
  liteRecords: LiteRecord[]
  changeLog: string[]
  freeText: string[]
}
