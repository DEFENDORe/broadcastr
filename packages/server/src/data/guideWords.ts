// Looking for programmes by the words in them, for somebody who searches and for the recording rules. It runs in a
// thread of its own (import/worker.ts): of the most frequent words ("the", "news") every programme that has one has to
// be looked at to find the soonest, which is seconds of a big guide. Only a small one is searched right here (SMALL).

import type { Programme } from '@broadcastr/core/types'
import type { Db, Row } from '../db/sqlite'
import { PROGRAMME_COLS, toProgramme } from '../db/rows'
import { normTitle, tellingWord } from '../record/titles'

/**
 * Up to this many programmes (by their numbers, which is at least as many) are searched on the main thread: the worst
 * search there is, for "the", takes some 10 ms then, and starting a thread took 100 and more.
 */
export const SMALL = 20_000

/**
 * What to ask the guide's index of words for: every one of these, as the beginning of a word. Undefined: there is no
 * word in it. (Each word by itself: the index doesn't know which stand next to each other, only that they are there.)
 */
function guideWords (said: string): string | undefined {
  const words = said.normalize('NFC').replace(/[\u0300-\u036f]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const long = words.filter((w) => w.length > 1)
  return (long.length ? long : words).map((w) => `"${w}"*`).join(' ') || undefined
}

/** Written without spaces between the words: the search index takes a whole title for one word there */
const NO_SPACES = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u

/** Programmes that aren't over and have words beginning like these somewhere, the soonest first */
export const programmesWith = (db: Db, said: string, after: number, limit: number): Programme[] =>
  [...having(db, said, after, undefined, limit)].map(toProgramme)

function having (db: Db, said: string, after: number, key?: string, limit = -1): Iterable<Row> {
  const words = guideWords(said)
  if (!words) return []
  const inside = NO_SPACES.test(said)
  const what = inside ? '%' + said.trim().split(/\s+/)[0].replace(/[%_]/g, '') + '%' : words
  const rows = db.raw.prepare(
    `SELECT ${PROGRAMME_COLS} FROM programmes
      WHERE ${inside
        ? "(title || ' ' || COALESCE(sub, '') || ' ' || COALESCE(descr, '')) LIKE ?"
        : 'id IN (SELECT rowid FROM programmes_words WHERE programmes_words MATCH ?)'} AND stop > ?
      ${key === undefined ? '' : 'AND epg_key = ?'} ORDER BY start LIMIT ?`
  )
  return rows.iterate(...(key === undefined ? [what, after, limit] : [what, after, key, limit])) as Iterable<Row>
}

/** Programmes under one title: `key` is the only guide channel to look in, if there is one */
export interface Called { title: string, key?: string }
/** The most of one title that are of any use: a rule books sixty at a time */
const MOST = 2000

/**
 * What is to come under each of these titles, the soonest first. Narrowed by the title's most telling word, and every
 * programme with it is looked at. (Only so many were once: for "The Simpsons" the next 2000 with "the" in the title,
 * so later airings were never found or scheduled.)
 */
export function programmesCalled (db: Db, asked: Called[], after: number): Programme[][] {
  return asked.map(({ title, key }) => {
    const want = normTitle(title)
    const out: Programme[] = []
    if (!want || key === '') return out
    for (const r of having(db, tellingWord(title), after, key)) {
      if (normTitle(String(r.title)) !== want) continue
      out.push(toProgramme(r))
      if (out.length >= MOST) break
    }
    return out
  })
}
