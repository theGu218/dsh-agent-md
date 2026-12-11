import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const execFileAsync = promisify(execFile)

/** 只读体检白名单（spec §5.6）：版本/帮助检查 + where/which 查存在。严禁安装/改环境。 */
const PREFLIGHT_TOOLS = new Set(['node', 'npm', 'python', 'python3', 'py', 'git', 'java', 'go', 'rustc', 'cargo', 'dotnet'])
const READONLY_FLAGS = new Set(['--version', '-v', '-version', 'version', '--help', '-h', 'help'])

/** 校验探针是否只读白名单；返回错误码或 null。 */
export function validateProbe(command: string, args: string[]): string | null {
  if (typeof command !== 'string' || command.trim() === '' || /[\s/\\]/.test(command)) return 'PROBE_BAD_COMMAND'
  const cmd = command.trim().toLowerCase()
  if (cmd === 'where' || cmd === 'which') {
    if (args.length !== 1 || args[0].startsWith('-') || /[\s/\\&|;]/.test(args[0])) return 'PROBE_BAD_ARGS'
    return null
  }
  if (!PREFLIGHT_TOOLS.has(cmd)) return 'PROBE_TOOL_NOT_ALLOWED'
  if (args.length === 0 || args.length > 2) return 'PROBE_BAD_ARGS'
  if (!args.every((a) => READONLY_FLAGS.has(String(a).toLowerCase()))) return 'PROBE_ARGS_NOT_READONLY'
  return null
}

/** Windows 的 npm 是 .cmd shim，无 shell 无法启动；解析 npm-cli.js 用当前 Node 跑（复用 verify 思路）。 */
function resolveSpawn(command: string, args: string[]): { file: string, args: string[] } | null {
  if (command === 'npm') {
    const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (existsSync(npmCli)) return { file: process.execPath, args: [npmCli, ...args] }
    if (process.platform === 'win32') return null
  }
  return { file: command, args }
}

/** 执行只读探针：无 shell + 超时 10s + 输出有界；返回 exitCode 与输出（客观证据）。 */
export async function runProbe(command: string, args: string[], cwd: string): Promise<{ exitCode: number, output: string }> {
  const spawn = resolveSpawn(command, args)
  if (spawn === null) return { exitCode: -1, output: '此平台无法以无 shell 方式启动 ' + command }
  try {
    const { stdout, stderr } = await execFileAsync(spawn.file, spawn.args, { cwd, timeout: 10000, windowsHide: true, shell: false, maxBuffer: 256 * 1024 })
    const out = ((stdout || '') + ' ' + (stderr || '')).replace(/\s+/g, ' ').trim().slice(0, 200)
    return { exitCode: 0, output: out }
  } catch (err) {
    const e = err as { code?: unknown, stdout?: unknown, stderr?: unknown, message?: unknown }
    const code = typeof e.code === 'number' ? e.code : (e.code === 'ENOENT' ? 127 : -1)
    const out = (((e.stdout || '') + ' ' + (e.stderr || '')) || e.message || String(err)).toString().replace(/\s+/g, ' ').trim().slice(0, 200)
    return { exitCode: code, output: out }
  }
}
