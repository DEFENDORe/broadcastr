// The first minutes with a new server: what to watch, the provider's login (tried before it is
// saved), which languages to load, and something useful to do while it loads. Shown in place of any
// page until there is a source; with a controller as well as a mouse. On a TV it also offers to
// do the typing on a phone: the two are the same app, so what the phone adds appears here by itself.

import { useEffect, useState } from 'react'
import type { Source } from '@broadcastr/core/types'
import { normalizeServer } from '@broadcastr/core/import/xtream'
import { FREE_GUIDES } from '@broadcastr/core/lib/freeGuides'
import { appStore, useApp, useIsAdmin } from '../app/state'
import { saveEpgSource, saveSource } from '../app/actions'
import { firstRun, useFirstRun, type FirstRunStep } from '../app/firstRun'
import { navigate, openDialog, openSettings, useNav } from '../app/nav'
import { backend } from '../backend'
import { get } from '../backend/http'
import { defaultPrefs } from '@broadcastr/core/lib/contentFilter'
import { useAsync } from '../lib/hooks'
import { userCountry } from '../lib/region'
import { errMsg, uid } from '@broadcastr/core/lib/util'
import { enterPage } from '../input/spatial'
import { isCouch, useCouch } from '../input/couch'
import { Icon } from '../ui/Icon'
import { OnYourPhone } from '../ui/OnYourPhone'
import { QrCode } from '../ui/QrCode'
import { SecretInput } from '../ui/SecretInput'
import { FilterPrefsEditor } from './settings/FilterEditor'
import { AskedOffers } from './settings/ProviderOffers'

const newSource = (type: 'xtream' | 'm3u'): Source => ({
  id: uid(),
  name: '',
  type,
  enabled: true,
  proxy: 'auto',
  liveFormat: 'ts',
  filter: defaultPrefs(),
})
const nameOf = (address: string) => { try { return new URL(address).hostname } catch { return 'My IPTV' } }

export function FirstRun () {
  const { step, sourceId, before, problem } = useFirstRun()
  const admin = useIsAdmin()
  const view = useNav((s) => s.view)
  const [openedOn] = useState(view)
  const [draft, setDraft] = useState<Source>(() => newSource('xtream'))
  // Going to another page once there is something to watch is an answer too
  useEffect(() => { if (view !== openedOn && sourceId) firstRun.done() }, [view, openedOn, sourceId])
  // Each step begins on its first control, for a controller
  useEffect(() => { if (isCouch()) requestAnimationFrame(() => enterPage()) }, [step])

  if (!admin) return <NothingYet />
  const start = (type: 'xtream' | 'm3u') => {
    if (draft.type !== type) setDraft(newSource(type))
    firstRun.go('login')
  }
  return (
    <div className="welcome first-run">
      <div className="first-run-card" data-nav-lines>
        <Steps step={step} />
        {step === 'what' && <What onIptv={start} />}
        {step === 'login' && <Login draft={draft} onChange={setDraft} />}
        {step === 'taste' && <Taste draft={draft} onChange={setDraft} problem={problem} />}
        {step === 'loading' && <Loading id={sourceId} before={before} />}
      </div>
    </div>
  )
}

/** Somebody else's profile on a server without anything on it */
function NothingYet () {
  return (
    <div className="welcome">
      <div className="welcome-card">
        <Icon name="tv" size={56} />
        <h1>Nothing to watch yet</h1>
        <p>Whoever looks after this server still has to add channels or movies. They appear here by themselves.</p>
      </div>
    </div>
  )
}

const ORDER: FirstRunStep[] = ['what', 'login', 'taste', 'loading']
function Steps ({ step }: { step: FirstRunStep }) {
  const at = ORDER.indexOf(step)
  return (
    <div className="first-run-steps" role="img" aria-label={`Step ${at + 1} of ${ORDER.length}`}>
      {ORDER.map((s, i) => <span key={s} className={i <= at ? 'on' : ''} />)}
    </div>
  )
}

function What ({ onIptv }: { onIptv: (type: 'xtream' | 'm3u') => void }) {
  const name = useApp((s) => s.user?.name)
  const library = () => openSettings('library')
  return (
    <>
      <h1>What do you want to watch?</h1>
      <p className="muted">Start with one. You can add the others later in Settings.</p>
      <div className="first-run-cols">
        <div className="question-answers grow">
          <Choice
            icon="live"
            label="IPTV, with a username and password"
            hint="Your provider gave you a server address, a username and a password (Xtream Codes)."
            onClick={() => onIptv('xtream')}
            first
          />
          <Choice
            icon="link"
            label="IPTV, with a playlist"
            hint="Your provider gave you one long address, or a file (M3U)."
            onClick={() => onIptv('m3u')}
          />
          <Choice
            icon="folder"
            label="My own movies and shows"
            hint="Folders on the computer broadcastr runs on."
            onClick={library}
          />
          <Choice
            icon="server"
            label="Plex, Jellyfin or Emby"
            hint="What is on that server plays here too."
            onClick={library}
          />
        </div>
        <OnYourPhone title="Easier on your phone">
          Scan this,
          open {name
            ? <b>{name}</b>
            : 'your profile'} with the password you chose, and carry on there. This screen follows by itself.
        </OnYourPhone>
      </div>
    </>
  )
}

function Choice ({ icon, label, hint, onClick, first }: {
  icon: string
  label: string
  hint: string
  onClick: () => void
  first?: boolean
}) {
  return (
    <button className="question-answer" onClick={onClick} data-nav-default={first || undefined}>
      <Icon name={icon} size={22} />
      <span><b>{label}</b><small className="muted">{hint}</small></span>
    </button>
  )
}

/** Nothing answers there: mostly the address was mistyped, and in it the number */
const addressHint = (said: string) =>
  /refused the connection\.$/.test(said) ? said + ' Check the address and the number after the colon.' : said

interface DraftProps { draft: Source, onChange: (s: Source) => void }

function Login ({ draft, onChange }: DraftProps) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const xtream = draft.type === 'xtream'
  const up = (patch: Partial<Source>) => { setProblem(''); onChange({ ...draft, ...patch }) }
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    // (the button isn't dead meanwhile, or the highlight would leave it: a second press is not another try)
    if (busy) return
    const address = (xtream ? draft.server : draft.url)?.trim()
    if (!address || (xtream && (!draft.username?.trim() || !draft.password?.trim()))) {
      setProblem(
        xtream
          ? 'Fill in all three: they are in the message your provider sent you.'
          : 'Enter the address of the playlist.'
      )
      return
    }
    const ready: Source = xtream
      ? {
        ...draft,
        server: normalizeServer(address),
        username: draft.username!.trim(),
        password: draft.password!.trim(),
      }
      : { ...draft, url: /^https?:/i.test(address) ? address : 'http://' + address }
    setBusy(true)
    setProblem('')
    try {
      await backend.testSource(ready)
      onChange({ ...ready, name: nameOf((xtream ? ready.server : ready.url)!) })
      firstRun.go('taste')
    } catch (err) { setProblem(addressHint(errMsg(err))) } finally { setBusy(false) }
  }
  return (
    <form onSubmit={submit} noValidate>
      <h1>{xtream ? "Your provider's login" : 'Your playlist'}</h1>
      <p className="muted">
        {xtream
          ? 'Copy these from the message your provider sent you.'
          : 'It usually ends in .m3u, or has “get.php” in it.'}
      </p>
      {xtream
        ? (
          <>
            <label>
              Server address
              <input
                value={draft.server ?? ''}
                onChange={(e) => up({ server: e.target.value })}
                placeholder="http://example.com:8080"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                inputMode="url"
                autoFocus={!isCouch()}
                data-nav-default
              />
            </label>
            <div className="two">
              <label>
                Username
                <input
                  value={draft.username ?? ''}
                  onChange={(e) => up({ username: e.target.value })}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              </label>
              <label>
                Password
                <SecretInput value={draft.password ?? ''} onChange={(password) => up({ password })} />
              </label>
            </div>
          </>
          )
        : (
          <label>
            Address
            <input
              value={draft.url ?? ''}
              onChange={(e) => up({ url: e.target.value })}
              placeholder="http://…"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              inputMode="url"
              autoFocus={!isCouch()}
              data-nav-default
            />
          </label>
        )}
      {problem && <p className="error-text" role="alert">{problem}</p>}
      {!xtream && (
        <p className="muted small">
          A file instead, or more than one
          login? <button
            type="button"
            className="link-btn small"
            onClick={() => {
              openSettings('iptv')
              openDialog({ kind: 'source' })
            }}
          >
            Use the full form in Settings
          </button>
        </p>
      )}
      {/* (down from the boxes is always Continue, not whichever of the two is nearer) */}
      <div className="row first-run-end" data-nav-group="first-run-end" data-nav-entry="always">
        <button type="button" className="btn ghost" data-nav-back onClick={() => firstRun.go('what')}>Back</button>
        <button className="btn big" aria-disabled={busy} data-nav-chosen>{busy ? 'Checking…' : 'Continue'}</button>
      </div>
    </form>
  )
}

/** `problem`: why the last try came to nothing (the guide keeps it: see `load`) */
function Taste ({ draft, onChange, problem }: DraftProps & { problem?: string }) {
  const [busy, setBusy] = useState(false)
  const load = async () => {
    if (busy) return
    setBusy(true)
    // (first: the source being there would otherwise end the guide here and now)
    firstRun.loading(draft.id, appStore.get().sources.find((x) => x.id === draft.id)?.lastSync)
    // That took this step off the page. Should it come to nothing, it is put there anew, with the reason:
    // told to this one, nobody saw it, only "Loading…" for a moment and the same step again
    try { await saveSource(draft, { refresh: true }) } catch (err) { firstRun.go('taste', errMsg(err)) }
  }
  // On a TV at the top, where the highlight starts: at the end, the page opened there, and what it is about and
  // what is picked already were out of sight
  const couch = useCouch()
  const end = (
    <div className="row first-run-end stays">
      <button className="btn ghost" data-nav-back onClick={() => firstRun.go('login')}>Back</button>
      <button className="btn big" aria-disabled={busy} onClick={() => void load()} data-nav-default>
        Load my channels
      </button>
    </div>
  )
  return (
    <>
      <h1>What should it load?</h1>
      <p className="muted">
        Providers often have thousands of channels in dozens of languages. Keep the ones you want: it loads
        faster and the lists stay short. You can change this later.
      </p>
      {couch && end}
      <FilterPrefsEditor
        brief
        prefs={draft.filter ?? defaultPrefs()}
        onChange={(filter) => onChange({ ...draft, filter })}
      />
      {draft.type === 'xtream' && <AskedOffers source={draft} />}
      {problem && <p className="error-text" role="alert">{problem}</p>}
      {!couch && end}
    </>
  )
}

function Loading ({ id, before }: { id?: string, before?: number }) {
  const source = useApp((s) => s.sources.find((x) => x.id === id))
  const progress = useApp((s) => (id ? s.imports[id] : undefined))
  const counts = source?.counts
  const found = counts
    ? [
      [counts.live, 'channels'],
      [counts.movie, 'movies'],
      [counts.series, 'series'],
    ].filter(([n]) => n).map(([n, what]) => `${n.toLocaleString()} ${what}`)
    : []
  const loaded = !progress && !!source?.lastSync && source.lastSync !== before
  const problem = !progress && !loaded ? source?.status : undefined
  return (
    <>
      <h1>
        {loaded ? (found.length ? "You're ready" : 'Nothing was loaded') : problem ? "That didn't work" : 'Loading…'}
      </h1>
      {loaded
        ? (
          <p className="muted">
            {found.length
              ? `Loaded ${found.join(', ')}.`
              : 'Your provider has nothing in the languages you picked. Go back and pick more.'}
          </p>
        )
        : problem
          ? <p className="error-text" role="alert">{problem}</p>
          : (
            <div className="import-progress" role="status">
              <div className="small">
                {progress?.phase ?? 'Starting'}
                {progress?.detail ? ` · ${progress.detail}` : ''}
              </div>
              <div className={'bar' + (progress?.percent === undefined ? ' indeterminate' : '')}>
                <div style={{ width: `${progress?.percent ?? 100}%` }} />
              </div>
            </div>
            )}
      <FreeGuide />
      <OtherScreens />
      <div className="row first-run-end">
        {(problem || (loaded && !found.length)) && (
          <button className="btn ghost" data-nav-back onClick={() => firstRun.go(problem ? 'login' : 'taste')}>
            Back
          </button>
        )}
        <button className="btn big" onClick={() => { firstRun.done(); navigate('live') }} data-nav-default>
          {loaded && found.length ? 'Start watching' : 'Look around'}
        </button>
      </div>
    </>
  )
}

/** The free guide for where this person is, if there is one: often better than the provider's */
function FreeGuide () {
  const guides = useApp((s) => s.epgSources)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const country = userCountry()
  const guide = FREE_GUIDES.find((g) => g.country === country && !g.backup)
  if (!guide) return null
  const on = guides.some((g) => g.url === guide.url)
  const add = async () => {
    // (it is `on` only once the list of guides has come again: pressed twice before that, it was added twice)
    if (on || busy) return
    setBusy(true)
    const order = Math.min(0, ...guides.map((g) => g.order)) - 1
    try {
      await saveEpgSource({ id: uid(), name: guide.name, enabled: true, order, url: guide.url }, { refresh: true })
    } catch (err) {
      setProblem(errMsg(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="first-run-extra">
      <Icon name="guide" size={22} />
      <div className="grow">
        <b>A better TV guide</b>
        <p className="muted small">
          {problem
            || `The free guide for ${new Intl.DisplayNames(['en'], { type: 'region' }).of(country)}, made by volunteers: often more complete than a provider's. Fetched once a day.`}
        </p>
      </div>
      <button className="btn ghost" aria-disabled={on || busy} onClick={() => void add()}>
        <Icon name={on ? 'check' : 'plus'} size={16} />
        {on ? 'Added' : 'Add it'}
      </button>
    </div>
  )
}

/** Where else it can be watched: the server's address, to scan */
function OtherScreens () {
  const [info] = useAsync(
    () => get<{ lan: string[], localOnly?: boolean }>('/api/out/info').catch(() => null),
    [],
    null as { lan: string[], localOnly?: boolean } | null
  )
  const address = info?.lan[0]
  if (!address) return null
  return (
    <div className="first-run-extra">
      {info.localOnly ? <Icon name="devices" size={22} /> : <QrCode text={address} size={84} />}
      <div className="grow">
        <b>On your phone and other screens</b>
        <p className="muted small">{info.localOnly
          ? 'Right now only this computer can open broadcastr. Settings → Devices & apps lets your other devices in.'
          : <>Scan this, or open <code>{address}</code> in any browser at home.</>}</p>
      </div>
    </div>
  )
}
