/**
 * 无 DSH 依赖的冒烟测试：用假 ctx 验证解析、五个工具、注入渲染、多会话隔离、
 * P0 权重加固（必填选档 / w3 理由 / 用户锁 / 引用反馈与闲置降档 / w3 稀缺提示），
 * v0.6 加固（fact 豁免 / w3 保底 / 锁稀缺 / 续行不漂移 / 轮次持久化与父子去重 / 智能截断），
 * 以及 v0.7（双层 project.md 记忆 / 真实验收命令 / 相关性与隐式引用）。
 * 运行：node tools/smoke.mjs
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, name } from '../dist/legacy-index.js'
import { parse, serialize } from '../dist/format.js'

const dir = mkdtempSync(join(tmpdir(), 'dsh-agent-md-'))
const failures = []
const ok = (condition, label) => {
  if (!condition) failures.push(label)
  console.log((condition ? 'PASS ' : 'FAIL ') + label)
}

const registered = new Map()
const listeners = new Map()
const perAgent = new Map()

const headers = {
  'session-a': { id: 'session-a', cwd: dir },
  'session-b': { id: 'session-b', cwd: dir },
  'session-c': { id: 'session-c', cwd: dir, parentSession: 'session-a' },
}

let agents = []

function promptFor(agentId) {
  if (!perAgent.has(agentId)) perAgent.set(agentId, [])
  return {
    section(definition) {
      perAgent.get(agentId).push(definition)
      return () => {
        const list = perAgent.get(agentId)
        const at = list.indexOf(definition)
        if (at >= 0) list.splice(at, 1)
      }
    },
  }
}

function makeAgent(id) {
  return {
    id,
    session: { header: headers[id] },
    ctx: {
      get: (service) => (service === 'systemPrompt' ? promptFor(id) : ctx.get(service)),
      effect: (callback) => callback(),
    },
  }
}

const ctx = {
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  get(service) {
    if (service === 'tools') {
      return {
        register(definition) {
          registered.set(definition.name, definition)
          return () => registered.delete(definition.name)
        },
      }
    }
    if (service === 'systemPrompt') return promptFor('__global__')
    if (service === 'sessions') {
      return { get: (id) => (headers[id] === undefined ? undefined : { header: headers[id] }) }
    }
    if (service === 'agents') return { list: () => agents }
    return undefined
  },
  inject(_deps, callback) { callback(ctx) },
  on(event, handler) { listeners.set(event, handler); return () => listeners.delete(event) },
  effect(callback) { return callback() },
}

agents = [makeAgent('session-a'), makeAgent('session-b'), makeAgent('session-c')]
apply(ctx, {})

const agentA = agents[0]
const agentB = agents[1]
const agentC = agents[2]
const call = async (tool, args, agent) => registered.get(tool).execute(args, { agent })
const memoryText = (agentId) =>
  perAgent.get(agentId).find((section) => section.name === 'agent-md-memory').text()
const advance = (agentId, n) => { for (let i = 0; i < n; i++) memoryText(agentId) }
const lineFor = (text, id) => text.split('\n').find((l) => l.includes('[' + id + ']')) || ''
const idOf = (result) => /\[([0-9a-z]+)\]/.exec(result.message)[1]

const fileA = join(dir, '.agentmd', 'session-session-a.md')
const fileB = join(dir, '.agentmd', 'session-session-b.md')

ok(name === 'dsh-agent-md', '插件 name 导出正确')
ok(registered.size === 5, '注册了 5 个工具（' + [...registered.keys()].join(', ') + '）')
ok(perAgent.get('session-a').length === 2, '每个会话装了 2 个 section')
ok(listeners.has('agent/created'), '监听了 agent/created')

// ---- 任务必须有验收标准 ---------------------------------------------------
let result = await call('agentmd_write', { kind: 'task', text: '把评测集扩到 30 条', weight: 2 }, agentA)
ok(result.ok === false, '任务缺 acceptance 被拒绝')

result = await call('agentmd_write', { kind: 'task', text: '把评测集扩到 30 条', weight: 2, acceptance: 'data/eval.jsonl 行数 = 30 且 npm test 通过' }, agentA)
ok(result.ok === true, '任务带 acceptance 写入成功')
const taskId = idOf(result)

ok(existsSync(fileA), '文件落在 .agentmd/session-a.md')
ok(!existsSync(fileB), '会话 B 的文件还没被创建')
ok(readFileSync(fileA, 'utf8').includes('验收：data/eval.jsonl 行数 = 30'), '文件里写了验收行')

// ---- 会话隔离 -------------------------------------------------------------
ok(memoryText('session-a').includes('把评测集扩到 30 条'), '会话 A 的注入里看到自己的任务')
ok(!memoryText('session-b').includes('把评测集扩到 30 条'), '会话 B 的注入里看不到 A 的任务')

result = await call('agentmd_write', { kind: 'fact', text: 'B 会话的独立约束', weight: 2 }, agentB)
ok(result.ok === true, '会话 B 写入成功')
ok(memoryText('session-b').includes('B 会话的独立约束'), 'B 注入里有自己的内容')
ok(!memoryText('session-a').includes('B 会话的独立约束'), 'A 注入里看不到 B 的内容')

// ---- 子会话跟随父会话 -----------------------------------------------------
result = await call('agentmd_write', { kind: 'fact', text: '子会话写的内容', weight: 2 }, agentC)
ok(result.ok === true, '子会话写入成功')
ok(memoryText('session-a').includes('子会话写的内容'), '子会话内容出现在父会话（session-a）里')
ok(!existsSync(join(dir, '.agentmd', 'session-session-c.md')), '子会话没有自己的独立文件')

// ---- done 必须有证据，且自动降权 ------------------------------------------
result = await call('agentmd_update', { id: taskId, done: true }, agentA)
ok(result.ok === false, 'done 缺 evidence 被拒绝')
result = await call('agentmd_update', { id: taskId, done: true, evidence: '我改好了' }, agentA)
ok(result.ok === false && result.message.includes('自述'), '自述型证据被拒绝：' + result.message)
result = await call('agentmd_update', { id: taskId, done: true, evidence: 'wc -l data/eval.jsonl = 30；npm test 21 passed' }, agentA)
ok(result.ok === true && result.message.includes('权重 1'), 'done 带证据成功并自动降权')
ok(memoryText('session-a').includes('已完成 1 条'), '注入里已完成条目折叠')

// ---- 归档：不注入但可恢复 -------------------------------------------------
result = await call('agentmd_update', { id: taskId, archive: true }, agentA)
ok(result.ok === true, '归档成功')
ok(!memoryText('session-a').includes('把评测集扩到 30 条'), '归档条目不出现在注入里')
result = await call('agentmd_read', {}, agentA)
ok(result.message.includes('归档'), 'agentmd_read 里有归档区')
ok(result.message.includes('把评测集扩到 30 条'), '归档条目仍可查')
result = await call('agentmd_update', { id: taskId, archive: false }, agentA)
ok(result.ok === true, '恢复归档成功')
ok(memoryText('session-a').includes('已完成 1 条'), '恢复后回到注入')

result = await call('agentmd_write', { kind: 'task', text: '未完成任务', weight: 2, acceptance: '完成' }, agentA)
const pendingId = idOf(result)
result = await call('agentmd_update', { id: pendingId, archive: true }, agentA)
ok(result.ok === false, '未完成且无证据的条目归档被拒绝')

// ---- 不再有注入字数上限 ---------------------------------------------------
await call('agentmd_write', { kind: 'fact', text: '很长的事实'.repeat(300), weight: 2 }, agentA)
const injected = memoryText('session-a')
ok(!injected.includes('已达配置的注入上限'), '默认不截断注入')
ok(injected.includes('很长的事实很长的事实'), '长内容完整进入注入')

// ---- 旧格式（无验收）任务显示 ⚠；未跟踪引用的旧条目不降档 ------------------
mkdirSync(join(dir, '.agentmd'), { recursive: true })
writeFileSync(fileB, '# agent.md · 项目记忆\n\n<!-- dsh-agent-md:managed v1 -->\n\n## 事实与约束\n\n- 旧式事实 <!--m:beef w2-->\n- 旧式高权重事实 <!--m:dead w3-->\n\n## 任务\n\n- [ ] 无验收的旧任务 <!--m:cafe w2-->\n')
ok(memoryText('session-b').includes('⚠ 未定验收'), '旧任务在注入里显示 ⚠ 未定验收')
advance('session-b', 16)
const legacyInjected = memoryText('session-b')
ok(legacyInjected.includes('旧式高权重事实'), '旧式 w3 事实仍在注入里')
ok(!legacyInjected.includes('↓'), '未跟踪引用的旧条目不被闲置降档')

// ---- 删除、手写保护、read ------------------------------------------------
result = await call('agentmd_forget', { id: 'beef' }, agentB)
ok(result.ok === true, '删除事实成功')
result = await call('agentmd_forget', { id: 'nope' }, agentB)
ok(result.ok === false, '不存在的 id 报错')

await call('agentmd_write', { kind: 'fact', text: '手写保护测试', weight: 2 }, agentB)
const textB = readFileSync(fileB, 'utf8')
writeFileSync(fileB, textB + '\n## 手写笔记\n\n这一行用户手写，不能丢。\n')
await call('agentmd_write', { kind: 'fact', text: '新的一条', weight: 2 }, agentB)
ok(readFileSync(fileB, 'utf8').includes('这一行用户手写，不能丢。'), '写入后手写内容仍保留')

result = await call('agentmd_read', {}, agentB)
ok(result.ok === true && result.message.includes('新的一条'), 'agentmd_read 返回本会话条目')
ok(!result.message.includes('把评测集扩到 30 条'), 'agentmd_read 不串会话')

// ---- acceptance 长度限制 --------------------------------------------------
result = await call('agentmd_write', { kind: 'task', text: '超长验收', weight: 2, acceptance: 'x'.repeat(600) }, agentA)
ok(result.ok === false, '超长 acceptance 被拒绝')

// ==== P0 权重加固 =========================================================

// ---- 权重必填 + w3 理由 ---------------------------------------------------
result = await call('agentmd_write', { kind: 'fact', text: '没给权重' }, agentA)
ok(result.ok === false, '缺 weight 被拒绝（不再默认 3）')
result = await call('agentmd_write', { kind: 'fact', text: '高权重没理由', weight: 3 }, agentA)
ok(result.ok === false && result.message.includes('reason'), 'w3 缺 reason 被拒绝')
result = await call('agentmd_write', { kind: 'fact', text: '禁止新增三方依赖', weight: 3, reason: '影响正确性且无法从仓库重查的用户硬约束' }, agentA)
ok(result.ok === true, 'w3 带 reason 写入成功')
const w3Id = idOf(result)
ok(readFileSync(fileA, 'utf8').includes('理由：影响正确性'), '文件里写了理由行')

// ---- 用户锁 ---------------------------------------------------------------
result = await call('agentmd_update', { id: w3Id, lock: true }, agentA)
ok(result.ok === true && result.message.includes('锁定'), 'lock=true 上锁成功')
result = await call('agentmd_update', { id: w3Id, weight: 1 }, agentA)
ok(result.ok === false && result.message.includes('只能升权'), '锁定条目降权被拒绝')
result = await call('agentmd_update', { id: w3Id, weight: 3 }, agentA)
ok(result.ok === true, '锁定条目维持/升权允许')
// N1 后 fact 不能标 done；用锁定 task 验证"done 不自动降权"
result = await call('agentmd_write', { kind: 'task', text: '锁定完成任务', weight: 3, reason: '影响正确性且不可重查', acceptance: 'npm test 通过', lock: true }, agentA)
const lockTaskId = idOf(result)
result = await call('agentmd_update', { id: lockTaskId, done: true, evidence: 'npm test → 37 passed' }, agentA)
ok(result.ok === true && result.message.includes('权重 3'), '锁定条目 done 不自动降权')
result = await call('agentmd_update', { id: w3Id, lock: false }, agentA)
ok(result.ok === false && result.message.includes('手动编辑'), '工具拒绝模型自行解锁')
ok(readFileSync(fileA, 'utf8').includes('w3 lock'), '文件元数据写了 lock 标记')

// ---- 手改 lock 同样受保护 -------------------------------------------------
result = await call('agentmd_write', { kind: 'fact', text: '手改锁定测试', weight: 2 }, agentA)
const handId = idOf(result)
let rawA = readFileSync(fileA, 'utf8')
rawA = rawA.replace(new RegExp('(<!--m:' + handId + ' w2)([^>]*-->)'), '$1 lock$2')
writeFileSync(fileA, rawA)
result = await call('agentmd_update', { id: handId, weight: 1 }, agentA)
ok(result.ok === false, '用户手改的 lock 同样阻止降权')

// ---- 引用反馈：闲置降档 + touch 回升 --------------------------------------
result = await call('agentmd_write', { kind: 'task', text: '会被闲置降档的任务', weight: 3, reason: '测试用高权重任务，验证闲置降档', acceptance: '注入出现 ↓ 且 touch 后回升' }, agentA)
const decayId = idOf(result)
advance('session-a', 16)
let injA = memoryText('session-a')
ok(lineFor(injA, decayId).includes('↓'), '长期未引用的 w3 条目注入里显示闲置降档 ↓')
result = await call('agentmd_touch', { ids: [decayId] }, agentA)
ok(result.ok === true, 'agentmd_touch 上报引用成功')
injA = memoryText('session-a')
ok(!lineFor(injA, decayId).includes('↓'), '被引用后降档回升（↓ 消失）')
result = await call('agentmd_touch', { ids: [] }, agentA)
ok(result.ok === false, 'touch 空 ids 被拒绝')
result = await call('agentmd_touch', { ids: ['nope'] }, agentA)
ok(result.ok === false, 'touch 未知 id 被拒绝')
result = await call('agentmd_read', {}, agentA)
ok(result.message.includes('引用：'), 'agentmd_read 显示引用记录')

// ---- w3 稀缺提示 ----------------------------------------------------------
for (let i = 0; i < 5; i++) {
  await call('agentmd_write', { kind: 'fact', text: '稀缺测试事实' + i, weight: 3, reason: '测试稀缺提示用的高权重事实' }, agentA)
}
ok(memoryText('session-a').includes('⚠ w3 条目'), 'w3 过多时注入出现稀缺重评提示')

// ---- #1 回归：update 拒绝不得污染缓存 / 不得落盘 --------------------------
result = await call('agentmd_write', { kind: 'fact', text: '缓存污染回归', weight: 2 }, agentA)
const bugId = idOf(result)
result = await call('agentmd_update', { id: bugId, text: '被拒的改动', weight: 1, done: true }, agentA)
ok(result.ok === false, '缺证据的 update 被拒绝（text/weight 已先改）')
result = await call('agentmd_read', {}, agentA)
ok(lineFor(result.message, bugId).includes('w2'), '拒绝后即时 read 仍显示原权重（缓存未污染）')
ok(!result.message.includes('被拒的改动'), '拒绝后即时 read 不含被拒的 text')
await call('agentmd_write', { kind: 'fact', text: '触发落盘', weight: 1 }, agentA)
const rawBug = readFileSync(fileA, 'utf8')
ok(!rawBug.includes('被拒的改动'), '被拒的 text 没有随后续写入落盘')
ok(!lineFor(rawBug, bugId).includes('w1'), '被拒的 weight 没有随后续写入落盘')


// ==== v0.6 反馈加固 =======================================================

// ---- fact 豁免闲置降档 ----------------------------------------------------
result = await call('agentmd_write', { kind: 'fact', text: '豁免闲置的事实约束', weight: 3, reason: '约束长期有效，不应因闲置降档' }, agentA)
const exemptId = idOf(result)
advance('session-a', 30)
ok(!lineFor(memoryText('session-a'), exemptId).includes('↓'), 'fact 条目豁免闲置降档（约束长期有效）')

// ---- w3 任务降档保底 2 ----------------------------------------------------
result = await call('agentmd_write', { kind: 'task', text: '降档保底的高权重任务', weight: 3, reason: '影响正确性的任务，验证降档下限', acceptance: 'read 显示有效档位=2' }, agentA)
const floorId = idOf(result)
advance('session-a', 40)
ok(lineFor(memoryText('session-a'), floorId).includes('↓'), 'w3 任务长期闲置仍显示 ↓')
result = await call('agentmd_read', {}, agentA)
ok(lineFor(result.message, floorId).includes('→有效2'), 'w3 任务最多降到 2（保底不沉底）')

// ---- 锁稀缺提示 -----------------------------------------------------------
for (let i = 0; i < 9; i++) {
  await call('agentmd_write', { kind: 'fact', text: '锁稀缺测试' + i, weight: 2, lock: true }, agentA)
}
ok(memoryText('session-a').includes('⚠ 锁定条目'), '锁定过多时注入出现重评提示')

// ---- 条目续行不漂移 -------------------------------------------------------
let rawB2 = readFileSync(fileB, 'utf8')
rawB2 = rawB2.replace('- 旧式高权重事实 <!--m:dead w3-->', '- 旧式高权重事实 <!--m:dead w3-->\n  这是条目下的续行细节，不能漂进手写笔记。')
writeFileSync(fileB, rawB2)
await call('agentmd_write', { kind: 'fact', text: '触发续行落盘', weight: 1 }, agentB)
const afterB = readFileSync(fileB, 'utf8')
const contIdx = afterB.indexOf('这是条目下的续行细节')
const noteIdx = afterB.indexOf('## 手写笔记')
ok(contIdx > afterB.indexOf('<!--m:dead') && contIdx < noteIdx, '续行留在所属条目下（手写笔记段之前）')
ok(!afterB.slice(noteIdx).includes('这是条目下的续行细节'), '续行没有漂进手写笔记段')
result = await call('agentmd_read', {}, agentB)
ok(result.message.includes('这是条目下的续行细节'), 'agentmd_read 能看到续行')

// ==== v0.6 轮次钟 =========================================================

const tOf = (r) => Number(/T(\d+)/.exec(r.message)[1])

// ---- 父子会话轮次去重 -----------------------------------------------------
const t0 = tOf(await call('agentmd_touch', { ids: [w3Id] }, agentA))
memoryText('session-c')
memoryText('session-c')
const t1 = tOf(await call('agentmd_touch', { ids: [w3Id] }, agentA))
ok(t1 === t0, '子会话装配不推进父文件轮次钟')
memoryText('session-a')
const t2 = tOf(await call('agentmd_touch', { ids: [w3Id] }, agentA))
ok(t2 === t0 + 1, '父会话装配正常推进轮次')

// ---- 轮次标记落盘 + 重启恢复基线 ------------------------------------------
ok(/<!--\s*dsh-agent-md:turn\s+\d+\s*-->/.test(readFileSync(fileA, 'utf8')), '文件里写了 turn 标记')

function makeHarness(cfg, cwd, sessionId, events) {
  const reg = new Map()
  const per = new Map()
  const hdr = { id: sessionId, cwd }
  const prompt = () => {
    if (!per.has(sessionId)) per.set(sessionId, [])
    return {
      section(d) {
        per.get(sessionId).push(d)
        return () => {
          const list = per.get(sessionId)
          const at = list.indexOf(d)
          if (at >= 0) list.splice(at, 1)
        }
      },
    }
  }
  const hctx = {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    get(sv) {
      if (sv === 'tools') return { register(d) { reg.set(d.name, d); return () => reg.delete(d.name) } }
      if (sv === 'systemPrompt') return prompt()
      if (sv === 'sessions') return { get: (id) => (id === sessionId ? { header: hdr, snapshotEvents: () => (Array.isArray(events) ? events : []) } : undefined) }
      if (sv === 'agents') return { list: () => [hagent] }
      return undefined
    },
    inject(_d, cb) { cb(hctx) },
    on() { return () => {} },
    effect(cb) { return cb() },
  }
  const hagent = {
    id: sessionId,
    session: { header: hdr, snapshotEvents: () => (Array.isArray(events) ? events : []) },
    ctx: {
      get: (sv) => (sv === 'systemPrompt' ? prompt() : hctx.get(sv)),
      effect: (cb) => cb(),
    },
  }
  apply(hctx, cfg)
  return {
    call: (tool, args) => reg.get(tool).execute(args, { agent: hagent }),
    mem: () => per.get(sessionId).find((x) => x.name === 'agent-md-memory').text(),
  }
}

const reload = makeHarness({}, dir, 'session-a')
const tReload = tOf(await reload.call('agentmd_touch', { ids: [w3Id] }))
ok(tReload === t2 && t2 > 30, '重启后从文件恢复轮次基线（T' + tReload + '）')

// ==== v0.6 智能截断（独立 ctx） ============================================
const truncDir = mkdtempSync(join(tmpdir(), 'dsh-agent-md-trunc-'))
const trunc = makeHarness({ maxPromptChars: 520 }, truncDir, 'trunc-a')
await trunc.call('agentmd_write', { kind: 'fact', text: '高权重约束'.repeat(60), weight: 3, reason: '影响正确性且不可重查的硬约束' })
await trunc.call('agentmd_write', { kind: 'fact', text: '低权重备忘'.repeat(60), weight: 1 })
let tt = trunc.mem()
ok(tt.length <= 520, '智能截断后注入在上限内（' + tt.length + '）')
ok(tt.includes('高权重约束'.repeat(60)), 'w3 内容截断后仍完整')
ok(!tt.includes('低权重备忘'), '低档（w1）条目先被折叠')
ok(tt.includes('已折叠'), '折叠数量提示存在')
rmSync(truncDir, { recursive: true, force: true })

const trunc2Dir = mkdtempSync(join(tmpdir(), 'dsh-agent-md-trunc2-'))
const trunc2 = makeHarness({ maxPromptChars: 600 }, trunc2Dir, 'trunc-b')
await trunc2.call('agentmd_write', { kind: 'fact', text: '高权重约束'.repeat(50), weight: 3, reason: '影响正确性且不可重查的硬约束' })
await trunc2.call('agentmd_write', { kind: 'fact', text: '中权重细节'.repeat(60), weight: 2 })
await trunc2.call('agentmd_write', { kind: 'fact', text: '低权重备忘'.repeat(60), weight: 1 })
tt = trunc2.mem()
ok(tt.length <= 600, '三档齐全时仍在限内（' + tt.length + '）')
ok(tt.includes('高权重约束'.repeat(50)), 'w3 仍不被压缩')
ok(tt.includes('中权重细节') && !tt.includes('中权重细节'.repeat(60)), 'w2 文本被压缩（第 2 级）')
ok(!tt.includes('低权重备忘'), 'w1 仍被折叠')
rmSync(trunc2Dir, { recursive: true, force: true })

const tinyDir = mkdtempSync(join(tmpdir(), 'dsh-agent-md-tiny-'))
const tiny = makeHarness({ maxPromptChars: 200 }, tinyDir, 'tiny-a')
await tiny.call('agentmd_write', { kind: 'fact', text: '超长约束'.repeat(60), weight: 3, reason: '验证最终硬切兜底' })
const tinyText = tiny.mem()
ok(tinyText.includes('已达配置的注入上限'), '第 3 级仍超限则硬切兜底并提示')
ok(tinyText.length <= 260, '硬切长度受控（' + tinyText.length + '）')
rmSync(tinyDir, { recursive: true, force: true })


// ==== v0.7 双层记忆 =======================================================
const projFile = join(dir, '.agentmd', 'project.md')
result = await call('agentmd_write', { kind: 'fact', text: '项目全局禁止引入任何UI框架', weight: 3, reason: '跨会话的项目级硬约束', scope: 'project' }, agentA)
ok(result.ok === true, '写入项目共识层成功')
const projId = idOf(result)
ok(existsSync(projFile), 'project.md 落在共享目录')
ok(memoryText('session-a').includes('项目共识') && memoryText('session-a').includes('项目全局禁止引入任何UI框架'), 'A 注入含项目共识')
ok(memoryText('session-b').includes('项目全局禁止引入任何UI框架'), 'B 也看到同一项目共识（跨会话共享）')
result = await call('agentmd_write', { kind: 'task', text: '任务不该进项目层', weight: 2, acceptance: 'x', scope: 'project' }, agentA)
ok(result.ok === false, '项目层拒绝任务（只记事实）')
result = await call('agentmd_read', { scope: 'project' }, agentA)
ok(result.message.includes('项目全局禁止引入任何UI框架'), 'read scope=project 读项目层')
ok(!result.message.includes('把评测集扩到 30 条'), '项目层 read 不串会话任务')
result = await call('agentmd_forget', { id: projId, scope: 'project' }, agentB)
ok(result.ok === true, 'B 能删除项目共识（共享）')
ok(!memoryText('session-a').includes('项目全局禁止引入任何UI框架'), '删除后项目共识从 A 注入消失')

// ==== v0.7 真实验收命令 ===================================================
const vDir = mkdtempSync(join(tmpdir(), 'dsh-agent-md-verify-'))
const vOff = makeHarness({}, vDir, 'v-off')
let vr = await vOff.call('agentmd_write', { kind: 'task', text: '待验收任务', weight: 2, acceptance: '命令 exit 0' })
const vTaskId = idOf(vr)
vr = await vOff.call('agentmd_update', { id: vTaskId, done: true, verify: { command: 'node', args: ['-e', "console.log('ok')"] } })
ok(vr.ok === false && vr.message.includes('未启用'), 'allowVerify 未开启时 verify 被拒')
const vOn = makeHarness({ allowVerify: true }, vDir, 'v-on')
vr = await vOn.call('agentmd_write', { kind: 'task', text: '待真实验收任务', weight: 2, acceptance: 'node exit 0' })
const vOnId = idOf(vr)
vr = await vOn.call('agentmd_update', { id: vOnId, done: true, verify: { command: 'node', args: ['-e', "console.log('verified-ok')"] } })
ok(vr.ok === true, 'allowVerify 开启 + 命令 exit 0 → 完成成功')
vr = await vOn.call('agentmd_read', {})
ok(vr.message.includes('verified-ok'), '真实命令输出被写为证据')
vr = await vOn.call('agentmd_write', { kind: 'task', text: '会失败的任务', weight: 2, acceptance: 'exit 0' })
const vFailId = idOf(vr)
vr = await vOn.call('agentmd_update', { id: vFailId, done: true, verify: { command: 'node', args: ['-e', 'process.exit(3)'] } })
ok(vr.ok === false && vr.message.includes('exit 3'), '命令非零退出 → 拒绝完成')
vr = await vOn.call('agentmd_update', { id: vFailId, done: true, verify: { command: 'rm', args: ['-rf', '/'] } })
ok(vr.ok === false && vr.message.includes('允许列表'), '白名单外命令被拒（且不执行）')
vr = await vOn.call('agentmd_update', { id: vFailId, done: true, verify: { command: 'node; rm', args: [] } })
ok(vr.ok === false, '带 shell 语法的命令名被拒')
rmSync(vDir, { recursive: true, force: true })

// ==== v0.7 相关性与隐式引用 ===============================================
const rDir = mkdtempSync(join(tmpdir(), 'dsh-agent-md-rel-'))
const relEvents = [{ type: 'user/message', data: { content: [{ type: 'text', text: '记住，项目全局禁止引入任何UI框架，这是硬约束' }] } }]
const rel = makeHarness({}, rDir, 'rel-a', relEvents)
let rr = await rel.call('agentmd_write', { kind: 'fact', text: '项目全局禁止引入任何UI框架', weight: 2 })
const relHotId = idOf(rr)
rr = await rel.call('agentmd_write', { kind: 'fact', text: '完全无关的天气备忘', weight: 2 })
const relColdId = idOf(rr)
const rt = rel.mem()
ok(lineFor(rt, relHotId).includes('🎯'), '与当前对话相关的条目标 🎯')
ok(!lineFor(rt, relColdId).includes('🎯'), '无关条目不标 🎯')
rmSync(rDir, { recursive: true, force: true })

const impDir = mkdtempSync(join(tmpdir(), 'dsh-agent-md-imp-'))
const imp1 = makeHarness({}, impDir, 'imp-a')
let ir = await imp1.call('agentmd_write', { kind: 'task', text: '被隐式引用的任务', weight: 3, reason: '测试隐式引用的高权重任务', acceptance: '隐式引用后不降档' })
const impId = idOf(ir)
for (let i = 0; i < 30; i++) imp1.mem()
await imp1.call('agentmd_write', { kind: 'fact', text: '触发轮次落盘', weight: 1 })
ok(lineFor(imp1.mem(), impId).includes('↓'), '无隐式引用时 w3 任务闲置降档（对照）')
const imp2 = makeHarness({}, impDir, 'imp-a', [{ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '参考了 [' + impId + '] 完成设计' }] } } }])
ok(!lineFor(imp2.mem(), impId).includes('↓'), '历史出现 [id] → 隐式引用续温，不再降档')
rmSync(impDir, { recursive: true, force: true })
// ==== v0.8.1 项7 真实事件结构专项 ====
const x7Dir = mkdtempSync(join(tmpdir(), 'dsh-md-x7-'))
const x7sys = makeHarness({}, x7Dir, 'x7sys', [{ type: 'system/message', data: { message: { content: [{ type: 'text', text: '项目全局禁止引入任何UI框架' }] } } }])
let x7r = await x7sys.call('agentmd_write', { kind: 'fact', text: '项目全局禁止引入任何UI框架', weight: 2 })
const x7sysId = idOf(x7r)
ok(!lineFor(x7sys.mem(), x7sysId).includes('🎯'), 'system/message 被排除（不自指）')
const x7str = makeHarness({}, x7Dir, 'x7str', [{ type: 'assistant/message', data: { stream: [{ type: 'text-chunks', texts: ['讨论', '项目全局禁止引入任何UI框架'] }] } }])
x7r = await x7str.call('agentmd_write', { kind: 'fact', text: '项目全局禁止引入任何UI框架', weight: 2 })
const x7strId = idOf(x7r)
ok(lineFor(x7str.mem(), x7strId).includes('🎯'), 'assistant stream 文本参与相关性')
rmSync(x7Dir, { recursive: true, force: true })

// ==== v0.8 回归：P1-1 多行字段 / 保留标记 ====
const xmDir = mkdtempSync(join(tmpdir(), 'dsh-md-m-'))
const xmh = makeHarness({}, xmDir, 'm1')
let xmr = await xmh.call('agentmd_write', { kind: 'fact', text: '第一行\n第二行', weight: 2 })
ok(xmr.ok === false, '多行 text 被拒')
xmr = await xmh.call('agentmd_write', { kind: 'fact', text: '含伪元数据<!--m:fake w1-->的正文', weight: 2 })
ok(xmr.ok === true, '含伪 meta 的正文可写')
const xmid = idOf(xmr)
xmr = await xmh.call('agentmd_read', {})
ok(lineFor(xmr.message, xmid).includes('含伪元数据<!--m:fake w1-->的正文'), '伪 meta 不破坏正文往返')
xmr = await xmh.call('agentmd_update', { id: xmid, evidence: '行1\n行2' })
ok(xmr.ok === false, '多行 evidence 被拒')
rmSync(xmDir, { recursive: true, force: true })
const xvoDir = mkdtempSync(join(tmpdir(), 'dsh-md-vo-'))
const xvoh = makeHarness({ allowVerify: true }, xvoDir, 'vo1')
let xvor = await xvoh.call('agentmd_write', { kind: 'task', text: '多行输出验收', weight: 2, acceptance: 'exit 0' })
const xvoId = idOf(xvor)
xvor = await xvoh.call('agentmd_update', { id: xvoId, done: true, verify: { command: 'node', args: ['-e', "console.log('l1');console.log('l2')"] } })
ok(xvor.ok === true, '多行 stdout 验收成功')
xvor = await xvoh.call('agentmd_read', {})
ok(xvor.message.includes('l1 l2'), '多行 stdout 压成单行存入证据')
rmSync(xvoDir, { recursive: true, force: true })

// ==== v0.8 回归：P1-2 重启真实顺序 ====
const xtDir = mkdtempSync(join(tmpdir(), 'dsh-md-t-'))
const xt1 = makeHarness({}, xtDir, 'turn-a')
let xtr = await xt1.call('agentmd_write', { kind: 'fact', text: '轮次条目', weight: 2 })
const xturnId = idOf(xtr)
for (let i = 0; i < 50; i++) xt1.mem()
await xt1.call('agentmd_write', { kind: 'fact', text: '落盘turn50', weight: 1 })
const xt2 = makeHarness({}, xtDir, 'turn-a')
xt2.mem()
const xtTouch = await xt2.call('agentmd_touch', { ids: [xturnId] })
ok(/T51/.test(xtTouch.message), '重启后先装配再 touch 从 51 续计（不重置为 1）')
const xt3 = makeHarness({}, xtDir, 'turn-a')
const xt3Touch = await xt3.call('agentmd_touch', { ids: [xturnId] })
ok(/T51/.test(xt3Touch.message), '重启后先 touch 也恢复基线 T51')
rmSync(xtDir, { recursive: true, force: true })

// ==== v0.8 回归：P1-3 全局预算 ====
const xg1Dir = mkdtempSync(join(tmpdir(), 'dsh-md-g1-'))
const xg1 = makeHarness({ maxPromptChars: 200 }, xg1Dir, 'g1')
await xg1.call('agentmd_write', { kind: 'fact', text: '超长约束'.repeat(60), weight: 3, reason: '验证全局硬切预算' })
ok(xg1.mem().length <= 200, '硬切后最终注入 ≤200')
rmSync(xg1Dir, { recursive: true, force: true })
const xg2Dir = mkdtempSync(join(tmpdir(), 'dsh-md-g2-'))
const xg2 = makeHarness({ maxPromptChars: 300 }, xg2Dir, 'g2')
for (let i = 0; i < 4; i++) await xg2.call('agentmd_write', { kind: 'fact', text: ('项目共识' + i).repeat(30), weight: 3, reason: '项目级约束验证预算', scope: 'project' })
await xg2.call('agentmd_write', { kind: 'fact', text: '会话事实'.repeat(30), weight: 2 })
ok(xg2.mem().length <= 300, '项目块+会话块最终 ≤300')
rmSync(xg2Dir, { recursive: true, force: true })
const xg3Dir = mkdtempSync(join(tmpdir(), 'dsh-md-g3-'))
const xg3 = makeHarness({ maxPromptChars: 1 }, xg3Dir, 'g3')
await xg3.call('agentmd_write', { kind: 'fact', text: '任意', weight: 2 })
ok(xg3.mem().length <= 1, '极小预算 1 也 ≤1')
rmSync(xg3Dir, { recursive: true, force: true })

// ==== v0.8 回归：P2-1 update 终态 w3 理由 ====
const xrDir = mkdtempSync(join(tmpdir(), 'dsh-md-r-'))
const xrh = makeHarness({}, xrDir, 'r1')
let xrr = await xrh.call('agentmd_write', { kind: 'fact', text: '先w2', weight: 2 })
const xrid = idOf(xrr)
xrr = await xrh.call('agentmd_update', { id: xrid, weight: 3 })
ok(xrr.ok === false, 'update 升 w3 无 reason 被拒')
xrr = await xrh.call('agentmd_update', { id: xrid, weight: 3, reason: '影响正确性且不可重查' })
ok(xrr.ok === true, 'update 升 w3 带 reason 成功')
xrr = await xrh.call('agentmd_update', { id: xrid, text: '改内容' })
ok(xrr.ok === true, '已有 w3 理由的条目其他更新不被误拒')
rmSync(xrDir, { recursive: true, force: true })

// ==== v0.8 回归：P2-2 无效 id 不执行命令 ====
const xv2Dir = mkdtempSync(join(tmpdir(), 'dsh-md-v2-'))
const xvh = makeHarness({ allowVerify: true }, xv2Dir, 'v2')
const xmarker2 = join(xv2Dir, 'marker2.txt')
const xvu = await xvh.call('agentmd_update', { id: 'nope', done: true, verify: { command: 'node', args: ['-e', "require('fs').writeFileSync(" + JSON.stringify(xmarker2) + ",'x')"] } })
ok(xvu.ok === false && !existsSync(xmarker2), '无效 id 不执行验收命令（无副作用）')
rmSync(xv2Dir, { recursive: true, force: true })

// ==== v0.8 回归：P2-3 Windows npm 验收 ====
const xnDir = mkdtempSync(join(tmpdir(), 'dsh-md-n-'))
const xnh = makeHarness({ allowVerify: true }, xnDir, 'n1')
let xnr = await xnh.call('agentmd_write', { kind: 'task', text: 'npm验收', weight: 2, acceptance: 'npm --version exit 0' })
const xnid = idOf(xnr)
xnr = await xnh.call('agentmd_update', { id: xnid, done: true, verify: { command: 'npm', args: ['--version'] } })
ok(xnr.ok === true, 'Windows 下 npm 验收可执行（解析 npm-cli.js）')
xnr = await xnh.call('agentmd_read', {})
ok(/exit 0/.test(xnr.message), 'npm 验收证据含 exit 0')
rmSync(xnDir, { recursive: true, force: true })

// ==== v0.8 回归：R1 保留名 / 4.2 目录边界 ====
const xpDir = mkdtempSync(join(tmpdir(), 'dsh-md-p-'))
const xph = makeHarness({}, xpDir, 'project')
await xph.call('agentmd_write', { kind: 'fact', text: '会话id叫project', weight: 2 })
ok(existsSync(join(xpDir, '.agentmd', 'session-project.md')), '会话 id=project 落到 session-project.md')
ok(!existsSync(join(xpDir, '.agentmd', 'project.md')), '不与项目共识 project.md 相撞')
const xp2 = makeHarness({}, xpDir, 'session-project')
await xp2.call('agentmd_write', { kind: 'fact', text: '来自session-project会话', weight: 2 })
ok(existsSync(join(xpDir, '.agentmd', 'session-session-project.md')), 'N3：session-project 落到 session-session-project.md')
ok(!readFileSync(join(xpDir, '.agentmd', 'session-project.md'), 'utf8').includes('来自session-project会话'), 'N3：project 与 session-project 不再共享文件')
rmSync(xpDir, { recursive: true, force: true })
const xqDir = mkdtempSync(join(tmpdir(), 'dsh-md-xm-'))
mkdirSync(join(xqDir, '.agentmd'), { recursive: true })
writeFileSync(join(xqDir, '.agentmd', 'legacy1.md'), '# agent.md · 项目记忆\n\n<!-- dsh-agent-md:managed v1 -->\n\n## 事实与约束\n\n- 旧文件条目 <!--m:aa11 w2-->\n')
const xq = makeHarness({}, xqDir, 'legacy1')
const xqR = await xq.call('agentmd_read', {})
ok(xqR.message.includes('旧文件条目'), 'N3：旧命名文件自动迁移可读')
ok(existsSync(join(xqDir, '.agentmd', 'session-legacy1.md')), 'N3：迁移后新名存在')
rmSync(xqDir, { recursive: true, force: true })
const xeDir = mkdtempSync(join(tmpdir(), 'dsh-md-e-'))
const xeh = makeHarness({ memoryDir: '../outside' }, xeDir, 'e1')
await xeh.call('agentmd_write', { kind: 'fact', text: '越界测试', weight: 2 })
ok(existsSync(join(xeDir, '.agentmd', 'session-e1.md')), 'memoryDir 越界回退到工作目录内 .agentmd')
rmSync(xeDir, { recursive: true, force: true })
// ==== v0.8.2 R3 轮次单调不回退 ====
const x3Dir = mkdtempSync(join(tmpdir(), 'dsh-md-x3-'))
const x3a = makeHarness({}, x3Dir, 'x3a')
await x3a.call('agentmd_write', { kind: 'fact', text: '轮次条目', weight: 2 })
for (let i = 0; i < 30; i++) x3a.mem()
await x3a.call('agentmd_write', { kind: 'fact', text: '触发落盘', weight: 1 })
const x3t1 = Number(/dsh-agent-md:turn\s+(\d+)/.exec(readFileSync(join(x3Dir, '.agentmd', 'session-x3a.md'), 'utf8'))[1])
ok(x3t1 >= 30, 'turn 落盘反映推进值（≥30，不写回 0）')
const x3b = makeHarness({}, x3Dir, 'x3a')
x3b.mem()
await x3b.call('agentmd_write', { kind: 'fact', text: '重启后续写', weight: 1 })
const x3t2 = Number(/dsh-agent-md:turn\s+(\d+)/.exec(readFileSync(join(x3Dir, '.agentmd', 'session-x3a.md'), 'utf8'))[1])
ok(x3t2 > x3t1, '重启后 turn 续增不回退（' + x3t1 + '→' + x3t2 + '）')
rmSync(x3Dir, { recursive: true, force: true })

// ==== v0.9.1 往返属性测试（parse∘serialize 字段不变，补方法论盲区）====
{
  const combos = []
  for (const kind of ['fact', 'task'])
    for (const done of [false, true])
      for (const archived of [false, true])
        for (const lock of [false, true]) {
          if (kind === 'fact' && done) continue
          combos.push({ kind, done, archived, lock })
        }
  let allOk = true
  const bad = []
  for (const c of combos) {
    const entry = {
      id: 'ab12', kind: c.kind, text: '测试条目正文', weight: 2,
      done: c.done, archived: c.archived,
      acceptance: c.kind === 'task' ? '验收标准' : '',
      evidence: c.done ? 'npm test → 1 passed' : '',
      reason: '', lock: c.lock, uses: 3, lastUsed: 5,
      continuation: ['  这是续行'],
    }
    const state = { entries: [entry], freeText: ['手写笔记一行'], turn: 7 }
    const back = parse(serialize(state))
    const e = back.entries[0]
    const fieldsOk = e && e.id === entry.id && e.kind === entry.kind && e.text === entry.text
      && e.weight === entry.weight && e.done === entry.done && e.archived === entry.archived
      && e.lock === entry.lock && e.acceptance === entry.acceptance && e.evidence === entry.evidence
      && e.uses === entry.uses && e.lastUsed === entry.lastUsed
      && JSON.stringify(e.continuation) === JSON.stringify(entry.continuation)
      && back.turn === 7 && back.freeText.includes('手写笔记一行')
    if (!fieldsOk) { allOk = false; bad.push(JSON.stringify(c)) }
  }
  ok(allOk, 'parse(serialize) 往返：' + combos.length + ' 组合字段全不变' + (bad.length ? '（失败:' + bad.join(',') + '）' : ''))
}

// ==== v0.9.1 边界测试（N1 fact 拒 done / N2 weight 严格）====
const xbDir = mkdtempSync(join(tmpdir(), 'dsh-md-xb-'))
const xb = makeHarness({}, xbDir, 'xb')
let xr = await xb.call('agentmd_write', { kind: 'fact', text: '边界fact', weight: 2 })
const xbFactId = idOf(xr)
xr = await xb.call('agentmd_update', { id: xbFactId, done: true, evidence: 'npm test → 1 passed' })
ok(xr.ok === false, 'N1：fact 标 done 被拒')
xr = await xb.call('agentmd_write', { kind: 'task', text: '边界task', weight: 2, acceptance: '验收' })
const xbTaskId = idOf(xr)
let xAllRej = true
for (const w of [2.7, 'abc', null, 0, 99, -5, {}]) {
  const r = await xb.call('agentmd_update', { id: xbTaskId, weight: w })
  if (r.ok !== false) xAllRej = false
}
ok(xAllRej, 'N2：update 非法 weight（2.7/abc/null/0/99/-5/{}）全被拒')
xr = await xb.call('agentmd_update', { id: xbTaskId, weight: 3, reason: '影响正确性且不可重查' })
ok(xr.ok === true, 'N2：合法 weight=3 带 reason 仍可用')
rmSync(xbDir, { recursive: true, force: true })


// ==== v0.9.2 R2 默认白名单收窄 ===
const xgDir = mkdtempSync(join(tmpdir(), 'dsh-md-xg-'))
const xg = makeHarness({ allowVerify: true }, xgDir, 'xg')
let xgr = await xg.call('agentmd_write', { kind: 'task', text: 'git验收', weight: 2, acceptance: 'exit 0' })
const xgId = idOf(xgr)
xgr = await xg.call('agentmd_update', { id: xgId, done: true, verify: { command: 'git', args: ['status'] } })
ok(xgr.ok === false && xgr.message.includes('允许列表'), 'R2：默认白名单不含 git（被拒）')
xgr = await xg.call('agentmd_update', { id: xgId, done: true, verify: { command: 'wc', args: ['-l', 'x'] } })
ok(xgr.ok === false, 'R2：默认白名单不含 wc（被拒）')
rmSync(xgDir, { recursive: true, force: true })


// ==== v0.9.4 R4/R5 成本阀 ===
const xcDir = mkdtempSync(join(tmpdir(), 'dsh-md-xc-'))
const xc = makeHarness({ maxEntries: 3 }, xcDir, 'xc')
for (let i = 0; i < 5; i++) await xc.call('agentmd_write', { kind: 'fact', text: '成本阀事实' + i, weight: 2 })
const xcText = xc.mem()
ok(xcText.includes('超出 maxEntries'), 'R4：超 maxEntries 折叠计数')
const xcFactLines = xcText.split('\n').filter(l => l.includes('成本阀事实')).length
ok(xcFactLines <= 3, 'R4：注入条目数受 maxEntries 限制（' + xcFactLines + '）')
for (let i = 0; i < 6; i++) await xc.call('agentmd_write', { kind: 'fact', text: '项目w3共识' + i, weight: 3, reason: '影响正确性且不可重查', scope: 'project' })
const xcProj = xc.mem()
ok(xcProj.includes('项目共识 w3') && xcProj.includes('偏多'), 'R5：project w3 稀缺提示')
ok(xcProj.includes('条项目共识未注入'), 'R5：project 超 maxEntries 折叠')
rmSync(xcDir, { recursive: true, force: true })


// ==== v0.10 小清理 R1/R6/R7 ===
const xdDir = mkdtempSync(join(tmpdir(), 'dsh-md-xd-'))
const xd = makeHarness({}, xdDir, 'xd')
let xdR = await xd.call('agentmd_write', { kind: 'task', text: '自述测试', weight: 2, acceptance: '验收' })
const xdId = idOf(xdR)
ok(xdId.length === 6, 'R6：新 id 为 6 位 hex')
xdR = await xd.call('agentmd_update', { id: xdId, done: true, evidence: '我改好了 3 个文件' })
ok(xdR.ok === false, 'R1：自述+弱信号证据被拒')
const xdFile = join(xdDir, '.agentmd', 'session-xd.md')
let xdRaw = readFileSync(xdFile, 'utf8')
xdRaw = xdRaw.replace(/(- \[ \] 自述测试 <!--m:[^\n]*-->)/, '$1\n  手写续行保留测试')
writeFileSync(xdFile, xdRaw)
xdR = await xd.call('agentmd_forget', { id: xdId })
ok(xdR.ok === true, 'R7：forget 成功')
xdR = await xd.call('agentmd_read', {})
ok(xdR.message.includes('手写续行保留测试'), 'R7：续行保留到 freeText 不随条目删')
rmSync(xdDir, { recursive: true, force: true })


// ==== v0.10 S7 跨进程锁（并发不丢更新 + 锁清理）====
const xsDir = mkdtempSync(join(tmpdir(), 'dsh-md-xs-'))
const xs = makeHarness({}, xsDir, 'xs')
const xsW1 = await xs.call('agentmd_write', { kind: 'fact', text: '并发A', weight: 2 })
const xsW2 = await xs.call('agentmd_write', { kind: 'fact', text: '并发B', weight: 2 })
const xsIdA = idOf(xsW1), xsIdB = idOf(xsW2)
await Promise.all([
  xs.call('agentmd_update', { id: xsIdA, text: '并发A改' }),
  xs.call('agentmd_update', { id: xsIdB, text: '并发B改' }),
])
const xsRead = await xs.call('agentmd_read', {})
ok(xsRead.message.includes('并发A改') && xsRead.message.includes('并发B改'), 'S7：并发写不丢更新')
ok(!existsSync(join(xsDir, '.agentmd', 'session-xs.md.lock')), 'S7：写后锁文件已清理')
rmSync(xsDir, { recursive: true, force: true })

rmSync(dir, { recursive: true, force: true })
console.log(failures.length === 0 ? '\n全部通过。' : '\n失败：\n- ' + failures.join('\n- '))
process.exit(failures.length === 0 ? 0 : 1)