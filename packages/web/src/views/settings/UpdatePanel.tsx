// Settings → Updates (admin): which version this is, whether there is a newer one, and how to get it.

import { useState } from 'react'
import type { UpdateState } from '@broadcastr/core/types'
import { bump, toast } from '../../app/state'
import { get, post } from '../../backend/http'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { errMsg, fmtTime } from '@broadcastr/core/lib/util'
import { canOpenLinks } from '../../shell/shell'
import { Icon } from '../../ui/Icon'
import { useServerSettings } from './ServerPanel'
import { Group, Row, Toggle } from './parts'

const date = (t: number) => new Date(t).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })

/** What to do, for each way the server may have been installed */
function How ({ how }: { how: UpdateState['how'] }) {
  const app = window.broadcastrDesktop
  const [itself] = useAsync(
    () => app ? app.info().then((i) => !!i.installsUpdates, () => false) : Promise.resolve(false),
    [app],
    false
  )
  if (how === 'desktop') {
    // (looked at from another device, only the computer it runs on can do it)
    if (!app?.update) return <p>On the computer it runs on, open its menu and choose Check for Updates.</p>
    return (
      <>
        <p>
          {itself
            ? 'Broadcastr downloads it, and asks before it restarts.'
            : 'Download the new version and install it over the one you have. Your data stays.'}
        </p>
        <button className="btn primary" onClick={() => app.update?.()}>{itself ? 'Update now' : 'Get it'}</button>
      </>
    )
  }
  if (how === 'docker') {
    return (
      <>
        <p>In the broadcastr folder, get the new version and build it:</p>
        <pre className="how-to">{'git pull\ndocker build -t broadcastr .'}</pre>
        <p>
          Then remove the container and start it again with the
          same <code>docker run</code> command as before. Your data is in the volumes, and stays.
        </p>
      </>
    )
  }
  return (
    <>
      <p>Stop the server. In the broadcastr folder, get the new version and build it:</p>
      <pre className="how-to">{'git pull\nnpm install\nnpm run build'}</pre>
      <p>Then start the server again.</p>
    </>
  )
}

/** The last answer, for this page and the mark in the list of settings. Null: not known, or not for you to see. */
export function useUpdate (admin: boolean) {
  const v = useDataVersion('update')
  const [u] = useAsync(
    () => admin ? get<UpdateState>('/api/admin/update').catch(() => null) : Promise.resolve(null),
    [v, admin],
    null as UpdateState | null
  )
  return u
}

export function UpdatePanel () {
  const u = useUpdate(true)
  const { s, save } = useServerSettings()
  const [busy, setBusy] = useState(false)
  if (!u || !s) return <div className="spinner inline" />
  const check = async () => {
    setBusy(true)
    try { await post('/api/admin/update/check') } catch (e) { toast(errMsg(e), 'error') }
    bump(['update'])
    setBusy(false)
  }
  const found = u.isNew && u.latest
  const status = found ? `Version ${found.version} is out.`
    : !u.checked ? "Hasn't looked for a newer one yet."
      : u.error ? `Couldn't look for a newer one: ${u.error}`
        : u.latest ? 'This is the newest version.' : 'No version has been published yet, so there is nothing newer.'
  return (
    <>
      <Group
        title={`Version ${u.version}`}
        right={<button
          className="btn"
          disabled={busy}
          onClick={() => void check()}
          title="Ask now whether there is a newer version"
        >
          {busy ? 'Looking…' : 'Check now'}
        </button>}
      >
        <p className={found ? 'update-found' : 'muted'}>
          {found && <Icon name="download" size={16} />}
          {status}
          {u.checked > 0 && !found && (
            <span className="muted small"> Last looked {date(u.checked)}, {fmtTime(u.checked)}.</span>
          )}
        </p>
        <Row
          label="Look for new versions"
          hint="Once a day, at GitHub. Nothing about you or your server is sent, and nothing is installed by itself."
        >
          <Toggle
            label="Look for new versions"
            checked={s.updateCheck}
            onChange={(on) => void save({ updateCheck: on })}
          />
        </Row>
      </Group>
      {found && (
        <>
          <Group
            title="How to update"
            right={canOpenLinks
              ? (
                <a
                  className="btn ghost"
                  href={found.url}
                  target="_blank"
                  rel="noreferrer"
                  title="The page of this version on GitHub"
                >
                  Open its page
                </a>
              )
              : undefined}
          >
            <How how={u.how} />
            <p className="muted small">
              If the new version keeps your data differently, the old data is backed up first. Recordings that
              are running stop, so pick a quiet moment.
            </p>
          </Group>
          <Group
            title={`New in ${found.version}`}
            right={found.published ? <span className="muted small">{date(found.published)}</span> : undefined}
          >
            <div className="update-notes" tabIndex={0} data-nav>
              {found.notes || 'Nothing was written about this version.'}
            </div>
          </Group>
        </>
      )}
    </>
  )
}
