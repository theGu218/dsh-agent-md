import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importLegacyConstraints } from '../../dist/plan/legacy.js'
import { apply, name } from '../../dist/index.js'
import { createPlanStore } from '../../dist/plan/store.js'
import { createPlanTools } from '../../dist/plan/tools.js'

test('入口已切换为 dsh-plan-md', () => {
  assert.equal(name, 'dsh-plan-md')
  assert.equal(typeof apply, 'function')
})

test('legacy 导入：事实最高 w3，任务/归档不导入', () => {
  const md = '# agent.md\n\n<!-- dsh-agent-md:managed v1 -->\n\n## 事实与约束\n\n- 高权重约束 <!--m:a1 w3-->\n- 普通事实 <!--m:a2 w1-->\n\n## 任务\n\n- [ ] 旧任务 <!--m:t1 w3-->\n  验收：x\n\n## 归档（不注入；archive=false 可恢复）\n\n- 已归档 <!--m:a3 w2-->\n'
  const cs = importLegacyConstraints(md)
  assert.equal(cs.length, 2)
  assert.ok(cs.every((c) => c.weight <= 3))
  assert.ok(!cs.some((c) => c.id === 't1' || c.id === 'a3'))
})

test('planmd_import_legacy 工具落地', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-legacy-'))
  mkdirSync(join(dir, '.agentmd'), { recursive: true })
  writeFileSync(join(dir, '.agentmd', 'session-s.md'), '# agent.md\n\n<!-- dsh-agent-md:managed v1 -->\n\n## 事实与约束\n\n- 旧约束 <!--m:o1 w3-->\n')
  const store = createPlanStore({ planDirRaw: '.planmd', log: () => {}, maxFileBytes: 0 })
  const host = { cwdOf: () => dir, sessionKey: () => 's', isSubagent: () => false, userMessages: () => [] }
  const { definitions } = createPlanTools({ store, host, verify: { runVerify: async () => ({ ok: true }) }, log: () => {}, retention: 10, liteFileLimit: 4, allowVerify: false })
  const r = await definitions.find((d) => d.name === 'planmd_import_legacy').execute({}, {})
  assert.equal(r.ok, true)
  const s = store.readPlan(store.planFile(dir, 's'))
  assert.ok(s.constraints.some((c) => c.id === 'o1' && c.weight === 3))
  rmSync(dir, { recursive: true, force: true })
})
