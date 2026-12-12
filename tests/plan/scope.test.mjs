import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { snapshot, checkScope, globMatch } from '../../dist/plan/scope.js'

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'plan-scope-'))
  const g = (a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' })
  g(['init', '-q']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't'])
  writeFileSync(join(dir, 'base.txt'), 'base')
  g(['add', '.']); g(['commit', '-qm', 'init'])
  return { dir, g }
}

test('P1-1 globMatch 基本语义', () => {
  assert.ok(globMatch('src/a.ts', 'src/**'))
  assert.ok(globMatch('a.ts', '*.ts'))
  assert.ok(!globMatch('src/a.ts', '*.ts'))
  assert.ok(globMatch('newdir/a.ts', 'newdir/a.ts'))
})

test('P1-1 删文件检测', () => {
  const { dir, g } = repo()
  writeFileSync(join(dir, 'keep.txt'), 'k'); g(['add', '.']); g(['commit', '-qm', 'keep'])
  const base = snapshot(dir)
  unlinkSync(join(dir, 'keep.txt'))
  const r = checkScope(dir, ['**'], [], ['删除文件'], base)
  assert.ok(r.deleted.includes('keep.txt'))
  rmSync(dir, { recursive: true, force: true })
})

test('P1-1 期间 git commit 不抹平越界', () => {
  const { dir, g } = repo()
  const base = snapshot(dir)
  writeFileSync(join(dir, 'outside.txt'), 'x'); g(['add', '.']); g(['commit', '-qm', 'outside'])
  const r = checkScope(dir, ['src/**'], [], [], base)
  assert.ok(r.outOfScope.includes('outside.txt'))
  rmSync(dir, { recursive: true, force: true })
})

test('P1-1 未跟踪新目录不折叠', () => {
  const { dir } = repo()
  const base = snapshot(dir)
  mkdirSync(join(dir, 'newdir'), { recursive: true })
  writeFileSync(join(dir, 'newdir', 'a.ts'), 'a'); writeFileSync(join(dir, 'newdir', 'b.ts'), 'b')
  const r = checkScope(dir, ['newdir/a.ts'], [], [], base)
  assert.ok(r.outOfScope.includes('newdir/b.ts'))
  rmSync(dir, { recursive: true, force: true })
})

test('P1-1 中文路径不转义', () => {
  const { dir } = repo()
  const base = snapshot(dir)
  writeFileSync(join(dir, '中文.txt'), 'x')
  const r = checkScope(dir, ['**'], [], [], base)
  assert.ok(r.changed.includes('中文.txt'))
  rmSync(dir, { recursive: true, force: true })
})

test('P1-1 子目录 cwd 剥离前缀', () => {
  const { dir, g } = repo()
  mkdirSync(join(dir, 'packages', 'app'), { recursive: true })
  writeFileSync(join(dir, 'packages', 'app', 'base.txt'), 'b')
  g(['add', '.']); g(['commit', '-qm', 'subdir'])
  const sub = join(dir, 'packages', 'app')
  const base = snapshot(sub)
  writeFileSync(join(sub, 'local.txt'), 'x')
  const r = checkScope(sub, ['local.txt'], [], [], base)
  assert.equal(r.outOfScope.length, 0)
  assert.ok(r.changed.includes('local.txt'))
  rmSync(dir, { recursive: true, force: true })
})
