import { parse } from '../format.js'
import type { Constraint } from './types.js'

/** 旧 agent-md 导入（spec §10.2）：只导入事实/约束，最高 w3；任务不迁移。 */
export function importLegacyConstraints(oldMd: string): Constraint[] {
  const state = parse(oldMd)
  const out: Constraint[] = []
  for (const e of state.entries) {
    if (e.kind !== 'fact' || e.archived) continue
    out.push({ id: e.id, text: e.text, weight: Math.min(e.weight, 3) as Constraint['weight'], lock: false, reason: 'legacy 导入（升 w4 需用户确认）', source: 'model', quote: '' })
  }
  return out
}