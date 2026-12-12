import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePlan, serializePlan, emptyPlan } from '../../dist/plan/format.js'
import { contractHash } from '../../dist/plan/contract.js'

function sample() {
  const s = emptyPlan('plan-x')
  s.meta = { planId: 'plan-x', planVersion: 2, planHash: 'H2', status: 'approved', mode: 'full', assemblyStep: 12 }
  s.goal = ['实现批准门禁']
  s.nonGoals = ['不做沙箱']
  s.constraints = [{ id: 'r1', text: '每窗口独立', weight: 4, lock: true, reason: '', source: 'user', quote: '一定要独立' }]
  s.assumptions = [{ id: 'a1', text: '默认兼容' }]
  s.chunks = [{ id: 'c1', title: '状态机', weight: 3, status: 'pending', acceptance: '未批准不能执行', scope: { allow: ['src/plan/**'], exceptions: ['package-lock.json'], forbidden: ['删除文件'] }, deps: [], evidence: [{ level: 'L2', summary: 'npm test 42 passed', exitCode: 0, atStep: 6 }], repairCount: 0 }]
  s.liteRecords = [{ id: 'l1', goal: '改错别字', acceptance: '错字消失', approvalQuote: '改吧', evidence: [], atStep: 9, files: [] }]
  s.changeLog = ['assemblyStep 12：生成草案']
  return s
}

test('往返：serialize→parse 保留核心字段', () => {
  const a = sample()
  const b = parsePlan(serializePlan(a))
  assert.deepEqual(b.meta, a.meta)
  assert.deepEqual(b.goal, a.goal)
  assert.deepEqual(b.constraints, a.constraints)
  assert.deepEqual(b.assumptions, a.assumptions)
  assert.equal(b.chunks[0].acceptance, a.chunks[0].acceptance)
  assert.deepEqual(b.chunks[0].scope, a.chunks[0].scope)
  assert.deepEqual(b.chunks[0].evidence, a.chunks[0].evidence)
  assert.deepEqual(b.liteRecords, a.liteRecords)
  assert.deepEqual(b.changeLog, a.changeLog)
})

test('往返幂等：二次序列化一致', () => {
  const md = serializePlan(sample())
  assert.equal(serializePlan(parsePlan(md)), md)
})

test('手写约束保留且计入契约哈希', () => {
  const md = serializePlan(sample()).replace('## 假设', '- 用户手写新约束\n\n## 假设')
  const b = parsePlan(md)
  assert.ok(b.constraints.some((c) => c.text === '用户手写新约束' && c.source === 'manual'))
  assert.notEqual(contractHash(b), contractHash(sample()))
  assert.ok(serializePlan(b).includes('- 用户手写新约束'))
})

test('手写笔记区原样保留', () => {
  const md = serializePlan(sample()) + '\n## 手写笔记\n这一行用户手写，不能丢。\n'
  const b = parsePlan(md)
  assert.ok(b.freeText.includes('这一行用户手写，不能丢。'))
  assert.ok(serializePlan(b).includes('这一行用户手写，不能丢。'))
})

test('w0 区往返', () => {
  const a = sample()
  a.chunks.push({ id: 'c0', title: '已完成', weight: 0, status: 'done', acceptance: '旧验收', scope: { allow: [], exceptions: [], forbidden: [] }, deps: [], evidence: [], repairCount: 0, cleanupStep: 28 })
  const b = parsePlan(serializePlan(a))
  const c0 = b.chunks.find((c) => c.id === 'c0')
  assert.equal(c0.weight, 0)
  assert.equal(c0.cleanupStep, 28)
  assert.ok(serializePlan(b).includes('## 已完成待清理（w0）'))
})

test('meta 行属性乱序仍可解析', () => {
  const md = '<!--p:plan-y assemblyStep=3 planHash=Hh planVersion=7 mode=lite status=executing-->'
  const b = parsePlan(md)
  assert.equal(b.meta.planId, 'plan-y')
  assert.equal(b.meta.status, 'executing')
  assert.equal(b.meta.mode, 'lite')
  assert.equal(b.meta.planVersion, 7)
  assert.equal(b.meta.assemblyStep, 3)
})

test('空计划往返不产生占位垃圾', () => {
  const a = emptyPlan('plan-e')
  const b = parsePlan(serializePlan(a))
  assert.deepEqual(b.goal, [])
  assert.deepEqual(b.constraints, [])
  assert.deepEqual(b.chunks, [])
})

test('CRLF 兼容', () => {
  const md = serializePlan(sample()).replace(/\n/g, '\r\n')
  const b = parsePlan(md)
  assert.equal(b.chunks[0].acceptance, '未批准不能执行')
})

test('P2-1 特殊字符/多行往返不损坏', () => {
  const s = emptyPlan('plan')
  s.constraints = [{ id: 'r1', text: '约束', weight: 4, lock: true, reason: '含"引号"和-->箭头', source: 'user', quote: '第一行\n第二行 "q" -->' }]
  s.liteRecords = [{ id: 'l1', goal: '目标', acceptance: '验收\n多行', approvalQuote: '批准 "x" -->\n第二行', evidence: [], atStep: 1, files: [] }]
  const b = parsePlan(serializePlan(s))
  assert.equal(b.constraints[0].quote, '第一行 第二行 "q" -->')
  assert.equal(b.constraints[0].reason, '含"引号"和-->箭头')
  assert.equal(b.liteRecords[0].approvalQuote, '批准 "x" --> 第二行')
  assert.equal(b.liteRecords[0].acceptance, '验收 多行')
})
