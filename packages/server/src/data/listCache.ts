// Lists that were put together before, kept until the data they come from changes.

/**
 * No more lists than this are kept, however short. One with nothing in it costs its key all the same, and anybody
 * signed in can ask for a group that isn't there under any name they like: there was no end to those.
 */
const MOST_LISTS = 1000

/** A bounded cache for built lists (rebuilt when data or the settings they depend on change). */
export class ListCache {
  private map = new Map<string, { value: Promise<unknown[]>, n: number }>()
  constructor (private maxItems: number) {}
  get<T> (key: string, build: () => Promise<T[]> | T[]): Promise<T[]> {
    const hit = this.map.get(key)
    if (hit) {
      this.map.delete(key)
      this.map.set(key, hit)
      return hit.value as Promise<T[]>
    }
    const entry = { value: Promise.resolve().then(build) as Promise<unknown[]>, n: 1 }
    this.map.set(key, entry)
    entry.value.then((list) => {
      // (an empty one counts as one)
      entry.n = Math.max(1, list.length)
      let total = 0
      for (const e of this.map.values()) total += e.n
      // The oldest go first
      for (const k of [...this.map.keys()]) {
        const fits = total <= this.maxItems && this.map.size <= MOST_LISTS
        if (fits || this.map.size <= 1 || k === key) continue
        total -= this.map.get(k)!.n
        this.map.delete(k)
      }
    }, () => this.map.delete(key))
    return entry.value as Promise<T[]>
  }
}
