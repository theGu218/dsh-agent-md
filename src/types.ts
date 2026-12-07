/** 记忆条目（契约层）。 */
export interface MemoryEntry {
  id: string
  kind: 'fact' | 'task'
  text: string
  weight: number
  done: boolean
  archived: boolean
  acceptance: string
  evidence: string
  reason: string
  lock: boolean
  uses: number
  lastUsed: number
  continuation: string[]
}

/** 一份记忆文件的状态。 */
export interface MemoryState {
  entries: MemoryEntry[]
  freeText: string[]
  turn: number
}
