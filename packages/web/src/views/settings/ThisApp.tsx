// Settings → General: the app this page is running in, if any. For a TV app, which server it shows. (On a
// computer the server's tray icon has its own menu: starting with the computer, its folders, updates.)

import { shell } from '../../shell/shell'
import { Row, Group } from './parts'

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
  return shell?.tv ? <TvApp /> : null
}
