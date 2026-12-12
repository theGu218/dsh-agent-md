import { randomBytes } from 'node:crypto'
import type { PlanStore, RuntimeState } from './store.js'
import { pushDiag } from './store.js'
import type { PlanState, Constraint, Chunk, Weight } from './types.js'
import { activeChunk, canStartChunk, nextPlanStatus, nextChunkStatus, planReady } from './state.js'
import { validateProbe, runProbe } from './preflight.js'
import { validateWeight, modelCanDowngrade } from './weights.js'
import { withContractVersion, contractHash } from './contract.js'
import { enterW0, reopenW0 } from './lifecycle.js'
import { classify, hasObjective } from './evidence.js'
import { snapshot, checkScope } from './scope.js'
import { serializePlan } from './format.js'
import { importLegacyConstraints } from './legacy.js'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

/** 宿主适配接口（S6 接真实 DSH）。 */
export interface PlanHost {
  cwdOf(exec: any): string
  sessionKey(exec: any): string
  isSubagent(exec: any): boolean
  userMessages(exec: any): { text: string, step: number }[]
  latestSeq(agent: any): number
}
type LogFn = (level: string, text: string, err?: unknown) => void
const ok = (message: string) => ({ ok: true, message })
const normText = (x: string) => x.replace(/\s+/g, ' ').trim()
const HINTS: Record<string, string> = {
  W4_NO_USER_EVIDENCE: 'w4 需用户逐字原话。出口：附用户真说过的原话；或降为 w3 附违反后果理由。勿绕开插件改文件。',
  W4_IMMUTABLE_BY_MODEL: 'w4/lock 不可由模型降权解锁。出口：请用户手改或明确同意后再调整。',
  APPROVE_NOT_READY: '出口：澄清阻塞问题 / 用 checkAssumption 体检关键前提；就绪后再请用户批准。',
  APPROVE_SOURCE_NOT_USER: '出口：附草案之后用户真实说过的批准原话；勿用旧消息或助手消息。',
  APPROVE_VERSION_STALE: '出口：计划已变更，请基于最新版本重新征得用户批准。',
  NOT_PROPOSED: '出口：planmd_revise 重提计划可解除 blocked；或 acknowledgeEdit 接受手改。',
  PLAN_NOT_READ: '出口：先 planmd_read 读取计划。',
  PLAN_READ_STALE: '出口：契约已变更，重新 planmd_read。',
  LITE_NO_USER_EVIDENCE: '出口：附用户原始指令原话。',
  RESUME_NO_USER_EVIDENCE: '出口：附用户同意恢复的原话。',
  REOPEN_NO_USER_EVIDENCE: '出口：附用户同意 reopen 的原话。',
  SCOPE_VIOLATION: '出口：planmd_revise 修订范围/验收后重批；勿继续越界。',
}
const fail = (code: string, message: string, hint?: string) => ({ ok: false, code, message, hint: hint ?? HINTS[code] ?? '按规则走合法路径；勿绕开插件改 plan.md/state.json。' })

export function createPlanTools(opts: { store: PlanStore, host: PlanHost, verify: { runVerify(v: unknown, cwd: string): Promise<{ ok: boolean, message?: string, evidence?: string }> }, log: LogFn, retention: number, liteFileLimit: number, allowVerify: boolean }) {
  const { store, host, verify, retention, liteFileLimit, allowVerify } = opts
  function newId(): string { return randomBytes(3).toString('hex') }
  function ctxOf(exec: any) {
    const agent = exec?.agent
    const cwd = host.cwdOf(agent)
    const sid = host.sessionKey(agent)
    return { cwd, file: store.planFile(cwd, sid), sf: store.stateFile(cwd, sid), sub: host.isSubagent(agent) }
  }
  /** 计划状态经矩阵转移；非法转移失败关闭（抛错，锁释放）。 */
  function planEvent(state: PlanState, event: string): void {
    const next = nextPlanStatus(state.meta.status, event)
    if (next === null) throw new Error('ILLEGAL_PLAN_TRANSITION: ' + state.meta.status + ' +' + event)
    state.meta.status = next
  }
  function chunkEvent(chunk: Chunk, event: string): void {
    const next = nextChunkStatus(chunk.status, event)
    if (next === null) throw new Error('ILLEGAL_CHUNK_TRANSITION: ' + chunk.status + ' +' + event)
    chunk.status = next
  }
  /** propose/revise 草案路由：草稿态直接 propose；执行/批准等态经 contract-change→revising→revise-done。 */
  function routeDraft(state: PlanState, target: 'proposed' | 'clarifying'): void {
    const prior = state.meta.status
    if (prior === 'none' || prior === 'clarifying' || prior === 'proposed') {
      if (target === 'clarifying') planEvent(state, prior === 'none' ? 'draft' : 'ambiguity')
      else planEvent(state, 'propose')
    } else if (prior === 'revising') {
      planEvent(state, target === 'clarifying' ? 'ambiguity' : 'revise-done')
    } else {
      planEvent(state, 'contract-change')
      planEvent(state, target === 'clarifying' ? 'ambiguity' : 'revise-done')
    }
  }
  /** 契约修订使计划离开执行态时，把 active/verifying 块转 partial 并释放过期基线（spec §4.3/§4.6）。 */
  function interruptActiveForRevision(state: PlanState, rt: RuntimeState): void {
    for (const c of state.chunks) {
      if (c.status === 'active' || c.status === 'verifying') {
        chunkEvent(c, 'interrupt')
        delete rt.frozen[c.id]
      }
    }
  }
  function checkWeight(w: Weight, c: { reason?: string, source?: Constraint['source'], quote?: string }, exec: any): string | null {
    const err = validateWeight(w, c)
    if (err !== null) return err
    if (w === 4 && c.source !== 'manual') {
      const msgs = host.userMessages(exec?.agent)
      const q = normText(c.quote ?? '')
      if (!msgs.some((m) => normText(m.text).includes(q))) return 'W4_NO_USER_EVIDENCE'
    }
    return null
  }
  function applyConstraints(state: PlanState, list: any[], exec: any): string | null {
    const proj = store.readPlan(store.projectFile(host.cwdOf(exec?.agent)))
    for (const item of list) {
      if (item.source === 'manual') return 'MANUAL_SOURCE_RESERVED'
      const w = Number(item.weight) as Weight
      const err = checkWeight(w, item, exec)
      if (err !== null) return err
      const pw4 = proj.constraints.find((p) => p.id === item.id && p.weight === 4)
      if (pw4 !== undefined && w < 4) return 'PROJECT_W4_PRIORITY'
      const existing = state.constraints.find((c) => c.id === item.id)
      if (existing !== undefined && !modelCanDowngrade(existing) && (w < existing.weight || item.lock === false)) return 'W4_IMMUTABLE_BY_MODEL'
      const c: Constraint = { id: item.id ?? newId(), text: String(item.text ?? ''), weight: w, lock: w === 4 ? true : Boolean(item.lock), reason: String(item.reason ?? ''), source: item.source === 'manual' ? 'manual' : 'model', quote: String(item.quote ?? '') }
      const idx = state.constraints.findIndex((x) => x.id === c.id)
      if (idx >= 0) state.constraints[idx] = c; else state.constraints.push(c)
    }
    return null
  }
  function applyChunks(state: PlanState, list: any[]): void {
    for (const item of list) {
      const existing = state.chunks.find((c) => c.id === item.id)
      const c: Chunk = existing ?? { id: item.id ?? newId(), title: '', weight: 1, status: 'pending', acceptance: '', scope: { allow: [], exceptions: [], forbidden: [] }, deps: [], evidence: [], repairCount: 0 }
      if (item.title !== undefined) c.title = String(item.title)
      if (item.weight !== undefined) c.weight = Number(item.weight) as Weight
      if (item.acceptance !== undefined) c.acceptance = String(item.acceptance)
      if (item.scope !== undefined) c.scope = { allow: item.scope.allow ?? [], exceptions: item.scope.exceptions ?? [], forbidden: item.scope.forbidden ?? [] }
      if (item.deps !== undefined) c.deps = item.deps
      if (existing === undefined) state.chunks.push(c)
    }
  }

  const definitions = [
    { name: 'planmd_read', description: '任务前必读：读取当前会话计划全文并登记读取记录。', parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute(_args: any, exec: any) {
        const { cwd, file, sf } = ctxOf(exec)
        if (cwd === '') return fail('NO_CWD', '拿不到工作目录。')
        return store.withFileLock(file, () => {
          const state = store.readPlan(file)
          const rt = store.readRuntime(sf)
          store.markRead(sf, state.meta, rt.assemblyStep)
          const diagText = rt.diag.length > 0 ? '\n\n近期诊断（最近 10 条）：\n' + rt.diag.slice(-10).join('\n') : ''
          return ok(serializePlan(state) + diagText)
        })
      } },
    { name: 'planmd_propose', description: '创建/更新计划草案；mode=full/lite；契约变更触发重新批准。', parameters: { type: 'object', properties: { mode: { type: 'string' }, goal: { type: 'array', items: { type: 'string' } }, nonGoals: { type: 'array', items: { type: 'string' } }, constraints: { type: 'array', items: { type: 'object' } }, assumptions: { type: 'array', items: { type: 'object' } }, openQuestions: { type: 'array', items: { type: 'string' } }, chunks: { type: 'array', items: { type: 'object' } }, userQuote: { type: 'string' }, acceptance: { type: 'string' }, files: { type: 'array', items: { type: 'string' } } }, additionalProperties: false },
      async execute(args: any, exec: any) {
        const { cwd, file, sf, sub } = ctxOf(exec)
        if (cwd === '') return fail('NO_CWD', '拿不到工作目录。')
        if (sub) return fail('SUBAGENT_NOT_AUTHORIZED', '子代理不能起草计划。')
        return store.withFileLock(file, () => {
          const state = store.readPlan(file)
          const rt = store.readRuntime(sf)
          if (args.mode === 'lite') {
            if (activeChunk(state) !== undefined) return fail('LITE_BLOCKED_BY_ACTIVE_CHUNK', '存在活动块，lite 被拒绝。')
            if (rt.liteStats.files.length > liteFileLimit) return fail('LITE_FORCE_FULL', 'lite 累计影响文件超限，必须 full。')
            if (!['none', 'clarifying', 'proposed', 'approved', 'completed'].includes(state.meta.status)) return fail('LITE_STATUS_INVALID', '当前计划状态（' + state.meta.status + '）不允许 lite；请先处理当前计划。')
            const quote = String(args.userQuote ?? '')
            if (quote.trim() === '') return fail('LITE_NO_USER_EVIDENCE', 'lite 必须用户原始指令证据（空 quote 拒绝）。')
            if (!host.userMessages(exec?.agent).some((m) => normText(m.text).includes(normText(quote)))) return fail('LITE_NO_USER_EVIDENCE', 'lite 必须用户原始指令证据。')
            const declared = Array.isArray(args.files) ? args.files.map(String) : []
            const liteRec = { id: newId(), goal: String(args.goal ?? ''), acceptance: String(args.acceptance ?? ''), approvalQuote: quote, evidence: [], atStep: rt.assemblyStep, files: declared }
            state.liteRecords.push(liteRec)
            rt.frozen['lite:' + liteRec.id] = { acceptance: liteRec.acceptance, scope: JSON.stringify(declared), baseline: snapshot(cwd) }
            rt.liteStats.count += 1
            planEvent(state, 'lite-approve'); state.meta.mode = 'lite'
            store.savePlan(file, state); store.saveRuntime(sf, rt)
            return ok('lite 记录已写入并批准（用户原始指令证据）。')
          }
          const oldHash = state.meta.planHash
          if (args.goal !== undefined) state.goal = args.goal
          if (args.nonGoals !== undefined) state.nonGoals = args.nonGoals
          if (args.constraints !== undefined) { const err = applyConstraints(state, args.constraints, exec); if (err !== null) return fail(err, '约束写入被拒：' + err) }
          if (args.assumptions !== undefined) state.assumptions = args.assumptions.map((a: any) => { const o: any = { id: a.id ?? newId(), text: String(a.text ?? '') }; if (a.critical === true) o.critical = true; return o })
          if (args.openQuestions !== undefined) state.openQuestions = args.openQuestions
          if (args.chunks !== undefined) applyChunks(state, args.chunks)
          const bumped = withContractVersion(state, oldHash)
          state.meta = bumped.meta
          const rd = planReady(state, rt)
          routeDraft(state, rd.ready ? 'proposed' : 'clarifying')
          interruptActiveForRevision(state, rt)
          state.meta.mode = 'full'
          rt.proposed = { step: rt.assemblyStep, seqBaseline: host.latestSeq(exec?.agent), planVersion: state.meta.planVersion, planHash: state.meta.planHash }
          store.savePlan(file, state); store.saveRuntime(sf, rt)
          return ok(rd.ready ? '草案已生成（v' + state.meta.planVersion + '），等待用户批准。' : '草案未就绪：' + rd.missing.join('；') + '。先澄清/验证，不要催批准。')
        })
      } },
    { name: 'planmd_approve', description: '提交用户批准原话；校验真实用户消息/时序/版本。', parameters: { type: 'object', properties: { quote: { type: 'string' }, intent: { type: 'string' } }, required: ['quote'], additionalProperties: false },
      async execute(args: any, exec: any) {
        const { cwd, file, sf, sub } = ctxOf(exec)
        if (cwd === '') return fail('NO_CWD', '拿不到工作目录。')
        if (sub) return fail('SUBAGENT_NOT_AUTHORIZED', '子代理不能批准。')
        return store.withFileLock(file, () => {
          const state = store.readPlan(file)
          const rt = store.readRuntime(sf)
          if (state.meta.status !== 'proposed') return fail('NOT_PROPOSED', '当前状态不可批准。')
          const rd = planReady(state, rt)
          if (!rd.ready) { pushDiag(rt, rt.assemblyStep, 'APPROVE_NOT_READY'); store.saveRuntime(sf, rt); return fail('APPROVE_NOT_READY', '计划未就绪：' + rd.missing.join('；') + '。先澄清/验证，不要催批准。') }
          if (rt.proposed === null) return fail('NO_PROPOSAL', '无草案记录。')
          if (state.meta.planVersion !== rt.proposed.planVersion || state.meta.planHash !== rt.proposed.planHash) { pushDiag(rt, rt.assemblyStep, 'APPROVE_VERSION_STALE'); store.saveRuntime(sf, rt); return fail('APPROVE_VERSION_STALE', '计划已变更，旧批准失效。') }
          const quote = String(args.quote ?? '').trim()
          if (quote === '') return fail('APPROVE_EMPTY_QUOTE', '批准原话不能为空。')
          const baseline = rt.proposed.seqBaseline
          if (typeof baseline !== 'number' || baseline < 0) { pushDiag(rt, rt.assemblyStep, 'APPROVE_BASELINE_UNAVAILABLE'); store.saveRuntime(sf, rt); return fail('APPROVE_BASELINE_UNAVAILABLE', '草案时序基线不可用（历史事件缺失），请重新 propose 或用户手改 approved。') }
          const hit = host.userMessages(exec?.agent).some((m) => m.step > baseline && normText(m.text).includes(normText(quote)))
          if (!hit) { pushDiag(rt, rt.assemblyStep, 'APPROVE_SOURCE_NOT_USER'); store.saveRuntime(sf, rt); return fail('APPROVE_SOURCE_NOT_USER', '批准原话必须来自草案之后的真实用户消息。') }
          state.meta.status = nextPlanStatus(state.meta.status, 'approve')!
          store.savePlan(file, state)
          return ok('计划已批准（v' + state.meta.planVersion + '）。')
        })
      } },
    { name: 'planmd_revise', description: '契约区修订；版本递增并回到 proposed 重新批准。', parameters: { type: 'object', properties: { reason: { type: 'string' }, goal: { type: 'array', items: { type: 'string' } }, constraints: { type: 'array', items: { type: 'object' } }, chunks: { type: 'array', items: { type: 'object' } }, assumptions: { type: 'array', items: { type: 'object' } } }, required: ['reason'], additionalProperties: false },
      async execute(args: any, exec: any) {
        const { cwd, file, sf, sub } = ctxOf(exec)
        if (cwd === '') return fail('NO_CWD', '拿不到工作目录。')
        if (sub) return fail('SUBAGENT_NOT_AUTHORIZED', '子代理不能修订。')
        return store.withFileLock(file, () => {
          const state = store.readPlan(file)
          const rt = store.readRuntime(sf)
          const oldHash = state.meta.planHash
          if (args.goal !== undefined) state.goal = args.goal
          if (args.constraints !== undefined) { const err = applyConstraints(state, args.constraints, exec); if (err !== null) return fail(err, '修订被拒：' + err) }
          if (args.assumptions !== undefined) state.assumptions = args.assumptions.map((a: any) => { const o: any = { id: a.id ?? newId(), text: String(a.text ?? '') }; if (a.critical === true) o.critical = true; return o })
          if (args.chunks !== undefined) applyChunks(state, args.chunks)
          const bumped = withContractVersion(state, oldHash)
          state.meta = bumped.meta
          const rd = planReady(state, rt)
          routeDraft(state, rd.ready ? 'proposed' : 'clarifying')
          interruptActiveForRevision(state, rt)
          state.changeLog.push('assemblyStep ' + rt.assemblyStep + '：修订（' + String(args.reason) + '），待重新批准')
          rt.proposed = { step: rt.assemblyStep, seqBaseline: host.latestSeq(exec?.agent), planVersion: state.meta.planVersion, planHash: state.meta.planHash }
          store.savePlan(file, state); store.saveRuntime(sf, rt)
          return ok(rd.ready ? '契约已修订（v' + state.meta.planVersion + '），需重新批准。' : '契约已修订（v' + state.meta.planVersion + '），未就绪：' + rd.missing.join('；'))
        })
      } },
    { name: 'planmd_update', description: '非关键区留痕；关键区变更必须 revise；lite 验收冻结。', parameters: { type: 'object', properties: { note: { type: 'string' }, liteId: { type: 'string' }, acceptance: { type: 'string' }, resumeChunk: { type: 'string' }, reopenChunk: { type: 'string' }, checkAssumption: { type: 'object' }, acknowledgeEdit: { type: 'boolean' }, resetSession: { type: 'boolean' }, userQuote: { type: 'string' }, goal: { type: 'array', items: { type: 'string' } }, constraints: { type: 'array', items: { type: 'object' } } }, additionalProperties: false },
      async execute(args: any, exec: any) {
        const { cwd, file, sf, sub } = ctxOf(exec)
        if (cwd === '') return fail('NO_CWD', '拿不到工作目录。')
        if (sub) return fail('SUBAGENT_NOT_AUTHORIZED', '子代理不能更新。')
        if (args.goal !== undefined || args.constraints !== undefined) return fail('KEY_CHANGE_REQUIRES_REVISE', '关键区变更必须 planmd_revise。')
        return store.withFileLock(file, async () => {
          const state = store.readPlan(file)
          const rt = store.readRuntime(sf)
          if (args.acknowledgeEdit === true) {
            if (state.meta.planHash === '' || contractHash(state) === state.meta.planHash) return fail('NO_EXTERNAL_EDIT', '当前无工具外修改，无需 acknowledgeEdit。', '若计划 blocked 但非手改，用 planmd_revise 重提。')
            const bumped = withContractVersion(state, state.meta.planHash)
            state.meta = bumped.meta
            routeDraft(state, 'proposed')
            interruptActiveForRevision(state, rt)
            state.changeLog.push('assemblyStep ' + rt.assemblyStep + '：接受工具外修改，契约更新，待重新批准')
            rt.proposed = { step: rt.assemblyStep, seqBaseline: host.latestSeq(exec?.agent), planVersion: state.meta.planVersion, planHash: state.meta.planHash }
            store.savePlan(file, state); store.saveRuntime(sf, rt)
            return ok('已接受手改，计划回到 proposed（v' + state.meta.planVersion + '），请用户重新批准。')
          }
          if (args.resetSession === true) {
            const quote = String(args.userQuote ?? '')
            if (quote.trim() === '' || !host.userMessages(exec?.agent).some((m) => normText(m.text).includes(normText(quote)))) return fail('RESET_NO_USER_EVIDENCE', '重置会话必须用户原话证据。', '出口：请用户明确说重置计划等，再附原话调用。')
            store.resetSession(file, sf)
            return ok('会话计划已重置为初始状态。')
          }
          if (args.checkAssumption !== undefined) {
            const ca = args.checkAssumption
            const a = state.assumptions.find((x) => x.id === String(ca.id))
            if (a === undefined) return fail('ASSUMPTION_NOT_FOUND', '假设不存在：' + ca.id)
            const command = String(ca.command ?? '')
            const pargs = Array.isArray(ca.args) ? ca.args.map(String) : []
            const verr = validateProbe(command, pargs)
            if (verr !== null) return fail(verr, '探针非只读白名单，拒绝：' + verr)
            const probe = await runProbe(command, pargs, cwd)
            const claimed = ca.status === 'disproven' ? 'disproven' : 'confirmed'
            if (claimed === 'confirmed' && probe.exitCode !== 0) { pushDiag(rt, rt.assemblyStep, 'PROBE_FAILED ' + command); store.saveRuntime(sf, rt); return fail('PROBE_FAILED', '探针未通过（exit ' + probe.exitCode + '），不能标 confirmed：' + probe.output) }
            const status = probe.exitCode !== 0 ? 'disproven' : claimed
            rt.assumptionChecks[a.id] = { status, command, args: pargs, exitCode: probe.exitCode, output: probe.output, atStep: rt.assemblyStep }
            pushDiag(rt, rt.assemblyStep, '体检 [' + a.id + '] ' + status + '（' + command + ' exit ' + probe.exitCode + '）')
            const rd = planReady(state, rt)
            if (state.meta.status === 'clarifying' && rd.ready) planEvent(state, 'propose')
            store.savePlan(file, state); store.saveRuntime(sf, rt)
            return ok('前提 [' + a.id + '] 体检：' + status + '（exit ' + probe.exitCode + '）。' + (rd.ready ? '计划就绪，待用户批准。' : '仍未就绪：' + rd.missing.join('；')))
          }
          if (args.liteId !== undefined && args.acceptance !== undefined) return fail('LITE_ACCEPTANCE_FROZEN', 'lite 验收已冻结，只能追加证据。')
          if (args.resumeChunk !== undefined) {
            const quote = String(args.userQuote ?? '')
            if (quote.trim() === '') return fail('RESUME_NO_USER_EVIDENCE', '恢复暂停块必须用户原话证据（空 quote 拒绝）。')
            if (!host.userMessages(exec?.agent).some((m) => normText(m.text).includes(normText(quote)))) return fail('RESUME_NO_USER_EVIDENCE', '恢复暂停块必须用户原话证据。')
            const c = state.chunks.find((x) => x.id === args.resumeChunk)
            if (c === undefined || (c.status !== 'blocked' && c.status !== 'partial')) return fail('NOT_RESUMABLE', '块不在 blocked/partial 态。')
            chunkEvent(c, 'resume')
            c.repairCount = rt.repairs[c.id] ?? 0
            if (state.meta.status === 'blocked') planEvent(state, 'resume')
            state.changeLog.push('assemblyStep ' + rt.assemblyStep + '：用户确认恢复块 ' + c.id)
            store.savePlan(file, state)
            return ok('块 ' + c.id + ' 已恢复（自修计数保留）。')
          }
          if (args.reopenChunk !== undefined) {
            const quote = String(args.userQuote ?? '')
            if (quote.trim() === '' || !host.userMessages(exec?.agent).some((m) => normText(m.text).includes(normText(quote)))) return fail('REOPEN_NO_USER_EVIDENCE', 'reopen 必须用户原话证据。')
            const prevMeta = { ...state.meta }
            const c = reopenW0(state, String(args.reopenChunk))
            if (c === null) return fail('REOPEN_NOT_AVAILABLE', '该项不是 w0 或已清理只剩 tombstone；请基于 tombstone 新建块（propose/revise）。')
            if (state.meta.status === 'completed') planEvent(state, 'reopen')
            state.meta.planHash = contractHash(state)
            store.syncReadMarkIfCurrent(file, prevMeta, state.meta)
            state.changeLog.push('assemblyStep ' + rt.assemblyStep + '：用户 reopen 块 ' + c.id)
            store.savePlan(file, state)
            return ok('块 ' + c.id + ' 已重新打开（权重恢复 ' + c.weight + '，观察期清零）。')
          }
          if (args.note !== undefined) state.changeLog.push('assemblyStep ' + rt.assemblyStep + '：' + String(args.note))
          store.savePlan(file, state)
          return ok('已留痕。')
        })
      } },
    { name: 'planmd_start_chunk', description: '启动依赖满足的块；要求已读/已批准/无活动块；记录范围基线。', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      async execute(args: any, exec: any) {
        const { cwd, file, sf, sub } = ctxOf(exec)
        if (cwd === '') return fail('NO_CWD', '拿不到工作目录。')
        if (sub) return fail('SUBAGENT_NOT_AUTHORIZED', '子代理不能启动块。')
        return store.withFileLock(file, () => {
          const state = store.readPlan(file)
          const rt = store.readRuntime(sf)
          const rs = store.readStatus(file, state.meta)
          if (rs === 'none') return fail('PLAN_NOT_READ', '任务前必须先 planmd_read。')
          if (rs === 'stale') return fail('PLAN_READ_STALE', '契约已变更，请重新 planmd_read。')
          const gate = canStartChunk(state, String(args.id))
          if (!gate.ok) return fail(gate.code!, '启动被拒：' + gate.code)
          const chunk = state.chunks.find((c) => c.id === args.id)!
          chunkEvent(chunk, chunk.status === 'partial' ? 'resume' : 'start')
          chunk.repairCount = rt.repairs[chunk.id] ?? 0
          planEvent(state, 'start')
          rt.frozen[chunk.id] = { acceptance: chunk.acceptance, scope: JSON.stringify(chunk.scope), baseline: snapshot(cwd) }
          store.savePlan(file, state); store.saveRuntime(sf, rt)
          return ok('块 ' + chunk.id + ' 已启动，基线已记录。')
        })
      } },
    { name: 'planmd_verify_chunk', description: '自验：范围基线比对+证据分级；L1/L2 可 done，纯 L3 为 done-unverified。', parameters: { type: 'object', properties: { id: { type: 'string' }, liteId: { type: 'string' }, summary: { type: 'string' }, result: { type: 'string' }, verify: { type: 'object' } }, required: [], additionalProperties: false },
      async execute(args: any, exec: any) {
        const { cwd, file, sf, sub } = ctxOf(exec)
        if (cwd === '') return fail('NO_CWD', '拿不到工作目录。')
        if (sub) return fail('SUBAGENT_NOT_AUTHORIZED', '子代理不能验证块。')
        return store.withFileLock(file, async () => {
          const state = store.readPlan(file)
          const rt = store.readRuntime(sf)
          if (args.verify !== undefined && !allowVerify) return fail('VERIFY_DISABLED', '真实验收命令未启用（allowVerify=false），不能假装跑过测试。', '出口：去掉 verify 参数走范围/人工自验，或请用户开启 allowVerify。')
          if (args.liteId !== undefined) {
            const rec = state.liteRecords.find((r) => r.id === String(args.liteId))
            if (rec === undefined) return fail('LITE_NOT_FOUND', 'lite 记录不存在。')
            const lf = rt.frozen['lite:' + rec.id]
            const sc = checkScope(cwd, rec.files ?? [], [], ['删除文件'], lf?.baseline ?? null)
            if (!sc.unverified) {
              for (const f of sc.changed) if (!rt.liteStats.files.includes(f)) rt.liteStats.files.push(f)
              if (sc.outOfScope.length > 0 || sc.deleted.length > 0) {
                pushDiag(rt, rt.assemblyStep, 'LITE_SCOPE_EXCEEDED：' + sc.outOfScope.join(',') + ' 删除：' + sc.deleted.join(','))
                state.changeLog.push('assemblyStep ' + rt.assemblyStep + '：lite 超范围/不可逆，升级 full（' + rec.id + '）')
                routeDraft(state, 'proposed'); state.meta.mode = 'full'
                store.savePlan(file, state); store.saveRuntime(sf, rt)
                return fail('LITE_SCOPE_EXCEEDED', '超出 lite 声明范围，已升级 full，需重新批准。')
              }
              if (rt.liteStats.files.length > liteFileLimit) {
                pushDiag(rt, rt.assemblyStep, 'LITE_FORCE_FULL：累计 ' + rt.liteStats.files.length)
                state.changeLog.push('assemblyStep ' + rt.assemblyStep + '：lite 累计影响文件超限，升级 full')
                routeDraft(state, 'proposed'); state.meta.mode = 'full'
                store.savePlan(file, state); store.saveRuntime(sf, rt)
                return fail('LITE_FORCE_FULL', 'lite 累计影响文件超限，已升级 full，需重新批准。')
              }
            } else { rt.scopeCheck['lite:' + rec.id] = 'unverified' }
            let lrec
            if (args.verify !== undefined && allowVerify) {
              const vr = await verify.runVerify(args.verify, cwd)
              if (!vr.ok) { pushDiag(rt, rt.assemblyStep, 'LITE_VERIFY_FAILED'); store.saveRuntime(sf, rt); return fail('LITE_VERIFY_FAILED', vr.message ?? '验收命令失败') }
              lrec = classify({ summary: vr.evidence ?? '', exitCode: 0, argv: [args.verify.command, ...(args.verify.args ?? [])] }, rt.assemblyStep)
            } else if (!sc.unverified) {
              lrec = classify({ summary: '范围比对通过（插件计算）', pluginComputed: true }, rt.assemblyStep)
            } else {
              lrec = classify({ summary: String(args.summary ?? '') }, rt.assemblyStep)
            }
            rec.evidence.push(lrec)
            store.savePlan(file, state); store.saveRuntime(sf, rt)
            return ok('lite 记录 ' + rec.id + ' 已验证（' + lrec.level + '，累计影响文件 ' + rt.liteStats.files.length + '）。')
          }
          const chunk = state.chunks.find((c) => c.id === args.id)
          if (chunk === undefined || (chunk.status !== 'active' && chunk.status !== 'verifying')) return fail('NOT_ACTIVE', '块不在活动/验证态。')
          chunkEvent(chunk, 'verify')
          const frozen = rt.frozen[chunk.id]
          if (frozen !== undefined && (chunk.acceptance !== frozen.acceptance || JSON.stringify(chunk.scope) !== frozen.scope)) return fail('SCOPE_OR_ACCEPTANCE_MUTATION', '不得降低验收或扩大范围以通过验证。')
          const sc = checkScope(cwd, chunk.scope.allow, chunk.scope.exceptions, chunk.scope.forbidden, frozen?.baseline ?? null)
          if (sc.unverified) rt.scopeCheck[chunk.id] = 'unverified'
          else if (sc.outOfScope.length > 0 || sc.deleted.length > 0) {
            chunkEvent(chunk, 'fail'); planEvent(state, 'fail')
            pushDiag(rt, rt.assemblyStep, 'SCOPE_VIOLATION：' + sc.outOfScope.join(',') + ' 删除：' + sc.deleted.join(','))
            store.savePlan(file, state); store.saveRuntime(sf, rt)
            return fail('SCOPE_VIOLATION', '越界：' + sc.outOfScope.join(',') + ' 删除：' + sc.deleted.join(','))
          }
          let rec
          if (args.verify !== undefined && allowVerify) {
            const vr = await verify.runVerify(args.verify, cwd)
            if (!vr.ok) { rt.repairs[chunk.id] = (rt.repairs[chunk.id] ?? 0) + 1; chunk.repairCount = rt.repairs[chunk.id]; if (chunk.repairCount > 2) { chunkEvent(chunk, 'fail'); planEvent(state, 'fail') } else chunkEvent(chunk, 'repair'); store.savePlan(file, state); store.saveRuntime(sf, rt); return fail('VERIFY_FAILED', vr.message ?? '验收命令失败') }
            rec = classify({ summary: vr.evidence ?? '', exitCode: 0, argv: [args.verify.command, ...(args.verify.args ?? [])] }, rt.assemblyStep)
          } else if (!sc.unverified) {
            rec = classify({ summary: '范围比对通过（插件计算）', pluginComputed: true }, rt.assemblyStep)
          } else {
            rec = classify({ summary: String(args.summary ?? '') }, rt.assemblyStep)
          }
          chunk.evidence.push(rec)
          if (args.result === 'fail') {
            rt.repairs[chunk.id] = (rt.repairs[chunk.id] ?? 0) + 1
            chunk.repairCount = rt.repairs[chunk.id]
            if (chunk.repairCount > 2) { chunkEvent(chunk, 'fail'); planEvent(state, 'fail') } else chunkEvent(chunk, 'repair')
            store.savePlan(file, state); store.saveRuntime(sf, rt)
            return ok('自验失败，自修计数 ' + chunk.repairCount + '。')
          }
          const prevMeta = { ...state.meta }
          const objective = hasObjective(chunk.evidence)
          chunkEvent(chunk, objective ? 'pass' : 'unverified')
          if (objective) enterW0(chunk, rt.assemblyStep, retention)
          state.meta.planHash = contractHash(state)
          store.syncReadMarkIfCurrent(file, prevMeta, state.meta)
          const required = state.chunks.filter((c) => c.status !== 'skipped')
          if (required.every((c) => c.status === 'done' || c.status === 'done-unverified')) planEvent(state, 'complete')
          store.savePlan(file, state); store.saveRuntime(sf, rt)
          return ok('块 ' + chunk.id + ' → ' + chunk.status + '（' + rec.level + '）。')
        })
      } },
    { name: 'planmd_project_update', description: '写入项目事实/约束；项目 w4 必须用户证据。', parameters: { type: 'object', properties: { constraints: { type: 'array', items: { type: 'object' } } }, required: ['constraints'], additionalProperties: false },
      async execute(args: any, exec: any) {
        const { cwd, sub } = ctxOf(exec)
        if (cwd === '') return fail('NO_CWD', '拿不到工作目录。')
        if (sub) return fail('SUBAGENT_NOT_AUTHORIZED', '子代理不能写项目层。')
        const pf = store.projectFile(cwd)
        return store.withFileLock(pf, () => {
          const state = store.readPlan(pf)
          const err = applyConstraints(state, args.constraints, exec)
          if (err !== null) return fail(err, '项目约束写入被拒：' + err)
          store.savePlan(pf, state)
          return ok('项目约束已更新。')
        })
      } },
    { name: 'planmd_import_legacy', description: '显式导入旧 agent-md 事实/约束（最高 w3）；旧任务不自动迁移。', parameters: { type: 'object', properties: { scope: { type: 'string' }, path: { type: 'string' } }, additionalProperties: false },
      async execute(args: any, exec: any) {
        const { cwd, sub } = ctxOf(exec)
        if (cwd === '') return fail('NO_CWD', '拿不到工作目录。')
        if (sub) return fail('SUBAGENT_NOT_AUTHORIZED', '子代理不能导入。')
        const sid = host.sessionKey(exec?.agent)
        const legacyPath = typeof args.path === 'string' && args.path !== '' ? args.path : join(cwd, '.agentmd', 'session-' + sid + '.md')
        if (!existsSync(legacyPath)) return fail('LEGACY_NOT_FOUND', '未找到旧文件：' + legacyPath)
        const constraints = importLegacyConstraints(readFileSync(legacyPath, 'utf8'))
        const target = args.scope === 'project' ? store.projectFile(cwd) : store.planFile(cwd, sid)
        return store.withFileLock(target, () => {
          const state = store.readPlan(target)
          for (const c of constraints) if (!state.constraints.some((x) => x.id === c.id)) state.constraints.push(c)
          store.savePlan(target, state)
          return ok('已导入 ' + constraints.length + ' 条旧约束（最高 w3）；旧任务未迁移。')
        })
      } },
  ]
  const guarded = definitions.map((d) => ({ ...d, execute: async (args: any, exec: any) => {
    try { return await d.execute(args, exec) } catch (e) {
      const m = String((e as Error)?.message ?? e)
      if (m.startsWith('ILLEGAL_PLAN_TRANSITION') || m.startsWith('ILLEGAL_CHUNK_TRANSITION')) return fail('STATE_TRANSITION_INVALID', m, '出口：planmd_read 查看当前状态，按合法事件推进；勿绕开插件。')
      throw e
    }
  } }))
  return { definitions: guarded }
}