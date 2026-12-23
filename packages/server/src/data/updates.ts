// Is there a newer broadcastr? Asks GitHub once a day which version was published last, and tells the
// admins once about each new one. It only ever tells: installing it is up to them, as a server may be
// recording, and each kind of installation is updated in its own way.
//
// The question says nothing about this server or who uses it. An admin can turn it off.

import { existsSync } from 'node:fs'
import type { UpdateState } from '@broadcastr/core/types'
import { newer } from '@broadcastr/core/lib/version'
import { HOUR, MINUTE } from '@broadcastr/core/lib/util'
import { VERSION, type App } from '../app'
import { upstream } from '../net/fetch'

const PAGE = 'https://github.com/DEFENDORe/broadcastr/releases'
/** Where to ask (overridable for tests) */
const ASK = () => process.env.BROADCASTR_RELEASES || 'https://api.github.com/repos/DEFENDORe/broadcastr/releases/latest'
const NOTES = 6000

type Latest = NonNullable<UpdateState['latest']>
interface Saved { checked: number, latest?: Latest, told?: string }

/** What is known of how this server was installed: each is updated in its own way */
function installed (): UpdateState['how'] {
  if (process.versions.electron) return 'desktop'
  return existsSync('/.dockerenv') || existsSync('/run/.containerenv') ? 'docker' : 'source'
}

/** GitHub's answer, or null if it isn't a version */
function readRelease (r: unknown): Latest | null {
  const { tag_name: tag, body, html_url: url, published_at: at } = (r ?? {}) as Record<string, unknown>
  const version = typeof tag === 'string' ? tag.trim().replace(/^v/, '') : ''
  if (!newer(version, '0.0.0')) return null
  return {
    version,
    notes: typeof body === 'string' ? body.replace(/\r/g, '').trim().slice(0, NOTES) : '',
    // (only ever a link to broadcastr's own page)
    url: typeof url === 'string' && url.startsWith(PAGE + '/') ? url : PAGE,
    published: typeof at === 'string' ? Date.parse(at) || 0 : 0,
  }
}

export class Updates {
  private timer: ReturnType<typeof setInterval>
  private error = ''

  constructor (private app: App) {
    // (looked at every hour, asked once a day: a server that is started often doesn't ask each time)
    this.timer = setInterval(() => void this.daily(), HOUR)
    this.timer.unref?.()
    setTimeout(() => void this.daily(), 2 * MINUTE).unref?.()
  }

  private get saved (): Saved { return this.app.db.kvGet<Saved>('update') ?? { checked: 0 } }

  state (): UpdateState {
    const { checked, latest } = this.saved
    return {
      version: VERSION,
      latest,
      isNew: !!latest && newer(latest.version, VERSION),
      checked,
      error: this.error || undefined,
      how: installed(),
    }
  }

  private async daily () {
    if (!this.app.settings.updateCheck || Date.now() - this.saved.checked < 23 * HOUR) return
    await this.check()
  }

  async check (): Promise<UpdateState> {
    try {
      const res = await upstream(ASK(), {
        userAgent: 'broadcastr',
        headers: { accept: 'application/vnd.github+json' },
        timeout: 15_000,
      })
      // (nothing published yet is an answer too)
      const latest = res.ok ? readRelease(await res.json()) : null
      if (!res.ok) res.body?.cancel().catch(() => undefined)
      if (!res.ok && res.status !== 404) throw new Error(`GitHub answered ${res.status}.`)
      this.error = ''
      this.app.db.kvSet('update', { ...this.saved, checked: Date.now(), latest: latest ?? undefined } satisfies Saved)
      this.tell()
    } catch (e) {
      // (once a day even then: a server without internet shouldn't ask every hour)
      this.error = (e as Error).message
      this.app.db.kvSet('update', { ...this.saved, checked: Date.now() } satisfies Saved)
    }
    this.app.changed(['update'])
    return this.state()
  }

  /** Each new version is mentioned once */
  private tell () {
    const { latest, told } = this.saved
    if (!latest || latest.version === told || !newer(latest.version, VERSION)) return
    this.app.db.kvSet('update', { ...this.saved, told: latest.version } satisfies Saved)
    this.app.log('info', `version ${latest.version} of broadcastr is out (this is ${VERSION})`)
    this.app.phone?.tell({
      kind: 'update',
      title: `broadcastr ${latest.version} is out`,
      text: `Your server has ${VERSION}. Settings → Updates says what is new.`,
    })
    // To the first admin who opens the app from now on
    this.app.notice ??= {
      text: `broadcastr ${latest.version} is out. Settings → Updates says what is new.`,
      kind: 'info',
    }
  }

  close () { clearInterval(this.timer) }
}
