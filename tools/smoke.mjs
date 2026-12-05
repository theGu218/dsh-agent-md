/**
 * 无 DSH 依赖的冒烟测试：用假 ctx 验证解析、五个工具、注入渲染、多会话隔离、
 * 以及 P0 权重加固（必填选档 / w3 理由 / 用户锁 / 引用反馈与闲置降档 / w3 稀缺提示）。
 * 运行：node tools/smoke.mjs
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, name } from '../index.js'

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

const fileA = join(dir, '.agentmd', 'session-a.md')
const fileB = join(dir, '.agentmd', 'session-b.md')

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
ok(!existsSync(join(dir, '.agentmd', 'session-c.md')), '子会话没有自己的独立文件')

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
result = await call('agentmd_update', { id: w3Id, done: true, evidence: 'npm test → 37 passed' }, agentA)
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
result = await call('agentmd_write', { kind: 'fact', text: '会被闲置降档的事实', weight: 3, reason: '测试用高权重事实，验证闲置降档' }, agentA)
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

rmSync(dir, { recursive: true, force: true })
console.log(failures.length === 0 ? '\n全部通过。' : '\n失败：\n- ' + failures.join('\n- '))
process.exit(failures.length === 0 ? 0 : 1)