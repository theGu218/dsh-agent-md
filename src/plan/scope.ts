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

/** 范围比对：越界文件 / 删除命中 / 不可验证。 */
export function checkScope(cwd: string, allow: string[], exceptions: string[], forbidden: string[]): { outOfScope: string[], deleted: string[], unverified: boolean } {
  const files = changedFiles(cwd)
  if (files === null) return { outOfScope: [], deleted: [], unverified: true }
  const outOfScope = files.filter((f) => !allow.some((g) => globMatch(f, g)) && !exceptions.some((g) => globMatch(f, g)))
  let deleted: string[] = []
  if (forbidden.includes('删除文件')) {
    try {
      const out = execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' })
      deleted = out.split('\n').filter((l) => /^( D|D |AD)/.test(l)).map((l) => l.slice(3).trim())
    } catch { /* ignore */ }
  }
  return { outOfScope, deleted, unverified: false }
}