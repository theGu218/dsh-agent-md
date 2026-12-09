/**
 * dsh-agent-md — 项目级 agent.md 记忆。
 *
 * 解决的是长对话/长任务里的"失忆"：上下文一长，早先的约束、决定、任务要求
 * 就被挤出窗口或淹没在噪声里。这个插件把它们落到当前工作目录的 `.agentmd/<会话>.md`，
 * 并在**每一次模型请求**里自动注入最新内容（system prompt 的动态 section），
 * 所以不需要模型"记得去读"——它每次请求都在眼前。
 *
 * 组成：
 * - 五个模型工具 `agentmd_write / agentmd_update / agentmd_forget / agentmd_read / agentmd_touch`；
 * - 两个 per-agent 的 system prompt section：一固定规则、一动态内容；
 * - 条目带 id、权重（1-3）、锁定、完成标记与引用记录；权重不再纯靠模型自述：
 *   写入需显式选档（w3 附理由）、用户可锁定、闲置自动降档（fact 豁免、w3 保底 2）、引用回升；
 * - 工程加固：按文件写互斥、条目续行不漂移、按权重智能截断、轮次钟持久化、父子会话轮次去重。
 *
 * 不依赖任何 `@deepseek-ai/*` 包：profile 里装的插件解析不到它们，一切走 `ctx`。
 */

import { renderInjection, renderProject } from './render.js'
import { RULES_TEXT } from './rules.js'
import { createClock } from './clock.js'
import { createStore } from './store.js'
import { createVerify, DEFAULT_VERIFY_ALLOWLIST, DEFAULT_VERIFY_TIMEOUT } from './verify.js'
import { createHost } from './host.js'
import { createTools } from './tools.js'

export const name = 'dsh-agent-md'

/** 0 = 注入不设上限（按会话各一份文件后，内容由用户/模型自己控制）。 */
const DEFAULT_MAX_CHARS = 0
const MAX_TEXT = 2000
const MAX_ACCEPTANCE = 500
const MAX_EVIDENCE = 500
const MAX_REASON = 300
/** 闲置多少轮降一档（仅对已跟踪引用、未锁定、未完成的条目生效）。 */
const DEFAULT_DECAY_TURNS = 12
/** 活跃 w3 条目超过此数就在注入里提示重评。 */
const DEFAULT_W3_LIMIT = 5
/** 锁定条目超过此数就在注入里提示重评（锁应留给用户锚点）。 */
const DEFAULT_LOCK_LIMIT = 10
/** R4：注入条目数安全阀（超出折叠计数）。 */
const DEFAULT_MAX_ENTRIES = 60
/** R4：记忆文件体积安全阀（超限告警，不自动删）。 */
const DEFAULT_MAX_FILE_BYTES = 262144
export function apply(ctx: any, config: unknown) {
  const cfg = (config !== null && typeof config === 'object' ? config : {}) as Record<string, any>
  const positive = (value: any, fallback: number): number =>
    Number.isFinite(value) && value > 0 ? Math.round(value) : fallback
  const maxChars = positive(cfg.maxPromptChars, DEFAULT_MAX_CHARS)
  const decayTurns = positive(cfg.decayTurns, DEFAULT_DECAY_TURNS)
  const w3Limit = positive(cfg.w3Limit, DEFAULT_W3_LIMIT)
  const lockLimit = positive(cfg.lockLimit, DEFAULT_LOCK_LIMIT)
  const maxEntries = positive(cfg.maxEntries, DEFAULT_MAX_ENTRIES)
  const maxFileBytes = positive(cfg.maxFileBytes, DEFAULT_MAX_FILE_BYTES)
  // 真实验收命令：默认关闭；开启后仅允许白名单里的裸命令，execFile 无 shell、带超时。
  const allowVerify = cfg.allowVerify === true
  const verifyAllowlist =
    Array.isArray(cfg.verifyAllowlist) && cfg.verifyAllowlist.length > 0
      ? cfg.verifyAllowlist.map((x: unknown) => String(x))
      : DEFAULT_VERIFY_ALLOWLIST
  const verifyTimeout = positive(cfg.verifyTimeoutMs, DEFAULT_VERIFY_TIMEOUT)

  const installed = new Map<any, any>()
  const clock = createClock()
  const store = createStore({ clock, memoryDirRaw: cfg.memoryDir, log, maxFileBytes })
  const verify = createVerify({ allowVerify, verifyAllowlist, verifyTimeout, maxEvidence: MAX_EVIDENCE })
  const host = createHost({ ctx, store, clock, log })
  const { TOOL_OUTPUT, DEFINITIONS } = createTools({ store, clock, host, verify, decayTurns, limits: { MAX_TEXT, MAX_ACCEPTANCE, MAX_EVIDENCE, MAX_REASON } })


  function log(level: string, text: string, err?: unknown): void {
    try {
      const logger = ctx.logger
      if (logger === undefined || typeof logger[level] !== 'function') return
      logger[level](err === undefined ? text : text + '：' + String((err as { message?: unknown })?.message ?? err))
    } catch {
      /* 日志不能反过来打断调用方 */
    }
  }

  // ---- 路径与读写 ---------------------------------------------------------
  //
  // 一个会话一份记忆文件：<工作目录>/.agentmd/<会话id>.md
  // 子会话（subagent）跟随父会话，避免同一个任务被拆成两份记忆。



  ctx.inject(['tools'], (toolsCtx: any) => {
    const tools = toolsCtx.get('tools')
    if (tools === undefined || typeof tools.register !== 'function') return
    for (const definition of DEFINITIONS) {
      toolsCtx.effect(
        () =>
          tools.register({
            name: definition.name,
            description: definition.description,
            parameters: definition.parameters,
            output: TOOL_OUTPUT,
            execute: definition.execute,
          }),
        'dsh-agent-md: ' + definition.name,
      )
    }
  })

  // ---- 系统提示注入（按 agent，跟随其工作目录） ---------------------------

  function sectionFor(agent: any): string {
    const cwd = host.cwdOf(agent)
    if (cwd === '') return ''
    const file = store.memoryFile(cwd, host.sessionKey(agent))
    try {
      // 先读文件恢复轮次基线，再推进——否则重启后首次装配会把持久化轮次重置为 1。
      const state = store.readState(file)
      // 子会话共享父文件：只有父会话的装配推进轮次钟，避免父+子重复计数加速降档。
      if (!host.isSubagent(agent)) clock.bump(file)
      const ctxText = host.recentContext(agent)
      host.implicitTouch(state, file, ctxText)
      const projectBlock = renderProject(store.readState(store.projectFile(cwd)), w3Limit, lockLimit, maxEntries)
      const sepLen = projectBlock === '' ? 0 : 1
      const sessionBudget = maxChars > 0 ? Math.max(1, maxChars - projectBlock.length - sepLen) : 0
      const sessionText = renderInjection(state, file, sessionBudget, clock.currentTurn(file), decayTurns, w3Limit, lockLimit, ctxText, maxEntries)
      let text = projectBlock === '' ? sessionText : projectBlock + '\n' + sessionText
      // 全局预算：最终注入（项目块+会话块）不得超过 maxPromptChars。
      if (maxChars > 0 && text.length > maxChars) {
        const suffix = '\n…（已达注入上限，用 agentmd_read 查看全部）'
        text = maxChars > suffix.length
          ? text.slice(0, maxChars - suffix.length) + suffix
          : '…（注入上限极小，用 agentmd_read 查看）'.slice(0, maxChars)
      }
      return text
    } catch (err) {
      log('warn', 'dsh-agent-md: 渲染 agent.md 失败', err)
      return ''
    }
  }

  function disarm(disposer: any): void {
    if (typeof disposer === 'function') disposer()
    else if (disposer !== null && typeof disposer === 'object' && typeof disposer.dispose === 'function') disposer.dispose()
  }

  function install(agent: any): void {
    if (agent === undefined || agent === null || installed.has(agent.id)) return
    const agentCtx = agent.ctx
    if (agentCtx === undefined || typeof agentCtx.effect !== 'function' || typeof agentCtx.get !== 'function') return
    const prompt = agentCtx.get('systemPrompt')
    if (prompt === undefined || typeof prompt.section !== 'function') return
    const disposer = agentCtx.effect(() => {
      const rules = prompt.section({ name: 'agent-md-rules', order: 160, text: RULES_TEXT })
      const memory = prompt.section({
        name: 'agent-md-memory',
        order: 161,
        text: () => sectionFor(agent),
      })
      return () => {
        disarm(rules)
        disarm(memory)
      }
    }, 'dsh-agent-md: prompt sections')
    installed.set(agent.id, disposer)
  }

  function uninstall(agent: any): void {
    if (agent === undefined || agent === null) return
    const disposer = installed.get(agent.id)
    installed.delete(agent.id)
    if (disposer !== undefined) disarm(disposer)
  }

  ctx.on('agent/created', (payload: any) => {
    install(payload === undefined || payload === null ? undefined : payload.agent)
  })
  ctx.on('agent/disposed', (payload: any) => {
    uninstall(payload === undefined || payload === null ? undefined : payload.agent)
  })

  // 插件加载时可能已经有 live agent（本会话就是）；systemPrompt 也可能晚于本插件
  // 出现，所以两处都补装，install 自身幂等。
  ctx.inject(['systemPrompt'], (promptCtx: any) => {
    const agents = promptCtx.get('agents')
    if (agents !== undefined && typeof agents.list === 'function') {
      for (const agent of agents.list()) install(agent)
    }
    promptCtx.effect(() => () => {
      for (const [id, disposer] of installed) {
        installed.delete(id)
        disarm(disposer)
      }
    }, 'dsh-agent-md: teardown sections')
  })
}