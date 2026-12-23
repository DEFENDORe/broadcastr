// Notifications on a phone, also when broadcastr isn't open anywhere: through ntfy (https://ntfy.sh),
// a free, open-source service without accounts. A phone with the ntfy app listens to a "topic", and
// whoever knows its name can read what is sent there: so it is a long random one, made here, one per
// profile. Nothing is sent before somebody turns it on, and what is sent names the programme and the
// channel, never an address, a login or a person. An admin can point it at an ntfy server of their own.
//
// (Browsers have notifications too, but only for pages opened over https, which a server at home
// rarely has.)

import { randomInt } from 'node:crypto'
import type { NotifyKind, NotifyState } from '@broadcastr/core/types'
import { MINUTE, HOUR } from '@broadcastr/core/lib/util'
import type { App } from '../app'
import { HttpError } from '../http/router'
import { upstream } from '../net/fetch'

export interface Note { kind: NotifyKind, title: string, text: string }
interface Saved { topic: string, on: NotifyKind[] }
interface Disk { label: string, free: number, total: number }

const PUBLIC_NTFY = 'https://ntfy.sh'
const KINDS: NotifyKind[] = ['reminder', 'failed', 'recorded', 'episode', 'server', 'update']
/** About the server itself: for who looks after it */
const ADMIN_ONLY: NotifyKind[] = ['server', 'update']
const DEFAULT_ON: NotifyKind[] = ['reminder', 'failed', 'server']

/** How it looks on the phone: ntfy turns these words into a small picture; 4 makes a sound, 2 doesn't */
const LOOK: Record<NotifyKind, { tags: string[], priority: number }> = {
  reminder: { tags: ['tv'], priority: 4 },
  failed: { tags: ['warning'], priority: 4 },
  recorded: { tags: ['white_check_mark'], priority: 2 },
  episode: { tags: ['tv'], priority: 2 },
  server: { tags: ['warning'], priority: 4 },
  update: { tags: ['arrow_up'], priority: 2 },
}

/** Letters and digits that can't be taken for one another, for who types it over from the TV */
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'
const newTopic = () => 'broadcastr-' + Array.from({ length: 16 }, () => LETTERS[randomInt(LETTERS.length)]).join('')

/** Tried again after these many ms when the service can't be reached */
const AGAIN = [10_000, 60_000, 5 * MINUTE]
/** More than this in an hour for one profile is something gone wrong, not news */
const PER_HOUR = 30

const GB = 1e9
const LOW = 10 * GB
/** A recording in HD takes about this much an hour */
const HOUR_OF_TV = 3.5 * GB

/** Names come from providers and guides */
const plain = (s: string, n: number) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n)

export class Notifier {
  private timer: ReturnType<typeof setInterval>
  private sent = new Map<string, number[]>()
  private errors = new Map<string, string>()
  private closed = false
  /** Set by the server: the drives in use */
  disks: () => Disk[] = () => []

  constructor (private app: App) {
    this.timer = setInterval(() => this.lookAtDisks(), 5 * MINUTE)
    this.timer.unref?.()
    setTimeout(() => this.lookAtDisks(), MINUTE).unref?.()
  }

  // ---------------------------------------------------------------- a profile's settings

  private saved (userId: string) { return this.app.db.kvGet<Saved>('notify:' + userId) }
  private get server () { return (this.app.settings.notifyServer.trim() || PUBLIC_NTFY).replace(/\/+$/, '') }

  state (user: { id: string, role: string }): NotifyState {
    const s = this.saved(user.id)
    const kinds = user.role === 'admin' ? KINDS : KINDS.filter((k) => !ADMIN_ONLY.includes(k))
    return {
      topic: s?.on.length ? s.topic : undefined,
      on: s?.on.filter((k) => kinds.includes(k)) ?? [],
      kinds,
      server: this.server,
      error: this.errors.get(user.id),
    }
  }

  /**
   * `on`: what to hear about (empty: nothing; left out: as it was, or the usual). `renew`: a new topic, the old
   * one hears nothing more.
   */
  save (user: { id: string, role: string }, p: { on?: unknown, renew?: boolean }): NotifyState {
    const was = this.saved(user.id)
    const asked = Array.isArray(p.on) ? KINDS.filter((k) => (p.on as unknown[]).includes(k))
      : was?.on.length ? was.on
      : DEFAULT_ON
    const on = asked.filter((k) => user.role === 'admin' || !ADMIN_ONLY.includes(k))
    this.app.db.kvSet('notify:' + user.id, { topic: was && !p.renew ? was.topic : newTopic(), on } satisfies Saved)
    this.errors.delete(user.id)
    return this.state(user)
  }

  /** Sends one now, and says so if it doesn't arrive at the service */
  async test (userId: string) {
    const s = this.saved(userId)
    if (!s?.on.length) throw new HttpError(400, 'Turn on notifications first.')
    if (!this.mayStill(userId)) throw new HttpError(429, 'That is a lot of notifications. Try again in an hour.')
    try {
      await this.post(s.topic, {
        kind: 'reminder',
        title: 'It works',
        text: 'Notifications from broadcastr will look like this.',
      })
      this.errors.delete(userId)
    } catch (e) {
      throw new HttpError(502, `Couldn't send it: ${(e as Error).message}`)
    }
  }

  // ---------------------------------------------------------------- telling

  /** Does this person want to hear about these? */
  wants (userId: string | undefined, kind: NotifyKind) { return !!userId && !!this.saved(userId)?.on.includes(kind) }

  /** To one person, or to every admin. Returns at once; what can't be sent now is tried again for a few minutes. */
  tell (note: Note, userId?: string) {
    const users = this.app.auth.users().filter((u) => userId ? u.id === userId : u.role === 'admin')
    for (const u of users) {
      if (ADMIN_ONLY.includes(note.kind) && u.role !== 'admin') continue
      const s = this.saved(u.id)
      if (s?.on.includes(note.kind) && this.mayStill(u.id)) void this.deliver(u.id, s.topic, note)
    }
  }

  private mayStill (userId: string) {
    const list = (this.sent.get(userId) ?? []).filter((t) => t > Date.now() - HOUR)
    this.sent.set(userId, list)
    if (list.length >= PER_HOUR) return false
    list.push(Date.now())
    return true
  }

  private async deliver (userId: string, topic: string, note: Note) {
    for (let n = 0; !this.closed; n++) {
      try {
        await this.post(topic, note)
        this.errors.delete(userId)
        return
      } catch (e) {
        const { message, status } = e as Error & { status?: number }
        this.errors.set(userId, message)
        // (a refusal stays one; only a service that is busy or away is worth asking again)
        const refused = status !== undefined && status >= 400 && status < 500 && status !== 429
        if (refused || n >= AGAIN.length) {
          this.app.log('warn', `a notification could not be sent: ${message}`)
          return
        }
        await new Promise<void>((r) => { setTimeout(r, AGAIN[n]).unref?.() })
      }
    }
  }

  private async post (topic: string, note: Note) {
    const body = JSON.stringify({
      topic,
      title: plain(note.title, 120),
      message: plain(note.text, 400),
      ...LOOK[note.kind],
    })
    const res = await upstream(this.server + '/', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json' },
      userAgent: 'broadcastr',
      timeout: 15_000,
    })
    res.body?.cancel().catch(() => undefined)
    if (!res.ok) {
      throw Object.assign(
        new Error(
          res.status === 429
            ? 'The notification service is getting too many messages.'
            : `The notification service answered ${res.status}.`
        ),
        { status: res.status }
      )
    }
  }

  // ---------------------------------------------------------------- the disk

  /** Says so once when a drive is nearly full, and again only after there has been room in between */
  lookAtDisks () {
    const told = new Set(this.app.db.kvGet<string[]>('disksTold') ?? [])
    let changed = false
    for (const d of this.disks()) {
      const low = Math.min(LOW, d.total * 0.1)
      if (d.free < low && !told.has(d.label)) {
        told.add(d.label)
        changed = true
        const hours = d.free / HOUR_OF_TV
        const left = hours >= 1.5 ? `about ${Math.round(hours)} hours of recordings`
          : hours >= 0.75 ? 'about an hour of recordings'
          : 'less than an hour of recordings'
        this.app.log('warn', `the drive with ${d.label} is nearly full: ${(d.free / GB).toFixed(1)} GB left`)
        this.tell({
          kind: 'server',
          title: 'The disk is nearly full',
          text: `${d.label}: ${(d.free / GB).toFixed(1)} GB left, ${left}.`,
        })
      } else if (d.free > low * 1.5 && told.delete(d.label)) changed = true
    }
    if (changed) this.app.db.kvSet('disksTold', [...told])
  }

  close () { this.closed = true; clearInterval(this.timer) }
}
