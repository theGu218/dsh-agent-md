import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sanitizeSessionId } from '../../dist/plan/paths.js'
import { createPlanStore } from '../../dist/plan/store.js'
import { emptyPlan } from '../../dist/plan/format.js'

const noop = () => {}

test('路径清洗：非法字符/保留名/大小写/长度', () => {
  assert.equal(sanitizeSessionId('session-a'), 'session-a')
  assert.ok(!/[\\/:*?"<>|]/.test(sanitizeSessionId('a/b:c*d')))
  assert.ok(sanitizeSessionId('CON').startsWith('s-'))
  assert.ok(sanitizeSessionId('project').startsWith('s-'))
  assert.notEqual(sanitizeSessionId('ABC'), sanitizeSessionId('abc'))
  assert.ok(sanitizeSessionId('x'.repeat(200)).length <= 64)
})

test('存储：save/read 往返 + ENOENT 空计划', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-store-'))
  const store = createPlanStore({ planDirRaw: '.planmd', log: noop, maxFileBytes: 262144 })
  const file = store.planFile(dir, 's1')
  assert.equal(store.readPlan(file).meta.status, 'none')
  const s = emptyPlan('plan-s1')
  s.goal = ['目标']
  s.meta.status = 'proposed'
  store.savePlan(file, s)
  assert.equal(store.readPlan(file).goal[0], '目标')
  assert.ok(existsSync(file))
  assert.ok(!existsSync(file + '.lock'))
  rmSync(dir, { recursive: true, force: true })
})

test('文件锁：并发写串行不丢更新', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-lock-'))
  const store = createPlanStore({ planDirRaw: '.planmd', log: noop, maxFileBytes: 0 })
  const file = store.planFile(dir, 's2')
  store.savePlan(file, emptyPlan('plan-s2'))
  await Promise.all([1, 2, 3].map((n) => store.withFileLock(file, () => {
    const s = store.readPlan(file)
    s.changeLog.push('w' + n)
    store.savePlan(file, s)
  })))
  assert.equal(store.readPlan(file).changeLog.length, 3)
  rmSync(dir, { recursive: true, force: true })
})

test('读取记录：markRead 后当前；契约变更失效；新进程实例失效', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-read-'))
  const store = createPlanStore({ planDirRaw: '.planmd', log: noop, maxFileBytes: 0 })
  const file = store.planFile(dir, 's3')
  const sf = store.stateFile(dir, 's3')
  const s = emptyPlan('plan-s3')
  s.meta = { ...s.meta, planVersion: 1, planHash: 'H1' }
  store.savePlan(file, s)
  assert.equal(store.isReadCurrent(file, s.meta), false)
  store.markRead(sf, s.meta, 1)
  assert.equal(store.isReadCurrent(file, s.meta), true)
  const changed = { ...s.meta, planVersion: 2, planHash: 'H2' }
  assert.equal(store.isReadCurrent(file, changed), false)
  const store2 = createPlanStore({ planDirRaw: '.planmd', log: noop, maxFileBytes: 0 })
  assert.equal(store2.isReadCurrent(file, s.meta), false)
  assert.ok(JSON.parse(readFileSync(sf, 'utf8')).readRecord.planHash === 'H1')
  rmSync(dir, { recursive: true, force: true })
})

test('assemblyStep 持久化跨实例', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-step-'))
  const store = createPlanStore({ planDirRaw: '.planmd', log: noop, maxFileBytes: 0 })
  const sf = store.stateFile(dir, 's4')
  assert.equal(store.bumpStep(sf), 1)
  assert.equal(store.bumpStep(sf), 2)
  const store2 = createPlanStore({ planDirRaw: '.planmd', log: noop, maxFileBytes: 0 })
  assert.equal(store2.bumpStep(sf), 3)
  rmSync(dir, { recursive: true, force: true })
})

test('planDir 逃逸回退默认', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-esc-'))
  const store = createPlanStore({ planDirRaw: '../evil', log: noop, maxFileBytes: 0 })
  assert.ok(store.planDir(dir).endsWith('.planmd'))
  rmSync(dir, { recursive: true, force: true })
})
