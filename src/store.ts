import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { parse, serialize, emptyState } from './format.js'
import { boundMap } from './util.js'
import type { Clock } from './clock.js'
import type { MemoryEntry, MemoryState } from './types.js'

const DEFAULT_DIR = '.agentmd'
const MAX_CACHE_FILES = 256

/** 从 unknown 错误取 code（strict 下 catch 变量为 unknown）。 */
function errCode(e: unknown): string | undefined {
  return e !== null && typeof e === 'object' ? (e as { code?: string }).code : undefined
}

type LogFn = (level: string, text: string, err?: unknown) => void

/** 存储层：缓存读、原子写、按文件写互斥、路径解析。轮次经 clock 单一所有者。 */
export function createStore(opts: { clock: Clock, memoryDirRaw: unknown, log: LogFn, maxFileBytes: number }) {
  const { clock, memoryDirRaw, log, maxFileBytes } = opts
  const cache = new Map<string, { mtimeMs: number, size: number, state: MemoryState }>()
  /** 按文件写互斥：进程内 Promise 链 + 跨进程锁文件（S7），读-改-写排队避免丢更新。 */
  const writeLocks = new Map<string, Promise<unknown>>()
  /** 跨进程_advisory_锁：O_EXCL 创建锁文件，重试退避，陈旧锁（>10s）回收，用完释放。 */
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
        if (Date.now() > deadline) throw new Error('获取跨进程锁超时（另一进程可能持有）：' + lockPath)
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
    // 锁链结束后若仍是当前尾则删除键，避免 Promise 链无界保留（P3-1）。
    tail.then(() => { if (writeLocks.get(file) === tail) writeLocks.delete(file) })
    return run
  }

  function fileNameFor(sessionId: unknown): string {
    const raw = String(sessionId === undefined || sessionId === null ? '' : sessionId)
    const safe = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
    let base = safe === '' ? 'session' : safe
    // 原始 id 含被清洗/截断的字符时附加短哈希，避免不同 id 碰撞到同一文件（R1）。
    if (raw !== safe) base += '-' + createHash('sha1').update(raw).digest('hex').slice(0, 8)
    // N3：统一 session- 前缀；保留名 project 天然不与 project.md 冲突，无需特判。
    return 'session-' + base + '.md'
  }

  function memoryDir(cwd: string): string {
    const raw = typeof memoryDirRaw === 'string' && memoryDirRaw.trim() !== '' ? memoryDirRaw.trim() : DEFAULT_DIR
    const root = resolve(cwd)
    if (isAbsolute(raw)) return join(root, DEFAULT_DIR)
    const target = resolve(root, raw)
    // memoryDir 必须留在工作目录内；../ 逃逸回退默认目录（4.2）。
    if (target !== root && !target.startsWith(root + sep)) {
      log('warn', 'dsh-agent-md: memoryDir 越出工作目录，已回退 .agentmd：' + raw)
      return join(root, DEFAULT_DIR)
    }
    return target
  }

  function memoryFile(cwd: string, sessionId: unknown): string {
    const dir = memoryDir(cwd)
    const target = join(dir, fileNameFor(sessionId))
    // N3 迁移：旧命名（无前缀）文件存在且新名不存在时一次性改名。
    // 仅普通 id 自动迁移；保留名（project/session-project）归属歧义，不自动迁移。
    const raw = String(sessionId === undefined || sessionId === null ? '' : sessionId)
    const safe = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
    const base = safe === '' ? 'session' : safe
    if (base !== 'project' && base !== 'session-project' && !existsSync(target)) {
      const legacy = join(dir, base + '.md')
      if (existsSync(legacy)) { try { renameSync(legacy, target) } catch { /* 迁移失败不阻塞 */ } }
    }
    return target
  }

  /** 项目共识层：同一工作目录下所有会话共享，只记事实/约束/决定（跨会话持久）。 */
  function projectFile(cwd: string): string {
    return join(memoryDir(cwd), 'project.md')
  }

  /** I/O 异常限频告警（每文件 30s 一次），避免静默把故障当成空记忆。 */
  const ioWarned = new Map<string, number>()
  function ioWarn(file: string, err: unknown) {
    const now = Date.now()
    if (now - (ioWarned.get(file) || 0) < 30000) return
    ioWarned.set(file, now)
    log('warn', 'dsh-agent-md: 记忆文件 I/O 异常（' + (errCode(err) || '未知') + '）：' + file)
  }

  function readState(file: string): MemoryState {
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(file)
    } catch (err) {
      if (errCode(err) === 'ENOENT') {
        cache.delete(file)
        return emptyState()
      }
      ioWarn(file, err)
      throw new Error('读取记忆文件失败（' + errCode(err) + '），为避免覆盖旧内容已中止：' + file)
    }
    const hit = cache.get(file)
    if (hit !== undefined && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      // 缓存命中也恢复轮次基线 + 刷新 LRU 位置（修 R3：turns 被淘汰后不再把 turn 写回 0）。
      clock.ensureBaseline(file, hit.state.turn)
      cache.delete(file)
      cache.set(file, hit)
      return hit.state
    }
    let text = ''
    try {
      text = readFileSync(file, 'utf8')
    } catch (err) {
      if (errCode(err) === 'ENOENT') return emptyState()
      ioWarn(file, err)
      throw new Error('读取记忆文件失败（' + errCode(err) + '），为避免覆盖旧内容已中止：' + file)
    }
    const state = parse(text)
    // 轮次钟懒持久化：首次读到该文件时，用文件里的 turn 标记恢复基线（跨重启续计）。
    clock.ensureBaseline(file, state.turn)
    cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, state })
    boundMap(cache, MAX_CACHE_FILES)
    return state
  }

  function saveState(file: string, state: MemoryState): void {
    state.turn = Math.max(state.turn || 0, clock.currentTurn(file))
    const text = serialize(state)
    // R4：文件体积安全阀——超限限频告警（不自动删，避免丢记忆），提示归档/清理。
    if (maxFileBytes > 0 && Buffer.byteLength(text, 'utf8') > maxFileBytes) {
      const now = Date.now()
      if (now - (ioWarned.get(file + '#size') || 0) >= 30000) {
        ioWarned.set(file + '#size', now)
        log('warn', 'dsh-agent-md: 记忆文件超过 maxFileBytes（' + maxFileBytes + ' 字节），建议归档/清理过时条目：' + file)
      }
    }
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = file + '.' + randomBytes(4).toString('hex') + '.tmp'
      writeFileSync(tmp, text, 'utf8')
      renameSync(tmp, file)
    } finally {
      cache.delete(file)
    }
  }

  function newId(entries: MemoryEntry[]): string {
    for (let attempt = 0; attempt < 50; attempt++) {
      const id = randomBytes(3).toString('hex')
      if (!entries.some((entry) => entry.id === id)) return id
    }
    return randomBytes(3).toString('hex')
  }
  return { withFileLock, readState, saveState, newId, fileNameFor, memoryDir, memoryFile, projectFile }
}
export type Store = ReturnType<typeof createStore>
