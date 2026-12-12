import { execFileSync } from 'node:child_process'

/** 简单 glob 匹配：** 跨目录，* 单层。 */
export function globMatch(file: string, pattern: string): boolean {
  const f = file.replace(/\\/g, '/')
  const p = pattern.replace(/\\/g, '/')
  const re = new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$')
  return re.test(f)
}

/** git 命令（禁路径转义，中文/空格安全）；失败返回 null。 */
function git(cwd: string, args: string[]): string | null {
  try { return execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8' }) } catch { return null }
}

/** 解析 porcelain v1 -z 状态为 文件→状态码（R/C 双路径跳过旧名）；兼容旧换行格式。 */
function parseStatusZ(z: string): Map<string, string> {
  const m = new Map<string, string>()
  if (!z.includes('\0')) {
    for (const l of z.split('\n').filter(Boolean)) m.set(l.slice(3).trim().replace(/^"|"$/g, ''), l.slice(0, 2))
    return m
  }
  const parts = z.split('\0')
  let i = 0
  while (i < parts.length) {
    const entry = parts[i]
    if (entry.length < 4) { i++; continue }
    const code = entry.slice(0, 2)
    m.set(entry.slice(3), code)
    i += (code[0] === 'R' || code[0] === 'C') ? 2 : 1
  }
  return m
}

/** git 基线快照（HEAD + 工作区，-uall 不折叠新目录）；非 git 返回 null；空仓库 HEAD 为空仍可用。 */
export function snapshot(cwd: string): string | null {
  const status = git(cwd, ['status', '--porcelain=v1', '-uall', '-z'])
  if (status === null) return null
  const head = (git(cwd, ['rev-parse', 'HEAD']) || '').trim()
  return head + '\n' + status
}

/** 当前变更文件列表（含未跟踪）；非 git 返回 null。 */
export function changedFiles(cwd: string): string[] | null {
  const z = git(cwd, ['status', '--porcelain=v1', '-uall', '-z'])
  if (z === null) return null
  return [...parseStatusZ(z).keys()]
}

/** 范围比对（基线差量 + 期间提交差量）；非 git 降级 unverified；子目录 cwd 剥离仓库前缀。 */
export function checkScope(cwd: string, allow: string[], exceptions: string[], forbidden: string[], baseline: string | null): { outOfScope: string[], deleted: string[], changed: string[], unverified: boolean } {
  if (baseline === null) return { outOfScope: [], deleted: [], changed: [], unverified: true }
  const nowZ = git(cwd, ['status', '--porcelain=v1', '-uall', '-z'])
  if (nowZ === null) return { outOfScope: [], deleted: [], changed: [], unverified: true }
  const nl = baseline.indexOf('\n')
  const baseHead = nl >= 0 ? baseline.slice(0, nl) : ''
  const base = parseStatusZ(nl >= 0 ? baseline.slice(nl + 1) : baseline)
  const now = parseStatusZ(nowZ)
  const detectDelete = forbidden.includes('删除文件')
  const delta = new Set<string>()
  const deleted = new Set<string>()
  for (const [f, code] of now) {
    if (base.get(f) === code) continue
    delta.add(f)
    if (detectDelete && code.includes('D')) deleted.add(f)
  }
  const nowHead = (git(cwd, ['rev-parse', 'HEAD']) || '').trim()
  if (baseHead !== '' && nowHead !== '' && nowHead !== baseHead) {
    const diffZ = git(cwd, ['diff', '--name-status', '-z', baseHead, nowHead])
    if (diffZ !== null) {
      const parts = diffZ.split('\0')
      let i = 0
      while (i < parts.length) {
        const st = parts[i]
        if (st === '') { i++; continue }
        const code = st[0]
        const file = parts[i + 1]
        if (file !== undefined && file !== '') {
          delta.add(file)
          if (detectDelete && code === 'D') deleted.add(file)
        }
        i += (code === 'R' || code === 'C') ? 3 : 2
      }
    }
  }
  const prefix = (git(cwd, ['rev-parse', '--show-prefix']) || '').trim()
  const strip = (f: string) => (prefix !== '' && f.startsWith(prefix) ? f.slice(prefix.length) : f)
  const changed = [...delta].map(strip)
  const deletedArr = [...deleted].map(strip)
  const outOfScope = changed.filter((f) => !allow.some((g) => globMatch(f, g)) && !exceptions.some((g) => globMatch(f, g)))
  return { outOfScope, deleted: deletedArr, changed, unverified: false }
}
