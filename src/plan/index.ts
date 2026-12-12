/**
 * dsh-plan-md — 会话执行合同插件。
 * 先澄清、再计划、用户批准后分块执行、逐块自验对照 plan.md。
 * 并行新建模块；S7 切换入口前旧 dsh-agent-md 入口保持不变。
 */
import { createPlanStore, pushDiag } from './store.js'
import { createPlanHost } from './plan-host.js'
import { createPlanTools } from './tools.js'
import { renderInjection, renderProject, clipToBudget } from './render.js'
import { PLAN_RULES_TEXT } from './rules.js'
import { contractHash } from './contract.js'
import { cleanupW0 } from './lifecycle.js'
import { nextPlanStatus } from './state.js'
import { createVerify, DEFAULT_VERIFY_ALLOWLIST, DEFAULT_VERIFY_TIMEOUT } from '../verify.js'

export const name = 'dsh-plan-md'

export function apply(ctx: any, config: any): void {
  const cfg = config !== null && typeof config === 'object' ? config : {}
  function log(level: string, text: string, err?: unknown): void {
    try {
      const logger = ctx.logger
      if (logger === undefined || typeof logger[level] !== 'function') return
      logger[level](err === undefined ? text : text + '：' + String((err as { message?: unknown })?.message ?? err))
    } catch { /* 日志不能打断调用方 */ }
  }
  const store = createPlanStore({ planDirRaw: cfg.memoryDir, log, maxFileBytes: Number(cfg.maxFileBytes ?? 262144) })
  const host = createPlanHost(ctx, log)
  const verify = createVerify({ allowVerify: cfg.allowVerify === true, verifyAllowlist: Array.isArray(cfg.verifyAllowlist) ? cfg.verifyAllowlist : DEFAULT_VERIFY_ALLOWLIST, verifyTimeout: Number(cfg.verifyTimeoutMs ?? DEFAULT_VERIFY_TIMEOUT), maxEvidence: 500 })
  const { definitions } = createPlanTools({ store, host, verify, log, retention: Number(cfg.completedRetentionSteps ?? 10), liteFileLimit: Number(cfg.liteFileLimit ?? 4), allowVerify: cfg.allowVerify === true })
  const maxChars = Number(cfg.maxPromptChars ?? 0)

  ctx.inject(['tools'], (toolsCtx: any) => {
    const tools = toolsCtx.get('tools')
    if (tools === undefined || typeof tools.register !== 'function') return
    for (const d of definitions) {
      toolsCtx.effect(() => tools.register({ name: d.name, description: d.description, parameters: d.parameters, output: { schema: { type: 'object', properties: { ok: { type: 'boolean' }, message: { type: 'string' }, code: { type: 'string' }, hint: { type: 'string' } }, required: ['message'], additionalProperties: true }, render: (_args: unknown, value: any) => [{ type: 'text', text: (typeof value?.message === 'string' ? value.message : '（无输出）') + (typeof value?.hint === 'string' && value.hint !== '' ? '\n' + value.hint : '') }] }, execute: d.execute }), 'dsh-plan-md: ' + d.name)
    }
  })

  const diagDone = new Set<string>()
  function sectionFor(agent: any): string {
    const cwd = host.cwdOf(agent)
    if (cwd === '') return ''
    const sid = host.sessionKey(agent)
    const file = store.planFile(cwd, sid)
    const sf = store.stateFile(cwd, sid)
    try {
      const sub = host.isSubagent(agent)
      let state = store.readPlan(file)
      let rt = store.readRuntime(sf)
      // 装配维护写入走同步试锁（spec §6.1）：锁忙时本轮只渲染不落盘，维护推迟到下次装配；绝不无锁写。
      const persisted = store.tryWithFileLockSync(file, () => {
        state = store.readPlan(file)
        rt = store.readRuntime(sf)
        if (!sub) rt.assemblyStep += 1
        let dirty = false
        // 外部契约修改检测（spec §6.3-6）：哈希不符 → 暂停并要求确认。
        if (state.meta.planHash !== '' && contractHash(state) !== state.meta.planHash && state.meta.status !== 'blocked') {
          state.meta.status = nextPlanStatus(state.meta.status, 'external-edit') ?? 'blocked'
          state.changeLog.push('assemblyStep ' + rt.assemblyStep + '：检测到工具外契约修改，暂停待确认')
          pushDiag(rt, rt.assemblyStep, '外部契约修改 → blocked')
          dirty = true
        }
        const prevMeta = { ...state.meta }
        const removed = cleanupW0(state, rt, rt.assemblyStep)
        if (removed.length > 0) { state.meta.planHash = contractHash(state); store.syncReadMarkIfCurrent(file, prevMeta, state.meta); pushDiag(rt, rt.assemblyStep, 'w0 清理：' + removed.join(',')); dirty = true }
        if (dirty) store.savePlan(file, state)
        if (!sub || dirty) store.saveRuntime(sf, rt)
      })
      if (!persisted) {
        // 锁忙（工具正在写）：仅做展示态调整，不落盘。
        if (!sub) rt.assemblyStep += 1
        if (state.meta.planHash !== '' && contractHash(state) !== state.meta.planHash) state.meta.status = 'blocked'
      }
      if (!diagDone.has(sid)) {
        diagDone.add(sid)
        const ctxText = host.recentContext(agent)
        log('info', 'dsh-plan-md: 读到历史文本 ' + ctxText.length + ' 字（相关性/证据校验可用）')
      }
      let projectBlock = renderProject(store.readPlan(store.projectFile(cwd)))
      if (maxChars > 0 && projectBlock.length > Math.floor(maxChars * 0.4)) projectBlock = clipToBudget(projectBlock, Math.floor(maxChars * 0.4))
      const sessionBudget = maxChars > 0 ? Math.max(1, maxChars - projectBlock.length - 1) : 0
      const sessionText = renderInjection(state, rt, sessionBudget)
      let total = projectBlock === '' ? sessionText : projectBlock + '\n' + sessionText
      if (maxChars > 0 && total.length > maxChars) total = clipToBudget(total, maxChars)
      return total
    } catch (err) {
      log('warn', 'dsh-plan-md: 渲染计划失败', err)
      return ''
    }
  }

  function disarm(d: any): void {
    if (typeof d === 'function') d()
    else if (d !== null && typeof d === 'object' && typeof d.dispose === 'function') d.dispose()
  }
  const installed = new Map<string, any>()
  function install(agent: any): void {
    if (agent === undefined || agent === null || installed.has(agent.id)) return
    const agentCtx = agent.ctx
    if (agentCtx === undefined || typeof agentCtx.effect !== 'function' || typeof agentCtx.get !== 'function') return
    const prompt = agentCtx.get('systemPrompt')
    if (prompt === undefined || typeof prompt.section !== 'function') return
    const disposer = agentCtx.effect(() => {
      const rules = prompt.section({ name: 'plan-md-rules', order: 160, text: PLAN_RULES_TEXT })
      const memory = prompt.section({ name: 'plan-md-memory', order: 161, text: () => sectionFor(agent) })
      return () => { disarm(rules); disarm(memory) }
    }, 'dsh-plan-md: prompt sections')
    installed.set(agent.id, disposer)
  }
  function uninstall(agent: any): void {
    if (agent === undefined || agent === null) return
    const d = installed.get(agent.id)
    installed.delete(agent.id)
    if (d !== undefined) disarm(d)
  }
  ctx.on('agent/created', (p: any) => install(p?.agent))
  ctx.on('agent/disposed', (p: any) => uninstall(p?.agent))
  ctx.inject(['systemPrompt'], (promptCtx: any) => {
    const agents = promptCtx.get('agents')
    if (agents !== undefined && typeof agents.list === 'function') for (const a of agents.list()) install(a)
    promptCtx.effect(() => () => { for (const [id, d] of installed) { installed.delete(id); disarm(d) } }, 'dsh-plan-md: teardown')
  })
}