// Where the app's own player draws (ownVideo.ts): told whenever the page's video is somewhere else.
//
// The picture is behind the page, and the page is seen through wherever it paints nothing: so while it plays the
// page has no background of its own there (html.own-picture, styles/tv-player.css), and the app paints that colour
// behind everything. Only the small picture in the corner lies over the page's lists, which would be painted over
// it: that one the app draws in front of the page, and takes away while a dialog is over it.

import type { OwnPlayer } from '../shell/shell'
import { tvPageAround } from '../shell/shell'
import { playerStore } from './state'
import { pictureIn, type Box } from './ownState'

/** It is looked at this often (ms): a menu sliding in moves it, and says nothing */
const EVERY = 120
const PARTS = 10_000
/** After the last one is closed its picture is taken away (ms): a skip or another channel has the next one by then */
const TAKEN_AWAY = 400
let gone: ReturnType<typeof setTimeout> | undefined

export function placing (video: HTMLVideoElement, own: OwnPlayer, size: () => { w: number, h: number }) {
  clearTimeout(gone)
  let told = ''
  const root = document.documentElement
  root.classList.add('own-picture')
  const undo = seeThrough(own)
  const look = () => {
    const now = place(video, size())
    root.classList.toggle('own-docked', !!now.box && !!video.closest('.dock'))
    const word = JSON.stringify(now)
    if (word === told) return
    told = word
    own.say({ do: 'place', ...now })
  }
  let frame = 0
  const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(look) }
  const timer = setInterval(look, EVERY)
  const stop = playerStore.subscribe(soon)
  window.addEventListener('resize', soon)
  soon()
  return () => {
    clearInterval(timer)
    cancelAnimationFrame(frame)
    stop()
    window.removeEventListener('resize', soon)
    root.classList.remove('own-picture', 'own-docked')
    undo()
    // (the one in the corner lies in front of the page, and would stay there)
    clearTimeout(gone)
    gone = setTimeout(() => own.say({ do: 'place', box: null, picture: null, front: false }), TAKEN_AWAY)
  }
}

/** In ten-thousandths of the page, which the app knows the size of: `box` is black round the picture in it */
function place (video: HTMLVideoElement, size: { w: number, h: number }) {
  const frame = video.closest<HTMLElement>('.player-frame')
  const at = frame && video.getBoundingClientRect()
  if (!frame || !at || at.width < 2 || at.height < 2) return { box: null, picture: null, front: false }
  const front = frame.classList.contains('mini')
  if (front && !frame.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2))) {
    return { box: null, picture: null, front }
  }
  const box = { x: at.left, y: at.top, w: at.width, h: at.height }
  const stretch = !front && frame.classList.contains('shape-stretch') && !frame.classList.contains('split')
  return { box: parts(box), picture: parts(pictureIn(box, size, stretch)), front }
}
const parts = (b: Box) => [
  b.x / window.innerWidth, b.y / window.innerHeight, b.w / window.innerWidth, b.h / window.innerHeight,
].map((n) => Math.round(n * PARTS))

/** The page round this one (tv.html) is seen through as well, and the app paints the page's colour behind them */
function seeThrough (own: OwnPlayer) {
  const page = getComputedStyle(document.documentElement)
  own.say({ do: 'behind', colour: page.getPropertyValue('--bg').trim() })
  const outer = tvPageAround()?.document
  if (!outer) return () => {}
  const frame = outer.getElementById('client')
  // (a frame whose page is dark in a page that is light gets a background from the browser)
  if (frame) frame.style.colorScheme = page.colorScheme
  outer.documentElement.style.background = outer.body.style.background = 'transparent'
  return () => { outer.documentElement.style.background = outer.body.style.background = '' }
}
