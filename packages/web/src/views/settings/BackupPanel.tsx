// Settings → Backups (admin): the server's own backups, and putting one back.

import { useState } from 'react'
import type { BackupInfo, BackupStatus } from '@broadcastr/core/types'
import { bump, toast } from '../../app/state'
import { get, post } from '../../backend/http'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { errMsg, fmtTime } from '@broadcastr/core/lib/util'
import { Icon } from '../../ui/Icon'
import { askWhich } from '../../ui/Question'
import { useServerSettings } from './ServerPanel'
import { FolderInput, Group, Row, Toggle } from './parts'

const KINDS: Record<BackupInfo['kind'], string> = {
  nightly: 'Made overnight',
  manual: 'Made by hand',
  update: 'Before an update',
  restore: 'Before a restore',
}

const size = (bytes: number) =>
  bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`
const when = (t: number) =>
  `${new Date(t).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${fmtTime(t)}`
const started = () => get<{ started: number }>('/api/status').then((s) => s.started)

/** Waits for the server to have started again, then loads the page afresh: everything in it may be different */
async function reloadWhenBack (before: number) {
  for (let tries = 0; tries < 120; tries++) {
    await new Promise((r) => setTimeout(r, 1000))
    const now = await started().catch(() => before)
    if (now !== before) { location.reload(); return }
  }
  throw new Error('The server has not come back yet. Look at the computer it runs on.')
}

export function BackupPanel () {
  const { s, save } = useServerSettings()
  const v = useDataVersion('backups', 'serverSettings')
  const [b] = useAsync(() => get<BackupStatus>('/api/admin/backups'), [v], null as BackupStatus | null)
  const [busy, setBusy] = useState<'' | 'make' | 'restore'>('')
  if (!s || !b) return <div className="spinner inline" />

  const make = async () => {
    setBusy('make')
    try { await post('/api/admin/backups'); toast('Backup made.') } catch (e) { toast(errMsg(e), 'error') }
    bump(['backups'])
    setBusy('')
  }

  const restore = async (x: BackupInfo) => {
    const { recording } = await get<BackupStatus>('/api/admin/backups').catch(() => b)
    const yes = await askWhich({
      title: `Go back to ${when(x.made)}?`,
      body: 'Profiles, favourites, watch history, sources and settings become what they were then. Your recordings and media files stay. '
        + 'The server starts again, which stops what everyone is watching'
        + (recording
          ? `, and ${recording === 1 ? 'the recording' : `the ${recording} recordings`} being made now.`
          : '.'),
      answers: [
        { value: false, icon: 'close', label: 'Leave everything as it is' },
        {
          value: true,
          icon: 'refresh',
          label: 'Restore this backup',
          hint: 'How things are now is backed up first, so you can come back.',
        },
      ],
    })
    if (!yes) return
    setBusy('restore')
    try {
      const before = await started()
      await post('/api/admin/backups/restore', { name: x.name })
      await reloadWhenBack(before)
    } catch (e) { toast(errMsg(e), 'error'); setBusy('') }
  }

  const last = b.list.find((x) => !x.other)
  return (
    <>
      <Group
        title="Backups"
        right={<button
          title="Make a backup of the server now"
          className="btn"
          disabled={!!busy || b.busy}
          onClick={() => void make()}
        >
          {busy === 'make' ? 'Backing up…' : 'Back up now'}
        </button>}
      >
        <p className="muted">
          Profiles, favourites, watch history, sources, series rules, libraries and settings.
          Recordings and media files are not in it.
          {' '}
          {last
            ? `Last one: ${when(last.made)}.`
            : 'None yet: the first is made a few minutes after the server starts.'}
        </p>
        {b.error && <p className="backup-note"><Icon name="info" size={16} />The last backup failed: {b.error}</p>}
        {b.copyError && (
          <p className="backup-note">
            <Icon name="info" size={16} />
            The last backup was made, but not copied to the second folder: {b.copyError}
          </p>
        )}
        <Row
          label="Back up every night"
          hint="Around 4 in the morning, or once the server is on again. Kept: the last 7 nights, and one a week for a month."
        >
          <Toggle label="Back up every night" checked={s.backups} onChange={(on) => void save({ backups: on })} />
        </Row>
        <Row
          label="Also keep a copy in"
          hint="A folder on another drive, in case this one fails. Backups hold your provider logins, so pick a private one."
        >
          <FolderInput
            value={s.backupCopyDir}
            placeholder="None"
            onChange={(dir) => void save({ backupCopyDir: dir })}
          />
        </Row>
        <Row label="Backup folder"><code className="backup-folder">{b.folder}</code></Row>
      </Group>
      {busy === 'restore' && (
        <Group title="Restoring">
          <p className="muted">The server is starting again with the backup. This page comes back by itself.</p>
          <div className="spinner inline" />
        </Group>
      )}
      {busy !== 'restore' && b.list.length > 0 && (
        <Group title="Go back to a backup">
          <div className="rec-list">
            {b.list.map((x) => (
              <div key={x.name} className="rec-item">
                <div className="rec-main">
                  <div className="rec-title">{when(x.made)}</div>
                  <div className="muted small">
                    {KINDS[x.kind]} · {size(x.size)}
                    {x.other && ' · From another server'}
                  </div>
                </div>
                <button
                  title="Bring this backup back"
                  className="btn ghost"
                  disabled={!!busy}
                  onClick={() => void restore(x)}
                >
                  Restore…
                </button>
              </div>
            ))}
          </div>
        </Group>
      )}
    </>
  )
}
