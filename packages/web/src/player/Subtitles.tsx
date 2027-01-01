// Subtitles and a channel's captions, drawn by the app over the picture. A browser draws them itself if asked,
// but each in its own way: how big they are and where they stand can't be set the same everywhere, and one went
// on showing a caption after its track was gone. So the tracks only keep the lines and their times (`hidden`),
// and what is to be seen right now is put here: as big as the player is high, where the profile wants it.

import { useEffect, useRef } from 'react'
import { useSettings } from '../app/state'
import { player } from './controller'
import { captionStore, dueAt, DUE_EVERY } from './ownCaptions'
import { playerStore } from './state'
import { shell } from '../shell/shell'

/** Of the player's height: the letters, for each size */
export const SUB_SIZES = { small: 0.036, normal: 0.05, large: 0.068, largest: 0.09 } as const
/** Never smaller than this (px): a small player on a page */
const SMALLEST = 13

export function Subtitles () {
  const box = useRef<HTMLDivElement>(null)
  const size = useSettings((s) => s.subSize)
  const back = useSettings((s) => s.subBack)
  const colour = useSettings((s) => s.subColour)
  const place = useSettings((s) => s.subPlace)

  // The lines that are due, of whichever track is on
  useEffect(() => {
    const tracks = player.video.textTracks
    const due = (track: TextTrack) => Array.from(player.film ? dueAt(track.cues, player.video.currentTime)
      : track.activeCues ?? [])
    const draw = () => {
      const el = box.current
      if (!el) return
      el.textContent = ''
      // (the TV app's own player says what is due itself, line by line)
      const said = playerStore.get().subtitle >= 0 ? captionStore.get().text : ''
      for (const words of said ? said.split('\n') : []) {
        el.appendChild(document.createElement('div')).textContent = words
      }
      for (const track of Array.from(tracks)) {
        if (track.mode !== 'hidden') continue
        for (const cue of due(track)) {
          const line = document.createElement('div')
          // (as the file marks it up: italics, a speaker's name. Made by the browser, so nothing in it runs)
          line.appendChild((cue as VTTCue).getCueAsHTML())
          el.appendChild(line)
        }
      }
    }
    const seen = new Set<TextTrack>()
    const watch = () => {
      for (const t of Array.from(tracks)) {
        if (seen.has(t)) continue
        seen.add(t)
        t.addEventListener('cuechange', draw)
      }
      draw()
    }
    tracks.addEventListener('addtrack', watch)
    // (one that is gone isn't held on to: a converted film gets new ones with every skip)
    const left = ({ track }: TrackEvent) => {
      if (track) { track.removeEventListener('cuechange', draw); seen.delete(track) }
      draw()
    }
    tracks.addEventListener('removetrack', left)
    tracks.addEventListener('change', watch)
    watch()
    const unheard = captionStore.subscribe(draw)
    // (played by the TV app's own player, the video says nothing when a line is due)
    let shown: TextTrackCue[] = []
    const clock = !shell?.ownPlayer?.films ? undefined : setInterval(() => {
      const now = player.film ? Array.from(tracks).filter((t) => t.mode === 'hidden').flatMap(due) : []
      if (now.length === shown.length && now.every((cue, i) => cue === shown[i])) return
      shown = now
      draw()
    }, DUE_EVERY)
    return () => {
      clearInterval(clock)
      unheard()
      tracks.removeEventListener('addtrack', watch)
      tracks.removeEventListener('removetrack', left)
      tracks.removeEventListener('change', watch)
      for (const t of seen) t.removeEventListener('cuechange', draw)
    }
  }, [])

  // As big as the player is high
  useEffect(() => {
    const el = box.current
    const frame = el?.parentElement
    if (!el || !frame) return
    const fit = () => { el.style.fontSize = Math.max(SMALLEST, frame.clientHeight * SUB_SIZES[size]) + 'px' }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(frame)
    return () => watch.disconnect()
  }, [size])

  return <div ref={box} className={`subs-over back-${back} colour-${colour} place-${place}`} aria-hidden="true" />
}
