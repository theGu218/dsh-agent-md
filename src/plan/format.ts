import type { PlanState, PlanMeta, Constraint, Assumption, Chunk, LiteRecord, EvidenceRecord, Weight, ChunkStatus, PlanStatus, PlanMode } from './types.js'

/** 托管标记与区段名（spec §6.2）。 */
const MANAGED = '<!-- dsh-plan-md:managed v1 -->'
const SECTIONS = ['目标', '非目标', '已确认约束', '假设', '待澄清', '分块计划', '已完成待清理（w0）', '轻量任务记录', '完成证据', '变更记录', '手写笔记'] as const
type Section = typeof SECTIONS[number] | ''

/** 空计划（none 初始态）。 */
export function emptyPlan(planId: string): PlanState {
  return {
    meta: { planId, planVersion: 0, planHash: '', status: 'none', mode: 'full', assemblyStep: 0 },
    goal: [], nonGoals: [], constraints: [], assumptions: [], openQuestions: [],
    chunks: [], liteRecords: [], changeLog: [], freeText: [],
  }
}

function attr(s: string, name: string): string {
  const m = new RegExp(name + '="([^"]*)"').exec(s)
  return m ? m[1] : ''
}
function flag(s: string, name: string): boolean {
  return new RegExp('(?:^|\\s)' + name + '(?:\\s|=|$)').test(s)
}
function num(s: string, name: string, dflt: number): number {
  const m = new RegExp(name + '=(\\d+)').exec(s)
  return m ? Number(m[1]) : dflt
}
function weight(n: number): Weight {
  return (n >= 0 && n <= 4 ? n : 1) as Weight
}
/** 单行折叠：多行/连续空白折为单空格（防换行破坏行解析）。 */
function oneLine(s: string): string { return String(s).replace(/\s+/g, ' ').trim() }
/** 注释属性转义：去掉裸 " 与 >，防提前截断 attr/注释。 */
function escAttr(s: string): string { return oneLine(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/>/g, '&gt;') }
function unescAttr(s: string): string { return s.replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&') }

/** 解析 plan.md；手写正文保留并计入契约（spec 必修2）。 */
export function parsePlan(md: string): PlanState {
  const state = emptyPlan('plan')
  let section: Section = ''
  let curChunk: Chunk | null = null
  let curLite: LiteRecord | null = null
  let hw = 0
  const lines = md.split(/\r?\n/)
  for (const line of lines) {
    if (line.includes('<!--p:')) {
      const idm = /<!--p:(\S+)/.exec(line)
      const st = /status=([\w-]+?)(?=\s|-->)/.exec(line)
      const mo = /mode=(\w+)/.exec(line)
      const ha = /planHash=(\S*)/.exec(line)
      state.meta = {
        planId: idm ? idm[1] : 'plan',
        status: (st ? st[1] : 'none') as PlanStatus,
        mode: (mo ? mo[1] : 'full') as PlanMode,
        planVersion: num(line, 'planVersion', 0),
        planHash: ha ? ha[1].replace(/-->$/, '') : '',
        assemblyStep: num(line, 'assemblyStep', 0),
      }
      continue
    }
    const hm = /^## (.+)$/.exec(line)
    if (hm) {
      section = (SECTIONS as readonly string[]).includes(hm[1]) ? hm[1] as Section : '手写笔记'
      if (!(SECTIONS as readonly string[]).includes(hm[1])) state.freeText.push(line)
      curChunk = null; curLite = null
      continue
    }
    if (line.trim() === '' || line.startsWith('# ') || line.includes('dsh-plan-md:managed')) continue
    if (section === '手写笔记') { state.freeText.push(line); continue }

    if (section === '目标' || section === '非目标') {
      const t = line.replace(/^- /, '').trim()
      if (t) (section === '目标' ? state.goal : state.nonGoals).push(t)
      continue
    }
    if (section === '已确认约束') {
      const rm = /<!--r:(\S+) w(\d)([^>]*)-->/.exec(line)
      const text = line.replace(/^- /, '').replace(/<!--r:.*-->/, '').trim()
      if (rm) {
        const rest = rm[3]
        state.constraints.push({ id: rm[1], text, weight: weight(Number(rm[2])), lock: flag(rest, 'lock'), reason: unescAttr(attr(rest, 'reason')), source: ((/source=(\w+)/.exec(rest)?.[1]) || 'model') as Constraint['source'], quote: unescAttr(attr(rest, 'quote')) })
      } else if (text) {
        state.constraints.push({ id: 'hw' + (++hw), text, weight: 2, lock: false, reason: '', source: 'manual', quote: '' })
      }
      continue
    }
    if (section === '假设') {
      const am = /<!--a:(\S+)([^>]*)-->/.exec(line)
      const text = line.replace(/^- /, '').replace(/<!--a:.*-->/, '').trim()
      if (text) { const a: Assumption = { id: am ? am[1] : 'hw' + (++hw), text }; if (am && flag(am[2], 'critical')) a.critical = true; state.assumptions.push(a) }
      continue
    }
    if (section === '待澄清') {
      const t = line.replace(/^- /, '').trim()
      if (t && t !== '无阻塞性问题。') state.openQuestions.push(t)
      continue
    }
    if (section === '分块计划' || section === '已完成待清理（w0）') {
      const cm = /^- \[( |x)\] (\S+) (.*?) <!--c:(\S+) w(\d) status=([\w-]+)([^>]*)-->/.exec(line)
      if (cm) {
        curChunk = { id: cm[4], title: cm[3].trim(), weight: weight(Number(cm[5])), status: cm[6] as ChunkStatus, acceptance: '', scope: { allow: [], exceptions: [], forbidden: [] }, deps: [], evidence: [], repairCount: num(cm[7], 'repairs', 0) }
        const rest = cm[7]
        if (flag(rest, 'cleanupStep')) (curChunk as Chunk & { cleanupStep?: number }).cleanupStep = num(rest, 'cleanupStep', 0)
        if (/prevWeight=\d/.test(rest)) (curChunk as Chunk & { prevWeight?: Weight }).prevWeight = weight(num(rest, 'prevWeight', 1))
        if (flag(rest, 'protected')) (curChunk as Chunk & { protected?: boolean }).protected = true
        state.chunks.push(curChunk)
        continue
      }
      if (curChunk) {
        const kv = /^\s+(验收|范围|例外|禁止|依赖)：(.*)$/.exec(line)
        if (kv) {
          const vals = kv[2].split('、').map((s) => s.trim()).filter(Boolean)
          if (kv[1] === '验收') curChunk.acceptance = kv[2].trim()
          else if (kv[1] === '范围') curChunk.scope.allow = vals
          else if (kv[1] === '例外') curChunk.scope.exceptions = vals
          else if (kv[1] === '禁止') curChunk.scope.forbidden = vals
          else curChunk.deps = vals
          continue
        }
      }
      const t = line.replace(/^- /, '').trim()
      if (t) state.freeText.push(line)
      continue
    }
    if (section === '轻量任务记录') {
      const lm = /^- (.*?) <!--l:(\S+) step=(\d+)([^>]*)-->/.exec(line)
      if (lm) {
        curLite = { id: lm[2], goal: lm[1].trim(), acceptance: '', approvalQuote: '', evidence: [], atStep: Number(lm[3]), files: [] }
        const fm = /files=([^ ]+)/.exec(lm[4])
        if (fm) curLite.files = fm[1].split(',').filter(Boolean)
        state.liteRecords.push(curLite)
        continue
      }
      if (curLite) {
        const kv = /^\s+(验收|批准)：(.*)$/.exec(line)
        if (kv) { if (kv[1] === '验收') curLite.acceptance = kv[2].trim(); else curLite.approvalQuote = kv[2].trim() }
      }
      continue
    }
    if (section === '完成证据') {
      const em = /^- (\S+)：(.*?) <!--e:(L\d) step=(\d+)([^>]*)-->/.exec(line)
      if (em) {
        const rest = em[5]
        const rec: EvidenceRecord = { level: em[3] as EvidenceRecord['level'], summary: em[2].trim(), atStep: num(line, 'step', 0) }
        if (flag(rest, 'exit')) rec.exitCode = num(rest, 'exit', 0)
        const h = attr(rest, 'hash'); if (h) rec.outputHash = h
        const argv = attr(rest, 'argv'); if (argv) rec.argv = argv.split(' ')
        const target = state.chunks.find((c) => c.id === em[1])
        if (target) target.evidence.push(rec)
        else { const lite = state.liteRecords.find((l) => l.id === em[1]); if (lite) lite.evidence.push(rec) }
      }
      continue
    }
    if (section === '变更记录') {
      const t = line.replace(/^- /, '').trim()
      if (t) state.changeLog.push(t)
      continue
    }
    state.freeText.push(line)
  }
  return state
}

function metaLine(m: PlanMeta): string {
  return '<!--p:' + m.planId + ' status=' + m.status + ' mode=' + m.mode + ' planVersion=' + m.planVersion + ' planHash=' + m.planHash + ' assemblyStep=' + m.assemblyStep + '-->'
}
function chunkLines(c: Chunk): string[] {
  const box = c.status === 'done' || c.status === 'done-unverified' || c.weight === 0 ? 'x' : ' '
  let meta = '<!--c:' + c.id + ' w' + c.weight + ' status=' + c.status + (c.repairCount > 0 ? ' repairs=' + c.repairCount : '')
  const cs = (c as Chunk & { cleanupStep?: number }).cleanupStep
  if (cs !== undefined) meta += ' cleanupStep=' + cs
  if (c.prevWeight !== undefined) meta += ' prevWeight=' + c.prevWeight
  if (c.protected === true) meta += ' protected'
  meta += '-->'
  const out = ['- [' + box + '] ' + c.id + ' ' + oneLine(c.title) + ' ' + meta]
  if (c.acceptance) out.push('  验收：' + oneLine(c.acceptance))
  if (c.scope.allow.length) out.push('  范围：' + c.scope.allow.join('、'))
  if (c.scope.exceptions.length) out.push('  例外：' + c.scope.exceptions.join('、'))
  if (c.scope.forbidden.length) out.push('  禁止：' + c.scope.forbidden.join('、'))
  if (c.deps.length) out.push('  依赖：' + c.deps.join('、'))
  return out
}

/** 序列化 plan.md；手写约束/假设以原样正文行输出（不带托管标记）。 */
export function serializePlan(state: PlanState): string {
  const out: string[] = ['# plan.md · 会话执行计划', '', MANAGED, metaLine(state.meta), '']
  const sec = (name: string, body: string[]) => { out.push('## ' + name); out.push(...body); out.push('') }
  sec('目标', state.goal.map((t) => '- ' + t))
  sec('非目标', state.nonGoals.map((t) => '- ' + t))
  sec('已确认约束', state.constraints.map((c) => {
    if (c.source === 'manual' && c.id.startsWith('hw')) return '- ' + c.text
    let meta = '<!--r:' + c.id + ' w' + c.weight + (c.lock ? ' lock' : '') + ' source=' + c.source
    if (c.quote) meta += ' quote="' + escAttr(c.quote) + '"'
    if (c.reason) meta += ' reason="' + escAttr(c.reason) + '"'
    return '- ' + oneLine(c.text) + ' ' + meta + '-->'
  }))
  sec('假设', state.assumptions.map((a) => a.id.startsWith('hw') ? '- ' + a.text : '- ' + a.text + ' <!--a:' + a.id + (a.critical ? ' critical' : '') + '-->'))
  sec('待澄清', state.openQuestions.length ? state.openQuestions.map((t) => '- ' + t) : ['- 无阻塞性问题。'])
  const active = state.chunks.filter((c) => c.weight !== 0)
  const w0 = state.chunks.filter((c) => c.weight === 0)
  sec('分块计划', active.flatMap(chunkLines))
  sec('已完成待清理（w0）', w0.flatMap(chunkLines))
  sec('轻量任务记录', state.liteRecords.flatMap((l) => ['- ' + l.goal + ' <!--l:' + l.id + ' step=' + l.atStep + (l.files && l.files.length > 0 ? ' files=' + l.files.join(',') : '') + '-->', '  验收：' + oneLine(l.acceptance), '  批准：' + oneLine(l.approvalQuote)]))
  const ev: string[] = []
  for (const c of state.chunks) for (const e of c.evidence) ev.push(evidenceLine(c.id, e))
  for (const l of state.liteRecords) for (const e of l.evidence) ev.push(evidenceLine(l.id, e))
  sec('完成证据', ev)
  sec('变更记录', state.changeLog.map((t) => '- ' + t))
  if (state.freeText.length) { out.push('## 手写笔记'); out.push(...state.freeText); out.push('') }
  return out.join('\n')
}
function evidenceLine(id: string, e: EvidenceRecord): string {
  let meta = '<!--e:' + e.level + ' step=' + e.atStep
  if (e.exitCode !== undefined) meta += ' exit=' + e.exitCode
  if (e.outputHash) meta += ' hash="' + e.outputHash + '"'
  if (e.argv) meta += ' argv="' + e.argv.join(' ') + '"'
  return '- ' + id + '：' + oneLine(e.summary) + ' ' + meta + '-->'
}
