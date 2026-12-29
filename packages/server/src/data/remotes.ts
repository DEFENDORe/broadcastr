// Devices driving each other: the phone as the TV's remote, and "play this over there"
// (what is said: core/src/remote.ts).
//
// Every open page has a connection for events, and says on which device it is and what its player is
// doing. A command goes down that connection of the device it is for. Only between devices of the
// same profile: whoever is signed in as Kim on a phone can drive what is signed in as Kim on the TV.
// So nobody gets to see or do with it what they couldn't there by hand, and what is locked or not
// for a kids profile stays so, as the device that plays asks for it itself.

import { readCommand, readState, type RemoteDevice, type RemoteState } from '@broadcastr/core/remote'
import { overtaken, readBeat, type Beat } from '@broadcastr/core/together'
import type { App } from '../app'
import type { Casts } from '../cast/casts'
import type { EventClient } from '../http/events'
import { HttpError } from '../http/router'
import type { Devices } from './devices'

/** Changes this close together (ms) are told as one: a channel change is several */
const TOGETHER = 60
/**
 * A page that follows says so again every quarter of a minute (web/src/app/together.ts); not heard of for this long
 * (ms), it is gone. A phone that is locked or changes networks doesn't close its connection: for as long as that
 * looked open, which can be many minutes, the device that leads said that somebody keeps in step with it.
 */
const SILENT = 75_000

export class Remotes {
  private states = new Map<number, { state: RemoteState, at: number }>()
  private waiting = new Map<string, ReturnType<typeof setTimeout>>()
  /** Profiles whose pages have a list with something in it: they also want to hear when it is empty again */
  private told = new Set<string>()

  private sweep = setInterval(() => this.forgetSilent(), 15_000)

  constructor (private app: App, private devices: Devices, private casts?: Casts) {
    if (casts) casts.changed = () => this.renamed()
    this.sweep.unref?.()
    app.events.onClients = (c, open) => {
      // (one that leads may have missed the last word on that while its connection was broken)
      if (open && c.device) this.tellLed(c.device, c)
      if (!open) {
        this.states.delete(c.id)
        const led = this.follows.get(c.id)?.device
        this.follows.delete(c.id)
        if (led) this.tellLed(led)
        // (the last page of a device that led: what it said last is no longer so)
        if (c.device && !this.app.events.open().some((o) => o.device === c.device)) this.beats.delete(c.device)
      }
      this.changed(c.userId)
    }
  }

  // ---------------------------------------------------------------- Watching together
  //
  // A page keeps in step with a device (core/src/together.ts): the device is told that somebody does, and from
  // then on says what it shows and when, which is passed on. Within a profile, as everything here. Only ids are
  // passed on, and whoever follows asks for the thing itself, so locks and kids limits hold.

  /** The page that follows (by its connection) → the device it follows */
  private follows = new Map<number, { device: string, by: string, userId: string, at: number }>()
  /** What each device that leads said last */
  private beats = new Map<string, Beat>()

  /** The open pages of a device of this profile */
  private led (userId: string, device: string) {
    return this.pages(userId).filter((c) => c.device === device)
  }

  /** A page begins to keep in step with a device (`on`), or stops */
  follow (
    userId: string,
    device: string | undefined,
    client: unknown,
    leader: string,
    on: boolean
  ) {
    // Stopping is for the device, whichever connection it says so on: the one it began on may be dead by now, and
    // nobody has noticed. (Another tab of it that still follows says so again in a moment.)
    if (!on) {
      const mine = this.followersOf(leader).filter(([, f]) => f.by === device && f.userId === userId)
      for (const [id] of mine) this.follows.delete(id)
      if (mine.length) this.tellLed(leader)
      return true
    }
    const page = this.pages(userId).find((c) => c.id === client && c.device === device)
    if (!page) return false
    const had = this.follows.get(page.id)
    // (it only says that it is still there)
    if (had?.device === leader) { had.at = Date.now(); return true }
    const was = had?.device
    this.follows.delete(page.id)
    if (leader === device || !this.pageOf(userId, leader)) {
      if (was) this.tellLed(was)
      throw new HttpError(
        404,
        "That device isn't connected any more. Open broadcastr on it and play something there.",
        'device_gone'
      )
    }
    this.follows.set(page.id, { device: leader, by: page.device, userId, at: Date.now() })
    this.tellLed(leader)
    const last = this.beats.get(leader)
    if (last) this.app.events.to(page, { type: 'beat', device: leader, beat: last })
    if (was) this.tellLed(was)
    return true
  }

  /** Pages that follow and haven't been heard of for a while are counted out */
  private forgetSilent () {
    const led = new Set<string>()
    for (const [id, f] of this.follows) {
      if (Date.now() - f.at < SILENT) continue
      this.follows.delete(id)
      led.add(f.device)
    }
    for (const device of led) this.tellLed(device)
  }

  private followersOf (device: string) {
    return [...this.follows].filter(([, f]) => f.device === device)
  }

  /** The devices that keep in step with this one: where it goes they go, so what they play is not in its way */
  following (device: string | undefined): string[] {
    if (!device) return []
    const on = new Map(this.app.events.open().map((c) => [c.id, c.device]))
    const devices = this.followersOf(device).map(([page]) => on.get(page))
    return [...new Set(devices.filter((d): d is string => !!d && d !== device))]
  }

  /** The device this one keeps in step with, if it does */
  leaderOf (device: string | undefined): string | undefined {
    if (!device) return undefined
    const on = new Map(this.app.events.open().map((c) => [c.id, c.device]))
    return [...this.follows].find(([page]) => on.get(page) === device)?.[1].device
  }

  /** Everybody else who watches the same thing together with this device: the one that leads, then those that follow */
  others (device: string | undefined): string[] {
    const leader = this.leaderOf(device)
    const all = leader ? [leader, ...this.following(leader)] : this.following(device)
    return all.filter((d) => d !== device)
  }

  /** The device that leads is asking for this just now, going by what it said last */
  opening (device: string, id: string) {
    const b = this.beats.get(device)
    return !!b?.loading && b.item?.id === id
  }

  /** Tells a device's pages (or only one of them) how many keep in step with it, and which devices those are */
  private tellLed (device: string, only?: EventClient) {
    const by = this.followersOf(device).length
    const names = this.following(device).map((d) => this.devices.brief(d)?.name).filter((n): n is string => !!n)
    for (const c of only ? [only] : this.app.events.open()) {
      if (c.device === device) this.app.events.to(c, { type: 'followed', by, names })
    }
  }

  /** The device that leads has had enough of it: nobody keeps in step with it any more, and they are told */
  endFollowers (userId: string, device: string | undefined, client: unknown): number {
    const page = this.pages(userId).find((c) => c.id === client && c.device === device)
    if (!page || !device) return 0
    const open = new Map(this.app.events.open().map((c) => [c.id, c]))
    const were = this.followersOf(device)
    for (const [id] of were) {
      this.follows.delete(id)
      const to = open.get(id)
      if (to) this.app.events.to(to, { type: 'unfollowed', device })
    }
    this.pacer.delete(device)
    this.tellLed(device)
    return were.length
  }

  /**
   * The one page whose word of where it is gets passed on to each device that leads, and when it last gave it. A
   * device can keep time with one phone, not with two: the first, until it has gone.
   */
  private pacer = new Map<string, { page: number, at: number }>()

  /**
   * A page that follows says where its own player is: for a device that can't be steered (an iPhone), which the
   * leader keeps time with instead. Only to the device it follows.
   */
  pace (userId: string, device: string | undefined, client: unknown, said: unknown): 'kept' | 'heard' | false {
    const page = this.pages(userId).find((c) => c.id === client && c.device === device)
    const to = page && this.follows.get(page.id)
    const beat = readBeat(said)
    if (!page || !device || !to || !beat) return false
    // (heard: another phone is the one it keeps time with. This one has to get there by itself.)
    const one = this.pacer.get(to.device)
    if (one && one.page !== page.id && this.follows.has(one.page) && Date.now() - one.at < 5000) return 'heard'
    this.pacer.set(to.device, { page: page.id, at: Date.now() })
    for (const c of this.led(userId, to.device)) {
      this.app.events.to(c, { type: 'pace', device, beat })
    }
    return 'kept'
  }

  /** A device that leads says what it shows. Passed on to those that follow it; the answer: how many do. */
  beat (userId: string, device: string | undefined, client: unknown, said: unknown): number {
    const page = this.pages(userId).find((c) => c.id === client && c.device === device)
    const beat = readBeat(said)
    if (!page || !device || !beat || overtaken(beat, this.beats.get(device))) return 0
    this.beats.set(device, beat)
    const open = new Map(this.app.events.open().map((c) => [c.id, c]))
    let n = 0
    for (const [id, f] of this.followersOf(device)) {
      const to = open.get(id)
      if (!to || f.userId !== userId) continue
      this.app.events.to(to, { type: 'beat', device, beat })
      n++
    }
    return n
  }

  /** The pages of a profile that are open on a device we know, and still signed in */
  private pages (userId: string) {
    return this.app.events.open().filter((c): c is EventClient & { device: string } =>
      c.userId === userId && !!c.device && !!c.token && this.app.auth.signedIn(c.token))
  }

  /** …of those, the ones somebody could be looking at: a closed desktop app still has its page, in the tray */
  private there (userId: string) {
    return this.pages(userId).filter((c) => !this.states.get(c.id)?.state.closed)
  }

  /**
   * A browser can have the app open in several tabs. The one to drive is the one that plays; else
   * one that can be seen; else the last that was opened.
   */
  private pageOf (userId: string, device: string) {
    const worth = (c: EventClient) => {
      const s = this.states.get(c.id)?.state
      return (s?.item ? 2 : 0) + (s && !s.hidden ? 1 : 0)
    }
    return this.there(userId).filter((c) => c.device === device).sort((a, b) => worth(b) - worth(a) || b.id - a.id)[0]
  }

  /**
   * Which of somebody's devices can be driven, other than the one that asks. Screens to watch on come first. The home's
   * TVs with Google Cast are everybody's, but only for whoever is at home (`outside`: who asks isn't).
   */
  list (userId: string, asking: string | undefined, outside = false): RemoteDevice[] {
    const ids = [...new Set(this.there(userId).map((c) => c.device))].filter((id) => id !== asking)
    const order = ['tv', 'console', 'desktop', 'tablet', 'phone', 'app']
    const own = ids.flatMap((id) => {
      const known = this.devices.brief(id)
      const said = this.states.get(this.pageOf(userId, id)!.id)
      return known ? [{ id, ...known, state: said?.state ?? null, age: said ? Date.now() - said.at : 0 }] : []
    }).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name))
    return outside ? own : [...own, ...this.casts?.list(userId) ?? []]
  }

  /** A page says what it is doing. `client`: the number it was given with its event connection */
  report (userId: string, device: string | undefined, client: unknown, state: unknown) {
    const page = this.pages(userId).find((c) => c.id === client && c.device === device)
    // (its connection broke off a moment ago: it says so again once it is back)
    if (!page) return false
    this.states.set(page.id, { state: readState(state), at: Date.now() })
    this.changed(userId)
    return true
  }

  /** Passes a command on. `from`: the device it comes from. */
  send (userId: string, from: string | undefined, to: string, what: unknown) {
    const command = readCommand(what)
    if (!command) throw new HttpError(400, "That isn't something a remote can ask for.")
    const page = to === from ? undefined : this.pageOf(userId, to)
    if (!page) {
      throw new HttpError(
        404,
        "That device isn't connected any more. Open broadcastr on it, signed in to the same profile.",
        'device_gone'
      )
    }
    const by = (from && this.devices.brief(from)?.name) || 'another device'
    this.app.events.to(page, { type: 'remote', by, command })
  }

  /** A device was given another name */
  renamed () { for (const id of new Set(this.app.events.open().map((c) => c.userId))) this.changed(id) }

  /** Tells the profile's pages who there is and what they do */
  private changed (userId: string) {
    if (this.waiting.has(userId)) return
    this.waiting.set(userId, setTimeout(() => {
      this.waiting.delete(userId)
      const pages = this.pages(userId)
      // (one device is the usual thing: nobody to tell)
      const several = new Set(pages.map((c) => c.device)).size > 1 || !!this.casts?.list(userId).length
      if (!several && !this.told.has(userId)) return
      if (several) this.told.add(userId)
      else this.told.delete(userId)
      for (const c of pages) this.app.events.to(c, { type: 'remotes', devices: this.list(userId, c.device, c.outside) })
    }, TOGETHER))
  }

  close () {
    clearInterval(this.sweep)
    for (const t of this.waiting.values()) clearTimeout(t)
    this.waiting.clear()
    this.app.events.onClients = () => undefined
  }
}
