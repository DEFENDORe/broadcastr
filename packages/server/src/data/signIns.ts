// Who signed in, and who tried to (Activity → Sign-ins): when, to which profile, from which address, at home
// or from outside it, and how it went. What was typed is never kept: neither a password nor a name nobody has.
//
// The same thing again from the same address within ten minutes is one line with a count, so somebody
// guessing passwords fills a line and not the table. And tries that failed only ever push out others that failed:
// whoever got in after many of them can't have that line pushed out as well.
//
// Who got in has a line for each kind of device, as behind one address (a proxy, a home seen from outside) there
// may be several, and one nobody knows was counted under another's name. What a browser calls itself is up to
// whoever sends it, though: so tries that failed stay one line whatever they say they are, and there are only so
// many lines for those that worked.

import type { SignIn, SignInWhy } from '@broadcastr/core/types'
import type { App } from '../app'
import type { Ctx } from '../http/router'
import { countedAs } from '../http/whoAsks'

/** How long they are kept, and how many: of those that worked, and of those that didn't */
const KEPT_MS = 90 * 86400_000
const MOST = 1000
/** The same again within this is the same line */
const AGAIN_MS = 10 * 60_000
/** Lines of one address and profile within that time, before another kind of device is counted with the rest */
const MOST_AGENTS = 8
/** What a line says once it stands for more than one */
export const SEVERAL = 'Several kinds of device'

interface Row {
  id: number
  at: number
  last: number
  times: number
  user_id: string | null
  ok: number
  why: string | null
  ip: string
  outside: number
  agent: string | null
  known: number
  home_ip: number | null
  user_name: string | null
  user_color: string | null
}

export class SignIns {
  private noted = 0
  private told = 0

  constructor (private app: App, private agentName: (ua: string) => string) {}

  /**
   * `userId`: the profile it was for, if there is one of that name. `why`: what was wrong (none: it worked).
   * `known`: somebody had signed in from that browser before.
   */
  note (ctx: Ctx, to: { userId?: string, why?: SignInWhy, known?: boolean }) {
    const now = Date.now()
    const { db } = this.app
    const ok = to.why ? 0 : 1
    // (a home has a whole IPv6 network, and somebody guessing could have a line for each of its addresses)
    const ip = (ok ? ctx.ip : countedAs(ctx.ip)).slice(0, 64)
    try {
      const agent = this.agentName(String(ctx.req.headers['user-agent'] ?? '')).slice(0, 60)
      const lately = db.all<{ id: number, agent: string | null }>(
        `SELECT id, agent FROM sign_ins WHERE ip = ? AND ok = ? AND why IS ? AND user_id IS ? AND last > ?
         ORDER BY last DESC LIMIT ?`,
        ip, ok, to.why ?? null, to.userId ?? null, now - AGAIN_MS, MOST_AGENTS
      )
      const same = lately.find((x) => (x.agent ?? '') === agent)
        ?? (!ok || lately.length >= MOST_AGENTS ? lately.find((x) => x.agent === SEVERAL) ?? lately[0] : undefined)
      if (same) {
        const called = (same.agent ?? '') === agent ? agent : SEVERAL
        db.run('UPDATE sign_ins SET times = times + 1, last = ?, agent = ? WHERE id = ?', now, called, same.id)
      } else {
        db.run(
          `INSERT INTO sign_ins (at, last, times, user_id, ok, why, ip, outside, agent, known, home_ip)
           VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
          now, now, to.userId ?? null, ok, to.why ?? null, ip, ctx.outside ? 1 : 0, agent,
          to.known ? 1 : 0, ctx.homeIp ? 1 : 0
        )
      }
      if (++this.noted % 50 === 1) {
        db.run('DELETE FROM sign_ins WHERE last < ?', now - KEPT_MS)
        for (const how of [0, 1]) {
          db.run(
            `DELETE FROM sign_ins WHERE ok = ? AND id NOT IN
             (SELECT id FROM sign_ins WHERE ok = ? ORDER BY last DESC LIMIT ?)`, how, how, MOST
          )
        }
      }
    } catch (e) {
      // (a note that can't be written never stands in the way of signing in)
      this.app.log('warn', `a sign-in could not be noted: ${(e as Error).message}`)
    }
    // (somebody guessing may try many times a second: the pages hear of it once in a while)
    if (now - this.told > 3000) {
      this.told = now
      this.app.changed(['signIns'])
    }
  }

  /** The latest first */
  list (limit = 2 * MOST): SignIn[] {
    return this.app.db.all<Row>(
      `SELECT s.*, u.name AS user_name, u.color AS user_color FROM sign_ins s LEFT JOIN users u ON u.id = s.user_id
       ORDER BY s.last DESC LIMIT ?`,
      Math.min(Math.max(1, Math.round(limit) || 1), 2 * MOST)
    ).map((r) => ({
      id: r.id,
      at: r.at,
      last: r.last,
      times: r.times,
      ok: !!r.ok,
      why: (r.why as SignInWhy | null) ?? undefined,
      // (a profile that has been removed since is still "a profile", not a name nobody has)
      profile: r.user_id ? r.user_name ?? 'A profile that has gone' : undefined,
      color: r.user_color ?? undefined,
      ip: r.ip,
      outside: !!r.outside,
      agent: r.agent ?? undefined,
      known: !!r.known,
      homeIp: !!r.home_ip || undefined,
    }))
  }
}
