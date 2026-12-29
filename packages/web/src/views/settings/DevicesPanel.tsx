// Settings → Devices & apps: logins and links for other apps, the HDHomeRun tuner, and letting other devices
// connect.

import { useState } from 'react'
import { useApp, useIsAdmin, toast } from '../../app/state'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { get, post } from '../../backend/http'
import { QrCode } from '../../ui/QrCode'
import { Icon } from '../../ui/Icon'
import { ask } from '../../ui/ask'
import { copyText } from '../../lib/clipboard'
import { errMsg } from '@broadcastr/core/lib/util'
import { canUseFiles } from '../../shell/shell'
import { Row, Group, Toggle, NumInput } from './parts'
import { useServerSettings } from './ServerPanel'

interface OutInfo {
  server: string
  lan: string[]
  /** Only this computer can connect right now */
  localOnly?: boolean
  /** The address for away from home, while remote access works (Settings → Remote access) */
  away?: string
  /** Which ways of using this server from other apps are turned on */
  on: { xtream: boolean, playlist: boolean, guide: boolean }
  xtream: { server: string, username: string, password: string }
  m3u: string
  xmltv: string
  hdhr: {
    enabled: boolean
    address: string
    guide: string
    tuners: number
    deviceId: string
    /** How many channels it has (told to admins, while it is on) */
    channels?: number
  }
}

/** Channels a tuner may have before Plex has trouble with it */
const PLEX_MOST = 480

async function copy (text: string, said: string) {
  if (await copyText(text)) toast(said)
  else toast('Could not copy. Select it and copy it by hand.', 'error')
}

/** A value with a copy button (not on a console: there is nowhere to paste it) */
function CopyField ({ label, value, secret }: { label: string, value: string, secret?: boolean }) {
  const [show, setShow] = useState(!secret)
  return (
    <div className="copy-field">
      <span className="copy-label">{label}</span>
      <input
        readOnly
        aria-label={label}
        value={show ? value : '•'.repeat(Math.min(12, value.length))}
        onFocus={(e) => e.currentTarget.select()}
        spellCheck={false}
      />
      {secret && (
        <button
          className="pbtn small"
          onClick={() => setShow(!show)}
          aria-label={show ? 'Hide' : 'Show'}
          title={show ? 'Hide' : 'Show'}
        >
          <Icon name={show ? 'hide' : 'info'} size={16} />
        </button>
      )}
      {canUseFiles && (
        <button
          className="pbtn small"
          onClick={() => void copy(value, `${label} copied.`)}
          aria-label={'Copy ' + label}
          title="Copy"
        >
          <Icon name="copy" size={16} />
        </button>
      )}
    </div>
  )
}

function CopyButton ({ text }: { text: string }) {
  if (!canUseFiles) return null
  return (
    <button
      className="pbtn small"
      onClick={() => void copy(text, 'Address copied.')}
      aria-label="Copy address"
      title="Copy"
    >
      <Icon name="copy" size={15} />
    </button>
  )
}

export function DevicesPanel () {
  const isAdmin = useIsAdmin()
  const v = useDataVersion('serverSettings', 'remote')
  const [n, setN] = useState(0)
  const [info] = useAsync(() => get<OutInfo>('/api/out/info'), [v, n], null as OutInfo | null)
  const regenerate = async () => {
    if (!await ask('Make a new app password? Apps using the old one will need the new one.', 'Make a new one', 'danger')) return
    try { await post('/api/out/password') } catch (e) { toast(errMsg(e), 'error'); return }
    setN((x) => x + 1)
    toast('New app password made.')
  }
  // When opened on this computer the address says "localhost": other devices need the network address
  const reachable = (u: string) =>
    (info && /\/\/(localhost|127\.0\.0\.1)/.test(u) && info.lan[0]
      ? u.replace(/\/\/(localhost|127\.0\.0\.1)(:\d+)?/, '//' + info.lan[0].replace('http://', ''))
      : u)
  return (
    <>
      <Group title="Watch on other devices">
        <p className="muted">
          Any browser on your network can open broadcastr: phones, tablets, smart TVs, other computers.
        </p>
        {info?.localOnly && (
          <div className="notice warn">
            <Icon name="info" size={16} />
            <span>
              Right now no other device at home can open
              broadcastr, only this computer. {isAdmin
                ? <>Turn on <b>Let other devices connect</b> below, then use the address here.</>
                : 'An admin can turn on other devices here.'}
            </span>
          </div>
        )}
        <div className="lan-box">
          {info?.lan[0] && !info.localOnly && (
            <div className="lan-qr">
              <QrCode text={info.lan[0]} />
              <span className="muted small">Scan with a phone's camera</span>
            </div>
          )}
          <dl className="kv grow"><dt>On your network</dt><dd>
            {info?.lan.length
              ? info.lan.map((u, i) => (
                <div key={u} className="lan-addr">
                  <code>{u}</code>
                  {i === 0 && info.lan.length > 1 && <span className="muted small">most likely the one to use</span>}
                  {i === 0 && <CopyButton text={u} />}
                </div>
              ))
              : <code>{location.origin}</code>}
          </dd></dl>
        </div>
        {info?.away && (
          <div className="lan-box">
            <div className="lan-qr">
              <QrCode text={info.away} label="The address for away from home" />
              <span className="muted small">Scan with a phone on mobile data</span>
            </div>
            <dl className="kv grow"><dt>Away from home</dt><dd>
              <div className="lan-addr">
                <code>{info.away}</code>
                <CopyButton text={info.away} />
              </div>
              <span className="muted small">
                Profiles need a password to be opened from out there.
                {isAdmin ? ' It is set up in Settings → Remote access.' : ''}
              </span>
            </dd></dl>
          </div>
        )}
        {isAdmin && <AllowRemote />}
        {isAdmin && <CastRow />}
        <details className="help-details">
          <summary>A phone or tablet can't connect?</summary>
          <ol>
            <li>Type the address exactly, starting with <code>http://</code> (not https).</li>
            <li>
              The phone must be on
              the <b>same Wi-Fi</b> as this computer: not mobile data, and not a <b>guest network</b>
              , which keeps devices apart. Turn off any VPN on the phone.
            </li>
            <li>
              On a Mac, check <b>System Settings → Network → Firewall → Options</b>
              : Broadcastr must be set to allow incoming connections. If macOS
              once asked and you clicked Deny, change it there.
            </li>
            <li>
              On Windows, allow Broadcastr through Windows Defender Firewall
              on <b>private</b> networks, and make sure your Wi-Fi is set to Private.
            </li>
            <li>
              Still nothing? Some routers have a "client isolation" or "AP isolation" option that stops
              devices on the same Wi-Fi seeing each other. Turn it off in the router's settings.
            </li>
          </ol>
        </details>
      </Group>
      {info && (isAdmin || info.on.xtream) && (
        <Group
          title="IPTV apps (Xtream Codes login)"
          right={isAdmin && <OutToggle name="outXtream" label="Xtream Codes login" on={info.on.xtream} />}
        >
          <p className="muted">
            TiviMate, IPTV Smarters, Kodi, OTT Navigator, GSE and most IPTV apps can sign in to broadcastr as
            if it were an IPTV provider. They get your channels, guide, movies and shows, and everything
            streams through broadcastr: a channel watched in several places uses one provider connection, and
            Dolby sound is converted.
          </p>
          {info.on.xtream && <CopyField label="Server" value={reachable(info.xtream.server)} />}
          {info.on.xtream && <CopyField label="Username" value={info.xtream.username} />}
          {info.on.xtream && <CopyField label="Password" value={info.xtream.password} secret />}
          {!info.on.xtream && <p className="muted">Turned off: apps can't sign in to this server.</p>}
          <div className="row" hidden={!info.on.xtream && !info.on.playlist && !info.on.guide}>
            <button
              title="Make a new password for apps. Apps signed in with the old one stop working until they are given the new one."
              className="btn ghost small"
              onClick={() => void regenerate()}
            >
              <Icon name="refresh" size={14} />
              New app password
            </button>
            <span className="muted small">
              This is only for apps, and it's yours: it shows your channels and favourites. It isn't your
              sign-in password.
            </span>
          </div>
        </Group>
      )}
      {info && (isAdmin || info.on.playlist || info.on.guide) && (
        <Group title="Playlist & guide links">
          <p className="muted">
            For apps that take an M3U playlist and an XMLTV guide (VLC, Kodi IPTV Simple, Channels DVR…). They
            include your app password, so keep them private.
          </p>
          {isAdmin && (
            <Row label="M3U playlist" hint="Your channels and movies as a list other players can open.">
              <OutToggle name="outPlaylist" label="M3U playlist" on={info.on.playlist} />
            </Row>
          )}
          {info.on.playlist && <CopyField label="Link" value={reachable(info.m3u)} />}
          {isAdmin && (
            <Row label="XMLTV guide" hint="The TV guide of those channels, for the same players.">
              <OutToggle name="outGuide" label="XMLTV guide" on={info.on.guide} />
            </Row>
          )}
          {info.on.guide && <CopyField label="Link" value={reachable(info.xmltv)} />}
        </Group>
      )}
      {info && isAdmin && <HdhrGroup info={info} reachable={reachable} />}
    </>
  )
}

/** Admin: one way of using this server from other apps, on or off. Off, its addresses answer that it is. */
function OutToggle ({ name, label, on }: {
  name: 'outXtream' | 'outPlaylist' | 'outGuide'
  label: string
  on: boolean
}) {
  const { save } = useServerSettings()
  return (
    <Toggle
      label={label}
      checked={on}
      onChange={async (v) => { if (await save({ [name]: v })) toast(`${label}: ${v ? 'on' : 'off'}.`) }}
    />
  )
}

/** Admin: the pretend HDHomeRun tuner for Plex / Jellyfin / Emby */
function HdhrGroup ({ info, reachable }: { info: OutInfo, reachable: (u: string) => string }) {
  const { s, save } = useServerSettings()
  if (!s) return null
  const h = info.hdhr
  return (
    <Group
      title="Plex, Jellyfin and Emby (HDHomeRun tuner)"
      right={<Toggle
        label="HDHomeRun tuner"
        checked={s.hdhrEnabled}
        onChange={async (v) => {
          if (await save({ hdhrEnabled: v })) toast(v ? 'The tuner is on.' : 'The tuner is off.')
        }}
      />}
    >
      <p className="muted">
        broadcastr can pretend to be an HDHomeRun network tuner, so Plex, Jellyfin and Emby can show your
        channels in their Live TV and record them. It has every channel of the server's lineup (Settings →
        IPTV Manager), except what is locked. A tuner can't sign in, so anyone on your network can use it while
        it's on.
      </p>
      {s.hdhrEnabled && (
        <>
          <Row
            label="Tuners"
            hint="How many channels Plex may record or play at once. Shared channels don't use extra provider connections."
          >
            <NumInput value={s.hdhrTuners} min={1} max={16} onChange={(v) => save({ hdhrTuners: v })} />
          </Row>
          {(h.channels ?? 0) > PLEX_MOST && (
            <div className="notice warn">
              <Icon name="info" size={16} />
              <span>
                The tuner has {h.channels!.toLocaleString()} channels. Plex is known to have trouble setting up a
                tuner with more than about {PLEX_MOST}. Leave out groups you don't watch in <b>Settings → IPTV
                Manager → Groups</b>.
              </span>
            </div>
          )}
          <CopyField label="Tuner address" value={reachable(h.address)} />
          <CopyField label="Guide (XMLTV)" value={reachable(h.guide)} />
          <ol className="steps small">
            <li>
              <b>
                Plex:
              </b> Settings → Live TV &amp; DVR → Set up Plex DVR. If the tuner isn't found, choose “Don't see
              your HDHomeRun device?” and enter the tuner address. For the guide, choose “Have an XMLTV
              guide?” and paste the guide link.
            </li>
            <li>
              <b>
                Jellyfin / Emby:
              </b> Dashboard → Live TV → Tuner devices → add an HDHomeRun with the tuner address, then add an
              XMLTV guide provider with the guide link.
            </li>
            {!s.allowRemote && info?.localOnly && (
              <li className="error-text">
                Turn on “Let other devices connect” above if Plex runs on another computer.
              </li>
            )}
          </ol>
        </>
      )}
    </Group>
  )
}

function AllowRemote () {
  const { s, save } = useServerSettings()
  const me = useApp((st) => st.user)
  if (!s) return null
  // An admin profile without a password never opens on another device (the server refuses it)
  const openAdmin = me?.role === 'admin' && !me.hasPassword
  return (
    <Row
      label="Let other devices connect"
      hint={<>
        Lets phones, TVs and other computers on your home network open broadcastr. Each signs in with a profile.
        {s.remote !== 'off' ? ' From outside your home it is Remote access that lets them in.' : ''}
        {s.allowRemote && openAdmin && (
          <> <span className="error-text">
            Your profile is an admin without a password, so it only opens on this computer. Set a password
            under Settings → Profile to use it on other devices.
          </span>
          </>
        )}
      </>}
    >
      <Toggle
        label="Let other devices connect"
        checked={s.allowRemote}
        onChange={async (v) => {
          if (!await save({ allowRemote: v })) return
          toast(v ? 'Devices at home can now connect.' : 'Devices at home can no longer connect, only this computer.')
        }}
      />
    </Row>
  )
}

function CastRow () {
  const { s, save } = useServerSettings()
  if (!s) return null
  return (
    <Row
      label="Chromecasts and TVs with Google Cast"
      hint="Finds them on your home network, so that everybody at home can play on them from any device: they are in the list behind the remote button. Other devices have to be let in, above, as the TV fetches the video from this server."
    >
      <Toggle
        label="Chromecasts and TVs with Google Cast"
        checked={s.cast}
        onChange={async (v) => {
          if (await save({ cast: v })) toast(v ? 'Looking for TVs. It takes a few seconds.' : 'TVs are no longer looked for.')
        }}
      />
    </Row>
  )
}
