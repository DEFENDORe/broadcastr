// Settings → Remote access: reaching the server from outside the home (one switch: the router's port
// and a certificate are seen to by the server), what is allowed from out there, and the reverse proxies whose
// word on who is asking is taken.

import { useEffect, useState } from 'react'
import { errMsg } from '@broadcastr/core/lib/util'
import { settingsSection } from '../../app/nav'
import { toast, useApp } from '../../app/state'
import { get, post } from '../../backend/http'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { copyText } from '../../lib/clipboard'
import { canOpenLinks } from '../../shell/shell'
import { Icon } from '../../ui/Icon'
import { QrCode } from '../../ui/QrCode'
import { useServerSettings, type Save, type ServerSettingsData } from './ServerPanel'
import { Group, Row, TextInput, Toggle } from './parts'

/** How setting it up is going (the server's remote/remote.ts) */
interface Access {
  mode: ServerSettingsData['remote']
  doing: string
  url?: string
  publicIp?: string
  port: { asked: boolean, ok: boolean, how?: string, external: number, local: number, why?: string }
  proofPort: number
  /** Another router is in front of the home's own: what this one is called there */
  behind?: string
  cert?: { name: string, until: number }
  reachable?: boolean
  problem?: string
}
interface RemoteState {
  you: { ip: string, outside: boolean, proxied: boolean, secure: boolean }
  unknownProxy?: string
  badProxies: string[]
  access?: Access
}

const MODES: Record<ServerSettingsData['remote'], string> = {
  off: 'Off',
  domain: 'On, with my own domain',
  ip: "On, with my home's address",
}
const PORTS = [443, 8443, 44300]
const LETS_ENCRYPT = 'https://letsencrypt.org/repository/'

/** The address for away from home, to copy or to scan with the phone that will use it */
function Address ({ a }: { a: Access }) {
  const until = a.cert ? new Date(a.cert.until).toLocaleDateString() : ''
  return (
    <div className="remote-address">
      <QrCode text={a.url!} size={132} label="The address for away from home" />
      <div>
        <b className="remote-url">{a.url}</b>
        <div className="row">
          <button
            className="btn small"
            onClick={async () => {
              if (await copyText(a.url!)) toast('Address copied.')
              else toast('Could not copy. Select it and copy it by hand.', 'error')
            }}
          >
            <Icon name="copy" size={14} /> Copy
          </button>
        </div>
        <small className="muted">
          Open it on a device that is away from home, or scan this with a phone on mobile data. Profiles need a
          password to be opened from out there.
        </small>
        <small className="muted">
          {a.reachable === true && 'It answers at this address. '}
          {a.reachable === undefined
            && "This can't be checked from inside your home: try it once with a phone on mobile data. "}
          {until && `Its certificate is renewed by itself (good until ${until}).`}
        </small>
      </div>
    </div>
  )
}

/** What the router has to be told by hand, when it wasn't asked or wouldn't */
function ByHand ({ a }: { a: Access }) {
  // (it answers: whoever forwarded the port needn't be told to)
  const there = a.port.ok || a.reachable === true
  if (there && !a.proofPort) return null
  if (there) {
    return (
      <div className="notice">
        <Icon name="info" size={16} />
        <span>
          On your router, forward port <b>80</b> (TCP) to this computer's port <b>{a.proofPort}</b>: the
          certificate is checked there{a.port.asked ? ", and the router didn't open that one by itself" : ''}.
        </span>
      </div>
    )
  }
  return (
    <div className="notice">
      <Icon name="info" size={16} />
      <span>
        {a.port.asked ? `The router didn't open the port by itself: ${a.port.why ?? 'it gave no reason'}. ` : ''}
        On your router, forward port <b>{a.port.external}</b> (TCP) to this computer's port <b>{a.port.local}</b>
        {a.proofPort ? <>, and port <b>80</b> to its port <b>{a.proofPort}</b> (for the certificate)</> : null}.
      </span>
    </div>
  )
}

function Away ({ s, save, state, again }: {
  s: ServerSettingsData
  save: Save
  state: RemoteState
  again: () => void
}) {
  const a = state.access
  // A port that isn't one of the usual ones is typed
  const [own, setOwn] = useState(!PORTS.includes(s.remotePort))
  useEffect(() => { if (!PORTS.includes(s.remotePort)) setOwn(true) }, [s.remotePort])
  const savePort = (text: string) => {
    const n = Number(text)
    if (n === 80) {
      toast('Port 80 is needed for the certificate. Choose another.', 'error')
      return false
    }
    if (n >= 1 && n <= 65535) return save({ remotePort: n })
    toast('A port is a number from 1 to 65535.', 'error')
    return false
  }
  // Turned on, it lets in who is away. Whether those at home get in is another setting, and may still be off
  const [out] = useAsync(
    () => get<{ localOnly?: boolean }>('/api/out/info'), [s.allowRemote], null as { localOnly?: boolean } | null
  )
  const noPassword = useApp((x) => !!x.user && !x.user.hasPassword)
  const on = s.remote !== 'off'
  return (
    <Group title="Watch away from home">
      <p className="muted">
        The server sees to it by itself: it asks your router to open a port, gets a certificate so the connection
        is https, and keeps both up. Nothing goes through anybody else's servers but the request for
        the certificate, and no video ever does.
      </p>
      <Row
        label="Reach this server from outside your home"
        hint={s.remote === 'ip'
          ? "Your home's address can change (after the router starts again, or every few days with some providers). Every device away from home then needs the new one: a domain of your own stays the same."
          : s.remote === 'domain'
            ? 'A name of a domain you own, which you keep pointed at your home yourself.'
            : 'Off, the server only answers on your home network. This can only be changed at home.'}
      >
        <select
          value={s.remote}
          aria-label="Reach this server from outside your home"
          onChange={(e) => void save({ remote: e.target.value as ServerSettingsData['remote'] })}
        >
          {(Object.keys(MODES) as ServerSettingsData['remote'][])
            .map((m) => <option key={m} value={m}>{MODES[m]}</option>)}
        </select>
      </Row>
      {s.remote === 'domain' && (
        <Row label="Domain name" hint="Such as tv.example.org. It has to lead to your home's address already.">
          <TextInput
            value={s.remoteDomain}
            placeholder="tv.example.org"
            inputMode="url"
            onSave={(v) => save({ remoteDomain: v })}
          />
        </Row>
      )}
      {on && a?.doing && <div className="notice"><div className="spinner inline" /><span>{a.doing}</span></div>}
      {on && a?.problem && !a.doing && (
        <div className="notice warn">
          <Icon name="info" size={16} />
          <span>{a.problem}</span>
          <button className="btn small" onClick={again}>Try again</button>
        </div>
      )}
      {on && a?.behind && a.url && !a.doing && a.reachable !== true && (
        <div className="notice">
          <Icon name="info" size={16} />
          <span>
            Another router is in front of yours. On that one, forward port <b>{a.port.external}</b> and
            port <b>80</b> (TCP) to <b>{a.behind}</b>.
          </span>
        </div>
      )}
      {on && noPassword && (
        <div className="notice warn">
          <Icon name="info" size={16} />
          <span>Your own profile has no password, so it won't open away from home.</span>
          <button className="btn small" onClick={() => settingsSection.set('profile')}>Set a password</button>
        </div>
      )}
      {on && out?.localOnly && !s.allowRemote && (
        <div className="notice warn">
          <Icon name="info" size={16} />
          <span>Devices at home can't connect yet: only this computer can.</span>
          <button className="btn small" onClick={() => void save({ allowRemote: true })}>Let them connect</button>
        </div>
      )}
      {on && a?.url && !a.doing && <Address a={a} />}
      {on && a && !a.doing && <ByHand a={a} />}
      {on && (
        <>
          <Row
            label="Open the port on my router by itself"
            hint={a?.port.ok
              ? `Done${a.port.how ? ` (${a.port.how.toUpperCase()})` : ''}, and taken away again when this is turned off.`
              : 'Most routers allow it (UPnP or NAT-PMP). Off, you forward the port yourself.'}
          >
            <Toggle
              label="Open the port on my router by itself"
              checked={s.remoteOpenPort}
              onChange={(v) => void save({ remoteOpenPort: v })}
            />
          </Row>
          <Row label="Port" hint="443 needs nothing typed after the address. Some providers block it: then choose another.">
            <select
              value={own ? 'own' : s.remotePort}
              aria-label="Port"
              onChange={(e) => {
                if (e.target.value === 'own') { setOwn(true); return }
                setOwn(false)
                void save({ remotePort: Number(e.target.value) })
              }}
            >
              {PORTS.map((p) => <option key={p} value={p}>{p}{p === 443 ? ' (the usual one)' : ''}</option>)}
              <option value="own">Another…</option>
            </select>
          </Row>
          {own && (
            <Row label="Which port" hint="A number from 1 to 65535: the port on the internet's side of your router.">
              <TextInput
                value={String(s.remotePort)}
                inputMode="numeric"
                placeholder="8443"
                clean={(v) => v.replace(/\D/g, '').slice(0, 5)}
                onSave={savePort}
              />
            </Row>
          )}
        </>
      )}
      <p className="muted small">
        Certificates come from Let's Encrypt, a free certificate authority. Turning this on accepts
        its {canOpenLinks
          ? <a href={LETS_ENCRYPT} target="_blank" rel="noreferrer">subscriber agreement</a>
          : 'subscriber agreement (letsencrypt.org/repository)'}.
      </p>
    </Group>
  )
}

export function RemotePanel () {
  const { s, save } = useServerSettings()
  const [state, setState] = useState<RemoteState | null>(null)
  const v = useDataVersion('remote')
  const look = () => get<RemoteState>('/api/admin/remote').then(setState, (e) => toast(errMsg(e), 'error'))
  useEffect(() => { void look() }, [s?.trustedProxies, v])
  if (!s) return null
  const again = () => { post('/api/admin/remote/again').catch((e) => toast(errMsg(e), 'error')) }
  const you = state?.you
  return (
    <>
      {state && <Away s={s} save={save} state={state} again={again} />}
      <Group title="From outside your home">
        <p className="muted">
          These rules hold for anybody who isn't on your home network, however they reach the server. A profile
          needs a password to be opened from out there, profiles aren't listed to strangers, and wrong passwords
          are counted.
        </p>
        <Row
          label="Other apps from outside"
          hint="IPTV apps, the M3U playlist and the XMLTV guide. Their links carry a login and are saved in those apps, so they only work at home unless you turn this on. The HDHomeRun tuner never answers from outside."
        >
          <Toggle
            label="Other apps from outside"
            checked={s.outOutside}
            onChange={(v) => void save({ outOutside: v })}
          />
        </Row>
        <Row
          label="Manage the server's computer from outside"
          hint="Choosing library folders, looking through the server's folders, putting a backup back, and the settings that say which programs it runs and where it writes. Off, a stolen admin password can't reach into the computer. This can only be changed at home."
        >
          <Toggle
            label="Manage the server's computer from outside"
            checked={s.adminOutside}
            onChange={(v) => void save({ adminOutside: v })}
          />
        </Row>
      </Group>
      <Group title="Reverse proxy">
        <p className="muted">
          If you put broadcastr behind a reverse proxy (Caddy, nginx, Traefik, a tunnel), the server has to know
          it, or it can't tell who is really asking. A proxy on the server's own computer is trusted already.
        </p>
        {state?.unknownProxy && (
          <div className="notice warn">
            <Icon name="info" size={16} />
            <span>
              Requests are arriving through a proxy at <b>{state.unknownProxy}</b> that isn't in the list. Until
              it is, everything that comes through it counts as from outside your home. (Trust it from a device
              that reaches the server directly, not through the proxy.)
            </span>
            <button
              className="btn small"
              onClick={() => void save({
                trustedProxies: [s.trustedProxies, state.unknownProxy].filter(Boolean).join(', '),
              })}
            >
              Trust it
            </button>
          </div>
        )}
        <Row
          label="Trusted proxies"
          hint="Their addresses or networks, separated by commas: 192.168.1.5, 172.18.0.0/16. Only list proxies you run: whatever is listed can say that a request comes from anywhere."
        >
          <TextInput value={s.trustedProxies} placeholder="None" onSave={(v) => save({ trustedProxies: v })} />
        </Row>
        {!!state?.badProxies.length && (
          <div className="notice warn">
            <Icon name="info" size={16} />
            <span>Not an address or a network: {state.badProxies.join(', ')}</span>
          </div>
        )}
        {you && (
          <Row
            label="How this device reaches the server"
            hint="Open this page through your proxy to check it: it should show your device's own address, and https."
          >
            <span className="muted">
              {you.ip || 'unknown'} · {you.outside ? 'outside your home' : 'at home'}
              {you.proxied ? ' · through a proxy' : ''} · {you.secure ? 'https' : 'http'}
            </span>
          </Row>
        )}
      </Group>
    </>
  )
}
