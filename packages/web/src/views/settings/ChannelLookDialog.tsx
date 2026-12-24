// Settings → Channels: what one channel is called and the picture it has, where the provider's are wrong or ugly.
// For everybody, and for every stream of the channel. The pictures offered are those of channels called the same,
// at any provider; any other is given by its address.

import { useEffect, useState } from 'react'
import type { ManagedChannel } from '@broadcastr/core/types'
import { errMsg } from '@broadcastr/core/lib/util'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { toast } from '../../app/state'
import { closeDialog } from '../../app/nav'
import { backend } from '../../backend'
import { Logo } from '../../ui/Logo'
import { CloseX } from '../../ui/CloseX'

export function ChannelLookDialog ({ id }: { id: string }) {
  const version = useDataVersion('channels', 'sources')
  const [c] = useAsync(
    () => backend.managedChannel(id).catch(() => null),
    [id, version],
    undefined as ManagedChannel | null | undefined
  )
  useEffect(() => { if (c === null) closeDialog() }, [c])
  const [pictures] = useAsync(() => backend.channelPictures(id).catch(() => [] as string[]), [id], [] as string[])
  const [name, setName] = useState<string>()
  /** The picture chosen here: an address, or '' for the provider's own. Nothing: as it is. */
  const [logo, setLogo] = useState<string>()
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  if (!c) return null
  const given = c.given ?? c.name
  const called = (name ?? c.name).trim()
  const typed = address.trim()
  const picture = typed || logo
  const shown = picture === undefined ? c.logo : picture || undefined
  const changed = (name !== undefined && called !== c.name) || (picture !== undefined && picture !== (c.logo ?? ''))
  const save = async (look: { name?: string, logo?: string }, said: string) => {
    if (busy) return
    setBusy(true)
    try {
      await backend.setLook(c.ids, look)
      toast(said)
      closeDialog()
    } catch (e) {
      toast(errMsg(e), 'error')
      setBusy(false)
    }
  }
  const done = () => save({
    // (called what its provider calls it: nothing is kept, so it follows the provider again)
    ...(name !== undefined ? { name: called === given ? '' : called } : {}),
    ...(picture !== undefined ? { logo: picture } : {}),
  }, `${called || given} saved, for everybody`)
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog cl" data-nav-scope data-nav-lines>
        <CloseX onClose={closeDialog} />
        <h2>Name and picture</h2>
        <div className="cl-now">
          <Logo src={shown} name={called || given} />
          <span>
            <b>{called || given}</b>
            <small className="muted">
              {c.given ? `Your provider calls it ${c.given}. ` : ''}What you choose here is for everybody.
            </small>
          </span>
        </div>
        <label>
          Name
          <input
            value={name ?? c.name}
            maxLength={120}
            placeholder={given}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && changed) void done() }}
          />
        </label>
        <h3 className="vd-head">Picture</h3>
        <div className="cl-pictures" data-nav-group="pictures">
          {c.ownLogo && (
            <button
              className={'cl-pic words' + (picture === '' ? ' on' : '')}
              data-nav
              onClick={() => { setLogo(''); setAddress('') }}
              title="The picture your provider has for it"
            >
              Provider’s own
            </button>
          )}
          {pictures.map((src) => (
            <button
              key={src}
              className={'cl-pic' + (shown === src ? ' on' : '')}
              data-nav
              aria-label="Use this picture"
              aria-pressed={shown === src}
              onClick={() => { setLogo(src); setAddress('') }}
            >
              <Logo src={src} name={given} />
            </button>
          ))}
          {!pictures.length && !c.ownLogo && (
            <p className="muted small">No channel called the same has a picture. Give the address of one below.</p>
          )}
        </div>
        <label>
          Or the address of a picture
          <input
            type="url"
            inputMode="url"
            value={address}
            maxLength={2000}
            placeholder="https://…"
            onChange={(e) => setAddress(e.target.value)}
          />
        </label>
        <div className="row end">
          {(c.given || c.ownLogo) && (
            <button
              className="btn ghost"
              disabled={busy}
              title="What your provider calls it, and its picture"
              onClick={() => void save({ name: '', logo: '' }, `${given} is as your provider has it again`)}
            >
              Provider’s own
            </button>
          )}
          <button className="btn ghost" onClick={closeDialog}>Cancel</button>
          <button className="btn" disabled={busy || !changed} onClick={() => void done()}>Save</button>
        </div>
      </div>
    </div>
  )
}
