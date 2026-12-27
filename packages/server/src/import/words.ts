// Keeps the guide's index of words (programmes_words, db/schema.ts) in order while a great many programmes come and
// go. SQLite puts it together out of pieces, one for each write, and joins them as it goes: whatever write happened
// to be next then did the work of thousands, and held the database for up to six seconds, with everything the server
// sends waiting along. So while an import writes, nothing is joined, and at the end all of it is, once, a little at a
// time. That is less work than joining them over and over, and what has gone from the guide goes from the index too:
// SQLite only notes that it has, and after two weeks of guides the index was eight times as large as it had to be,
// and a search took twice as long and more.

import type { Db } from '../db/sqlite'
import { letOthers } from '../db/turns'
import { A_TURN } from './shared'

/** (as a BigInt: it takes whole numbers only, and any other is written as one with a fraction) */
const tell = (db: Db, what: string, n: number) =>
  db.run('INSERT INTO programmes_words (programmes_words, rank) VALUES (?, ?)', what, BigInt(n))

/** SQLite's own: it joins four pieces of a size, and has to at sixteen. In between, neither happens by itself. */
const USUAL = { automerge: 4, crisismerge: 16, usermerge: 4 }
const BY_HAND = { automerge: 0, crisismerge: 1500, usermerge: 4 }
const set = (db: Db, to: typeof USUAL) => db.tx(() => {
  for (const [what, n] of Object.entries(to)) tell(db, what, n)
})

/** So many new pieces at most before they are joined, also in the middle: a search looks into each */
const MOST = 200
/** Fewer are left for SQLite to join */
const FEW = 4
/**
 * Pages joined at a time: how many fit in a turn is found out. Never fewer than these, as each time begins with
 * opening every piece there is, which would be most of the work then.
 */
const PAGES = 128

/** Those writing now, and how many pieces they have made: what one does within another is the outer one's to join */
const writing = new WeakMap<Db, { pieces: number }>()

/** Runs `write`, which writes many programmes or takes them out: `step` after each of its writes. */
export async function joiningWords<T> (db: Db, write: (step: () => Promise<void>) => Promise<T>): Promise<T> {
  const outer = writing.get(db)
  const made = outer ?? { pieces: 0 }
  const step = async () => {
    await letOthers()
    if (++made.pieces >= MOST) { await join(db); made.pieces = 0 }
  }
  if (outer) return write(step)
  writing.set(db, made)
  set(db, BY_HAND)
  try {
    return await write(step)
  } finally {
    // (also when it broke off: SQLite would do it all at once with the next write. A server that is stopped in the
    // middle leaves it to the next import.)
    try {
      if (made.pieces >= FEW) await join(db, true)
    } finally {
      writing.delete(db)
      set(db, USUAL)
    }
  }
}

/** Joins pieces of a size, or all there are (`all`) into one, as much at a time as fits in a turn */
async function join (db: Db, all = false) {
  let pages = PAGES
  const changes = () => Number(db.get<{ n: number }>('SELECT total_changes() n')!.n)
  // (less than nothing, to begin with: all of them count as being of one size)
  for (let n = all ? -pages : pages; ; n = pages) {
    const [before, began] = [changes(), performance.now()]
    tell(db, 'merge', n)
    const took = performance.now() - began
    // (what says so by SQLite's documentation: less than two rows changed)
    if (n > 0 && changes() - before < 2) return
    if (took > A_TURN) pages = Math.max(PAGES, pages >> 1)
    else if (took < A_TURN / 2) pages = Math.min(1000, pages * 2)
    await letOthers()
  }
}
