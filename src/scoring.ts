import type { MemoryEntry } from './types.js'

/**
 * 有效权重 = 声明权重 − 闲置降档。锁定 / 已完成 / fact（约束长期有效）/ 未跟踪引用者不降。
 * w3 任务最多降到 2：高权重条目不该因闲置沉底。降档只影响渲染详略，
 * 不改声明权重，被引用后自动回升（可逆）。
 */
export function effectiveWeight(entry: MemoryEntry, turn: number, decayTurns: number): number {
  if (entry.lock || entry.done || entry.kind === 'fact' || !(entry.lastUsed > 0)) return entry.weight
  const age = Math.max(0, turn - entry.lastUsed)
  const notches = Math.floor(age / decayTurns)
  const floor = entry.weight === 3 ? 2 : 1
  return Math.max(floor, Math.min(3, entry.weight - notches))
}

/** 字符二元组集合（无依赖的中文相关度近似）。 */
export function bigrams(text: string): Set<string> {
  const set = new Set<string>()
  const t = text.replace(/\s+/g, '')
  for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2))
  return set
}

/** 相关度 = 条目二元组在当前上下文二元组里命中的比例（0–1）。 */
export function relevanceScore(text: string, ctxGrams: Set<string> | null): number {
  if (ctxGrams === null || ctxGrams.size === 0) return 0
  const grams = bigrams(text)
  if (grams.size === 0) return 0
  let hit = 0
  for (const g of grams) if (ctxGrams.has(g)) hit++
  return hit / grams.size
}
