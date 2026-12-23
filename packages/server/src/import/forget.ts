// Takes programmes out of the guide a few at a time. A big guide is a hundred thousand rows: gone in one go, whoever
// else wanted to write to the database meanwhile (where somebody is in a film, say) had to wait for it, and the
// server with every stream it sends waits along.

import { setTimeout as sleep } from 'node:timers/promises'
import type { Db } from '../db/sqlite'

const AT_ONCE = 2000
/** Long enough for whoever waits for the database to get its turn (ms) */
const PAUSE = 15

/** Every programme for which `where` holds */
export async function forgetProgrammes (db: Db, where: string, ...params: (string | number)[]) {
  const some = `DELETE FROM programmes WHERE id IN (SELECT id FROM programmes WHERE ${where} LIMIT ${AT_ONCE})`
  while (Number(db.run(some, ...params).changes) === AT_ONCE) await sleep(PAUSE)
}
