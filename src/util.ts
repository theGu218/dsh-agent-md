/** 有界 Map：超出上限按插入序淘汰最旧键（访问时 delete+set 刷新位置即近似 LRU）。 */
export function boundMap<K, V>(map: Map<K, V>, max: number): void {
  if (map.size <= max) return
  let n = map.size - max
  for (const key of map.keys()) {
    map.delete(key)
    if (--n <= 0) break
  }
}
