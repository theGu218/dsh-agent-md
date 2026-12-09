import type { EvidenceRecord } from './types.js'

/** 证据分级（spec §9.1）：插件执行命令→L2；插件计算 diff→L1；模型自报→L3。 */
export function classify(input: { summary: string, exitCode?: number, argv?: string[], pluginComputed?: boolean }, atStep: number): EvidenceRecord {
  if (input.exitCode !== undefined && input.argv !== undefined) {
    return { level: 'L2', summary: input.summary, argv: input.argv, exitCode: input.exitCode, atStep }
  }
  if (input.pluginComputed === true) return { level: 'L1', summary: input.summary, atStep }
  return { level: 'L3', summary: input.summary, atStep }
}
export function hasObjective(evidence: EvidenceRecord[]): boolean {
  return evidence.some((e) => e.level === 'L1' || e.level === 'L2')
}