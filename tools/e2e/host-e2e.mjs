#!/usr/bin/env node
// v1.1.0 真实宿主 E2E（设计稿 §11.4 发布门禁）。需本机 DSH CLI + ~/.dsh/.credentials.yaml。
// 用法：node tools/e2e/host-e2e.mjs [--dsh <path>] [--home <DSH_HOME>]
// 凭证仅提取到子进程环境变量，不回显、不落盘。
import { readFileSync, writeFileSync, mkdtempSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'

const argv = process.argv.slice(2)
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def }
const DSH = opt('--dsh', 'D:/DSHraness/resources/runtime/cli/bin/dsh.cmd')
const HOME = opt('--home', join(tmpdir(), 'dsh-planmd-home'))
const PROFILE = 'planmd-e2e'
const repo = process.cwd()

function fail(msg) { console.error('E2E FAIL: ' + msg); process.exit(1) }
// 凭证（不回显）
const cred = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8')
const km = /DEEPSEEK_API_KEY:\s*(.+)/.exec(cred)
if (!km) fail('credentials 未找到 DEEPSEEK_API_KEY')
const key = km[1].trim().replace(/^["']|["']$/g, '')
const env = { ...process.env, DSH_HOME: HOME, DEEPSEEK_API_KEY: key }
const run = (args, cwd) => spawnSync(DSH, args, { cwd, env, shell: true, encoding: 'utf8', timeout: 180000 })

// profile（幂等）
run(['--profile', PROFILE, '--from-default-profile', 'headless', '--dump-config'], repo)
run(['plugin', '--profile', PROFILE, 'add', 'link:' + repo], repo)

// 临时 git 工作区
const ws = mkdtempSync(join(tmpdir(), 'planmd-e2e-'))
const g = (a) => execFileSync('git', a, { cwd: ws, encoding: 'utf8' })
g(['init', '-q']); g(['config', 'user.email', 'e2e@test']); g(['config', 'user.name', 'e2e'])
writeFileSync(join(ws, 'base.txt'), 'base'); writeFileSync(join(ws, '.gitignore'), '.planmd/\n')
g(['add', '.']); g(['commit', '-qm', 'init'])

const readState = () => {
  const base = join(ws, '.planmd')
  if (!existsSync(base)) return null
  for (const d of readdirSync(base)) {
    const sf = join(base, d, 'state.json')
    if (existsSync(sf)) return JSON.parse(readFileSync(sf, 'utf8'))
  }
  return null
}

// 轮 1：propose
const t1 = '当前目录是 git 仓库。请只调用 planmd_propose 工具，为「新增 hello.txt 文件」制定 full 计划草案：goal=["新增 hello.txt"]，chunks=[{id:"c1",title:"创建 hello.txt",weight:2,acceptance:"hello.txt 存在",scope:{allow:["hello.txt"],exceptions:[],forbidden:[]},deps:[]}]。只起草，不要 approve，不要执行，不要调用其他工具。完成后回复 done。'
const r1 = run(['--profile', PROFILE, '--json', t1], ws)
writeFileSync(join(ws, 'e2e-run1.log'), (r1.stdout || '') + (r1.stderr || ''))
const sid = /"sessionId":"(session-[^"]+)"/.exec(r1.stdout || '')
if (!sid) fail('轮 1 未取得 sessionId（模型未协作或 CLI 失败），见 ' + join(ws, 'e2e-run1.log'))
const st1 = readState()
if (!st1 || !st1.proposed) fail('轮 1 未生成 proposed 记录')
if (!(st1.proposed.seqBaseline > st1.proposed.step)) fail('seqBaseline 应 > assemblyStep（量纲验证）')
console.log('轮 1 OK: seqBaseline=' + st1.proposed.seqBaseline + ' step=' + st1.proposed.step + ' session=' + sid[1])

// 轮 2：恢复会话 approve + execute（cwd 必须 = ws）
const t2 = '可以，按这个做。请依次：1) planmd_approve，quote 传「可以，按这个做」；2) planmd_read；3) planmd_start_chunk id=c1；4) 创建 hello.txt 内容 hi；5) planmd_verify_chunk id=c1 result=pass。每步报告工具返回 ok/code。'
const r2 = run(['--profile', PROFILE, '--session-id', sid[1], '--permission-mode', 'workspace-write', '--approval-policy', 'never', '--json', t2], ws)
writeFileSync(join(ws, 'e2e-run2.log'), (r2.stdout || '') + (r2.stderr || ''))
if (!existsSync(join(ws, 'hello.txt'))) fail('轮 2 未创建 hello.txt（执行未完成），见 ' + join(ws, 'e2e-run2.log'))
const planBase = join(ws, '.planmd')
let planText = ''
for (const d of readdirSync(planBase)) { const pf = join(planBase, d, 'plan.md'); if (existsSync(pf)) planText = readFileSync(pf, 'utf8') }
if (!/status=completed/.test(planText)) fail('轮 2 计划未 completed')
if (!/prevWeight=2/.test(planText)) fail('prevWeight 未正确往返')
console.log('轮 2 OK: approve→read→start→verify 全链路 completed，prevWeight=2，L1 证据')
console.log('E2E PASS. 工作区与日志：' + ws)
