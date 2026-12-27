// The groups somebody makes themselves, beside Favourites: the dialog that lists them and edits one (its name,
// what is in it, adding to it by searching), and the one that says which groups a channel or a title is in.

import { useEffect, useState } from 'react'
import type { ItemKind } from '@broadcastr/core/types'
import type { MyGroup, MyGroupItems } from '@broadcastr/core/prefs'
import { errMsg } from '@broadcastr/core/lib/util'
import { useAsync, useDataVersion } from '../../lib/hooks'
import { toast } from '../../app/state'
import { closeDialog, openDialog } from '../../app/nav'
import { backend } from '../../backend'
import { Icon } from '../../ui/Icon'
import { Logo } from '../../ui/Logo'
import { SearchField } from '../../ui/SearchField'
import { ask } from '../../ui/ask'
import { OnOff } from '../settings/parts'
import { CloseX } from '../../ui/CloseX'

const WHAT: Record<ItemKind, [one: string, many: string]> = {
  live: ['channel', 'channels'],
  movie: ['movie', 'movies'],
  series: ['show', 'shows'],
}
const count = (n: number, kind: ItemKind) => `${n.toLocaleString()} ${WHAT[kind][n === 1 ? 0 : 1]}`
const change = (what: Promise<unknown>) => what.catch((e) => { toast(errMsg(e), 'error') })

/** A name, and the button that makes a group of it */
function NewGroup ({ kind, items, onMade }: { kind: ItemKind, items?: string[], onMade?: (id: string) => void }) {
  const [name, setName] = useState('')
  // (a second press, or Enter again, while it is made would make another of the same name)
  const [busy, setBusy] = useState(false)
  const make = () => {
    if (!name.trim() || busy) return
    setBusy(true)
    void change(backend.makeGroup(kind, name, items).then((id) => { setName(''); onMade?.(id) }))
      .then(() => setBusy(false))
  }
  return (
    <div className="row nowrap mg-new">
      <input
        value={name}
        placeholder="Name of a new group"
        aria-label="Name of a new group"
        maxLength={60}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') make() }}
      />
      <button className="btn" disabled={!name.trim() || busy} onClick={make}><Icon name="plus" size={16} />Add</button>
    </div>
  )
}

interface Found { id: string, ids: string[], name: string, picture?: string, about?: string }
/** So many at a time: a provider has a channel under dozens of names, and the one that is wanted may be far down */
const STEP = 40
const NONE = { rows: [] as Found[], total: 0 }

/**
 * What a search finds to put in a group, and how many there are in all: channels as Settings → Channels has them
 * (those with a guide first), titles as Search does.
 */
async function find (kind: ItemKind, q: string, limit: number): Promise<typeof NONE> {
  if (q.length < 2) return NONE
  if (kind === 'live') {
    const found = await backend.manageChannels(q, 'all', limit)
    return {
      total: found.counts.all,
      rows: found.rows.map((c) => ({
        id: c.id, ids: c.ids, name: c.name, picture: c.logo, about: [c.group, c.source].filter(Boolean).join(' · '),
      })),
    }
  }
  const found = await backend.search(q)
  const titles = kind === 'movie' ? found.movies : found.series
  return {
    total: titles.length,
    rows: titles.map((x) => ({
      id: x.id, ids: [x.id, ...(x.versions ?? []).map((v) => v.id)], name: x.name, picture: x.poster, about: x.year,
    })),
  }
}

/** One group: its name, what is in it, and more for it */
function EditGroup ({ id, onBack }: { id: string, onBack: () => void }) {
  const version = useDataVersion('mygroups', 'channels', 'movies', 'series')
  const [g] = useAsync(
    () => backend.groupItems(id).catch(() => null),
    [id, version],
    undefined as MyGroupItems | null | undefined
  )
  const [name, setName] = useState<string>()
  const [typed, setTyped] = useState('')
  const [q, setQ] = useState('')
  const [limit, setLimit] = useState(STEP)
  useEffect(() => {
    const t = setTimeout(() => { setQ(typed.trim()); setLimit(STEP) }, 200)
    return () => clearTimeout(t)
  }, [typed])
  const kind = g?.kind ?? 'live'
  const [found, looking, failed] = useAsync(() => find(kind, q, limit), [kind, q, limit, version], NONE)
  // (gone while it was open: removed on another device)
  useEffect(() => { if (g === null) onBack() }, [g]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!g) return null
  const have = new Set(g.items.map((x) => x.id))
  const more = found.rows.filter((f) => !f.ids.some((x) => have.has(x)))
  const rename = () => {
    if (name !== undefined && name.trim() && name.trim() !== g.name) void change(backend.renameGroup(id, name))
    else setName(undefined)
  }
  const remove = async () => {
    if (!await ask(`Remove the group “${g.name}”? What is in it stays where it was.`, 'Remove the group', 'danger')) return
    void change(backend.removeGroup(id, g.kind).then(onBack))
  }
  return (
    <>
      <div className="row nowrap mg-top">
        <button className="btn ghost small" onClick={onBack} title="Back to your groups">
          <Icon name="arrowLeft" size={15} />Your groups
        </button>
        <span className="grow" />
        <button className="btn ghost small danger" onClick={() => void remove()}>
          <Icon name="trash" size={15} />Remove group
        </button>
      </div>
      <label className="mg-name">
        Name
        <input
          value={name ?? g.name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        />
      </label>
      <h3 className="vd-head">In this group <span className="muted small">{count(g.items.length, g.kind)}</span></h3>
      <div className="vd-list mg-items">
        {g.items.map((x) => (
          <div key={x.id} className="vd-row mg-row">
            <Logo src={x.picture} name={x.name} />
            <span className="vd-text grow">
              <span className="gm-name">{x.name}</span>
              {x.about && <span className="muted small">{x.about}</span>}
            </span>
            <button
              className="btn ghost small"
              title={`Take ${x.name} out of this group`}
              onClick={() => void change(backend.setGroupItems(id, g.kind, [x.id], false))}
            >
              Take out
            </button>
          </div>
        ))}
        {!g.items.length && <p className="muted small">Nothing yet. Search below, or use “Groups…” on a {WHAT[g.kind][0]}.</p>}
      </div>
      <h3 className="vd-head">Add {WHAT[g.kind][1]}</h3>
      <SearchField value={typed} onChange={setTyped} placeholder={`Find ${WHAT[g.kind][1]} to add`} />
      <div className="vd-list">
        {more.map((f) => (
          <button
            key={f.id}
            className="gm-item vd-other"
            data-nav
            title={`Add ${f.name} to this group`}
            onClick={() => void change(backend.setGroupItems(id, g.kind, [f.id], true))}
          >
            <Logo src={f.picture} name={f.name} />
            <span className="vd-text grow">
              <span className="gm-name">{f.name}</span>
              {f.about && <span className="muted small">{f.about}</span>}
            </span>
            <Icon name="plus" size={16} />
          </button>
        ))}
        {failed && <p className="error-text small">That couldn't be looked for. {failed.why}</p>}
        {!more.length && q.length >= 2 && !looking && !failed && (
          <p className="muted small">
            {found.rows.length ? 'Those are in the group already.' : `Nothing is called “${q}”.`}
          </p>
        )}
        {found.rows.length < found.total && (
          <button className="btn ghost small mg-more" data-nav onClick={() => setLimit((n) => n + STEP)}>
            Show more ({(found.total - found.rows.length).toLocaleString()} left)
          </button>
        )}
      </div>
    </>
  )
}

/** The custom groups of one kind: making one, and opening one to edit it (`edit`: that one from the start) */
export function MyGroupsDialog ({ of, edit: first }: { of: ItemKind, edit?: string }) {
  const version = useDataVersion('mygroups', 'channels', 'movies', 'series')
  const [groups] = useAsync(() => backend.myGroups(of).catch(() => []), [of, version], [] as MyGroup[])
  // The one being edited: a view of this dialog, so that Done and Back close it from either
  const [edit, setEdit] = useState(first)
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog vd mg" data-nav-scope>
        <CloseX onClose={closeDialog} />
        {edit
          ? <EditGroup id={edit} onBack={() => setEdit(undefined)} />
          : (
            <>
              <h2>Custom groups of {WHAT[of][1]}</h2>
              <p className="muted small">
                Groups put together by hand. They are listed above your provider’s, for everybody, and the apps that
                get their channels from this server have them too.
              </p>
              <div className="vd-list mg-items">
                {groups.map((g) => (
                  <button
                    key={g.id}
                    className="gm-item vd-other"
                    data-nav
                    title={`Rename ${g.name}, or change what is in it`}
                    onClick={() => setEdit(g.id)}
                  >
                    <Icon name="folder" size={18} />
                    <span className="vd-text grow">
                      <span className="gm-name">{g.name}</span>
                      <span className="muted small">{count(g.count, of)}</span>
                    </span>
                    <Icon name="right" size={16} />
                  </button>
                ))}
                {!groups.length && <p className="muted small">None yet. Give the first one a name.</p>}
              </div>
              <NewGroup kind={of} onMade={setEdit} />
            </>
          )}
        <div className="row end">
          <button className="btn" onClick={closeDialog}>Done</button>
        </div>
      </div>
    </div>
  )
}

/** Which of your groups a channel or a title is in: `ids` are its versions, any of which counts */
export function PutInGroupsDialog ({ of, ids, name }: { of: ItemKind, ids: string[], name: string }) {
  const version = useDataVersion('mygroups')
  const [groups] = useAsync(() => backend.myGroups(of, ids).catch(() => []), [of, ids.join(), version], [] as MyGroup[])
  return (
    <div className="dialog-backdrop" onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}>
      <div className="dialog vd mg" data-nav-scope>
        <CloseX onClose={closeDialog} />
        <h2>Groups for {name}</h2>
        <p className="muted small">
          {groups.length ? 'Turn on the custom groups it belongs in, or make a new one for it. They are for everybody.' : 'There are no custom groups yet. Name one to put it in.'}
        </p>
        <div className="mg-switches">
          {groups.map((g) => (
            <OnOff
              key={g.id}
              label={g.name}
              hint={count(g.count, of)}
              checked={!!g.has}
              // (out: whichever of its versions was put there; in: the one that plays)
              onChange={(on) => void change(backend.setGroupItems(g.id, of, on ? [ids[0]] : ids, on))}
            />
          ))}
        </div>
        <NewGroup kind={of} items={[ids[0]]} />
        <div className="row end">
          <button className="btn ghost" onClick={() => openDialog({ kind: 'myGroups', of })}>Edit groups…</button>
          <button className="btn" onClick={closeDialog}>Done</button>
        </div>
      </div>
    </div>
  )
}
