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

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { parse, serialize, emptyState, cloneState, clampWeight, checkEvidence, singleLineProblem, eventText, clip } from './format.js'
import { renderInjection, renderFull, renderProject } from './render.js'
import { RULES_TEXT } from './rules.js'

const execFileAsync = promisify(execFile)

/** Windows 的 npm 是 .cmd shim，execFile 无 shell 无法启动（ENOENT/EINVAL）。
 * 解析 npm-cli.js 用当前 Node 可执行文件直接跑，保持无 shell；其余命令（.exe）原样启动。 */
/** 有界 Map：超出上限按插入序淘汰最旧键。cache 可重建、turn 已落盘，淘汰安全。 */
function boundMap(map, max) {
  if (map.size <= max) return
  let n = map.size - max
  for (const key of map.keys()) {
    map.delete(key)
    if (--n <= 0) break
  }
}

function resolveVerifySpawn(command, args) {
  if (command === 'npm') {
    const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (existsSync(npmCli)) return { file: process.execPath, args: [npmCli, ...args] }
    if (process.platform === 'win32') return null
  }
  return { file: command, args }
}

export const name = 'dsh-agent-md'

const DEFAULT_DIR = '.agentmd'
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
/** 真实验收命令默认白名单（仅裸命令名，无 shell）。需 allowVerify=true 才启用。 */
const DEFAULT_VERIFY_ALLOWLIST = ['npm', 'node', 'git', 'wc']
const DEFAULT_VERIFY_TIMEOUT = 30000
/** 缓存/轮次 Map 的安全阀上限（防长生命周期宿主无界增长，P3-1）。 */
const MAX_CACHE_FILES = 256
const MAX_TURN_FILES = 1024
export function apply(ctx, config) {
  const cfg = config !== null && typeof config === 'object' ? config : {}
  const positive = (value, fallback) =>
    Number.isFinite(value) && value > 0 ? Math.round(value) : fallback
  const maxChars = positive(cfg.maxPromptChars, DEFAULT_MAX_CHARS)
  const decayTurns = positive(cfg.decayTurns, DEFAULT_DECAY_TURNS)
  const w3Limit = positive(cfg.w3Limit, DEFAULT_W3_LIMIT)
  const lockLimit = positive(cfg.lockLimit, DEFAULT_LOCK_LIMIT)
  // 真实验收命令：默认关闭；开启后仅允许白名单里的裸命令，execFile 无 shell、带超时。
  const allowVerify = cfg.allowVerify === true
  const verifyAllowlist =
    Array.isArray(cfg.verifyAllowlist) && cfg.verifyAllowlist.length > 0
      ? cfg.verifyAllowlist.map((x) => String(x))
      : DEFAULT_VERIFY_ALLOWLIST
  const verifyTimeout = positive(cfg.verifyTimeoutMs, DEFAULT_VERIFY_TIMEOUT)

  const cache = new Map()
  const installed = new Map()
  /** 轮次钟：每次父会话装配 +1，按文件计；落盘到文件 turn 标记，重启后恢复基线。 */
  const turns = new Map()

  /** 按文件写互斥：工具调用可能并发交错，读-改-写必须排队，避免丢更新。 */
  const writeLocks = new Map()
  function withFileLock(file, fn) {
    const prev = writeLocks.get(file) || Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.then(() => {}, () => {})
    writeLocks.set(file, tail)
    // 锁链结束后若仍是当前尾则删除键，避免 Promise 链无界保留（P3-1）。
    tail.then(() => { if (writeLocks.get(file) === tail) writeLocks.delete(file) })
    return run
  }

  function currentTurn(file) {
    return turns.get(file) || 0
  }
  function bumpTurn(file) {
    const next = currentTurn(file) + 1
    turns.delete(file)
    turns.set(file, next)
    boundMap(turns, MAX_TURN_FILES)
  }

  /** 真实验收命令：仅 allowVerify 开启时执行；裸命令名 + 白名单 + execFile（无 shell）+ 超时。 */
  async function runVerify(verify, cwd) {
    if (!allowVerify) {
      return { ok: false, message: '真实验收命令未启用（配置 allowVerify=true 才可用）。当前请用可核对的 evidence 文本标完成。' }
    }
    const v = verify !== null && typeof verify === 'object' ? verify : {}
    const command = typeof v.command === 'string' ? v.command.trim() : ''
    if (command === '' || /[\s/\\]/.test(command)) {
      return { ok: false, message: 'verify.command 必须是白名单里的裸命令名（如 npm/node/git），不能带路径、空格或 shell 语法。' }
    }
    if (!verifyAllowlist.includes(command)) {
      return { ok: false, message: `命令 ${command} 不在允许列表（${verifyAllowlist.join(', ')}）。可在配置 verifyAllowlist 增补。` }
    }
    const args = Array.isArray(v.args) ? v.args.map((x) => String(x)) : []
    if (args.length > 32 || args.some((x) => x.length > 500)) {
      return { ok: false, message: 'verify.args 过长或过多。' }
    }
    const spawn = resolveVerifySpawn(command, args)
    if (spawn === null) {
      return { ok: false, message: '此平台无法以无 shell 方式启动 ' + command + '（Windows 的 npm 是 .cmd 且未找到 npm-cli.js）。请改用 node 直接跑脚本。' }
    }
    try {
      const { stdout } = await execFileAsync(spawn.file, spawn.args, {
        cwd,
        timeout: verifyTimeout,
        windowsHide: true,
        shell: false,
        maxBuffer: 1024 * 1024,
      })
      const out = (stdout || '').replace(/\s+/g, ' ').trim()
      const evidence = clip('验证命令 ' + command + (args.length > 0 ? ' ' + args.join(' ') : '') + ' → exit 0' + (out !== '' ? ' | ' + out : ''), MAX_EVIDENCE)
      return { ok: true, evidence }
    } catch (err) {
      const code = err && err.code !== undefined ? err.code : '?'
      const detail = ((err && (err.stderr || err.stdout)) || (err && err.message) || String(err)).toString().replace(/\s+/g, ' ').trim()
      return { ok: false, message: `验收命令失败（exit ${code}）：${clip(detail, 300)}。完成被拒绝，请修复后重试。` }
    }
  }

  function log(level, text, err?) {
    try {
      const logger = ctx.logger
      if (logger === undefined || typeof logger[level] !== 'function') return
      logger[level](err === undefined ? text : text + '：' + String(err && err.message ? err.message : err))
    } catch {
      /* 日志不能反过来打断调用方 */
    }
  }

  // ---- 路径与读写 ---------------------------------------------------------
  //
  // 一个会话一份记忆文件：<工作目录>/.agentmd/<会话id>.md
  // 子会话（subagent）跟随父会话，避免同一个任务被拆成两份记忆。

  function fileNameFor(sessionId) {
    const raw = String(sessionId === undefined || sessionId === null ? '' : sessionId)
    const safe = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
    let base = safe === '' ? 'session' : safe
    // 原始 id 含被清洗/截断的字符时附加短哈希，避免不同 id 碰撞到同一文件（R1）。
    if (raw !== safe) base += '-' + createHash('sha1').update(raw).digest('hex').slice(0, 8)
    // 保留名 project 留给项目共识层，避免会话文件与 project.md 相撞（R1）。
    if (base === 'project') base = 'session-project'
    return base + '.md'
  }

  function memoryDir(cwd) {
    const raw = typeof cfg.memoryDir === 'string' && cfg.memoryDir.trim() !== '' ? cfg.memoryDir.trim() : DEFAULT_DIR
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

  function memoryFile(cwd, sessionId) {
    return join(memoryDir(cwd), fileNameFor(sessionId))
  }

  /** 项目共识层：同一工作目录下所有会话共享，只记事实/约束/决定（跨会话持久）。 */
  function projectFile(cwd) {
    return join(memoryDir(cwd), 'project.md')
  }

  function sessionKey(agent) {
    try {
      const sessions = ctx.get('sessions')
      if (sessions !== undefined && typeof sessions.get === 'function') {
        const session = sessions.get(agent.id)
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
  function isSubagent(agent) {
    try {
      const sessions = ctx.get('sessions')
      if (sessions !== undefined && typeof sessions.get === 'function') {
        const session = sessions.get(agent.id)
        const header = session === undefined || session === null ? undefined : session.header
        return typeof header?.parentSession === 'string' && header.parentSession !== ''
      }
    } catch {
      /* 服务不可用时按非子代理处理 */
    }
    return false
  }

  /** 一次性历史诊断（每 agent 一次）：可观测降级，不再静默吞失败（项7 教训）。 */
  const historyDiag = new Set()
  function diagHistory(agent, msg) {
    const id = agent !== undefined && agent !== null && agent.id != null ? String(agent.id) : '?'
    if (historyDiag.has(id)) return
    historyDiag.add(id)
    log('info', 'dsh-agent-md: ' + msg)
  }

  /** 读最近对话文本。Session 挂在 agent.session（DSH 真实结构）；sessions.get(id) 返回 controller
   * record 未必是 Session，故优先 agent.session，再退回多种解包。取不到记一次日志（可观测降级）。 */
  function recentContext(agent) {
    try {
      let session = agent !== undefined && agent !== null ? agent.session : undefined
      if (session === undefined || session === null || typeof session.snapshotEvents !== 'function') {
        const sessions = ctx.get('sessions')
        if (sessions !== undefined && typeof sessions.get === 'function') {
          const rec = sessions.get(agent.id)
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
      const texts = []
      for (const ev of events.slice(-40)) {
        const t = eventText(ev)
        if (t !== '') texts.push(t)
      }
      const result = texts.join('\n').slice(-4000)
      diagHistory(agent, '读到 ' + events.length + ' 条历史事件 / ' + result.length + ' 字对话文本（相关性/隐式引用生效）')
      return result
    } catch (err) {
      diagHistory(agent, '读历史异常：' + String(err && err.message ? err.message : err))
      return ''
    }
  }

  /** 隐式引用：最近历史出现 [id] 就刷新该条目 lastUsed（只改内存缓存，随下次工具落盘，避免每次装配写文件）。 */
  function implicitTouch(state, file, ctxText) {
    if (ctxText === '') return
    const turn = Math.max(1, currentTurn(file))
    for (const entry of state.entries) {
      if (entry.archived || entry.done || entry.lock) continue
      if (ctxText.includes('[' + entry.id + ']')) entry.lastUsed = turn
    }
  }

  /** I/O 异常限频告警（每文件 30s 一次），避免静默把故障当成空记忆。 */
  const ioWarned = new Map()
  function ioWarn(file, err) {
    const now = Date.now()
    if (now - (ioWarned.get(file) || 0) < 30000) return
    ioWarned.set(file, now)
    log('warn', 'dsh-agent-md: 记忆文件 I/O 异常（' + (err && err.code ? err.code : '未知') + '）：' + file)
  }

  function readState(file) {
    let stat
    try {
      stat = statSync(file)
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        cache.delete(file)
        return emptyState()
      }
      ioWarn(file, err)
      throw new Error('读取记忆文件失败（' + (err && err.code) + '），为避免覆盖旧内容已中止：' + file)
    }
    const hit = cache.get(file)
    if (hit !== undefined && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
      // 缓存命中也恢复轮次基线 + 刷新 LRU 位置（修 R3：turns 被淘汰后不再把 turn 写回 0）。
      if (!turns.has(file) && hit.state.turn > 0) { turns.set(file, hit.state.turn); boundMap(turns, MAX_TURN_FILES) }
      cache.delete(file)
      cache.set(file, hit)
      return hit.state
    }
    let text = ''
    try {
      text = readFileSync(file, 'utf8')
    } catch (err) {
      if (err && err.code === 'ENOENT') return emptyState()
      ioWarn(file, err)
      throw new Error('读取记忆文件失败（' + (err && err.code) + '），为避免覆盖旧内容已中止：' + file)
    }
    const state = parse(text)
    // 轮次钟懒持久化：首次读到该文件时，用文件里的 turn 标记恢复基线（跨重启续计）。
    if (!turns.has(file) && state.turn > 0) { turns.set(file, state.turn); boundMap(turns, MAX_TURN_FILES) }
    cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, state })
    boundMap(cache, MAX_CACHE_FILES)
    return state
  }

  function saveState(file, state) {
    state.turn = Math.max(state.turn || 0, currentTurn(file))
    const text = serialize(state)
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = file + '.' + randomBytes(4).toString('hex') + '.tmp'
      writeFileSync(tmp, text, 'utf8')
      renameSync(tmp, file)
    } finally {
      cache.delete(file)
    }
  }

  function newId(entries) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const id = randomBytes(2).toString('hex')
      if (!entries.some((entry) => entry.id === id)) return id
    }
    return randomBytes(3).toString('hex')
  }

  // ---- 会话目录 -----------------------------------------------------------

  function cwdOf(agent) {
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
      const session = sessions.get(agent.id)
      const cwd = session === undefined || session === null ? undefined : session.header?.cwd
      return typeof cwd === 'string' ? cwd.trim() : ''
    } catch {
      return ''
    }
  }

  // ---- 工具 ---------------------------------------------------------------

  function toolContext(exec, scope) {
    const agent = exec === undefined || exec === null ? undefined : exec.agent
    const cwd = agent === undefined ? '' : cwdOf(agent)
    if (cwd === '') return { cwd: '', file: '' }
    const file = scope === 'project' ? projectFile(cwd) : memoryFile(cwd, sessionKey(agent))
    return { cwd, file }
  }

  const TOOL_OUTPUT = {
    schema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        message: { type: 'string' },
      },
      required: ['message'],
      additionalProperties: true,
    },
    render: (_args, value) => [
      { type: 'text', text: typeof value.message === 'string' ? value.message : '（无输出）' },
    ],
  }

  const DEFINITIONS = [
    {
      name: 'agentmd_write',
      description:
        '把一条重要内容写进当前会话的 agent.md。kind=fact（事实/约束/偏好/决定）或 task（任务/要求）。weight 必填（1–3）：影响正确性且不可重查=3（必须附 reason 一行理由），影响风格或次要=2，备忘=1；不再默认 3。写 task 必须给 acceptance（验收标准），否则拒绝。用户明确说重要/禁止的条目可传 lock=true 锁定（模型只能升权不能降权）。写入前先看注入内容，同一件事用 agentmd_update 修改而不是重复新增。',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['fact', 'task'], description: 'fact=事实/约束，task=任务/要求' },
          text: { type: 'string', description: '要记住的内容，一两句话，能独立读懂' },
          weight: { type: 'integer', enum: [1, 2, 3], description: '重要程度，必填：3 最重要（需附 reason），2 次要，1 备忘' },
          reason: { type: 'string', description: 'weight=3 时必填：一行理由，为什么影响正确性、为什么不可重查' },
          acceptance: { type: 'string', description: '验收标准（kind=task 时必填）：写清"什么现象出现算完成"' },
          lock: { type: 'boolean', description: '锁定（用户锚点）：true 后模型只能升权不能降权，解锁需用户手改文件' },
          scope: { type: 'string', enum: ['session', 'project'], description: '记忆层：session=本会话（默认），project=跨会话项目共识（只记事实/约束/决定）' },
        },
        required: ['kind', 'text', 'weight'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        const input = args !== null && typeof args === 'object' ? args : {}
        // 单行字段校验：换行会破坏记忆文件结构（P1-1）。
        for (const [k, v] of [['text', input.text], ['reason', input.reason], ['acceptance', input.acceptance]]) {
          if (typeof v === 'string') { const p = singleLineProblem(v, k); if (p !== undefined) return { ok: false, message: p } }
        }
        const kind = input.kind === 'task' ? 'task' : 'fact'
        if (input.scope === 'project' && kind === 'task') {
          return { ok: false, message: '项目共识层（project.md）只记事实/约束/决定；任务请写在会话层（scope=session）。' }
        }
        const text = typeof input.text === 'string' ? input.text.trim() : ''
        if (text === '') return { ok: false, message: 'text 不能为空。' }
        if (text.length > MAX_TEXT) {
          return { ok: false, message: `text 太长（${text.length} 字），请压缩到 ${MAX_TEXT} 字以内。` }
        }
        const acceptance = typeof input.acceptance === 'string' ? input.acceptance.trim() : ''
        if (kind === 'task' && acceptance === '') {
          return { ok: false, message: '写任务必须提供 acceptance（验收标准）：写清"什么现象出现算完成"，否则这条任务无法判定是否完成。' }
        }
        if (acceptance.length > MAX_ACCEPTANCE) {
          return { ok: false, message: `acceptance 太长（${acceptance.length} 字），请压缩到 ${MAX_ACCEPTANCE} 字以内。` }
        }
        const weight = input.weight
        if (!Number.isInteger(weight) || weight < 1 || weight > 3) {
          return { ok: false, message: 'weight 必填且为 1–3 的整数：影响正确性且不可重查=3，影响风格或次要=2，备忘=1。不再默认 3，请显式选择。' }
        }
        const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
        if (weight === 3 && reason.length < 4) {
          return { ok: false, message: 'weight=3 必须附 reason（一行理由）：说明为什么影响正确性、为什么不可重查。写不出就降为 2。' }
        }
        if (reason.length > MAX_REASON) {
          return { ok: false, message: `reason 太长（${reason.length} 字），请压缩到 ${MAX_REASON} 字以内。` }
        }
        const { cwd, file } = toolContext(exec, input.scope)
        if (cwd === '') return { ok: false, message: '拿不到当前会话的工作目录，无法定位记忆文件。' }
        return withFileLock(file, () => {
          const state = readState(file)
          const id = newId(state.entries)
          const lock = input.lock === true
          state.entries.push({
            id,
            kind,
            text,
            weight,
            done: false,
            archived: false,
            acceptance: kind === 'task' ? acceptance : '',
            evidence: '',
            reason,
            lock,
            uses: 0,
            lastUsed: Math.max(1, currentTurn(file)),
            continuation: [],
          })
          saveState(file, state)
          return {
            ok: true,
            message: `已写入${kind === 'task' ? '任务（含验收标准）' : '事实'} [${id}]（权重 ${weight}${lock ? '，已锁定' : ''}${weight === 3 ? '，附理由' : ''}）→ ${file}`,
          }
        })
      },
    },
    {
      name: 'agentmd_update',
      description:
        '按 id 修改条目：改写内容、补验收/理由、调整权重、标记完成、锁定/归档。标 done=true 必须给可核对 evidence（自述会被拒），并自动降权到 1（锁定条目除外）。lock=true 锁定（模型只能升权不能降权）；解锁需用户手改文件，工具拒绝 lock=false。archive=true 归档（不再注入、可恢复），archive=false 恢复。标完成前自检：用户来验收会看到什么？能证明验收标准吗？还有没做完的吗？',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '条目 id（注入内容里方括号中的短串）' },
          text: { type: 'string', description: '新的内容（可选）' },
          acceptance: { type: 'string', description: '验收标准（可选，给旧任务补上）' },
          reason: { type: 'string', description: 'w3 理由（可选，补充或修改）' },
          weight: { type: 'integer', enum: [1, 2, 3], description: '新权重（可选；锁定条目只能升不能降；done=true 且不传时自动降 1）' },
          done: { type: 'boolean', description: '是否已完成（可选；true 时必须给 evidence）' },
          evidence: { type: 'string', description: '完成证据（done=true 时必填）：写"做了什么 → 看到什么"' },
          lock: { type: 'boolean', description: 'true=锁定（用户锚点）；false 会被拒绝，解锁请用户手改文件' },
          archive: { type: 'boolean', description: '归档（true=不再注入但可恢复；false=恢复）。归档前会要求已有完成证据' },
          scope: { type: 'string', enum: ['session', 'project'], description: '记忆层：session（默认）或 project' },
          verify: { type: 'object', description: '真实验收命令（需配置 allowVerify=true）：{command, args}。done=true 时执行，exit 0 才算完成，输出自动作为证据。', properties: { command: { type: 'string', description: '白名单里的裸命令名，如 npm/node/git' }, args: { type: 'array', items: { type: 'string' }, description: '命令参数（无 shell）' } }, required: ['command'], additionalProperties: false },
        },
        required: ['id'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        const input = args !== null && typeof args === 'object' ? args : {}
        const id = typeof input.id === 'string' ? input.id.trim().toLowerCase() : ''
        if (id === '') return { ok: false, message: 'id 不能为空。' }
        // 单行字段校验：换行会破坏记忆文件结构（P1-1）。
        for (const [k, v] of [['text', input.text], ['acceptance', input.acceptance], ['reason', input.reason], ['evidence', input.evidence]]) {
          if (typeof v === 'string') { const p = singleLineProblem(v, k); if (p !== undefined) return { ok: false, message: p } }
        }
        const { cwd, file } = toolContext(exec, input.scope)
        if (cwd === '') return { ok: false, message: '拿不到当前会话的工作目录。' }
        // 执行命令前先确认条目存在，避免无效调用触发命令副作用（P2-2）。
        const preEntry = readState(file).entries.find((item) => item.id === id)
        if (preEntry === undefined) {
          return { ok: false, message: `没有 id 为 ${id} 的条目。用 agentmd_read 查看现有 id。` }
        }
        // 真实验收命令（可选）：在锁外执行，避免长时间命令占用文件锁。
        let verifiedEvidence = ''
        let fingerprint = ''
        if (input.verify !== undefined) {
          if (input.done !== true) return { ok: false, message: 'verify 需配合 done=true：先跑命令，exit 0 才标完成。' }
          fingerprint = preEntry.text + '\u0000' + preEntry.acceptance
          const vr = await runVerify(input.verify, cwd)
          if (!vr.ok) return { ok: false, message: vr.message }
          verifiedEvidence = vr.evidence
        }
        return withFileLock(file, () => {
          const state = cloneState(readState(file))
          const entry = state.entries.find((item) => item.id === id)
          if (entry === undefined) {
            return { ok: false, message: `没有 id 为 ${id} 的条目。用 agentmd_read 查看现有 id。` }
          }
          // 并发窗口：验收期间内容/验收标准被改 → 旧证据不再对应，拒绝（P2-2）。
          if (input.verify !== undefined && entry.text + '\u0000' + entry.acceptance !== fingerprint) {
            return { ok: false, message: '验收命令执行期间该任务的内容或验收标准被修改，旧证据已不对应。请重新验收。' }
          }
          if (typeof input.text === 'string' && input.text.trim() !== '') {
            if (input.text.trim().length > MAX_TEXT) {
              return { ok: false, message: `text 太长，请压缩到 ${MAX_TEXT} 字以内。` }
            }
            entry.text = input.text.trim()
          }
          if (typeof input.acceptance === 'string' && input.acceptance.trim() !== '') {
            if (input.acceptance.trim().length > MAX_ACCEPTANCE) {
              return { ok: false, message: `acceptance 太长，请压缩到 ${MAX_ACCEPTANCE} 字以内。` }
            }
            entry.acceptance = input.acceptance.trim()
          }
          if (typeof input.reason === 'string' && input.reason.trim() !== '') {
            if (input.reason.trim().length > MAX_REASON) {
              return { ok: false, message: `reason 太长，请压缩到 ${MAX_REASON} 字以内。` }
            }
            entry.reason = input.reason.trim()
          }
          // 锁定先处理：lock=true 上锁；lock=false 拒绝（解锁只能用户手改文件）。
          if (typeof input.lock === 'boolean') {
            if (input.lock) {
              entry.lock = true
            } else {
              return { ok: false, message: '解锁请用户手动编辑文件移除 lock 标记；工具不允许模型自行解锁。' }
            }
          }
          const evidence = verifiedEvidence !== '' ? verifiedEvidence : (typeof input.evidence === 'string' ? input.evidence.trim() : '')
          if (evidence.length > MAX_EVIDENCE) {
            return { ok: false, message: `evidence 太长，请压缩到 ${MAX_EVIDENCE} 字以内。` }
          }
          if (evidence !== '') entry.evidence = evidence
          if (input.weight !== undefined) {
            const nw = clampWeight(input.weight)
            if (entry.lock && nw < entry.weight) {
              return { ok: false, message: `已锁定条目只能升权不能降权（当前 w${entry.weight}）。确需降权请用户手动编辑文件移除 lock。` }
            }
            entry.weight = nw
          }
          if (typeof input.done === 'boolean' && input.done) {
            const problem = checkEvidence(entry.evidence)
            if (problem !== undefined) return { ok: false, message: problem }
            entry.done = true
            // 完成即降权；锁定条目豁免；结论仍被依赖时由调用方显式传 weight=2 覆盖。
            if (input.weight === undefined && !entry.lock) entry.weight = 1
          } else if (typeof input.done === 'boolean') {
            entry.done = input.done
          }
          if (typeof input.archive === 'boolean') {
            if (input.archive && !entry.done) {
              const problem = checkEvidence(entry.evidence)
              if (problem !== undefined) {
                return { ok: false, message: '归档前先确认完成：' + problem + ' 如果确实做完了，先 done=true 并给出证据再归档。' }
              }
              entry.done = true
              if (!entry.lock && entry.weight > 1) entry.weight = 1
            }
            entry.archived = input.archive
          }
          // 终态校验：w3 必须附 reason，覆盖 w2→w3 等状态迁移（P2-1）。
          if (entry.weight === 3 && entry.reason.trim().length < 4) {
            return { ok: false, message: 'w3 条目必须附 reason（一行理由，≥4 字）：为什么影响正确性、为什么不可重查。请在本次 update 提供 reason，或降为 w2。' }
          }
          saveState(file, state)
          return {
            ok: true,
            message: `已更新 [${id}]：权重 ${entry.weight}${entry.lock ? '，🔒锁定' : ''}${entry.done ? '，已完成（附证据）' : ''}${entry.archived ? '，已归档（不注入，可恢复）' : ''}`,
          }
        })
      },
    },
    {
      name: 'agentmd_forget',
      description:
        '按 id 从 agent.md 删除一条已经过时、被推翻或不再相关的条目。仍在起作用的结论建议先降权（agentmd_update weight=1）或归档，而不是直接删。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '条目 id' },
          scope: { type: 'string', enum: ['session', 'project'], description: '记忆层：session（默认）或 project' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        const input = args !== null && typeof args === 'object' ? args : {}
        const id = typeof input.id === 'string' ? input.id.trim().toLowerCase() : ''
        if (id === '') return { ok: false, message: 'id 不能为空。' }
        const { cwd, file } = toolContext(exec, input.scope)
        if (cwd === '') return { ok: false, message: '拿不到当前会话的工作目录。' }
        return withFileLock(file, () => {
          const state = readState(file)
          const index = state.entries.findIndex((item) => item.id === id)
          if (index < 0) return { ok: false, message: `没有 id 为 ${id} 的条目。` }
          const [removed] = state.entries.splice(index, 1)
          saveState(file, state)
          return { ok: true, message: `已删除 [${removed.id}]：${clip(removed.text, 60)}` }
        })
      },
    },
    {
      name: 'agentmd_read',
      description:
        '读取当前会话 agent.md 的全部条目（注入内容可能被截断或降权折叠，需要看全文、理由、锁定与引用记录时用它）。',
      parameters: { type: 'object', properties: { scope: { type: 'string', enum: ['session', 'project'], description: '记忆层：session（默认）或 project（跨会话项目共识）' } }, additionalProperties: false },
      async execute(args, exec) {
        const input = args !== null && typeof args === 'object' ? args : {}
        const { cwd, file } = toolContext(exec, input.scope)
        if (cwd === '') return { ok: false, message: '拿不到当前会话的工作目录。' }
        if (!existsSync(file)) {
          return { ok: true, message: `还没有 ${file}。需要时用 agentmd_write 创建。` }
        }
        const state = readState(file)
        return { ok: true, message: renderFull(state, file, currentTurn(file), decayTurns) }
      },
    },
    {
      name: 'agentmd_touch',
      description:
        '上报本轮实际引用/依赖了哪些记忆条目（传 ids 数组）。被引用的条目闲置降档会回升；长期不引用则注入时自动降档（🔒 锁定者豁免）。每轮用到记忆时调它，让权重由使用事实而非一次性自述决定。',
      parameters: {
        type: 'object',
        properties: {
          ids: { type: 'array', items: { type: 'string' }, description: '本轮用到的条目 id 列表' },
          scope: { type: 'string', enum: ['session', 'project'], description: '记忆层：session（默认）或 project' },
        },
        required: ['ids'],
        additionalProperties: false,
      },
      async execute(args, exec) {
        const input = args !== null && typeof args === 'object' ? args : {}
        const ids = Array.isArray(input.ids)
          ? input.ids.map((x) => (typeof x === 'string' ? x.trim().toLowerCase() : '')).filter((x) => x !== '')
          : []
        if (ids.length === 0) return { ok: false, message: 'ids 不能为空，传本轮用到的条目 id。' }
        const { cwd, file } = toolContext(exec, input.scope)
        if (cwd === '') return { ok: false, message: '拿不到当前会话的工作目录。' }
        return withFileLock(file, () => {
          const state = readState(file)
          const turn = Math.max(1, currentTurn(file))
          const touched = []
          for (const id of ids) {
            const entry = state.entries.find((item) => item.id === id)
            if (entry !== undefined) {
              entry.lastUsed = turn
              entry.uses = (entry.uses || 0) + 1
              touched.push(id)
            }
          }
          if (touched.length === 0) return { ok: false, message: '没有匹配的条目 id。用 agentmd_read 查看现有 id。' }
          saveState(file, state)
          return { ok: true, message: `已上报引用 [${touched.join(', ')}]（T${turn}），闲置降档回升。` }
        })
      },
    },
  ]

  ctx.inject(['tools'], (toolsCtx) => {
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

  function sectionFor(agent) {
    const cwd = cwdOf(agent)
    if (cwd === '') return ''
    const file = memoryFile(cwd, sessionKey(agent))
    try {
      // 先读文件恢复轮次基线，再推进——否则重启后首次装配会把持久化轮次重置为 1。
      const state = readState(file)
      // 子会话共享父文件：只有父会话的装配推进轮次钟，避免父+子重复计数加速降档。
      if (!isSubagent(agent)) bumpTurn(file)
      const ctxText = recentContext(agent)
      implicitTouch(state, file, ctxText)
      const projectBlock = renderProject(readState(projectFile(cwd)))
      const sepLen = projectBlock === '' ? 0 : 1
      const sessionBudget = maxChars > 0 ? Math.max(1, maxChars - projectBlock.length - sepLen) : 0
      const sessionText = renderInjection(state, file, sessionBudget, currentTurn(file), decayTurns, w3Limit, lockLimit, ctxText)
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

  function disarm(disposer) {
    if (typeof disposer === 'function') disposer()
    else if (disposer !== null && typeof disposer === 'object' && typeof disposer.dispose === 'function') disposer.dispose()
  }

  function install(agent) {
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

  function uninstall(agent) {
    if (agent === undefined || agent === null) return
    const disposer = installed.get(agent.id)
    installed.delete(agent.id)
    if (disposer !== undefined) disarm(disposer)
  }

  ctx.on('agent/created', (payload) => {
    install(payload === undefined || payload === null ? undefined : payload.agent)
  })
  ctx.on('agent/disposed', (payload) => {
    uninstall(payload === undefined || payload === null ? undefined : payload.agent)
  })

  // 插件加载时可能已经有 live agent（本会话就是）；systemPrompt 也可能晚于本插件
  // 出现，所以两处都补装，install 自身幂等。
  ctx.inject(['systemPrompt'], (promptCtx) => {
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