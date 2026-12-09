import type { PlanHost } from './tools.js'
type LogFn = (level: string, text: string, err?: unknown) => void

/** DSH 宿主适配（收口私有接口，spec §8.1）。 */
export function createPlanHost(ctx: any, log: LogFn): PlanHost & { recentContext(agent: any): string } {
  function sessionOf(agent: any): any {
    try {
      if (agent?.session !== undefined && agent.session !== null) return agent.session
      const sessions = ctx.get('sessions')
      if (sessions !== undefined && typeof sessions.get === 'function') {
        const rec = sessions.get(agent?.id)
        return rec?.agent?.session ?? rec?.session ?? rec
      }
    } catch { /* 降级 */ }
    return undefined
  }
  function headerOf(agent: any): any {
    const s = sessionOf(agent)
    if (s?.header !== undefined) return s.header
    try { return ctx.get('sessions')?.get(agent?.id)?.header } catch { return undefined }
  }
  function cwdOf(agent: any): string {
    const cwd = headerOf(agent)?.cwd
    return typeof cwd === 'string' && cwd.trim() !== '' ? cwd.trim() : ''
  }
  function sessionKey(agent: any): string {
    const h = headerOf(agent)
    if (typeof h?.parentSession === 'string' && h.parentSession !== '') return h.parentSession
    if (typeof h?.id === 'string' && h.id !== '') return h.id
    return String(agent?.id ?? 'session')
  }
  function isSubagent(agent: any): boolean {
    const p = headerOf(agent)?.parentSession
    return typeof p === 'string' && p !== ''
  }
  function events(agent: any): any[] {
    const s = sessionOf(agent)
    try {
      if (typeof s?.snapshotEvents === 'function') {
        const ev = s.snapshotEvents()
        return Array.isArray(ev) ? ev : []
      }
    } catch (err) { log('warn', 'dsh-plan-md: 读历史异常', err) }
    return []
  }
  function userMessages(agent: any): { text: string, step: number }[] {
    const out: { text: string, step: number }[] = []
    for (const ev of events(agent)) {
      if (ev?.type !== 'user/message') continue
      const content = ev?.data?.content
      const text = Array.isArray(content) ? content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('') : ''
      if (text !== '') out.push({ text, step: Number(ev?.seq ?? out.length) })
    }
    return out
  }
  function recentContext(agent: any): string {
    const texts: string[] = []
    for (const ev of events(agent).slice(-40)) {
      if (ev?.type !== 'user/message' && ev?.type !== 'assistant/message') continue
      const msg = ev.type === 'user/message' ? ev.data : ev?.data?.message
      const content = msg?.content
      let t = Array.isArray(content) ? content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('') : ''
      if (t === '' && Array.isArray(ev?.data?.stream)) t = ev.data.stream.flatMap((r: any) => Array.isArray(r?.texts) ? r.texts : []).join('')
      if (t !== '') texts.push(t)
    }
    return texts.join('\n').slice(-4000)
  }
  return { cwdOf, sessionKey, isSubagent, userMessages, recentContext }
}