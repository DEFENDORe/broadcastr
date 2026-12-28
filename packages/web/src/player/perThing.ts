// Something set by hand for one title or one channel, kept on the device: the last few hundred of them.

export class PerThing<T> {
  private all: [string, T][] | undefined

  constructor (private key: string, private most: number, private good: (v: unknown) => v is T) {}

  private read () {
    if (this.all) return this.all
    let list: unknown
    try { list = JSON.parse(localStorage.getItem(this.key) ?? '[]') } catch { /* storage off, or not ours */ }
    return this.all = (Array.isArray(list) ? list : []).filter((x): x is [string, T] =>
      Array.isArray(x) && typeof x[0] === 'string' && this.good(x[1]))
  }

  get (id: string): T | undefined { return this.read().find(([k]) => k === id)?.[1] }

  /** Undefined: nothing of its own any more */
  set (id: string, v: T | undefined) {
    this.all = this.read().filter(([k]) => k !== id)
    if (v !== undefined) this.all.push([id, v])
    this.all = this.all.slice(-this.most)
    try { localStorage.setItem(this.key, JSON.stringify(this.all)) } catch { /* storage off or full */ }
  }
}
