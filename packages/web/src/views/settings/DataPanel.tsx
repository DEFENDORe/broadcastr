// Settings: taking your favourites, history and settings along, and starting over.

import { useRef } from 'react'
import { errMsg } from '@broadcastr/core/lib/util'
import { backend } from '../../backend'
import { toast, useIsAdmin } from '../../app/state'
import { ask } from '../../ui/ask'
import { Icon } from '../../ui/Icon'

export function DataSettings () {
  const admin = useIsAdmin()
  const importInput = useRef<HTMLInputElement>(null)

  const exportBackup = async () => {
    let blob: Blob
    try { blob = await backend.backup() } catch (e) { toast(errMsg(e), 'error'); return }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `broadcastr-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  }

  const importBackup = async (file: File) => {
    try {
      const data = JSON.parse(await file.text())
      if (data?.app !== 'broadcastr') throw new Error('This is not a broadcastr backup file.')
      const question = 'Put this backup file back? Your settings and places become what they were in it'
        + (admin ? ', and so do the server’s settings, sources, series rules and libraries, for everybody.' : '.')
      if (!await ask(question, 'Put it back')) return
      toast(await backend.restore(data))
    } catch (e) {
      toast('Restore failed: ' + errMsg(e), 'error')
    }
  }

  return (
    <section className="card-section set-group">
      <h3>Backup file</h3>
      <p className="muted">
        A backup file has your favourites, resume positions and settings
        {admin
          ? ', plus (as an admin) the sources with their logins, guides, series rules and libraries: keep it private. '
            + 'The channel lineup (names, groups, order, hidden channels) isn’t in it. That is in the server’s own '
            + 'backups, which have everything: see Settings → Backups.'
          : '.'}
      </p>
      <div className="row">
        <button
          title="Download a backup file. For an admin it includes provider logins, so keep it private."
          className="btn ghost"
          onClick={exportBackup}
        >
          <Icon name="download" size={16} />
          Back up
        </button>
        <button
          title="Bring back a backup file made here"
          className="btn ghost"
          onClick={() => importInput.current?.click()}
        >
          Restore…
        </button>
        <input
          ref={importInput}
          type="file"
          hidden
          accept=".json"
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) importBackup(f)
            e.target.value = ''
          }}
        />
      </div>
    </section>
  )
}
