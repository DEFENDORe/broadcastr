// Settings → General: the app this page is running in, if any. The desktop app's own options (running in the
// background, starting with the computer, its folders), and for a TV app, which server it shows.

import { useEffect, useState } from 'react'
import { useIsAdmin } from '../../app/state'
import { Icon } from '../../ui/Icon'
import { shell } from '../../shell/shell'
import { Row, Group, Toggle } from './parts'
import { useServerSettings } from './ServerPanel'

/** The desktop app's own settings */
function DesktopApp () {
  const bridge = window.broadcastrDesktop!
  const [info, setInfo] = useState<BroadcastrDesktopInfo | null>(null)
  const { s } = useServerSettings()
  const isAdmin = useIsAdmin()
  useEffect(() => { void bridge.info().then(setInfo) }, [bridge, s?.allowRemote])
  if (!info) return null
  const local = info.mode === 'local'
  const set = (p: { closeToTray?: boolean, openAtLogin?: boolean }) => { void bridge.set(p).then(setInfo) }
  return (
    <Group
      title="This app"
      scope="device"
      right={<button className="btn ghost small" onClick={() => bridge.chooseServer()}>Change server…</button>}
    >
      <dl className="kv">
        <dt>Server</dt><dd>{local ? 'Built into this app (this computer)' : <code>{info.serverUrl}</code>}</dd>
        {local && s?.allowRemote && info.lanUrls.length > 0 && (
          <><dt>Other devices use</dt><dd>{info.lanUrls.map((u) => <div key={u}><code>{u}</code></div>)}</dd></>
        )}
        <dt>Version</dt><dd>broadcastr {info.version}</dd>
      </dl>
      {local && (
        <Row
          label="Keep running when the window is closed"
          hint="Stays in the tray / menu bar so recordings and other devices keep working."
        >
          <Toggle
            label="Keep running in the background"
            checked={info.closeToTray}
            onChange={(v) => set({ closeToTray: v })}
          />
        </Row>
      )}
      <Row
        label="Start when I log in"
        hint={local ? 'Starts hidden, so scheduled recordings happen even if you never open it.' : undefined}
      >
        <Toggle label="Start at login" checked={info.openAtLogin} onChange={(v) => set({ openAtLogin: v })} />
      </Row>
      {local && isAdmin && (
        <div className="row">
          <button
            title="Open the folder your recordings are saved in"
            className="btn ghost small"
            onClick={() => bridge.openFolder('recordings')}
          >
            <Icon name="folder" size={16} /> Recordings folder
          </button>
          <button
            title="Open the folder with broadcastr's database, cache and settings"
            className="btn ghost small"
            onClick={() => bridge.openFolder('data')}
          >
            <Icon name="folder" size={16} /> Data folder
          </button>
          <button
            title="Open the server's log file, for attaching to a bug report"
            className="btn ghost small"
            onClick={() => bridge.openFolder('logs')}
          >
            Server log
          </button>
        </div>
      )}
    </Group>
  )
}

/** A TV app shows one server: which, and choosing another */
function TvApp () {
  return (
    <Group title="This app" scope="device">
      <Row label="Server" hint={`This app is showing the broadcastr server at ${location.host}.`}>
        <button
          className="btn ghost"
          title="Choose which broadcastr server this app uses"
          onClick={() => shell!.chooseServer()}
        >
          Use another server…
        </button>
      </Row>
      {shell!.about && <p className="muted small">App version {shell!.about}</p>}
    </Group>
  )
}

export function ThisApp () {
  return window.broadcastrDesktop ? <DesktopApp /> : shell?.tv ? <TvApp /> : null
}
