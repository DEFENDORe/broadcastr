// Long work done a little at a time, as one thread does everything here, the streams included: a generator says where
// it may be interrupted, and `paced` lets whoever waits go first now and then.

import { collator } from '@broadcastr/core/lib/util'
import type { App } from '../app'

/** How long a step of `paced` may be (ms) */
const STEP = 8

/** Does something that says where it may be interrupted, and lets everything else that waits go first now and then */
export async function paced<T> (steps: Generator<unknown, T>): Promise<T> {
  for (let until = performance.now() + STEP; ;) {
    const step = steps.next()
    if (step.done) return step.value
    if (performance.now() < until) continue
    await new Promise((r) => setImmediate(r))
    until = performance.now() + STEP
  }
}

/** The same in one go */
export function atOnce<T> (steps: Generator<unknown, T>): T {
  for (;;) { const step = steps.next(); if (step.done) return step.value }
}

/** By name, as `sort` would: sorted some at a time and then joined, as a hundred thousand names take a second */
export function * sortedByName<T extends { name: string }> (list: T[]): Generator<undefined, T[]> {
  let runs: T[][] = []
  for (let i = 0; i < list.length; i += 1000) {
    runs.push(list.slice(i, i + 1000).sort((a, b) => collator.compare(a.name, b.name)))
    yield
  }
  while (runs.length > 1) {
    const next: T[][] = []
    for (let r = 0; r < runs.length; r += 2) {
      const [a, b] = [runs[r], runs[r + 1]]
      if (!b) { next.push(a); continue }
      const out: T[] = []
      for (let i = 0, k = 0; i < a.length || k < b.length;) {
        out.push(k >= b.length || (i < a.length && collator.compare(a[i].name, b[k].name) <= 0) ? a[i++] : b[k++])
        if (out.length % 1000 === 0) yield
      }
      next.push(out)
    }
    runs = next
  }
  return runs[0] ?? []
}

/** The rows of a table, some at a time, with a moment for others between them */
export function * rowsOf (
  db: App['db'], table: string, cols: string, take: (r: Record<string, unknown>) => void
): Generator<undefined, void> {
  let last = 0
  const st = db.stmt(`SELECT rowid AS at, ${cols} FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 1000`)
  for (;;) {
    const rows = st.all(last) as Record<string, unknown>[]
    for (const r of rows) take(r)
    if (rows.length < 1000) return
    last = Number(rows[rows.length - 1].at)
    yield
  }
}
