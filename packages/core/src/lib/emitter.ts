// Minimal EventEmitter (replaces Node's 'events' in the browser bundle).
export class EventEmitter {
  private _l = new Map<string, Function[]>()
  on (event: string, fn: (...args: any[]) => unknown): this {
    const arr = this._l.get(event)
    if (arr) arr.push(fn); else this._l.set(event, [fn])
    return this
  }
  off (event: string, fn: Function): this {
    const arr = this._l.get(event)
    if (arr) this._l.set(event, arr.filter((f) => f !== fn))
    return this
  }
  emit (event: string, ...args: unknown[]): boolean {
    const arr = this._l.get(event)
    if (!arr || arr.length === 0) return false
    for (const f of arr.slice()) f(...args)
    return true
  }
}
export default EventEmitter
