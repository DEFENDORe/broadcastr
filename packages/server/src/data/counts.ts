// The numbers beside the groups in the group lists: how many lines the list of each has, which is fewer than what
// is in it where several copies are one line. Counted without making a single line, in one walk through what there is
// (groupCounts.ts), by the same rules as the lists: test/groupCounts.test.mjs holds the two against each other.

import type { VodKey } from '@broadcastr/core/lib/vodVersions'

export interface Counts {
  /** Every line there is under "All" */
  all: number
  /** By the group's id */
  groups: Map<string, number>
  /** All of one source, by its id */
  sources: Map<string, number>
}

/** Where something is listed: its group, and (unless it is left out of those) the lists that span groups */
export interface Place { group: string, source: string, spans: boolean }

interface Lines<T> { add (x: T): void, readonly size: number }

/** Something that counts lines, for each list by itself: only lines of one list are ever one */
export class Counted<T> {
  private all: Lines<T>
  private groups = new Map<string, Lines<T>>()
  private sources = new Map<string, Lines<T>>()

  /** `bySource`: whether anybody asks for the sources' own (only where there is more than one) */
  constructor (private make: () => Lines<T>, private bySource: boolean) { this.all = make() }

  add (x: T, { group, source, spans }: Place) {
    this.of(this.groups, group).add(x)
    if (!spans) return
    if (this.bySource) this.of(this.sources, source).add(x)
    this.all.add(x)
  }

  private of (lists: Map<string, Lines<T>>, key: string) {
    let l = lists.get(key)
    if (!l) lists.set(key, l = this.make())
    return l
  }

  counts (): Counts {
    const sizes = (lists: Map<string, Lines<T>>) => new Map([...lists].map(([k, l]) => [k, l.size]))
    return { all: this.all.size, groups: sizes(this.groups), sources: sizes(this.sources) }
  }
}

/** A movie or a show, as much of it as says which others are the same */
export interface Copy {
  id: string
  /** What copies of the same title have in common (`vodKey`) */
  key: VodKey
  tmdb?: number
  /** Matched by itself: a title of its own, whatever it is called */
  alone?: boolean
}

/** Every copy a line of its own, where they aren't combined */
export class Each implements Lines<Copy> {
  size = 0
  add () { this.size++ }
}

/** How many titles copies make: what `mergeVod` puts together, without doing so */
export class Titles implements Lines<Copy> {
  private years = new Map<string, (string | undefined)[]>()
  private byTmdb = new Map<number, string>()
  private joined = new Map<string, string>()
  private titles = new Set<string>()

  get size () { return this.titles.size }

  add (x: Copy) {
    let key = this.keyOf(x)
    if (x.tmdb) {
      const seen = this.byTmdb.get(x.tmdb)
      if (!seen) this.byTmdb.set(x.tmdb, this.root(key))
      else if (this.root(seen) !== this.root(key)) {
        // (two names for one title: from now on they are the same)
        const from = this.root(key)
        this.titles.delete(from)
        this.joined.set(from, this.root(seen))
      }
    }
    key = this.root(key)
    this.titles.add(key)
  }

  private root (key: string) {
    let k = key
    while (this.joined.has(k)) k = this.joined.get(k)!
    return k
  }

  private keyOf (x: Copy) {
    if (x.alone) return x.tmdb ? 'tmdb:' + x.tmdb : 'id:' + x.id
    const { title, year } = x.key
    if (!title) return 'id:' + x.id
    // The same name is another title when both say when they were made, more than a year apart (remakes)
    let years = this.years.get(title)
    if (!years) this.years.set(title, years = [])
    let i = years.findIndex((y) => !y || !year || Math.abs(Number(y) - Number(year)) <= 1)
    if (i < 0) i = years.push(year) - 1
    else years[i] ||= year
    return title + '#' + i
  }
}
