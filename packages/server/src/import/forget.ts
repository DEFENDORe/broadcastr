// Takes programmes out of the guide a few at a time. A big guide is a hundred thousand rows: gone in one go, whoever
// else wanted to write to the database meanwhile (where somebody is in a film, say) had to wait for it, and the
// server with every stream it sends waits along.

import type { Db } from '../db/sqlite'
import { A_TURN } from './shared'
import { joiningWords } from './words'

/** Every programme for which `where` holds */
export async function forgetProgrammes (db: Db, where: string, ...params: (string | number)[]) {
  // (looked up once: asked for the next few each time, it went past all those that stay again and again)
  const gone: number[] = []
  await db.slowly<{ id: number }>(`SELECT id FROM programmes WHERE ${where}`, params, (r) => { gone.push(r.id) })
  await forgetThese(db, gone)
}

/** These programmes, by their numbers */
export async function forgetThese (db: Db, gone: number[]) {
  if (!gone.length) return
  // (many with one question: one for each took three times as long, for what SQLite does around every one)
  const drop = db.stmt('DELETE FROM programmes WHERE id IN (SELECT value FROM json_each(?))')
  await joiningWords(db, async (step) => {
    // (how many fit in a turn is found out)
    for (let i = 0, n = 200; i < gone.length;) {
      const began = performance.now()
      const some = gone.slice(i, i + n)
      db.tx(() => drop.run(JSON.stringify(some)))
      i += some.length
      const by = A_TURN / (performance.now() - began)
      n = Math.max(100, Math.min(5000, Math.round(n * Math.min(2, by))))
      await step()
    }
  })
}
