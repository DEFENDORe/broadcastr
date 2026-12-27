// Wrong passwords, and who has to wait for them. A try is counted when it begins and taken back when it was right:
// counted once the answer was there, hundreds sent at the same moment were all looked at before the first counted.
//
// Strangers must not be able to keep out whoever belongs here, though they may come from the same address (behind a
// proxy, in a container). So people outside, people at home, and browsers somebody signed in from before are
// counted apart from each other.

import { countedAs } from './whoAsks'

/** So many tries within so long (ms) */
interface Limit { most: number, within: number }
const MINUTE = 60_000
/** From one address */
const ADDRESS: Limit = { most: 10, within: 5 * MINUTE }
/** In one browser that was signed in before… */
const BROWSER: Limit = { most: 10, within: 5 * MINUTE }
/** …and in all of those at one address: whoever has a profile can have as many such browsers as they like */
const BROWSERS: Limit = { most: 30, within: 5 * MINUTE }
/** At one profile from outside, from however many addresses */
const PROFILE: Limit = { most: 30, within: 15 * MINUTE }

/** At the parental PIN: by one profile, or (to get into one that has no password) from one address */
const PIN: Limit = { most: 5, within: 5 * MINUTE }
/** …and at getting in from all addresses together: a child has more than one device, and a parent waits minutes */
const PIN_LOGIN: Limit = { most: 15, within: 5 * MINUTE }

/** Tries, by what they are counted for. `size`: for so many at most; the oldest go first, never all of them. */
class Counted {
  private lists = new Map<string, { at: number }[]>()
  constructor (private limit: Limit, private size = 5000) {}

  full (key: string, now = Date.now()) {
    const list = (this.lists.get(key) ?? []).filter((x) => now - x.at < this.limit.within)
    if (list.length) this.lists.set(key, list); else this.lists.delete(key)
    return list.length >= this.limit.most
  }

  /** Counts one; what it gives takes it back */
  add (key: string, now = Date.now()) {
    const one = { at: now }
    const list = this.lists.get(key) ?? []
    // (put at the end again: who tried last is forgotten last)
    this.lists.delete(key)
    this.lists.set(key, [...list, one].slice(-this.limit.most * 2))
    while (this.lists.size > this.size) this.lists.delete(this.lists.keys().next().value!)
    return () => {
      const left = (this.lists.get(key) ?? []).filter((x) => x !== one)
      if (left.length) this.lists.set(key, left); else this.lists.delete(key)
    }
  }

  /** Nothing is counted against this any more */
  forget (key: string) { this.lists.delete(key) }
}

/** Who tries. `device`: the browser, if somebody signed in from it before */
export interface Trying { ip: string, outside: boolean, device?: string }

export class Tries {
  private addresses = new Counted(ADDRESS)
  private browsers = new Counted(BROWSER)
  private known = new Counted(BROWSERS)
  /** (there are only so many profiles, so a flood of names nobody has can't push one of them out) */
  private profiles = new Counted(PROFILE)
  private names = new Counted(PROFILE)
  private apps = new Counted(ADDRESS)

  private address = (who: Trying) => (who.outside ? 'outside ' : 'home ') + countedAs(who.ip)

  /** Has whoever this is had too many, whatever they were tries at? */
  waits (who: Trying) {
    const at = this.address(who)
    return who.device ? this.browsers.full(who.device) || this.known.full(at) : this.addresses.full(at)
  }

  /**
   * A profile many addresses were guessing at is closed to strangers for a while; not to anybody at home, nor to a
   * browser that was signed in before, so whoever guesses can't keep its owner out. A name nobody has closes in the
   * same way, or this would tell which names there are.
   */
  closed (who: Trying, profile: { id?: string, name: string }) {
    if (!who.outside || who.device) return false
    return profile.id ? this.profiles.full(profile.id) : this.names.full(called(profile.name))
  }

  /** A try begins, and counts. What this gives takes it back: the password was right, or was never looked at. */
  begin (who: Trying, profile: { id?: string, name: string }): () => void {
    const at = this.address(who)
    const back = who.device ? [this.browsers.add(who.device), this.known.add(at)] : [this.addresses.add(at)]
    if (who.outside) back.push(profile.id ? this.profiles.add(profile.id) : this.names.add(called(profile.name)))
    return () => { for (const undo of back) undo() }
  }

  private pins = new Counted(PIN)
  private pinLogins = new Counted(PIN_LOGIN)
  /**
   * A try at the parental PIN. `who`: a profile, or "login:" and an address. Undefined: they have to wait. What it
   * gives says that it was right, and clears what that profile or address got wrong before.
   */
  beginPin (who: string): (() => void) | undefined {
    const login = who.startsWith('login:')
    if (this.pins.full(who) || (login && this.pinLogins.full('all'))) return undefined
    this.pins.add(who)
    const back = login ? this.pinLogins.add('all') : undefined
    return () => { this.pins.forget(who); back?.() }
  }

  /**
   * Other apps, with a password of their own. Counted by themselves: one that goes on asking with an old password
   * would keep people from signing in on the same device.
   */
  appWaits (ip: string) { return this.apps.full(countedAs(ip)) }
  appFailed (ip: string) { this.apps.add(countedAs(ip)) }
}

const called = (name: string) => name.trim().toLowerCase().slice(0, 80)
