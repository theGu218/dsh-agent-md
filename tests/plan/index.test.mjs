import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, name } from '../../dist/plan/index.js'
import { createPlanStore } from '../../dist/plan/store.js'
import { withContractVersion } from '../../dist/plan/contract.js'

function harness(cfg = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'plan-idx-'))
  const reg = new Map()
  const sections = new Map()
  const events = [
    { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '可以，按这个做' }] } },
    { type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'text', text: '草案' }] } } },
  ]
  const agent = {
    id: 's1',
    session: { header: { id: 's1', cwd: dir }, snapshotEvents: () => events },
    ctx: {
      get: (sv) => sv === 'systemPrompt' ? { section: (s) => { sections.set(s.name, s); return () => sections.delete(s.name) } } : undefined,
      effect: (cb) => cb(),
    },
  }
  const ctx = {
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    get: (sv) => sv === 'tools' ? { register: (d) => { reg.set(d.name, d); return () => reg.delete(d.name) } } : sv === 'agents' ? { list: () => [agent] } : sv === 'sessions' ? { get: () => agent.session } : undefined,
    inject: (_d, cb) => cb(ctx),
    on: () => () => {},
    effect: (cb) => cb(),
  }
  apply(ctx, cfg)
  const mem = () => sections.get('plan-md-memory').text()
  return { dir, reg, sections, mem, agent, events }
}

test('接线：9 工具 + 2 section', () => {
  const h = harness()
  assert.equal(name, 'dsh-plan-md')
  assert.equal(h.reg.size, 9)
  for (const d of h.reg.values()) assert.equal(typeof d.output?.render, 'function')
  assert.ok(h.sections.has('plan-md-rules'))
  assert.ok(h.sections.has('plan-md-memory'))
  rmSync(h.dir, { recursive: true, force: true })
})

test('注入含 w4 与当前块验收；预算折叠保 w4', async () => {
  const h = harness()
  const call = (n, a = {}) => h.reg.get(n).execute(a, { agent: h.agent })
  await call('planmd_propose', { goal: ['g'], constraints: [{ id: 'r1', text: '每窗口独立', weight: 4, quote: '可以，按这个做' }], chunks: [{ id: 'c1', title: '状态机', weight: 2, acceptance: '未批准不能执行', scope: { allow: [], exceptions: [], forbidden: [] }, deps: [] }] })
  h.events.push({ type: 'user/message', seq: 3, data: { content: [{ type: 'text', text: '可以，按这个做' }] } })
  await call('planmd_approve', { quote: '可以，按这个做' })
  await call('planmd_read')
  await call('planmd_start_chunk', { id: 'c1' })
  const text = h.mem()
  assert.ok(text.includes('每窗口独立'))
  assert.ok(text.includes('未批准不能执行'))
  const h2 = harness({ maxPromptChars: 60 })
  const call2 = (n, a = {}) => h2.reg.get(n).execute(a, { agent: h2.agent })
  await call2('planmd_propose', { goal: ['g'], constraints: [{ id: 'r1', text: '每窗口独立', weight: 4, quote: '可以，按这个做' }], chunks: [{ id: 'c1', title: 't', weight: 2, acceptance: 'a', scope: { allow: [], exceptions: [], forbidden: [] }, deps: [] }] })
  const t2 = h2.mem()
  assert.ok(t2.length <= 60)
  assert.ok(t2.includes('每窗口独立'))
  rmSync(h.dir, { recursive: true, force: true })
  rmSync(h2.dir, { recursive: true, force: true })
})

test('外部契约修改 → blocked 冲突提示', async () => {
  const h = harness()
  const call = (n, a = {}) => h.reg.get(n).execute(a, { agent: h.agent })
  await call('planmd_propose', { goal: ['g'], constraints: [{ id: 'r1', text: 'c', weight: 2 }] })
  const store = createPlanStore({ planDirRaw: '.planmd', log: () => {}, maxFileBytes: 0 })
  const file = store.planFile(h.dir, 's1')
  const s = store.readPlan(file)
  s.goal = ['外部手改目标']
  store.savePlan(file, s)
  const text = h.mem()
  assert.ok(text.includes('blocked'))
  assert.ok(store.readPlan(file).changeLog.some((l) => l.includes('工具外契约修改')))
  rmSync(h.dir, { recursive: true, force: true })
})

test('项目共识块注入', async () => {
  const h = harness()
  const call = (n, a = {}) => h.reg.get(n).execute(a, { agent: h.agent })
  await call('planmd_project_update', { constraints: [{ id: 'p1', text: '禁止引入UI框架', weight: 3, reason: '硬约束' }] })
  assert.ok(h.mem().includes('禁止引入UI框架'))
  rmSync(h.dir, { recursive: true, force: true })
})

test('P1-4 装配写路径加锁：锁忙时只渲染不落盘', async () => {
  const h = harness()
  const call = (n, a = {}) => h.reg.get(n).execute(a, { agent: h.agent })
  await call('planmd_propose', { goal: ['g'], constraints: [{ id: 'r1', text: 'c', weight: 2 }] })
  const store = createPlanStore({ planDirRaw: '.planmd', log: () => {}, maxFileBytes: 0 })
  const file = store.planFile(h.dir, 's1')
  const sf = store.stateFile(h.dir, 's1')
  const before = store.readRuntime(sf).assemblyStep
  const { writeFileSync, unlinkSync } = await import('node:fs')
  writeFileSync(file + '.lock', '')
  const text = h.mem()
  assert.ok(typeof text === 'string' && text.length > 0)
  assert.equal(store.readRuntime(sf).assemblyStep, before)
  unlinkSync(file + '.lock')
  h.mem()
  assert.ok(store.readRuntime(sf).assemblyStep > before)
  rmSync(h.dir, { recursive: true, force: true })
})

test('R3 blocked 注入含恢复引导', async () => {
  const h = harness()
  const call = (n, a = {}) => h.reg.get(n).execute(a, { agent: h.agent })
  await call('planmd_propose', { goal: ['g'], constraints: [{ id: 'r1', text: 'c', weight: 2 }] })
  const store = createPlanStore({ planDirRaw: '.planmd', log: () => {}, maxFileBytes: 0 })
  const file = store.planFile(h.dir, 's1')
  const s = store.readPlan(file); s.goal = ['外部手改']; store.savePlan(file, s)
  const text = h.mem()
  assert.ok(text.includes('blocked'))
  assert.ok(text.includes('acknowledgeEdit') && text.includes('合法恢复'))
  rmSync(h.dir, { recursive: true, force: true })
})

test('R6 规则含反绕开条款', () => {
  const h = harness()
  const rules = h.sections.get('plan-md-rules').text
  assert.ok(rules.includes('严禁绕开') && rules.includes('hint'))
  rmSync(h.dir, { recursive: true, force: true })
})

test('P2-2 注入预算总长不超 maxChars（含项目共识）', async () => {
  const h = harness({ maxPromptChars: 80 })
  const call = (n, a = {}) => h.reg.get(n).execute(a, { agent: h.agent })
  await call('planmd_project_update', { constraints: [{ id: 'p1', text: '很长的项目共识'.repeat(20), weight: 3, reason: 'r' }] })
  await call('planmd_propose', { goal: ['g'], constraints: [{ id: 'r1', text: '核心'.repeat(30), weight: 4, quote: '可以，按这个做' }] })
  assert.ok(h.mem().length <= 80)
  rmSync(h.dir, { recursive: true, force: true })
})
