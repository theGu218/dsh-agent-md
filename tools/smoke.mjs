/**
 * 无 DSH 依赖的冒烟测试：用假 ctx 验证解析、四个工具、注入渲染、多会话隔离。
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
      return {
        get: (id) => (headers[id] === undefined ? undefined : { header: headers[id] }),
      }
    }
    if (service === 'agents') return { list: () => agents }
    return undefined
  },
  inject(_deps, callback) {
    callback(ctx)
  },
  on(event, handler) {
    listeners.set(event, handler)
    return () => listeners.delete(event)
  },
  effect(callback) {
    return callback()
  },
}

agents = [makeAgent('session-a'), makeAgent('session-b'), makeAgent('session-c')]
apply(ctx, {})

const agentA = agents[0]
const agentB = agents[1]
const agentC = agents[2]
const call = async (tool, args, agent) => registered.get(tool).execute(args, { agent })
const memoryText = (agentId) =>
  perAgent.get(agentId).find((section) => section.name === 'agent-md-memory').text()

const fileA = join(dir, '.agentmd', 'session-a.md')
const fileB = join(dir, '.agentmd', 'session-b.md')

ok(name === 'dsh-agent-md', '插件 name 导出正确')
ok(registered.size === 4, '注册了 4 个工具（' + [...registered.keys()].join(', ') + '）')
ok(perAgent.get('session-a').length === 2, '每个会话装了 2 个 section')
ok(listeners.has('agent/created'), '监听了 agent/created')

// ---- 任务必须有验收标准 ---------------------------------------------------
let result = await call('agentmd_write', { kind: 'task', text: '把评测集扩到 30 条' }, agentA)
ok(result.ok === false, '任务缺 acceptance 被拒绝')

result = await call(
  'agentmd_write',
  { kind: 'task', text: '把评测集扩到 30 条', acceptance: 'data/eval.jsonl 行数 = 30 且 npm test 通过' },
  agentA,
)
ok(result.ok === true, '任务带 acceptance 写入成功')
const taskId = /\[([0-9a-z]+)\]/.exec(result.message)[1]

ok(existsSync(fileA), '文件落在 .agentmd/session-a.md')
ok(!existsSync(fileB), '会话 B 的文件还没被创建')
ok(readFileSync(fileA, 'utf8').includes('验收：data/eval.jsonl 行数 = 30'), '文件里写了验收行')

// ---- 会话隔离 -------------------------------------------------------------
ok(memoryText('session-a').includes('把评测集扩到 30 条'), '会话 A 的注入里看到自己的任务')
ok(!memoryText('session-b').includes('把评测集扩到 30 条'), '会话 B 的注入里看不到 A 的任务')

result = await call('agentmd_write', { kind: 'fact', text: 'B 会话的独立约束' }, agentB)
ok(result.ok === true, '会话 B 写入成功')
ok(memoryText('session-b').includes('B 会话的独立约束'), 'B 注入里有自己的内容')
ok(!memoryText('session-a').includes('B 会话的独立约束'), 'A 注入里看不到 B 的内容')

// ---- 子会话跟随父会话 -----------------------------------------------------
result = await call('agentmd_write', { kind: 'fact', text: '子会话写的内容' }, agentC)
ok(result.ok === true, '子会话写入成功')
ok(memoryText('session-a').includes('子会话写的内容'), '子会话内容出现在父会话（session-a）里')
ok(!existsSync(join(dir, '.agentmd', 'session-c.md')), '子会话没有自己的独立文件')

// ---- done 必须有证据，且自动降权 ------------------------------------------
result = await call('agentmd_update', { id: taskId, done: true }, agentA)
ok(result.ok === false, 'done 缺 evidence 被拒绝')
result = await call('agentmd_update', { id: taskId, done: true, evidence: '我改好了' }, agentA)
ok(result.ok === false && result.message.includes('自述'), '自述型证据被拒绝：' + result.message)
result = await call(
  'agentmd_update',
  { id: taskId, done: true, evidence: 'wc -l data/eval.jsonl = 30；npm test 21 passed' },
  agentA,
)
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

// 未完成且无证据的条目不能归档
result = await call('agentmd_write', { kind: 'task', text: '未完成任务', acceptance: '完成' }, agentA)
const pendingId = /\[([0-9a-z]+)\]/.exec(result.message)[1]
result = await call('agentmd_update', { id: pendingId, archive: true }, agentA)
ok(result.ok === false, '未完成且无证据的条目归档被拒绝')

// ---- 不再有注入字数上限 ---------------------------------------------------
await call('agentmd_write', { kind: 'fact', text: '很长的事实'.repeat(300) }, agentA)
const injected = memoryText('session-a')
ok(!injected.includes('已达配置的注入上限'), '默认不截断注入')
ok(injected.includes('很长的事实很长的事实'), '长内容完整进入注入')

// ---- 旧格式（无验收）任务显示 ⚠ -------------------------------------------
mkdirSync(join(dir, '.agentmd'), { recursive: true })
writeFileSync(join(dir, '.agentmd', 'session-b.md'), '# agent.md · 项目记忆\n\n<!-- dsh-agent-md:managed v1 -->\n\n## 事实与约束\n\n- 旧式事实 <!--m:beef w2-->\n\n## 任务\n\n- [ ] 无验收的旧任务 <!--m:cafe w2-->\n')
ok(memoryText('session-b').includes('⚠ 未定验收'), '旧任务在注入里显示 ⚠ 未定验收')

// ---- 删除、手写保护、read ------------------------------------------------
result = await call('agentmd_forget', { id: 'beef' }, agentB)
ok(result.ok === true, '删除事实成功')
result = await call('agentmd_forget', { id: 'nope' }, agentB)
ok(result.ok === false, '不存在的 id 报错')

await call('agentmd_write', { kind: 'fact', text: '手写保护测试' }, agentB)
const textB = readFileSync(fileB, 'utf8')
writeFileSync(fileB, textB + '\n## 手写笔记\n\n这一行用户手写，不能丢。\n')
await call('agentmd_write', { kind: 'fact', text: '新的一条' }, agentB)
ok(readFileSync(fileB, 'utf8').includes('这一行用户手写，不能丢。'), '写入后手写内容仍保留')

result = await call('agentmd_read', {}, agentB)
ok(result.ok === true && result.message.includes('新的一条'), 'agentmd_read 返回本会话条目')
ok(!result.message.includes('把评测集扩到 30 条'), 'agentmd_read 不串会话')

// ---- acceptance 长度限制 --------------------------------------------------
result = await call('agentmd_write', { kind: 'task', text: '超长验收', acceptance: 'x'.repeat(600) }, agentA)
ok(result.ok === false, '超长 acceptance 被拒绝')

rmSync(dir, { recursive: true, force: true })
console.log(failures.length === 0 ? '\n全部通过。' : '\n失败：\n- ' + failures.join('\n- '))
process.exit(failures.length === 0 ? 0 : 1)
