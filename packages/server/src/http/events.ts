// Server → client push over Server-Sent Events: data changes (so lists refresh), import
// progress, reminders, recording/tuner status. One connection per open client.

import type { ServerResponse } from 'node:http'
import type { RemoteCommand, RemoteDevice } from '@broadcastr/core/remote'
import type { Beat } from '@broadcastr/core/together'
import type { Watched } from '../stream/tuners'

export interface EventClient {
  id: number
  userId: string
  /** The device its page is on */
  device?: string
  /** The sign-in it was opened with */
  token?: string | null
  /** It is not on the home network */
  outside?: boolean
  res: ServerResponse
  /** Stream/session ids this client is using (for "stopped because…" notices) */
  client?: string
}

export type ServerEvent =
  | { type: 'changed', tables: string[] }
  | { type: 'imports', imports: Record<string, unknown> }
  | {
    type: 'toast'
    text: string
    kind?: 'info' | 'error'
    action?: { label: string, play?: { kind: 'live', channelId: string } }
  }
  | { type: 'reminder', scheduleId: string, title: string, channelId: string, channelName: string, start: number }
  | { type: 'recording', id: string, status: string, title: string }
  | { type: 'tuners' }
  /** Still here (web/src/backend/line.ts) */
  | { type: 'ping' }
  /** An admin stopped something this user was playing: players must not reconnect */
  | {
    type: 'stopped'
    kind: 'live' | 'vod' | 'catchup'
    tunerId?: string
    channelId?: string
    itemId?: string
    sourceId?: string
    by: string
    /** the whole message, when it wasn't a person */
    why?: string
  }
  /** A recording is about to need the stream this user is watching. `goesAhead`: what happens without an answer */
  | {
    type: 'takeover'
    scheduleId: string
    title: string
    channelName: string
    start: number
    at: number
    goesAhead: boolean
    catchup: boolean
    watching: Watched
  }
  /** Video is converted with another graphics chip from now on, or with none: players of a converted film ask again */
  | { type: 'converter' }
  /** The provider is full, and a programme from its archive waits for a stream (or no longer): for one player */
  | { type: 'archive', lane: string, waiting: boolean }
  /** The profile's other devices that can be driven from here, and what they are doing */
  | { type: 'remotes', devices: RemoteDevice[] }
  /** Another device of this profile drives this one */
  | { type: 'remote', by: string, command: RemoteCommand }
  /** Watching together (data/remotes.ts): what the device this page keeps in step with shows, and when */
  | { type: 'beat', device: string, beat: Beat }
  /** …and to the one that leads: how many keep in step with it */
  | { type: 'followed', by: number, names: string[] }
  /** The device this page kept in step with has ended that */
  | { type: 'unfollowed', device: string }
  /** …and where one of them is, whose player can't be steered: the leader keeps time with it instead */
  | { type: 'pace', device: string, beat: Beat }
  /** `client`: the number of this connection */
  | {
    type: 'hello'
    client?: number
    serverId: string
    version: string
    /** the build of the web client being served */
    web?: string
  }

/**
 * A page that reads nothing more (a TV app that froze, a phone that was locked) has this much kept for it (bytes).
 * Beyond it the connection is ended: everything sent to it stayed in memory for as long as it looked open.
 */
const MOST_WAITING = 1024 * 1024

export class EventBus {
  private clients = new Map<number, EventClient>()
  private seq = 0
  private ping: ReturnType<typeof setInterval>

  /** A page connected or went away (set by the server) */
  onClients: (c: EventClient, open: boolean) => void = () => undefined

  /** `signedIn`: whether the sign-in a page connected with is still good */
  constructor (private signedIn: (token: string) => boolean) {
    // Keeps proxies and the browser from timing the connection out, and the page can tell that it isn't dead
    this.ping = setInterval(() => {
      // A sign-in that has ended (a new password, a profile that was removed) hears no more of what is that
      // profile's: its page asks again, and is told to sign in
      for (const c of this.clients.values()) if (c.token && !this.signedIn(c.token)) this.drop(c).end()
      this.send({ type: 'ping' })
    }, 25_000)
    this.ping.unref?.()
  }

  attach (
    res: ServerResponse,
    userId: string,
    hello: ServerEvent & { type: 'hello' },
    from: Pick<EventClient, 'device' | 'token' | 'outside'> = {}
  ): EventClient {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.write('retry: 3000\n\n')
    const c: EventClient = { id: ++this.seq, userId, ...from, res }
    this.clients.set(c.id, c)
    res.on('close', () => { this.clients.delete(c.id); this.onClients(c, false) })
    this.write(c, { ...hello, client: c.id })
    this.onClients(c, true)
    return c
  }

  private write (c: EventClient, ev: ServerEvent) {
    // (a page that is still there connects again by itself, and asks for what it missed: web/src/backend/line.ts)
    if (c.res.writableLength > MOST_WAITING) { this.drop(c).destroy(); return }
    c.res.write(`data: ${JSON.stringify(ev)}\n\n`)
  }

  /** Nothing more goes to this one, from now and not from when its connection has closed: it is about to be ended */
  private drop (c: EventClient) {
    this.clients.delete(c.id)
    return c.res
  }

  /** To everyone, or only to one user's clients, or to those of that user on one device */
  send (ev: ServerEvent, userId?: string | null, device?: string) {
    for (const c of this.clients.values()) {
      if ((!userId || c.userId === userId) && (!device || c.device === device)) this.write(c, ev)
    }
  }

  /** To one page */
  to (c: EventClient, ev: ServerEvent) { if (this.clients.has(c.id)) this.write(c, ev) }

  /** The pages that are open */
  open () { return [...this.clients.values()] }

  /** Debounced "these tables changed" (imports fire many small batches) */
  private pending = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  changed (tables: string[]) {
    for (const t of tables) this.pending.add(t)
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      const list = [...this.pending]
      this.pending.clear()
      this.send({ type: 'changed', tables: list })
    }, 250)
  }

  get count () { return this.clients.size }
  close () {
    clearInterval(this.ping)
    for (const c of this.clients.values()) c.res.end()
    this.clients.clear()
  }
}
