// What a movie's and a show's page have in common: the picture behind it, the poster, title and buttons.

import { useRef, useEffect, useState } from 'react'
import { displayTitle } from '@broadcastr/core/lib/vodVersions'
import { keysMode } from '../../input/mode'
import { DockHero } from '../../ui/DockHero'
import { imageUrl } from '../../ui/imageUrl'
import { goBack, openDialog } from '../../app/nav'
import { Icon } from '../../ui/Icon'
import { Poster } from '../../ui/Logo'
import { useDataVersion } from '../../lib/hooks'
import { useIsAdmin } from '../../app/state'
import { backend } from '../../backend'
import { toggleFavorite } from '../../data/queries'
import { drivenOf, useRemotes } from '../../app/remotes'
import { player } from '../../player/controller'

/** Proper title (TMDB, else the name without tags), with the playlist's own name underneath when different */
export function TitleBlock ({ name, proper }: { name: string, proper?: string }) {
  const clean = displayTitle(name)
  const title = proper || clean
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  return (
    <>
      <h1>{title}</h1>
      {norm(title) !== norm(name) && <div className="m3u-name" title="Name in your playlist">{name}</div>}
    </>
  )
}

/** In place of a title's page until it is here, or when it doesn't come */
export function NotYet ({ asking, onAgain }: { asking: boolean, onAgain: () => void }) {
  if (asking) return <div className="guide-empty">Loading…</div>
  return (
    <div className="empty-card">
      <Icon name="info" size={36} />
      <p>This title didn't load. It may have been removed from your library, or the server didn't answer.</p>
      <div className="row center">
        <button className="btn primary" data-nav-default onClick={onAgain}>Try again</button>
        <button className="btn ghost" onClick={goBack}>Back</button>
      </div>
    </div>
  )
}

export function DetailShell ({ poster, altPoster, backdrop, name, children }: {
  poster?: string
  altPoster?: string
  backdrop?: string
  name: string
  children: React.ReactNode
}) {
  const back = useRef<HTMLButtonElement>(null)
  // Keyboard and controllers: the page opens with the focus on its main button (Play), which can
  // take a moment to appear; Back holds it until then. The mouse needs no focus.
  useEffect(() => {
    if (!keysMode()) return
    let raf = 0
    let tries = 0
    back.current?.focus({ preventScroll: true })
    const go = () => {
      // (the TV layout has no Back button to hold it: then nothing has it yet)
      if (document.activeElement !== back.current && document.activeElement !== document.body) return
      const main = back.current?.closest('.detail')?.querySelector<HTMLElement>('[data-nav-default]')
      if (main) main.focus({ preventScroll: true })
      else if (++tries < 120) raf = requestAnimationFrame(go)
    }
    go()
    return () => cancelAnimationFrame(raf)
  }, [])
  return (
    <div className="dock-view">
    <DockHero />
    <div className={'detail' + (backdrop ? ' has-backdrop' : '')} data-nav-leave>
      {backdrop
        ? (
          <div
            className="detail-backdrop"
            style={{ backgroundImage: `url("${imageUrl(backdrop, 1280).replace(/"/g, '%22')}")` }}
          />
        )
        : poster && (
          <div
            className="detail-bg"
            style={{ backgroundImage: `url("${imageUrl(poster, 160).replace(/"/g, '%22')}")` }}
          />
        )}
      <div className="detail-in">
        <button ref={back} className="btn ghost back" onClick={goBack}><Icon name="left" size={18} />Back</button>
        <div className="detail-cols">
          <div className="detail-poster">
            <Poster
              width={300}
              src={poster || altPoster}
              name={name}
              fallback={altPoster && altPoster !== poster ? () => Promise.resolve(altPoster) : undefined}
            />
          </div>
          <div className="detail-body">{children}</div>
        </div>
      </div>
    </div>
    </div>
  )
}

/** Which of your own groups the title is in (any copy of it counts) */
export function GroupsButton ({ id, ids, kind, name }: {
  id: string
  ids: string[]
  kind: 'movie' | 'series'
  name: string
}) {
  // (the groups are the server's: an admin's to change)
  if (!useIsAdmin()) return null
  return (
    <button
      className="btn ghost"
      title="Put this in a custom group, or take it out: for everybody"
      onClick={() => openDialog({ kind: 'putInGroups', of: kind, ids: [id, ...ids.filter((x) => x !== id)], name })}
    >
      <Icon name="folder" size={16} />Groups
    </button>
  )
}

/** A favorite is the title, whichever copy: on if any copy is; off takes them all out */
export function FavButton ({ id, ids, kind }: { id: string, ids: string[], kind: 'movie' | 'series' }) {
  const [favs, setFavs] = useState<string[]>([])
  const v = useDataVersion('favorites')
  const all = ids.includes(id) ? ids : [id, ...ids]
  const key = all.join(',')
  useEffect(() => {
    let live = true
    Promise.all(all.map((x) => backend.isFavorite(x))).then((r) => { if (live) setFavs(all.filter((_, i) => r[i])) })
      .catch(() => undefined)
    return () => { live = false }
  }, [key, v]) // eslint-disable-line react-hooks/exhaustive-deps
  const fav = favs.length > 0
  const toggle = async () => {
    if (fav) {
      for (const x of favs) await toggleFavorite(x, kind)
      setFavs([])
    } else {
      await toggleFavorite(id, kind)
      setFavs([id])
    }
  }
  return (
    <button
      className={'btn ghost' + (fav ? ' on' : '')}
      onClick={() => void toggle()}
      title={fav
        ? 'In your Favourites category. Click to take it out.'
        : 'Add this to your Favourites category, at the top of the list'}
    >
      <Icon name="star" size={16} filled={fav} />{fav ? 'Favourite' : 'Add favourite'}
    </button>
  )
}

/**
 * The main button of a title's page: plays it, or, while it is being watched, goes to its picture
 * (pressing Resume then would only start again what is already on). One button that changes, so a
 * highlight on it stays where it is.
 */
export function MainButton ({ playing, play, title, children }: {
  /** what to call what is on now, if it is this */
  playing: string | null
  play: () => unknown
  title: string
  children: React.ReactNode
}) {
  const on = playing !== null
  const there = useRemotes(drivenOf)
  return (
    <button
      className="btn"
      data-nav-default
      onClick={() => { if (on) player.setMode('full'); else void play() }}
      title={on ? 'It is playing now. Show the picture full screen.' : title}
    >
      <Icon name={on ? 'fullscreen' : 'play'} size={16} />{on ? playing : children}
      {!on && there && ` on ${there.name}`}
    </button>
  )
}
