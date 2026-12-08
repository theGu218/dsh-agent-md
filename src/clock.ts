import { boundMap } from './util.js'

const MAX_TURN_FILES = 1024

/** 轮次钟·单一所有者：turn 的读取/推进/基线恢复归一处（R3 根因的结构性修复）。 */
export function createClock() {
  const turns = new Map<string, number>()
  return {
    currentTurn(file: string): number {
      return turns.get(file) || 0
    },
    bump(file: string): void {
      const next = (turns.get(file) || 0) + 1
      turns.delete(file)
      turns.set(file, next)
      boundMap(turns, MAX_TURN_FILES)
    },
    /** 首读文件时恢复基线（仅当尚未跟踪且文件 turn>0）。 */
    ensureBaseline(file: string, turnFromFile: number): void {
      if (!turns.has(file) && turnFromFile > 0) {
        turns.delete(file)
        turns.set(file, turnFromFile)
        boundMap(turns, MAX_TURN_FILES)
      }
    },
  }
}
export type Clock = ReturnType<typeof createClock>
