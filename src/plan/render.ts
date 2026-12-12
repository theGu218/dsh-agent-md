import type { PlanState } from './types.js'
import type { RuntimeState } from './store.js'
import { activeChunk, planReady } from './state.js'
import { orderReadyChunks } from './weights.js'

/** 安全截断到预算：预算不足容纳后缀时硬切，绝不产生负索引。 */
export function clipToBudget(text: string, budget: number): string {
  if (budget <= 0) return ''
  if (text.length <= budget) return text
  const suffix = '\n…（用 planmd_read 看全文）'
  if (budget <= suffix.length) return text.slice(0, budget)
  return text.slice(0, budget - suffix.length) + suffix
}

/** 项目共识块：只渲染约束。 */
export function renderProject(state: PlanState): string {
  if (state.constraints.length === 0) return ''
  const lines = state.constraints.map((c) => '- [' + c.id + '] w' + c.weight + (c.lock ? ' 🔒' : '') + ' ' + c.text)
  return '### 项目共识（共享约束）\n' + lines.join('\n')
}

/** 动态计划注入；折叠优先级 w4 > 当前块验收 > 阻塞问题 > 其余 > 完成统计（spec §8.3）。 */
export function renderInjection(state: PlanState, rt: RuntimeState, maxChars: number): string {
  const tiers: string[] = []
  if (state.meta.status === 'blocked') tiers.push('⚠ 计划被暂停（blocked）。合法恢复：① planmd_revise 重提计划（回 proposed 重批）；② 若因手改被锁，planmd_update.acknowledgeEdit 接受手改并重批；③ 实在坏了 planmd_update.resetSession 重置（需用户同意）。勿手改文件。')
  const w4 = state.constraints.filter((c) => c.weight === 4 || c.lock)
  if (w4.length > 0) tiers.push('用户核心约束：\n' + w4.map((c) => '- [' + c.id + '] w' + c.weight + ' 🔒 ' + c.text).join('\n'))
  const act = activeChunk(state)
  if (act !== undefined) tiers.push('当前块 [' + act.id + '] ' + act.title + '（' + act.status + '）\n验收：' + act.acceptance)
  if (state.openQuestions.length > 0) tiers.push('阻塞性问题：\n' + state.openQuestions.map((q) => '- ' + q).join('\n'))
  const rd = planReady(state, rt)
  if (!rd.ready && (state.meta.status === 'clarifying' || state.meta.status === 'proposed')) tiers.push('⚠ 计划未就绪（先澄清/验证，不要催批准）：\n' + rd.missing.map((m) => '- ' + m).join('\n'))
  const rest = state.constraints.filter((c) => c.weight !== 4 && !c.lock)
  const ready = orderReadyChunks(state)
  const warn: string[] = []
  const unverified = state.chunks.filter((c) => c.status === 'done-unverified')
  if (unverified.length > 0) warn.push('⚠ 含未验证块 ' + unverified.length + ' 个')
  if (Object.values(rt.scopeCheck).includes('unverified')) warn.push('⚠ 范围不可验证（非 git）')
  if (rt.liteStats.count > 0) warn.push('lite 累计 ' + rt.liteStats.count + ' 次 / 影响文件 ' + rt.liteStats.files.length + ' 个')
  const w3 = state.constraints.filter((c) => c.weight === 3).length
  if (w3 > 5) warn.push('⚠ w3 约束 ' + w3 + ' 条偏多，请重评')
  const body: string[] = ['计划状态：' + state.meta.status + '（' + state.meta.mode + '，v' + state.meta.planVersion + '，assemblyStep ' + rt.assemblyStep + '）']
  if (rest.length > 0) body.push('其他约束：\n' + rest.map((c) => '- [' + c.id + '] w' + c.weight + ' ' + c.text).join('\n'))
  if (ready.length > 0) body.push('就绪块：' + ready.map((c) => c.id).join('、'))
  const w0 = state.chunks.filter((c) => c.weight === 0).length
  if (w0 > 0) body.push('已完成待清理 ' + w0 + ' 条')
  if (warn.length > 0) body.push(warn.join('\n'))
  tiers.push(body.join('\n'))
  let text = tiers.join('\n\n')
  if (maxChars > 0 && text.length > maxChars) {
    // 按优先级保留：逐层丢弃低优先级 tier，最后硬切。
    while (tiers.length > 1 && tiers.join('\n\n').length > maxChars) tiers.pop()
    text = tiers.join('\n\n')
    if (text.length > maxChars) text = clipToBudget(text, maxChars)
  }
  return text
}