// Lists that were put together before, kept until the data they come from changes.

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
    const entry = { value: Promise.resolve().then(build) as Promise<unknown[]>, n: 0 }
    this.map.set(key, entry)
    entry.value.then((list) => {
      entry.n = list.length
      let total = 0
      for (const e of this.map.values()) total += e.n
      for (const k of [...this.map.keys()]) {
        if (total <= this.maxItems || this.map.size <= 1 || k === key) continue
        total -= this.map.get(k)!.n
        this.map.delete(k)
      }
    }, () => this.map.delete(key))
    return entry.value as Promise<T[]>
  }
}
