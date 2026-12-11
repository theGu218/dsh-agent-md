import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateProbe, runProbe } from '../../dist/plan/preflight.js'
import { planReady } from '../../dist/plan/state.js'
import { emptyPlan, parsePlan, serializePlan } from '../../dist/plan/format.js'
import { emptyRuntime } from '../../dist/plan/store.js'

test('A+B 探针白名单/只读校验', () => {
  assert.equal(validateProbe('node', ['--version']), null)
  assert.equal(validateProbe('python', ['--version']), null)
  assert.equal(validateProbe('git', ['--version']), null)
  assert.equal(validateProbe('where', ['python']), null)
  assert.equal(validateProbe('which', ['node']), null)
  assert.equal(validateProbe('npm', ['install', 'x']), 'PROBE_ARGS_NOT_READONLY')
  assert.equal(validateProbe('python', ['-c', 'print(1)']), 'PROBE_ARGS_NOT_READONLY')
  assert.equal(validateProbe('curl', ['--version']), 'PROBE_TOOL_NOT_ALLOWED')
  assert.equal(validateProbe('node', ['--version', 'x', 'y']), 'PROBE_BAD_ARGS')
  assert.equal(validateProbe('/usr/bin/node', ['--version']), 'PROBE_BAD_COMMAND')
  assert.equal(validateProbe('where', ['a', 'b']), 'PROBE_BAD_ARGS')
})

test('A+B 真实探针：node exit0；不存在命令 exit≠0', async () => {
  const ok = await runProbe('node', ['--version'], process.cwd())
  assert.equal(ok.exitCode, 0)
  assert.ok(ok.output.length > 0)
  const bad = await runProbe('definitely-not-a-tool-xyz', ['--version'], process.cwd())
  assert.notEqual(bad.exitCode, 0)
})

test('A+B planReady：critical 未体检不就绪', () => {
  const s = emptyPlan('plan')
  s.assumptions = [{ id: 'a1', text: 'python 可用', critical: true }]
  const rt = emptyRuntime()
  assert.equal(planReady(s, rt).ready, false)
  rt.assumptionChecks.a1 = { status: 'confirmed', command: 'python', args: ['--version'], exitCode: 0, output: '3.12', atStep: 1 }
  assert.equal(planReady(s, rt).ready, true)
  rt.assumptionChecks.a1.status = 'disproven'
  assert.equal(planReady(s, rt).ready, false)
  const s2 = emptyPlan('plan'); s2.assumptions = [{ id: 'a2', text: '普通假设' }]
  assert.equal(planReady(s2, emptyRuntime()).ready, true)
  s.openQuestions = ['q']; rt.assumptionChecks.a1.status = 'confirmed'
  assert.equal(planReady(s, rt).ready, false)
})

test('A+B critical 假设往返', () => {
  const s = emptyPlan('plan')
  s.assumptions = [{ id: 'a1', text: 'python 可用', critical: true }, { id: 'a2', text: '普通假设' }]
  const md = serializePlan(s)
  assert.ok(md.includes('<!--a:a1 critical-->'))
  const b = parsePlan(md)
  assert.equal(b.assumptions.find((a) => a.id === 'a1').critical, true)
  assert.equal(b.assumptions.find((a) => a.id === 'a2').critical, undefined)
})
