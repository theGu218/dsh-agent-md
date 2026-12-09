import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contractHash, normalizeContract, withContractVersion } from '../../dist/plan/contract.js'

/** 构造最小计划状态（S1 纯模型）。 */
function base() {
  return {
    meta: { planId: 'plan-t1', planVersion: 1, planHash: '', status: 'proposed', mode: 'full', assemblyStep: 5 },
    goal: ['实现批准门禁'],
    nonGoals: ['不做沙箱'],
    constraints: [
      { id: 'r1', text: '每窗口独立', weight: 4, lock: true, reason: '', source: 'user', quote: '一定要独立' },
      { id: 'r2', text: '关键歧义必问', weight: 3, lock: false, reason: '违反会做错', source: 'model', quote: '' },
    ],
    assumptions: [{ id: 'a1', text: '默认兼容现有 API' }],
    openQuestions: [],
    chunks: [
      { id: 'c2', title: '分块执行', weight: 2, status: 'pending', acceptance: '唯一活动块', scope: { allow: ['src/plan/**'], exceptions: [], forbidden: ['删除文件'] }, deps: ['c1'], evidence: [], repairCount: 0 },
      { id: 'c1', title: '状态机', weight: 3, status: 'pending', acceptance: '未批准不能执行', scope: { allow: ['src/plan/**'], exceptions: [], forbidden: [] }, deps: [], evidence: [], repairCount: 0 },
    ],
    liteRecords: [],
    changeLog: ['assemblyStep 5：生成草案'],
    freeText: [],
  }
}

test('顺序无关：块/约束乱序哈希一致', () => {
  const a = base()
  const b = base()
  b.chunks.reverse()
  b.constraints.reverse()
  assert.equal(contractHash(a), contractHash(b))
})

test('空白规范化：多余空白不影响哈希', () => {
  const a = base()
  const b = base()
  b.goal = ['  实现批准门禁   ']
  b.constraints[0].text = '每窗口独立\n'
  assert.equal(contractHash(a), contractHash(b))
})

test('手写正文计入：约束文本变更改哈希', () => {
  const a = base()
  const b = base()
  b.constraints.push({ id: 'r3', text: '用户手写新约束', weight: 2, lock: false, reason: '', source: 'manual', quote: '' })
  assert.notEqual(contractHash(a), contractHash(b))
})

test('运行区不计入：status/mode/assemblyStep/证据/计数/日志/lite 不改哈希', () => {
  const a = base()
  const b = base()
  b.meta.status = 'executing'
  b.meta.mode = 'lite'
  b.meta.assemblyStep = 99
  b.chunks[0].status = 'active'
  b.chunks[0].repairCount = 2
  b.chunks[0].evidence = [{ level: 'L2', summary: 'npm test 42 passed', atStep: 6 }]
  b.changeLog.push('assemblyStep 99：执行')
  b.liteRecords.push({ id: 'l1', goal: '小改', acceptance: '改好', approvalQuote: '改吧', evidence: [], atStep: 9 })
  b.openQuestions.push('新问题')
  assert.equal(contractHash(a), contractHash(b))
})

test('w4 权重/lock 变更改哈希', () => {
  const a = base()
  const b = base()
  b.constraints[0].weight = 2
  assert.notEqual(contractHash(a), contractHash(b))
  const c = base()
  c.constraints[0].lock = false
  assert.notEqual(contractHash(a), contractHash(c))
})

test('假设变更改哈希', () => {
  const a = base()
  const b = base()
  b.assumptions[0].text = '改为不兼容'
  assert.notEqual(contractHash(a), contractHash(b))
})

test('块验收/范围/deps 变更改哈希', () => {
  for (const mutate of [
    (s) => { s.chunks[1].acceptance = '降低标准' },
    (s) => { s.chunks[1].scope.allow = ['src/**'] },
    (s) => { s.chunks[1].scope.forbidden = ['删除文件', '发布'] },
    (s) => { s.chunks[0].deps = [] },
  ]) {
    const a = base()
    const b = base()
    mutate(b)
    assert.notEqual(contractHash(a), contractHash(b))
  }
})

test('版本仅契约变更递增，并写入 planHash', () => {
  const a = withContractVersion(base(), '')
  assert.equal(a.meta.planVersion, 1)
  assert.equal(a.meta.planHash, contractHash(a))
  const runtime = { ...a, meta: { ...a.meta, status: 'approved', assemblyStep: 8 } }
  const b = withContractVersion(runtime, a.meta.planHash)
  assert.equal(b.meta.planVersion, 1)
  const changed = { ...b, goal: ['新目标'] }
  const c = withContractVersion(changed, b.meta.planHash)
  assert.equal(c.meta.planVersion, 2)
  assert.notEqual(c.meta.planHash, b.meta.planHash)
})

test('规范化输出确定性字段序', () => {
  const n = normalizeContract(base())
  const lines = n.split('\n')
  assert.ok(lines[0].startsWith('G:'))
  assert.ok(lines[1].startsWith('N:'))
  assert.ok(lines.some((l) => l.startsWith('C:r1|')))
  assert.ok(lines.some((l) => l.startsWith('A:a1|')))
  const k = lines.filter((l) => l.startsWith('K:'))
  assert.ok(k[0].startsWith('K:c1|'))
  assert.ok(k[1].startsWith('K:c2|'))
})
