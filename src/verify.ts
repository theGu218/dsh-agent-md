import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { clip } from './format.js'

const execFileAsync = promisify(execFile)

/** 真实验收命令默认白名单（仅裸命令名，无 shell）。需 allowVerify=true 才启用。
 * 默认不含 git/wc：git 可 push --force/reset --hard（破坏性），wc 在 Windows 不存在；如需请显式加入 verifyAllowlist。 */
export const DEFAULT_VERIFY_ALLOWLIST = ['npm', 'node']
export const DEFAULT_VERIFY_TIMEOUT = 30000

/** Windows 的 npm 是 .cmd shim，execFile 无 shell 无法启动（ENOENT/EINVAL）。
 * 解析 npm-cli.js 用当前 Node 可执行文件直接跑，保持无 shell；其余命令（.exe）原样启动。 */
function resolveVerifySpawn(command: string, args: string[]): { file: string, args: string[] } | null {
  if (command === 'npm') {
    const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (existsSync(npmCli)) return { file: process.execPath, args: [npmCli, ...args] }
    if (process.platform === 'win32') return null
  }
  return { file: command, args }
}

/** 验收层：白名单裸命令 + 无 shell + 超时；exit 0 才完成，真实输出当证据。 */
export function createVerify(opts: { allowVerify: boolean, verifyAllowlist: string[], verifyTimeout: number, maxEvidence: number }) {
  const { allowVerify, verifyAllowlist, verifyTimeout, maxEvidence } = opts
  /** 真实验收命令：仅 allowVerify 开启时执行；裸命令名 + 白名单 + execFile（无 shell）+ 超时。 */
  async function runVerify(verify: unknown, cwd: string): Promise<{ ok: boolean, message?: string, evidence?: string }> {
    if (!allowVerify) {
      return { ok: false, message: '真实验收命令未启用（配置 allowVerify=true 才可用）。当前请用可核对的 evidence 文本标完成。' }
    }
    const v = (verify !== null && typeof verify === 'object' ? verify : {}) as { command?: unknown, args?: unknown }
    const command = typeof v.command === 'string' ? v.command.trim() : ''
    if (command === '' || /[\s/\\]/.test(command)) {
      return { ok: false, message: 'verify.command 必须是白名单里的裸命令名（如 npm/node/git），不能带路径、空格或 shell 语法。' }
    }
    if (!verifyAllowlist.includes(command)) {
      return { ok: false, message: `命令 ${command} 不在允许列表（${verifyAllowlist.join(', ')}）。可在配置 verifyAllowlist 增补。` }
    }
    const args = Array.isArray(v.args) ? v.args.map((x) => String(x)) : []
    if (args.length > 32 || args.some((x) => x.length > 500)) {
      return { ok: false, message: 'verify.args 过长或过多。' }
    }
    const spawn = resolveVerifySpawn(command, args)
    if (spawn === null) {
      return { ok: false, message: '此平台无法以无 shell 方式启动 ' + command + '（Windows 的 npm 是 .cmd 且未找到 npm-cli.js）。请改用 node 直接跑脚本。' }
    }
    try {
      const { stdout } = await execFileAsync(spawn.file, spawn.args, {
        cwd,
        timeout: verifyTimeout,
        windowsHide: true,
        shell: false,
        maxBuffer: 1024 * 1024,
      })
      const out = (stdout || '').replace(/\s+/g, ' ').trim()
      const evidence = clip('验证命令 ' + command + (args.length > 0 ? ' ' + args.join(' ') : '') + ' → exit 0' + (out !== '' ? ' | ' + out : ''), maxEvidence)
      return { ok: true, evidence }
    } catch (err) {
      const e = err as { code?: unknown, stderr?: unknown, stdout?: unknown, message?: unknown }
      const code = e.code !== undefined ? e.code : '?'
      const detail = ((e.stderr || e.stdout) || e.message || String(err)).toString().replace(/\s+/g, ' ').trim()
      const plat = code === 'ENOENT' && process.platform === 'win32' ? '（Windows 上该命令可能不存在，如 wc；请换用可用命令或显式配置）' : ''
      return { ok: false, message: `验收命令失败（exit ${code}）：${clip(detail, 300)}${plat}。完成被拒绝，请修复后重试。` }
    }
  }
  return { runVerify }
}
