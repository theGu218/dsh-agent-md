import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextPlanStatus, nextChunkStatus, activeChunk, canStartChunk, depsMet } from '../../dist/plan/state.js'
import { validateWeight, modelCanDowngrade, orderReadyChunks } from '../../dist/plan/weights.js'
import { enterW0, cleanupW0, reopenW0 } from '../../dist/plan/lifecycle.js'
import { emptyPlan } from '../../dist/plan/format.js'
import { emptyRuntime } from '../../dist/plan/store.js'

function chunk(id, over = {}) {
  return { id, title: id, weight: 2, status: 'pending', acceptance: 'a', scope: { allow: [], exceptions: [], forbidden: [] }, deps: [], evidence: [], repairCount: 0, ...over }
}

test('计划转换矩阵：合法与非法', () => {
  assert.equal(nextPlanStatus('approved', 'start'), 'executing')
  assert.equal(nextPlanStatus('executing', 'user-change'), 'blocked')
  assert.equal(nextPlanStatus('revising', 'revise-done'), 'proposed')
  assert.equal(nextPlanStatus('completed', 'reopen'), 'executing')
  assert.equal(nextPlanStatus('proposed', 'start'), null)
  assert.equal(nextPlanStatus('revising', 'approve'), null)
  assert.equal(nextPlanStatus('executing', 'approve'), null)
})

test('块转换：自修/中断/恢复', () => {
  assert.equal(nextChunkStatus('verifying', 'repair'), 'active')
  assert.equal(nextChunkStatus('active', 'interrupt'), 'partial')
  assert.equal(nextChunkStatus('partial', 'resume'), 'active')
  assert.equal(nextChunkStatus('skipped', 'start'), null)
})

test('启动门禁：批准/唯一活动/依赖', () => {
  const s = emptyPlan('p')
  s.chunks = [chunk('c1'), chunk('c2', { deps: ['c1'] })]
  assert.equal(canStartChunk(s, 'c1').code, 'PLAN_NOT_APPROVED')
  s.meta.status = 'approved'
  assert.equal(canStartChunk(s, 'c2').code, 'DEPS_UNMET')
  assert.equal(canStartChunk(s, 'c1').ok, true)
  s.chunks[0].status = 'active'
  assert.equal(canStartChunk(s, 'c2').code, 'ACTIVE_CHUNK_EXISTS')
  assert.equal(activeChunk(s).id, 'c1')
  s.chunks[0].status = 'done-unverified'
  assert.equal(depsMet(s, s.chunks[1]), true)
})

test('权重门禁：w4 证据/w3 理由/模型降权', () => {
  assert.equal(validateWeight(4, {}), 'W4_NO_USER_EVIDENCE')
  assert.equal(validateWeight(4, { quote: '一定要' }), null)
  assert.equal(validateWeight(4, { source: 'manual' }), null)
  assert.equal(validateWeight(3, {}), 'W3_REASON_REQUIRED')
  assert.equal(validateWeight(3, { reason: '违反会出错' }), null)
  assert.equal(modelCanDowngrade({ weight: 4, lock: true }), false)
  assert.equal(modelCanDowngrade({ weight: 2, lock: true }), false)
  assert.equal(modelCanDowngrade({ weight: 2, lock: false }), true)
})

test('就绪排序：w4 优先/权重/相关性', () => {
  const s = emptyPlan('p')
  s.chunks = [chunk('a', { weight: 1 }), chunk('b', { weight: 4 }), chunk('c', { weight: 3 }), chunk('d', { weight: 3 })]
  assert.deepEqual(orderReadyChunks(s).map((c) => c.id), ['b', 'c', 'd', 'a'])
  assert.deepEqual(orderReadyChunks(s, { d: 0.9 }).map((c) => c.id), ['b', 'd', 'c', 'a'])
})

test('w0：进入条件/清理/tombstone/保护/reopen', () => {
  const s = emptyPlan('p')
  const c = chunk('c1', { status: 'done', weight: 3, evidence: [{ level: 'L2', summary: 'npm test 42 passed', atStep: 18 }] })
  assert.equal(enterW0(c, 20, 10), null)
  assert.equal(c.weight, 0)
  assert.equal(c.cleanupStep, 30)
  assert.equal(c.prevWeight, 3)
  s.chunks = [c]
  const rt = emptyRuntime()
  assert.deepEqual(cleanupW0(s, rt, 29), [])
  assert.deepEqual(cleanupW0(s, rt, 30), ['c1'])
  assert.ok(s.changeLog[0].includes('tombstone'.replace('tombstone', '已清理')))
  const c2 = chunk('c2', { status: 'done', weight: 4, evidence: [{ level: 'L1', summary: 'diff', atStep: 1 }] })
  enterW0(c2, 0, 10)
  s.chunks = [c2]
  assert.deepEqual(cleanupW0(s, rt, 99), [])
  assert.equal(reopenW0(s, 'c2').weight, 4)
  assert.equal(reopenW0(s, 'gone'), null)
  const c3 = chunk('c3', { status: 'done', evidence: [{ level: 'L3', summary: '我改好了', atStep: 1 }] })
  assert.equal(enterW0(c3, 0, 10), 'NO_OBJECTIVE_EVIDENCE')
})
