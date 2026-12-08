import { eventText } from './format.js'
import type { Store } from './store.js'
import type { Clock } from './clock.js'
import type { MemoryState } from './types.js'

type LogFn = (level: string, text: string, err?: unknown) => void

/** 宿主私有接口的宽松形状（DSH 未公开类型，适配层用最小结构描述）。 */
interface HostHeader { cwd?: unknown, id?: unknown, parentSession?: unknown }
interface HostSession { header?: HostHeader, snapshotEvents?: () => unknown }
interface HostAgent { id?: unknown, session?: HostSession }
interface HostExec { agent?: HostAgent }

/** 宿主适配层：收口对 DSH 私有接口的依赖（会话解析/历史读取/工具定位），降级可观测。 */
export function createHost(opts: { ctx: any, store: Store, clock: Clock, log: LogFn }) {
  const { ctx, store, clock, log } = opts
  function sessionKey(agent: HostAgent | undefined): string {
    try {
      const sessions = ctx.get('sessions')
      if (sessions !== undefined && typeof sessions.get === 'function') {
        const session = sessions.get(agent?.id)
        const header = session === undefined || session === null ? undefined : session.header
        if (header !== undefined && header !== null && typeof header.parentSession === 'string' && header.parentSession !== '') {
          return header.parentSession
        }
        if (header !== undefined && header !== null && typeof header.id === 'string' && header.id !== '') {
          return header.id
        }
      }
    } catch {
      /* 服务不可用时退回 agent.id */
    }
    return String(agent !== undefined && agent !== null && agent.id !== undefined ? agent.id : 'session')
  }

  /** 是否子代理：子代理共享父会话的记忆文件，但其装配不推进父文件的轮次钟。 */
  function isSubagent(agent: HostAgent | undefined): boolean {
    try {
      const sessions = ctx.get('sessions')
      if (sessions !== undefined && typeof sessions.get === 'function') {
        const session = sessions.get(agent?.id)
        const header = session === undefined || session === null ? undefined : session.header
        return typeof header?.parentSession === 'string' && header.parentSession !== ''
      }
    } catch {
      /* 服务不可用时按非子代理处理 */
    }
    return false
  }

  /** 一次性历史诊断（每 agent 一次）：可观测降级，不再静默吞失败（项7 教训）。 */
  const historyDiag = new Set<string>()
  function diagHistory(agent: HostAgent | undefined, msg: string): void {
    const id = agent !== undefined && agent !== null && agent.id != null ? String(agent.id) : '?'
    if (historyDiag.has(id)) return
    historyDiag.add(id)
    log('info', 'dsh-agent-md: ' + msg)
  }

  /** 读最近对话文本。Session 挂在 agent.session（DSH 真实结构）；sessions.get(id) 返回 controller
   * record 未必是 Session，故优先 agent.session，再退回多种解包。取不到记一次日志（可观测降级）。 */
  function recentContext(agent: HostAgent | undefined): string {
    try {
      let session: any = agent !== undefined && agent !== null ? agent.session : undefined
      if (session === undefined || session === null || typeof session.snapshotEvents !== 'function') {
        const sessions = ctx.get('sessions')
        if (sessions !== undefined && typeof sessions.get === 'function') {
          const rec = sessions.get(agent?.id)
          session = rec && typeof rec.snapshotEvents === 'function' ? rec
            : rec && rec.agent ? rec.agent.session
            : rec && rec.session ? rec.session : undefined
        }
      }
      if (session === undefined || session === null || typeof session.snapshotEvents !== 'function') {
        diagHistory(agent, '历史不可用（无 snapshotEvents），相关性/隐式引用降级')
        return ''
      }
      const events = session.snapshotEvents()
      if (!Array.isArray(events)) {
        diagHistory(agent, 'snapshotEvents 返回非数组，相关性/隐式引用降级')
        return ''
      }
      const texts: string[] = []
      for (const ev of events.slice(-40)) {
        const t = eventText(ev)
        if (t !== '') texts.push(t)
      }
      const result = texts.join('\n').slice(-4000)
      diagHistory(agent, '读到 ' + events.length + ' 条历史事件 / ' + result.length + ' 字对话文本（相关性/隐式引用生效）')
      return result
    } catch (err) {
      diagHistory(agent, '读历史异常：' + String((err as { message?: unknown })?.message ?? err))
      return ''
    }
  }

  /** 隐式引用：最近历史出现 [id] 就刷新该条目 lastUsed（只改内存缓存，随下次工具落盘，避免每次装配写文件）。 */
  function implicitTouch(state: MemoryState, file: string, ctxText: string): void {
    if (ctxText === '') return
    const turn = Math.max(1, clock.currentTurn(file))
    for (const entry of state.entries) {
      if (entry.archived || entry.done || entry.lock) continue
      if (ctxText.includes('[' + entry.id + ']')) entry.lastUsed = turn
    }
  }

  function cwdOf(agent: HostAgent | undefined): string {
    try {
      const direct = agent === undefined || agent === null ? undefined : agent.session
      const directCwd = direct === undefined || direct === null ? undefined : direct.header?.cwd
      if (typeof directCwd === 'string' && directCwd.trim() !== '') return directCwd.trim()
    } catch {
      /* agent.session 不是公开字段，取不到就换一条路 */
    }
    try {
      const sessions = ctx.get('sessions')
      if (sessions === undefined || typeof sessions.get !== 'function') return ''
      const session = sessions.get(agent?.id)
      const cwd = session === undefined || session === null ? undefined : session.header?.cwd
      return typeof cwd === 'string' ? cwd.trim() : ''
    } catch {
      return ''
    }
  }

  function toolContext(exec: HostExec | undefined, scope: unknown): { cwd: string, file: string } {
    const agent = exec === undefined || exec === null ? undefined : exec.agent
    const cwd = agent === undefined ? '' : cwdOf(agent)
    if (cwd === '') return { cwd: '', file: '' }
    const file = scope === 'project' ? store.projectFile(cwd) : store.memoryFile(cwd, sessionKey(agent))
    return { cwd, file }
  }
  return { sessionKey, isSubagent, cwdOf, toolContext, recentContext, implicitTouch }
}
export type Host = ReturnType<typeof createHost>
