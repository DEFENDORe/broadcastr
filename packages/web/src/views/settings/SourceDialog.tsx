// Adding a source, or changing one.

import { useState } from 'react'
import { uid, errMsg } from '@broadcastr/core/lib/util'
import { defaultPrefs } from '@broadcastr/core/lib/contentFilter'
import { normalizeServer } from '@broadcastr/core/import/xtream'
import type { Source } from '@broadcastr/core/types'
import { useApp, toast } from '../../app/state'
import { saveSource, deleteSource } from '../../app/actions'
import { hostName, OnOff } from './parts'
import { closeDialog } from '../../app/nav'
import { canUseFiles } from '../../shell/shell'
import { FilterPrefsEditor } from './FilterEditor'
import { ask } from '../../ui/ask'
import { backend } from '../../backend'
import { AskedOffers, OffersPanel } from './ProviderOffers'
import { LoginsEditor } from './LoginsEditor'
import { CloseX } from '../../ui/CloseX'
import { SecretInput } from '../../ui/SecretInput'

export function SourceDialog ({ id }: { id?: string }) {
  const existing = useApp((s) => s.sources.find((x) => x.id === id))
  const [form, setForm] = useState<Source>(() =>
    existing ?? {
      id: uid(),
      name: '',
      type: 'xtream',
      enabled: true,
      proxy: 'auto',
      liveFormat: 'ts',
      filter: defaultPrefs(),
    })
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  // The login "Test" was pressed for: what that provider offers is shown in place of what was known
  const [asked, setAsked] = useState<{ n: number, source: Source } | null>(null)
  const up = (patch: Partial<Source>) => setForm((f) => ({ ...f, ...patch }))

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const src: Source = {
      ...form,
      name: form.name.trim()
        || (form.type === 'xtream' ? hostName(form.server) : file?.name || hostName(form.url))
        || 'My IPTV',
    }
    if (src.type === 'xtream') {
      if (!src.server || !src.username || !src.password) {
        toast('Server, username and password are required.', 'error')
        return
      }
      src.server = normalizeServer(src.server)
    } else if (!src.url && !file && !existing) {
      toast('Enter a playlist URL or choose a file.', 'error'); return
    }
    // Rows left empty are dropped; a half-filled one is a mistake worth saying
    src.logins = (src.logins ?? []).filter((l) => l.username.trim() || l.password.trim())
    if (src.logins.some((l) => !l.username.trim() || !l.password.trim())) {
      toast('Each extra login needs a username and a password.', 'error')
      return
    }
    setBusy(true)
    try {
      const changedLogin = !existing
        || existing.server !== src.server
        || existing.username !== src.username
        || existing.password !== src.password
        || existing.url !== src.url
      await saveSource(src, { refresh: changedLogin && !file, file: file ?? undefined })
      closeDialog()
      if (changedLogin || file) toast('Loading… you can keep using the app meanwhile.')
    } catch (err) {
      toast(errMsg(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <form className="dialog" onSubmit={submit} data-nav-scope>
        <CloseX onClose={closeDialog} />
        <h2>{existing ? 'Edit source' : 'Add a source'}</h2>
        {!existing && (
          <div className="seg wide">
            <button
              type="button" aria-pressed={form.type === 'xtream'} className={form.type === 'xtream' ? 'on' : ''}
              onClick={() => up({ type: 'xtream' })}
            >
              Xtream Codes login
            </button>
            <button
              type="button" aria-pressed={form.type === 'm3u'} className={form.type === 'm3u' ? 'on' : ''}
              onClick={() => up({ type: 'm3u' })}
            >
              M3U playlist
            </button>
          </div>
        )}
        <label>
          Name
          <input value={form.name} onChange={(e) => up({ name: e.target.value })} placeholder="e.g. My provider" />
        </label>
        {form.type === 'xtream' ? (
          <>
            <label>
              Server
              <input
                value={form.server ?? ''}
                onChange={(e) => up({ server: e.target.value })}
                placeholder="http://example.com:8080"
                autoComplete="off"
                inputMode="url"
              />
            </label>
            <div className="two">
              <label>
                Username
                <input
                  value={form.username ?? ''}
                  onChange={(e) => up({ username: e.target.value })}
                  autoComplete="off"
                  autoCapitalize="none"
                />
              </label>
              <label>
                Password
                <SecretInput value={form.password ?? ''} onChange={(password) => up({ password })} />
              </label>
            </div>
            <label>Live stream format
              <select
                title="How live channels are asked for. MPEG-TS lets the server keep a buffer, which is what makes pause, rewind and recording work."
                value={form.liveFormat ?? 'ts'}
                onChange={(e) => up({ liveFormat: e.target.value as 'ts' })}
              >
                <option value="ts">MPEG-TS (recommended: pause, rewind, record)</option>
                <option value="m3u8">HLS (if TS doesn't work for your provider)</option>
              </select>
            </label>
          </>
        ) : (
          <>
            <label>
              Playlist URL
              <input
                value={form.url ?? ''}
                onChange={(e) => up({ url: e.target.value })}
                placeholder="https://… .m3u"
                inputMode="url"
              />
            </label>
            {canUseFiles && (
              <label className="file-pick">…or a playlist file from this device (uploaded to the server)
                <input
                  type="file"
                  accept=".m3u,.m3u8,.txt,.gz"
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </label>
            )}
          </>
        )}
        {form.type === 'xtream' && (asked
          ? <AskedOffers key={asked.n} source={asked.source} />
          : existing?.offers && existing.server === form.server && existing.username === form.username && (
            <OffersPanel account={existing.account} offers={existing.offers} />
          ))}
        <LoginsEditor form={form} up={up} />
        {!existing && form.filter && (
          <div className="dialog-section">
            <h3>What do you want to see?</h3>
            <FilterPrefsEditor prefs={form.filter} onChange={(filter) => up({ filter })} />
            <p className="muted small">
              You can fine-tune individual groups after the first load (Settings → IPTV Manager → Sources → Filter).
            </p>
          </div>
        )}
        <p className="muted small">
          TV guides are under <b>IPTV Manager → Guides</b>. The provider's own guide is added there
          automatically.
        </p>
        <OnOff
          label="Use this source"
          hint="Turned off, it stays here but its channels, movies and shows aren’t listed."
          checked={form.enabled}
          onChange={(v) => up({ enabled: v })}
        />
        <div className="row end">
          {existing && (
            <button
              type="button"
              className="btn danger"
              onClick={async () => {
                if (await ask(`Remove "${existing.name}" and all its data?`, 'Remove it', 'danger')) {
                  closeDialog()
                  await deleteSource(existing.id)
                }
              }}
              title="Remove this source and everything loaded from it: its channels, movies and series. Recordings are kept."
            >
              Remove
            </button>
          )}
          {(form.type === 'xtream' ? form.server && form.username : form.url) && (
            <button
              type="button"
              className="btn ghost"
              disabled={testing}
              title="Check that the provider accepts this login (and each extra login) and see what it offers, without saving"
              onClick={async () => {
                const source = { ...form, server: form.server ? normalizeServer(form.server) : undefined }
                setTesting(true)
                try {
                  toast(await backend.testSource(source))
                  if (source.type === 'xtream') setAsked((a) => ({ n: (a?.n ?? 0) + 1, source }))
                } catch (err) { toast(errMsg(err), 'error') } finally { setTesting(false) }
              }}
            >{testing ? 'Testing…' : 'Test'}</button>
          )}
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={closeDialog}>Cancel</button>
          <button type="submit" className="btn" disabled={busy}>{existing ? 'Save' : 'Add & load'}</button>
        </div>
      </form>
    </div>
  )
}
