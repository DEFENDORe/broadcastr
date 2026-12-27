// Settings → Streaming & recording (admin): ffmpeg and the graphics chip, recordings, timeshift, and the IPTV options.

import { useEffect, useState } from 'react'
import { toast, bump, appStore } from '../../app/state'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { get, post, patch } from '../../backend/http'
import { errMsg } from '@broadcastr/core/lib/util'
import { Row, Group, Toggle, NumInput, FolderInput, TextInput } from './parts'

export interface ServerSettingsData {
  userAgent: string
  timeshiftMinutes: number
  tunerLingerSeconds: number
  recordPaddingMinutes: number
  refreshHours: number
  epgRefreshHours: number
  audioFix: 'auto' | 'always' | 'off'
  hwaccel: 'none' | 'vaapi' | 'nvenc' | 'qsv' | 'videotoolbox' | 'amf'
  vaapiDevice: string
  maxTranscodes: number
  keepFilms: boolean
  combineVariants: boolean
  qualityPref: 'best' | 'hd' | 'low'
  hideNoGuide: boolean
  tidyNames: boolean
  groupTags: boolean
  allowLan: boolean
  recordingsPreempt: boolean
  tmdbKey: string
  tmdbEnabled: boolean
  /** This copy came with a key: TMDB works without entering one */
  tmdbIncluded: boolean
  tmdbApi: string
  sportsApi: string
  guideDays: number
  allowRemote: boolean
  recordingsDir: string
  ffmpegPath: string
  ffmpeg: FfmpegStatus
  outXtream: boolean
  outPlaylist: boolean
  outGuide: boolean
  hdhrEnabled: boolean
  hdhrTuners: number
  backups: boolean
  backupCopyDir: string
  notifyServer: string
  updateCheck: boolean
  trustedProxies: string
  outOutside: boolean
  adminOutside: boolean
  remote: 'off' | 'domain' | 'ip'
  remoteDomain: string
  remotePort: number
  remoteOpenPort: boolean
  dataDir: string
  defaultRecordingsDir: string
}

interface FfmpegStatus {
  ok: boolean
  probeOk: boolean
  version: string | null
  path: string
  probePath: string
  hw: string[]
  tried: { path: string, error: string }[]
  hwStatus?: {
    built: string[]
    possible?: string[]
    works: Record<string, boolean>
    errors?: Record<string, string>
    tested: boolean
  }
  /** Video formats the chosen graphics chip decodes as well (missing while that is being tried out) */
  hwReads?: string[]
}

/** Says whether it was saved */
export type Save = (p: Partial<ServerSettingsData>) => Promise<boolean>

export function useServerSettings () {
  const v = useDataVersion('serverSettings')
  const [s, loading] = useAsync(
    () => get<ServerSettingsData>('/api/admin/settings'),
    [v],
    null as ServerSettingsData | null
  )
  /** False when the server refused it, which has been said then: nothing is to be said of it being done */
  const save = async (p: Partial<ServerSettingsData>): Promise<boolean> => {
    try { await patch('/api/admin/settings', p) } catch (e) { toast(errMsg(e), 'error'); return false }
    bump(['serverSettings'])
    return true
  }
  return { s, loading, save }
}

/** Where ffmpeg is, whether it works, and a way to point at it by hand. */
function FfmpegGroup ({ s, save }: { s: ServerSettingsData, save: Save }) {
  const [path, setPath] = useState(s.ffmpegPath)
  const [busy, setBusy] = useState(false)
  const [showTried, setShowTried] = useState(false)
  const f = s.ffmpeg
  useEffect(() => setPath(s.ffmpegPath), [s.ffmpegPath])
  const recheck = async () => {
    setBusy(true)
    try {
      if (path !== s.ffmpegPath && !await save({ ffmpegPath: path })) return
      const r = await post<FfmpegStatus>('/api/admin/ffmpeg/recheck')
      bump(['serverSettings'])
      toast(
        r.ok ? `Found ffmpeg ${r.version}.` : 'Still no working ffmpeg. See the places tried below.',
        r.ok ? 'info' : 'error'
      )
    } catch (e) { toast(errMsg(e), 'error') } finally { setBusy(false) }
  }
  return (
    <Group
      title="ffmpeg"
      right={<span className={'pill ' + (f.ok && f.probeOk ? 'ok' : 'bad')}>
        {f.ok ? (f.probeOk ? 'Working' : 'ffprobe missing') : 'Not found'}
      </span>}
    >
      <p className="muted small">
        ffmpeg converts Dolby sound, repackages MKV files, converts video and records.
        Without it, only files the browser can play as they are will work.
      </p>
      {f.ok && (
        <dl className="kv">
          <dt>ffmpeg</dt>
          <dd>{f.version} · <code>{f.path}</code></dd>
          <dt>ffprobe</dt>
          <dd>
            {f.probeOk
              ? <code>{f.probePath}</code>
              : (
                <span className="error-text">
                  not found (file details and subtitles need it; it's normally next to ffmpeg)
                </span>
              )}
          </dd>
        </dl>
      )}
      <Row
        label="ffmpeg location"
        hint={<>
          Leave blank to find it automatically (Homebrew, PATH, the copy bundled with the desktop app). On a
          Mac with Homebrew it's usually <code>/opt/homebrew/bin/ffmpeg</code>
          ; type <code>which ffmpeg</code> in Terminal to see yours.
        </>}
      >
        <div className="row">
          <input
            value={path}
            placeholder="Automatic"
            aria-label="ffmpeg location"
            spellCheck={false}
            onChange={(e) => setPath(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void recheck() }}
          />
          <button className="btn small" disabled={busy} onClick={() => void recheck()}>
            {busy ? 'Checking…' : path !== s.ffmpegPath ? 'Save & check' : 'Check again'}
          </button>
        </div>
      </Row>
      {f.tried.length > 0 && (
        <>
          <button className="btn ghost small" onClick={() => setShowTried(!showTried)}>
            {showTried ? 'Hide' : 'Show'} the places that were tried (
            {f.tried.length}
            )
          </button>
          {showTried && (
            <ul className="tried small">
              {f.tried.map((t, i) => <li key={i}><code>{t.path}</code> <span className="muted">{t.error}</span></li>)}
            </ul>
          )}
        </>
      )}
    </Group>
  )
}

/**
 * The graphics chip that encodes and decodes: only what works on this computer can be picked (the rest is
 * greyed out, with why)
 */
function HwRow ({ s, save, names }: {
  s: ServerSettingsData
  save: Save
  names: Record<string, string>
}) {
  const st = s.ffmpeg.hwStatus
  const reads = s.ffmpeg.hwReads
  // Still testing the encoders: look again shortly
  const [, tick] = useState(0)
  useEffect(() => {
    if (!st || (st.tested && reads)) return
    const t = setTimeout(() => { bump(['serverSettings']); tick((n) => n + 1) }, 1500)
    return () => clearTimeout(t)
  }, [st?.tested, st, reads]) // eslint-disable-line react-hooks/exhaustive-deps
  // Greyed out only when it can't be: not in this ffmpeg, or made for another kind of computer.
  // A failed quick test is shown, but you can still pick it (the test could be wrong).
  const blocked = (k: string) =>
    k !== 'none' && !!st && (!st.built.includes(k) || (st.possible ? !st.possible.includes(k) : false))
  const why = (k: string) => {
    if (k === 'none' || !st) return ''
    if (!st.built.includes(k)) return 'not in this ffmpeg'
    if (st.possible && !st.possible.includes(k)) return 'not for this computer'
    if (st.works[k] === false) return "didn't pass a quick test"
    if (st.works[k] === undefined) return 'checking…'
    return ''
  }
  const chosenFailed = s.hwaccel !== 'none' && st?.works[s.hwaccel] === false
  // One choice for both: the chip that encodes also decodes what it gets right
  const codecs = (reads ?? []).map((c) => (c === 'h264' ? 'H.264' : c.toUpperCase()))
  const decodes = s.hwaccel === 'none' ? 'It encodes, and also decodes what it can.'
    : !reads ? `Checking what ${names[s.hwaccel]} can decode…`
      : codecs.length ? `${names[s.hwaccel]} encodes here, and decodes ${codecs.join(', ')}.`
        : `${names[s.hwaccel]} only encodes here; the processor decodes.`
  const working = Object.keys(names).filter((k) => k !== 'none' && st?.works[k] === true).map((k) => names[k])
  return (
    <>
      <Row label="Hardware encoding and decoding" hint={
        chosenFailed ? `${names[s.hwaccel]} didn't pass a quick test here (ffmpeg said: ${st?.errors?.[s.hwaccel] ?? 'failed'}). If converting fails, switch back to Off.`
          : !st?.tested ? 'Checking which hardware encoders work on this computer…'
            : working.length ? `Works on this computer: ${working.join(', ')}. Used when converting (lower quality, HEVC to H.264). ${decodes}`
              : 'No hardware encoder passed a quick test here, so Off (CPU) is the safe choice.'
      }>
        <select
          value={s.hwaccel}
          aria-label="Hardware encoding and decoding"
          onChange={(e) => save({ hwaccel: e.target.value as ServerSettingsData['hwaccel'] })}
        >
          {Object.entries(names).map(([k, n]) => {
            const w = why(k)
            return <option key={k} value={k} disabled={blocked(k)}>{n}{w ? ` (${w})` : ''}</option>
          })}
        </select>
      </Row>
    </>
  )
}

export function ServerPanel () {
  const { s, save } = useServerSettings()
  if (!s) return <div className="spinner inline" />
  const hwNames: Record<string, string> = {
    none: 'Off (CPU, libx264)',
    vaapi: 'VAAPI (Intel/AMD on Linux)',
    nvenc: 'NVIDIA NVENC',
    qsv: 'Intel Quick Sync',
    videotoolbox: 'VideoToolbox (Mac)',
    amf: 'AMD AMF (Windows)',
  }
  // ffmpeg is where it is and works: then it goes after what it does. Missing, nothing below it works, so it is first
  const ffmpegWorks = s.ffmpeg.ok && s.ffmpeg.probeOk
  return (
    <>
      {!ffmpegWorks && <FfmpegGroup s={s} save={save} />}
      <Group title="Live TV">
        <Row
          label="Rewind buffer"
          hint="How far back anyone can pause and rewind a live channel. Kept on the server's disk per channel being watched (about 0.5–1 GB per hour)."
        >
          <NumInput
            value={s.timeshiftMinutes}
            min={5}
            max={360}
            onChange={(v) => save({ timeshiftMinutes: v })}
            suffix="min"
          />
        </Row>
        <Row
          label="Keep channels open"
          hint="After the last viewer leaves, the channel stays connected this long so flipping back is instant. Closed sooner when its provider connection is needed."
        >
          <NumInput
            value={s.tunerLingerSeconds}
            min={0}
            max={600}
            onChange={(v) => save({ tunerLingerSeconds: v })}
            suffix="s"
          />
        </Row>
      </Group>
      <Group title="Movies and shows">
        <Row
          label="Keep a film while it plays"
          hint="What is read of a provider's film stays on this server's disk for the evening: going back in it needs no provider, and the seek bar has pictures of what has played. Only what is watched is kept, up to 20 GB, and 5 GB of the disk always stay free."
        >
          <Toggle
            label="Keep a film while it plays"
            checked={s.keepFilms}
            onChange={(v) => save({ keepFilms: v })}
          />
        </Row>
      </Group>
      <Group title="Recording">
        <Row label="Recordings folder" hint={`Blank = ${s.defaultRecordingsDir}`}>
          <FolderInput
            value={s.recordingsDir}
            placeholder={s.defaultRecordingsDir}
            onChange={(v) => save({ recordingsDir: v })}
          />
        </Row>
        <Row label="Padding" hint="Extra time recorded before and after scheduled programmes.">
          <NumInput
            value={s.recordPaddingMinutes}
            min={0}
            max={30}
            onChange={(v) => save({ recordPaddingMinutes: v })}
            suffix="min"
          />
        </Row>
        <Row
          label="Recordings come first"
          hint="When a scheduled recording needs a provider connection and none is free, stop what someone is only watching. They are asked a minute before, and can choose to keep watching. Off: the recording waits until a connection is free."
        >
          <Toggle
            label="Recordings come first"
            checked={s.recordingsPreempt}
            onChange={(v) => save({ recordingsPreempt: v })}
          />
        </Row>
      </Group>
      <Group title="Converting">
        <Row
          label="Dolby / DTS / MP2 audio"
          hint="Most browsers can't play these. The server converts the sound to AAC (the picture is untouched) for everyone watching and for recordings."
        >
          <select
            value={s.audioFix}
            aria-label="Dolby, DTS and MP2 audio"
            onChange={(e) => save({ audioFix: e.target.value as ServerSettingsData['audioFix'] })}
          >
            <option value="auto">Convert when found</option>
            <option value="always">Always convert</option>
            <option value="off">Never</option>
          </select>
        </Row>
        <HwRow s={s} save={save} names={hwNames} />
        {s.hwaccel === 'vaapi' && (
          <Row label="VAAPI device">
            <TextInput value={s.vaapiDevice} onSave={(v) => save({ vaapiDevice: v })} />
          </Row>
        )}
        <Row
          label="Conversions at once"
          hint="Converting video is heavy. Past this, people get original quality (or an explanation). 0 = no limit."
        >
          <NumInput value={s.maxTranscodes} min={0} max={32} onChange={(v) => save({ maxTranscodes: v })} />
        </Row>
      </Group>
      {ffmpegWorks && <FfmpegGroup s={s} save={save} />}
      <Group title="About this server">
        <dl className="kv">
          <dt>Data folder</dt><dd><code>{s.dataDir}</code></dd>
          <dt>Server</dt><dd>broadcastr {appStore.get().server?.version}</dd>
        </dl>
      </Group>
    </>
  )
}

/** The server settings that are about IPTV providers (shown with the sources) */
export function IptvOptions () {
  const { s, save } = useServerSettings()
  if (!s) return <div className="spinner inline" />
  return (
    <Group title="Refreshing and connecting">
        <Row label="Refresh playlists every">
          <NumInput value={s.refreshHours} min={1} max={168} onChange={(v) => save({ refreshHours: v })} suffix="h" />
        </Row>
        <Row label="Refresh guides every">
          <NumInput
            value={s.epgRefreshHours}
            min={1}
            max={72}
            onChange={(v) => save({ epgRefreshHours: v })}
            suffix="h"
          />
        </Row>
        <Row label="Guide days to keep">
          <NumInput value={s.guideDays} min={1} max={21} onChange={(v) => save({ guideDays: v })} suffix="days" />
        </Row>
        <Row label="User-Agent" hint="Sent to providers. Many only accept player-like ones.">
          <TextInput value={s.userAgent} onSave={(v) => save({ userAgent: v })} />
        </Row>
        <Row
          label="Sources on your home network"
          hint="Allow playlists, streams and images from local addresses (e.g. a Tvheadend or HDHomeRun box)."
        >
          <Toggle label="Allow local network sources" checked={s.allowLan} onChange={(v) => save({ allowLan: v })} />
        </Row>
    </Group>
  )
}
