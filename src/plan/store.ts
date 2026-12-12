import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { randomBytes } from 'node:crypto'
import { parsePlan, serializePlan, emptyPlan } from './format.js'
import { sanitizeSessionId } from './paths.js'
import { boundMap } from '../util.js'
import type { PlanState, PlanMeta, AssumptionCheck } from './types.js'

const DEFAULT_DIR = '.planmd'
const MAX_CACHE_FILES = 256
type LogFn = (level: string, text: string, err?: unknown) => void

function errCode(e: unknown): string | undefined {
  return e !== null && typeof e === 'object' ? (e as { code?: string }).code : undefined
}

/** state.json 运行区状态（spec §4.2.1/§6.1）。 */
export interface RuntimeState {
  assemblyStep: number
  readRecord: { planId: string, planVersion: number, planHash: string, atStep: number } | null
  repairs: Record<string, number>
  liteStats: { count: number, files: string[] }
  scopeCheck: Record<string, 'ok' | 'unverified'>
  diag: string[]
  proposed: { step: number, seqBaseline: number, planVersion: number, planHash: string } | null
  frozen: Record<string, { acceptance: string, scope: string, baseline: string | null }>
  assumptionChecks: Record<string, AssumptionCheck>
}
export function emptyRuntime(): RuntimeState {
  return { assemblyStep: 0, readRecord: null, repairs: {}, liteStats: { count: 0, files: [] }, scopeCheck: {}, diag: [], proposed: null, frozen: {}, assumptionChecks: {} }
}

/** 有界诊断落盘（最近 50 条，带 assemblyStep）。 */
export function pushDiag(rt: RuntimeState, step: number, msg: string): void {
  rt.diag.push('[' + step + '] ' + msg)
  if (rt.diag.length > 50) rt.diag.splice(0, rt.diag.length - 50)
}

/** 计划存储层：缓存读、原子写、文件锁、state.json 运行区、读取记录。 */
export function createPlanStore(opts: { planDirRaw: unknown, log: LogFn, maxFileBytes: number }) {
  const { planDirRaw, log, maxFileBytes } = opts
  const cache = new Map<string, { mtimeMs: number, size: number, state: PlanState }>()
  const writeLocks = new Map<string, Promise<unknown>>()
  /** 进程内读取记录：重启即失效（spec §4.2.1-5）。持久化 readRecord 仅作审计。 */
  const readMarks = new Map<string, string>()

  async function acquireCrossLock(file: string): Promise<() => void> {
    const lockPath = file + '.lock'
    mkdirSync(dirname(lockPath), { recursive: true })
    const deadline = Date.now() + 5000
    for (;;) {
      try {
        const fd = openSync(lockPath, 'wx')
        return () => { try { closeSync(fd) } catch { /* ignore */ } try { unlinkSync(lockPath) } catch { /* ignore */ } }
      } catch (e) {
        if (errCode(e) !== 'EEXIST') throw e
        try {
          const st = statSync(lockPath)
          if (Date.now() - st.mtimeMs > 10000) { unlinkSync(lockPath); continue }
        } catch { /* 锁已消失，重试 */ }
        if (Date.now() > deadline) throw new Error('获取跨进程锁超时：' + lockPath)
        await new Promise((r) => setTimeout(r, 50))
      }
    }
  }
  function withFileLock<T>(file: string, fn: () => T): Promise<T> {
    const guarded = async (): Promise<T> => {
      const release = await acquireCrossLock(file)
      try { return await fn() } finally { release() }
    }
    const prev = writeLocks.get(file) || Promise.resolve()
    const run = prev.then(guarded, guarded)
    const tail = run.then(() => {}, () => {})
    writeLocks.set(file, tail)
    tail.then(() => { if (writeLocks.get(file) === tail) writeLocks.delete(file) })
    return run
  }

  /** 同步试锁（装配路径专用，section 回调为同步）：忙时立即返回 false，不阻塞、不抢锁；维护写入推迟到下次装配。 */
  function tryWithFileLockSync(file: string, fn: () => void): boolean {
    if (writeLocks.has(file)) return false
    const lockPath = file + '.lock'
    let fd: number
    try {
      mkdirSync(dirname(lockPath), { recursive: true })
      fd = openSync(lockPath, 'wx')
    } catch { return false }
    try { fn(); return true } finally {
      try { closeSync(fd) } catch { /* ignore */ }
      try { unlinkSync(lockPath) } catch { /* ignore */ }
    }
  }

  function planDir(cwd: string): string {
    const raw = typeof planDirRaw === 'string' && planDirRaw.trim() !== '' ? planDirRaw.trim() : DEFAULT_DIR
    const root = resolve(cwd)
    if (isAbsolute(raw)) return join(root, DEFAULT_DIR)
    const target = resolve(root, raw)
    if (target !== root && !target.startsWith(root + sep)) {
      log('warn', 'dsh-plan-md: planDir 越出工作目录，已回退 .planmd：' + raw)
      return join(root, DEFAULT_DIR)
    }
    return target
  }
  function sessionDir(cwd: string, sessionId: unknown): string {
    return join(planDir(cwd), sanitizeSessionId(String(sessionId ?? '')))
  }
  function planFile(cwd: string, sessionId: unknown): string {
    return join(sessionDir(cwd, sessionId), 'plan.md')
  }
  function stateFile(cwd: string, sessionId: unknown): string {
    return join(sessionDir(cwd, sessionId), 'state.json')
  }
  function projectFile(cwd: string): string {
    return join(planDir(cwd), 'project.md')
  }

  const ioWarned = new Map<string, number>()
  function ioWarn(file: string, err: unknown) {
    const now = Date.now()
    if (now - (ioWarned.get(file) || 0) < 30000) return
    ioWarned.set(file, now)
    log('warn', 'dsh-plan-md: 文件 I/O 异常（' + (errCode(err) || '未知') + '）：' + file)
  }

  function readPlan(file: string): PlanState {
    let st: ReturnType<typeof statSync>
    try { st = statSync(file) } catch (err) {
      if (errCode(err) === 'ENOENT') { cache.delete(file); return emptyPlan('plan') }
      ioWarn(file, err)
      throw new Error('读取计划文件失败（' + errCode(err) + '），已中止避免覆盖：' + file)
    }
    const hit = cache.get(file)
    if (hit !== undefined && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      cache.delete(file); cache.set(file, hit)
      return structuredClone(hit.state)
    }
    let text = ''
    try { text = readFileSync(file, 'utf8') } catch (err) {
      if (errCode(err) === 'ENOENT') return emptyPlan('plan')
      ioWarn(file, err)
      throw new Error('读取计划文件失败（' + errCode(err) + '），已中止避免覆盖：' + file)
    }
    const state = parsePlan(text)
    cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, state })
    boundMap(cache, MAX_CACHE_FILES)
    return structuredClone(state)
  }

  function atomicWrite(file: string, text: string): void {
    if (maxFileBytes > 0 && Buffer.byteLength(text, 'utf8') > maxFileBytes) {
      const now = Date.now()
      if (now - (ioWarned.get(file + '#size') || 0) >= 30000) {
        ioWarned.set(file + '#size', now)
        log('warn', 'dsh-plan-md: 文件超过 maxFileBytes，建议归档/清理：' + file)
      }
    }
    mkdirSync(dirname(file), { recursive: true })
    const tmp = file + '.' + randomBytes(4).toString('hex') + '.tmp'
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, file)
  }

  function savePlan(file: string, state: PlanState): void {
    try { atomicWrite(file, serializePlan(state)) } finally { cache.delete(file) }
  }

  function readRuntime(file: string): RuntimeState {
    let text: string
    try { text = readFileSync(file, 'utf8') } catch (err) {
      if (errCode(err) === 'ENOENT') return emptyRuntime()
      ioWarn(file, err)
      throw new Error('读取 state.json 失败（' + errCode(err) + '），已中止避免覆盖：' + file)
    }
    try {
      const parsed = JSON.parse(text) as Partial<RuntimeState>
      return { ...emptyRuntime(), ...parsed, repairs: parsed.repairs ?? {}, liteStats: parsed.liteStats ?? { count: 0, files: [] }, scopeCheck: parsed.scopeCheck ?? {}, diag: parsed.diag ?? [], proposed: parsed.proposed ?? null, frozen: parsed.frozen ?? {}, assumptionChecks: parsed.assumptionChecks ?? {} }
    } catch (err) {
      ioWarn(file, err)
      throw new Error('state.json 损坏，已中止避免覆盖：' + file)
    }
  }
  function saveRuntime(file: string, rt: RuntimeState): void {
    atomicWrite(file, JSON.stringify(rt, null, 2))
  }

  /** 标记已读（仅 planmd_read 调用）；绑定当前契约版本。 */
  function markRead(file: string, meta: PlanMeta, atStep: number): void {
    readMarks.set(dirname(file), meta.planId + ':' + meta.planVersion + ':' + meta.planHash)
    const rt = readRuntime(file)
    rt.readRecord = { planId: meta.planId, planVersion: meta.planVersion, planHash: meta.planHash, atStep }
    saveRuntime(file, rt)
  }
  /** 读取记录是否当前有效：进程内标记 + 契约版本一致（重启/契约变更失效）。 */
  function isReadCurrent(file: string, meta: PlanMeta): boolean {
    return readMarks.get(dirname(file)) === meta.planId + ':' + meta.planVersion + ':' + meta.planHash
  }
  /** 读取记录三态：none 未读 / stale 过期 / current 有效。 */
  function readStatus(file: string, meta: PlanMeta): 'none' | 'stale' | 'current' {
    const mark = readMarks.get(dirname(file))
    if (mark === undefined) return 'none'
    return mark === meta.planId + ':' + meta.planVersion + ':' + meta.planHash ? 'current' : 'stale'
  }
  /** 推进 assemblyStep（持久化，重启不丢）。 */
  function bumpStep(file: string): number {
    const rt = readRuntime(file)
    rt.assemblyStep += 1
    saveRuntime(file, rt)
    return rt.assemblyStep
  }

  /** 安全重置本会话：清读取记录 + plan.md/state.json 回初始态（spec §5.7）。 */
  function resetSession(file: string, sf: string): void {
    readMarks.delete(dirname(file))
    savePlan(file, emptyPlan('plan'))
    saveRuntime(sf, emptyRuntime())
  }

  /** 插件自身 w0 生命周期迁移引起 planHash 变化时，同步刷新已匹配的读取记录；外部手改/revise 不走此路，G04 保留。 */
  function syncReadMarkIfCurrent(file: string, prevMeta: PlanMeta, nextMeta: PlanMeta): void {
    const dir = dirname(file)
    const prevKey = prevMeta.planId + ':' + prevMeta.planVersion + ':' + prevMeta.planHash
    if (readMarks.get(dir) === prevKey) {
      readMarks.set(dir, nextMeta.planId + ':' + nextMeta.planVersion + ':' + nextMeta.planHash)
    }
  }

  return { withFileLock, tryWithFileLockSync, planDir, sessionDir, planFile, stateFile, projectFile, readPlan, savePlan, readRuntime, saveRuntime, markRead, isReadCurrent, readStatus, bumpStep, resetSession, syncReadMarkIfCurrent }
}
export type PlanStore = ReturnType<typeof createPlanStore>
