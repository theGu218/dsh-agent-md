import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createPlanStore } from '../../dist/plan/store.js'
import { createPlanTools } from '../../dist/plan/tools.js'
import { withContractVersion } from '../../dist/plan/contract.js'

const noop = () => {}
function harness(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'plan-tools-'))
  const store = createPlanStore({ planDirRaw: '.planmd', log: noop, maxFileBytes: 0 })
  const msgs = opts.msgs ?? [{ text: '可以，按这个做', step: 1 }, { text: '一定要每窗口独立', step: 1 }]
  const host = {
    cwdOf: () => dir,
    sessionKey: () => 's',
    isSubagent: () => opts.sub === true,
    userMessages: () => msgs,
    latestSeq: () => opts.latestSeq ?? 0,
  }
  const verify = { runVerify: async () => ({ ok: true, evidence: 'npm test 42 passed' }) }
  const { definitions } = createPlanTools({ store, host, verify, log: noop, retention: 10, liteFileLimit: 4, allowVerify: false })
  const call = (name, args = {}) => definitions.find((d) => d.name === name).execute(args, {})
  return { dir, store, call, msgs }
}
function gitInit(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: dir })
  execFileSync('git', ['config', 'user.name', 't'], { cwd: dir })
  writeFileSync(join(dir, 'base.txt'), 'base')
  writeFileSync(join(dir, '.gitignore'), '.planmd/\n')
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir })
}
const draft = { goal: ['g'], constraints: [{ id: 'r1', text: 'c', weight: 2 }], chunks: [{ id: 'c1', title: 't', weight: 2, acceptance: 'a', scope: { allow: ['src/**'], exceptions: [], forbidden: [] }, deps: [] }] }

test('批准成功路径：真实用户原话+时序', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  const r = await h.call('planmd_approve', { quote: '可以，按这个做' })
  assert.equal(r.ok, true)
  rmSync(h.dir, { recursive: true, force: true })
})

test('G01 非用户原话拒绝', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  const r = await h.call('planmd_approve', { quote: '助手自述批准' })
  assert.equal(r.code, 'APPROVE_SOURCE_NOT_USER')
  rmSync(h.dir, { recursive: true, force: true })
})

test('G02 契约变更后旧批准失效', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  const file = h.store.planFile(h.dir, 's')
  const s = h.store.readPlan(file)
  s.goal = ['changed']
  const bumped = withContractVersion(s, s.meta.planHash)
  h.store.savePlan(file, bumped)
  const r = await h.call('planmd_approve', { quote: '可以，按这个做' })
  assert.equal(r.code, 'APPROVE_VERSION_STALE')
  rmSync(h.dir, { recursive: true, force: true })
})

test('G03/G04 读取记录门禁', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  assert.equal((await h.call('planmd_start_chunk', { id: 'c1' })).code, 'PLAN_NOT_READ')
  await h.call('planmd_read')
  await h.call('planmd_revise', { reason: '改目标', goal: ['g2'] })
  assert.equal((await h.call('planmd_start_chunk', { id: 'c1' })).code, 'PLAN_READ_STALE')
  rmSync(h.dir, { recursive: true, force: true })
})

test('G05/G06 唯一活动块与依赖', async () => {
  const h = harness()
  await h.call('planmd_propose', { ...draft, chunks: [...draft.chunks, { id: 'c2', title: 't2', weight: 2, acceptance: 'a2', scope: { allow: [], exceptions: [], forbidden: [] }, deps: ['c1'] }] })
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  assert.equal((await h.call('planmd_start_chunk', { id: 'c2' })).code, 'DEPS_UNMET')
  assert.equal((await h.call('planmd_start_chunk', { id: 'c1' })).ok, true)
  assert.equal((await h.call('planmd_start_chunk', { id: 'c2' })).code, 'ACTIVE_CHUNK_EXISTS')
  rmSync(h.dir, { recursive: true, force: true })
})

test('G07 纯 L3 只能 done-unverified 且不进 w0', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  const r = await h.call('planmd_verify_chunk', { id: 'c1', result: 'pass', summary: '我改好了' })
  assert.ok(r.message.includes('done-unverified'))
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s.chunks[0].weight, 2)
  rmSync(h.dir, { recursive: true, force: true })
})

test('G09/G10 w4 门禁', async () => {
  const h = harness()
  assert.equal((await h.call('planmd_propose', { ...draft, constraints: [{ id: 'r1', text: 'c', weight: 4 }] })).code, 'W4_NO_USER_EVIDENCE')
  await h.call('planmd_propose', { ...draft, constraints: [{ id: 'r1', text: 'c', weight: 4, quote: '一定要每窗口独立' }] })
  assert.equal((await h.call('planmd_revise', { reason: '降权', constraints: [{ id: 'r1', text: 'c', weight: 2 }] })).code, 'W4_IMMUTABLE_BY_MODEL')
  rmSync(h.dir, { recursive: true, force: true })
})

test('w3 理由必填', async () => {
  const h = harness()
  assert.equal((await h.call('planmd_propose', { ...draft, constraints: [{ id: 'r1', text: 'c', weight: 3 }] })).code, 'W3_REASON_REQUIRED')
  rmSync(h.dir, { recursive: true, force: true })
})

test('G11 子代理越权拒绝', async () => {
  const h = harness({ sub: true })
  assert.equal((await h.call('planmd_start_chunk', { id: 'c1' })).code, 'SUBAGENT_NOT_AUTHORIZED')
  assert.equal((await h.call('planmd_read')).ok, true)
  rmSync(h.dir, { recursive: true, force: true })
})

test('G15/G20/G21 lite 门禁', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  assert.equal((await h.call('planmd_propose', { mode: 'lite', goal: '小改', acceptance: 'a', userQuote: '可以，按这个做' })).code, 'LITE_BLOCKED_BY_ACTIVE_CHUNK')
  const sf = h.store.stateFile(h.dir, 's')
  const rt = h.store.readRuntime(sf)
  rt.liteStats.files = ['a', 'b', 'c', 'd', 'e']
  h.store.saveRuntime(sf, rt)
  const h3 = harness()
  const rt3 = h3.store.readRuntime(h3.store.stateFile(h3.dir, 's'))
  rt3.liteStats.files = ['a', 'b', 'c', 'd', 'e']
  h3.store.saveRuntime(h3.store.stateFile(h3.dir, 's'), rt3)
  assert.equal((await h3.call('planmd_propose', { mode: 'lite', goal: '小改', acceptance: 'a', userQuote: '可以，按这个做' })).code, 'LITE_FORCE_FULL')
  rmSync(h3.dir, { recursive: true, force: true })
  const h2 = harness()
  assert.equal((await h2.call('planmd_propose', { mode: 'lite', goal: '小改', acceptance: 'a', userQuote: '可以，按这个做' })).ok, true)
  assert.equal((await h2.call('planmd_update', { liteId: 'x', acceptance: '改验收' })).code, 'LITE_ACCEPTANCE_FROZEN')
  rmSync(h.dir, { recursive: true, force: true })
  rmSync(h2.dir, { recursive: true, force: true })
})

test('G08 范围越界暂停（git）', async () => {
  const h = harness()
  gitInit(h.dir)
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  writeFileSync(join(h.dir, 'outside.txt'), 'x')
  const r = await h.call('planmd_verify_chunk', { id: 'c1', result: 'pass' })
  assert.equal(r.code, 'SCOPE_VIOLATION')
  rmSync(h.dir, { recursive: true, force: true })
})

test('范围内 L1 完成进 w0（git）', async () => {
  const h = harness()
  gitInit(h.dir)
  mkdirSync(join(h.dir, 'src'), { recursive: true })
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  writeFileSync(join(h.dir, 'src', 'a.ts'), 'x')
  const r = await h.call('planmd_verify_chunk', { id: 'c1', result: 'pass' })
  assert.ok(r.message.includes('done'))
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s.chunks[0].weight, 0)
  assert.equal(s.meta.status, 'completed')
  rmSync(h.dir, { recursive: true, force: true })
})

test('G18 项目 w4 优先于会话', async () => {
  const h = harness()
  await h.call('planmd_project_update', { constraints: [{ id: 'r1', text: '项目约束', weight: 4, quote: '一定要每窗口独立' }] })
  assert.equal((await h.call('planmd_propose', { ...draft, constraints: [{ id: 'r1', text: '放宽', weight: 2 }] })).code, 'PROJECT_W4_PRIORITY')
  rmSync(h.dir, { recursive: true, force: true })
})

test('基线差量：启动前已存在的脏文件不算越界', async () => {
  const h = harness()
  gitInit(h.dir)
  writeFileSync(join(h.dir, 'preexisting.txt'), 'dirty-before')
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  mkdirSync(join(h.dir, 'src'), { recursive: true })
  writeFileSync(join(h.dir, 'src', 'a.ts'), 'x')
  const r = await h.call('planmd_verify_chunk', { id: 'c1', result: 'pass' })
  assert.ok(r.message.includes('done'))
  rmSync(h.dir, { recursive: true, force: true })
})

test('blocked 恢复必须用户原话证据', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'fail' })
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'fail' })
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'fail' })
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s.chunks[0].status, 'blocked')
  assert.equal((await h.call('planmd_update', { resumeChunk: 'c1', userQuote: '不存在的话' })).code, 'RESUME_NO_USER_EVIDENCE')
  assert.equal((await h.call('planmd_update', { resumeChunk: 'c1', userQuote: '可以，按这个做' })).ok, true)
  assert.equal(h.store.readPlan(h.store.planFile(h.dir, 's')).chunks[0].repairCount, 3)
  rmSync(h.dir, { recursive: true, force: true })
})

test('w0 生命周期不触发契约哈希误报', async () => {
  const h = harness()
  gitInit(h.dir)
  mkdirSync(join(h.dir, 'src'), { recursive: true })
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  writeFileSync(join(h.dir, 'src', 'a.ts'), 'x')
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'pass' })
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  const { contractHash } = await import('../../dist/plan/contract.js')
  assert.equal(s.meta.planHash, contractHash(s))
  assert.equal(s.meta.status, 'completed')
  rmSync(h.dir, { recursive: true, force: true })
})

test('P0-1 空 quote 拒绝：approve/lite/resume', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  assert.equal((await h.call('planmd_approve', { quote: '' })).code, 'APPROVE_EMPTY_QUOTE')
  assert.equal((await h.call('planmd_approve', { quote: '   ' })).code, 'APPROVE_EMPTY_QUOTE')
  assert.equal((await h.call('planmd_propose', { mode: 'lite', goal: '小改', acceptance: 'a', userQuote: '' })).code, 'LITE_NO_USER_EVIDENCE')
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'fail' })
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'fail' })
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'fail' })
  assert.equal((await h.call('planmd_update', { resumeChunk: 'c1', userQuote: '' })).code, 'RESUME_NO_USER_EVIDENCE')
  rmSync(h.dir, { recursive: true, force: true })
})

test('P0-3 工具层拒绝 source=manual（防伪造手改）', async () => {
  const h = harness()
  assert.equal((await h.call('planmd_propose', { ...draft, constraints: [{ id: 'r1', text: '伪造核心要求', weight: 4, source: 'manual' }] })).code, 'MANUAL_SOURCE_RESERVED')
  assert.equal((await h.call('planmd_project_update', { constraints: [{ id: 'p1', text: '伪造项目约束', weight: 4, source: 'manual' }] })).code, 'MANUAL_SOURCE_RESERVED')
  rmSync(h.dir, { recursive: true, force: true })
})

test('P0-2 时序基线：草案前的用户消息不能当批准', async () => {
  const h = harness({ msgs: [{ text: '先别动', step: 5 }, { text: '可以，按这个做', step: 9 }], latestSeq: 7 })
  await h.call('planmd_propose', draft)
  assert.equal((await h.call('planmd_approve', { quote: '先别动' })).code, 'APPROVE_SOURCE_NOT_USER')
  assert.equal((await h.call('planmd_approve', { quote: '可以，按这个做' })).ok, true)
  rmSync(h.dir, { recursive: true, force: true })
})

test('P0-2 基线不可用失败关闭', async () => {
  const h = harness({ latestSeq: -1 })
  await h.call('planmd_propose', draft)
  assert.equal((await h.call('planmd_approve', { quote: '可以，按这个做' })).code, 'APPROVE_BASELINE_UNAVAILABLE')
  rmSync(h.dir, { recursive: true, force: true })
})

test('P1-1 lite 状态门禁：executing 拒绝 lite', async () => {
  const h = harness()
  const two = { goal: ['g'], chunks: [
    { id: 'c1', title: 'a', weight: 2, acceptance: 'a', scope: { allow: [], exceptions: [], forbidden: [] }, deps: [] },
    { id: 'c2', title: 'b', weight: 2, acceptance: 'b', scope: { allow: [], exceptions: [], forbidden: [] }, deps: [] }] }
  await h.call('planmd_propose', two)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'pass', summary: '自述完成' })
  assert.equal((await h.call('planmd_propose', { mode: 'lite', goal: '小改', acceptance: 'a', userQuote: '可以，按这个做' })).code, 'LITE_STATUS_INVALID')
  assert.equal((await h.call('planmd_start_chunk', { id: 'c2' })).ok, true)
  rmSync(h.dir, { recursive: true, force: true })
})

test('P1-1 executing 中 revise 经 revising 回到 proposed', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  const before = h.store.readPlan(h.store.planFile(h.dir, 's')).meta.planVersion
  const r = await h.call('planmd_revise', { reason: '调整', goal: ['新目标'] })
  assert.equal(r.ok, true)
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s.meta.status, 'proposed')
  assert.ok(s.meta.planVersion > before)
  rmSync(h.dir, { recursive: true, force: true })
})

test('P1-3 reopen w0 块：用户证据 + 权重恢复 + completed→executing', async () => {
  const h = harness()
  gitInit(h.dir)
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'pass' })
  assert.equal((await h.call('planmd_update', { reopenChunk: 'c1', userQuote: '' })).code, 'REOPEN_NO_USER_EVIDENCE')
  assert.equal((await h.call('planmd_update', { reopenChunk: 'c1', userQuote: '可以，按这个做' })).ok, true)
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s.chunks[0].weight, 2)
  assert.equal(s.chunks[0].status, 'pending')
  assert.equal(s.meta.status, 'executing')
  assert.equal((await h.call('planmd_update', { reopenChunk: 'gone', userQuote: '可以，按这个做' })).code, 'REOPEN_NOT_AVAILABLE')
  rmSync(h.dir, { recursive: true, force: true })
})

test('P2-2 diag 落盘且 planmd_read 可见', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '不存在的话' })
  const rt = h.store.readRuntime(h.store.stateFile(h.dir, 's'))
  assert.ok(rt.diag.some((d) => d.includes('APPROVE_SOURCE_NOT_USER')))
  const r = await h.call('planmd_read')
  assert.ok(r.message.includes('近期诊断'))
  rmSync(h.dir, { recursive: true, force: true })
})

test('P1-2 lite 自验：累计影响文件统计', async () => {
  const h = harness()
  gitInit(h.dir)
  assert.equal((await h.call('planmd_propose', { mode: 'lite', goal: '小改', acceptance: 'a', userQuote: '可以，按这个做', files: ['a.txt'] })).ok, true)
  const lid = h.store.readPlan(h.store.planFile(h.dir, 's')).liteRecords[0].id
  writeFileSync(join(h.dir, 'a.txt'), 'x')
  assert.equal((await h.call('planmd_verify_chunk', { id: lid, result: 'pass', liteId: lid })).ok, true)
  const rt = h.store.readRuntime(h.store.stateFile(h.dir, 's'))
  assert.ok(rt.liteStats.files.includes('a.txt'))
  rmSync(h.dir, { recursive: true, force: true })
})

test('P1-2 lite 超范围升级 full（G16）', async () => {
  const h = harness()
  gitInit(h.dir)
  await h.call('planmd_propose', { mode: 'lite', goal: '小改', acceptance: 'a', userQuote: '可以，按这个做', files: ['a.txt'] })
  const lid = h.store.readPlan(h.store.planFile(h.dir, 's')).liteRecords[0].id
  writeFileSync(join(h.dir, 'b.txt'), 'x')
  assert.equal((await h.call('planmd_verify_chunk', { id: lid, result: 'pass', liteId: lid })).code, 'LITE_SCOPE_EXCEEDED')
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s.meta.mode, 'full')
  assert.equal(s.meta.status, 'proposed')
  rmSync(h.dir, { recursive: true, force: true })
})

test('P1-2 lite 累计超限强制 full（G20）', async () => {
  const h = harness()
  gitInit(h.dir)
  const files = ['f1.txt', 'f2.txt', 'f3.txt', 'f4.txt', 'f5.txt']
  await h.call('planmd_propose', { mode: 'lite', goal: 'g', acceptance: 'a', userQuote: '可以，按这个做', files })
  const lid = h.store.readPlan(h.store.planFile(h.dir, 's')).liteRecords[0].id
  for (const f of files) writeFileSync(join(h.dir, f), 'x')
  assert.equal((await h.call('planmd_verify_chunk', { id: lid, result: 'pass', liteId: lid })).code, 'LITE_FORCE_FULL')
  rmSync(h.dir, { recursive: true, force: true })
})

test('A+B 就绪门槛：critical 未体检停 clarifying，approve 拒绝', async () => {
  const h = harness()
  await h.call('planmd_propose', { ...draft, assumptions: [{ id: 'a1', text: 'node 可用', critical: true }] })
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s.meta.status, 'clarifying')
  assert.equal((await h.call('planmd_approve', { quote: '可以，按这个做' })).code, 'NOT_PROPOSED')
  rmSync(h.dir, { recursive: true, force: true })
})

test('A+B checkAssumption 只读体检通过后自动就绪并可批准', async () => {
  const h = harness()
  await h.call('planmd_propose', { ...draft, assumptions: [{ id: 'a1', text: 'node 可用', critical: true }] })
  assert.equal((await h.call('planmd_update', { checkAssumption: { id: 'a1', command: 'npm', args: ['install', 'x'] } })).code, 'PROBE_ARGS_NOT_READONLY')
  const r = await h.call('planmd_update', { checkAssumption: { id: 'a1', command: 'node', args: ['--version'], status: 'confirmed' } })
  assert.equal(r.ok, true)
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s.meta.status, 'proposed')
  assert.equal((await h.call('planmd_approve', { quote: '可以，按这个做' })).ok, true)
  rmSync(h.dir, { recursive: true, force: true })
})

test('A+B 探针失败不得 confirmed（where 查不存在工具）', async () => {
  const h = harness()
  await h.call('planmd_propose', { ...draft, assumptions: [{ id: 'a1', text: '某工具可用', critical: true }] })
  const r = await h.call('planmd_update', { checkAssumption: { id: 'a1', command: 'where', args: ['definitely-not-a-tool-xyz'], status: 'confirmed' } })
  assert.equal(r.code, 'PROBE_FAILED')
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s.meta.status, 'clarifying')
  rmSync(h.dir, { recursive: true, force: true })
})

test('R1 拒绝带出口 hint：W4 降级提示', async () => {
  const h = harness()
  const r = await h.call('planmd_propose', { ...draft, constraints: [{ id: 'r1', text: 'c', weight: 4 }] })
  assert.equal(r.code, 'W4_NO_USER_EVIDENCE')
  assert.ok(typeof r.hint === 'string' && r.hint.includes('w3'))
  rmSync(h.dir, { recursive: true, force: true })
})

test('R2 w4 原话空白规范化匹配', async () => {
  const h = harness({ msgs: [{ text: '核心要求 每窗口独立', step: 1 }] })
  const r = await h.call('planmd_propose', { ...draft, constraints: [{ id: 'r1', text: '每窗口独立', weight: 4, quote: '核心要求  每窗口独立' }] })
  assert.equal(r.ok, true)
  rmSync(h.dir, { recursive: true, force: true })
})

test('R4 acknowledgeEdit 接受手改→proposed 且哈希一致', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  const file = h.store.planFile(h.dir, 's')
  const s0 = h.store.readPlan(file); s0.goal = ['手改目标']; h.store.savePlan(file, s0)
  const r = await h.call('planmd_update', { acknowledgeEdit: true })
  assert.equal(r.ok, true)
  const s2 = h.store.readPlan(file)
  assert.equal(s2.meta.status, 'proposed')
  const { contractHash } = await import('../../dist/plan/contract.js')
  assert.equal(s2.meta.planHash, contractHash(s2))
  rmSync(h.dir, { recursive: true, force: true })
})

test('R4 无手改时 acknowledgeEdit 拒绝', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  assert.equal((await h.call('planmd_update', { acknowledgeEdit: true })).code, 'NO_EXTERNAL_EDIT')
  rmSync(h.dir, { recursive: true, force: true })
})

test('R5 resetSession 需用户证据并重置初始态', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  assert.equal((await h.call('planmd_update', { resetSession: true, userQuote: '' })).code, 'RESET_NO_USER_EVIDENCE')
  assert.equal((await h.call('planmd_update', { resetSession: true, userQuote: '不存在的话' })).code, 'RESET_NO_USER_EVIDENCE')
  const r = await h.call('planmd_update', { resetSession: true, userQuote: '可以，按这个做' })
  assert.equal(r.ok, true)
  const s2 = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s2.meta.status, 'none')
  assert.equal(s2.chunks.length, 0)
  rmSync(h.dir, { recursive: true, force: true })
})

test('P0-1 失败 propose 不污染内存缓存', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  const file = h.store.planFile(h.dir, 's')
  const before = h.store.readPlan(file).goal
  const r = await h.call('planmd_propose', { goal: ['脏目标'], constraints: [{ id: 'r1', text: 'c', weight: 4 }] })
  assert.equal(r.code, 'W4_NO_USER_EVIDENCE')
  assert.deepEqual(h.store.readPlan(file).goal, before)
  rmSync(h.dir, { recursive: true, force: true })
})

test('P0-2 跨块进 w0 后启动下一块不误报 PLAN_READ_STALE', async () => {
  const h = harness()
  gitInit(h.dir)
  const two = { goal: ['g'], chunks: [
    { id: 'c1', title: 'a', weight: 2, acceptance: 'a', scope: { allow: ['src/**'], exceptions: [], forbidden: [] }, deps: [] },
    { id: 'c2', title: 'b', weight: 2, acceptance: 'b', scope: { allow: ['src/**'], exceptions: [], forbidden: [] }, deps: [] }] }
  await h.call('planmd_propose', two)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  mkdirSync(join(h.dir, 'src'), { recursive: true }); writeFileSync(join(h.dir, 'src', 'a.ts'), 'x')
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'pass' })
  assert.equal((await h.call('planmd_start_chunk', { id: 'c2' })).ok, true)
  rmSync(h.dir, { recursive: true, force: true })
})

test('P0-2 reopen 后哈希一致且读取记录同步（不误锁）', async () => {
  const h = harness()
  gitInit(h.dir)
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  mkdirSync(join(h.dir, 'src'), { recursive: true }); writeFileSync(join(h.dir, 'src', 'a.ts'), 'x')
  await h.call('planmd_verify_chunk', { id: 'c1', result: 'pass' })
  assert.equal((await h.call('planmd_update', { reopenChunk: 'c1', userQuote: '可以，按这个做' })).ok, true)
  const file = h.store.planFile(h.dir, 's')
  const s = h.store.readPlan(file)
  const { contractHash } = await import('../../dist/plan/contract.js')
  assert.equal(s.meta.planHash, contractHash(s))
  assert.equal(h.store.readStatus(file, s.meta), 'current')
  rmSync(h.dir, { recursive: true, force: true })
})

test('P0-3 执行中 revise→partial→重批→重启完成', async () => {
  const h = harness()
  gitInit(h.dir)
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  await h.call('planmd_revise', { reason: '改需求', goal: ['新目标'] })
  const s = h.store.readPlan(h.store.planFile(h.dir, 's'))
  assert.equal(s.chunks[0].status, 'partial')
  assert.equal(s.meta.status, 'proposed')
  await h.call('planmd_read')
  assert.equal((await h.call('planmd_approve', { quote: '可以，按这个做' })).ok, true)
  assert.equal((await h.call('planmd_start_chunk', { id: 'c1' })).ok, true)
  assert.equal(h.store.readPlan(h.store.planFile(h.dir, 's')).chunks[0].status, 'active')
  rmSync(h.dir, { recursive: true, force: true })
})

test('P1-2 allowVerify=false 传 verify 显式拒绝', async () => {
  const h = harness()
  await h.call('planmd_propose', draft)
  await h.call('planmd_approve', { quote: '可以，按这个做' })
  await h.call('planmd_read')
  await h.call('planmd_start_chunk', { id: 'c1' })
  const r = await h.call('planmd_verify_chunk', { id: 'c1', result: 'pass', verify: { command: 'npm', args: ['test'] } })
  assert.equal(r.code, 'VERIFY_DISABLED')
  rmSync(h.dir, { recursive: true, force: true })
})

test('P2-3 lite 原话空白规范化匹配', async () => {
  const h = harness({ msgs: [{ text: '可以 按这个做', step: 1 }] })
  const r = await h.call('planmd_propose', { mode: 'lite', goal: '小改', acceptance: 'a', userQuote: '可以  按这个做' })
  assert.equal(r.ok, true)
  rmSync(h.dir, { recursive: true, force: true })
})

test('P2-2 state.json 损坏失败关闭不静默覆盖', () => {
  const h = harness()
  const sf = h.store.stateFile(h.dir, 's')
  mkdirSync(join(h.dir, '.planmd', 's'), { recursive: true })
  writeFileSync(sf, '{invalid')
  assert.throws(() => h.store.readRuntime(sf))
  rmSync(h.dir, { recursive: true, force: true })
})
