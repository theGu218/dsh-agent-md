import { createHash } from 'node:crypto'

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9]|project|session-project)$/i

/** 会话目录名清洗（spec §6.1）：白名单字符、长度 64、Windows 保留名、大小写碰撞加短哈希。 */
export function sanitizeSessionId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
  let base = cleaned === '' ? 'session' : cleaned.toLowerCase()
  if (RESERVED.test(base)) base = 's-' + base
  // 清洗/截断/大小写变化时附加原始 id 短哈希，避免不同 id 碰撞到同一目录。
  if (raw !== base) base += '-' + createHash('sha1').update(raw).digest('hex').slice(0, 8)
  return base.slice(0, 64)
}
