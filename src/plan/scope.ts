import { execFileSync } from 'node:child_process'

/** 简单 glob 匹配：** 跨目录，* 单层。 */
export function globMatch(file: string, pattern: string): boolean {
  const f = file.replace(/\\/g, '/')
  const p = pattern.replace(/\\/g, '/')
  const re = new RegExp('^' + p.replace(/[.+^${}()|[\]]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$')
  return re.test(f)
}

/** git 基线快照；非 git 返回 null（降级 unverified）。 */
export function snapshot(cwd: string): string | null {
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()
    const status = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' })
    return head + '\n' + status
  } catch { return null }
}

/** 当前变更文件列表（含未跟踪）；非 git 返回 null。 */
export function changedFiles(cwd: string): string[] | null {
  try {
    const out = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' })
    return out.split('\n').filter(Boolean).map((l) => l.slice(3).trim().replace(/^"|"$/g, ''))
  } catch { return null }
}

/** 解析 porcelain 状态为 文件→状态码。 */
function statusMap(status: string): Map<string, string> {
  const m = new Map<string, string>()
  for (const l of status.split('\n').filter(Boolean)) m.set(l.slice(3).trim().replace(/^"|"$/g, ''), l.slice(0, 2))
  return m
}

/** 范围比对（基线差量）：只检查启动后新增/变化的文件；非 git 降级 unverified。 */
export function checkScope(cwd: string, allow: string[], exceptions: string[], forbidden: string[], baseline: string | null): { outOfScope: string[], deleted: string[], changed: string[], unverified: boolean } {
  if (baseline === null) return { outOfScope: [], deleted: [], changed: [], unverified: true }
  let current: string
  try { current = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' }) } catch { return { outOfScope: [], deleted: [], changed: [], unverified: true } }
  const base = statusMap(baseline.includes('\n') ? baseline.slice(baseline.indexOf('\n') + 1) : '')
  const now = statusMap(current)
  const delta: string[] = []
  const deleted: string[] = []
  for (const [f, code] of now) {
    if (base.get(f) === code) continue
    delta.push(f)
    if (forbidden.includes('删除文件') && /^( D|D |AD)/.test(code)) deleted.push(f)
  }
  const outOfScope = delta.filter((f) => !allow.some((g) => globMatch(f, g)) && !exceptions.some((g) => globMatch(f, g)))
  return { outOfScope, deleted, changed: delta, unverified: false }
}