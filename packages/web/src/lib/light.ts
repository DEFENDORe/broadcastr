// "Simple graphics" in Settings, "light" in the code (which is not the light theme): less to draw and less to keep,
// for a cheap TV box or an old phone. Nothing slides or fades, nothing is blurred, pictures come smaller, fewer rows
// are drawn ahead, and less video is kept in memory. Every other device stays exactly as it is.
//
// It comes on by itself only where a device is small (smallDevice.ts: one gigabyte, two cores, a TV stick) or was
// seen to be slow (slowScreen.ts), which is remembered. Settings > General can turn it on or off for good. The
// styles for it are under html.light.

import { shell } from '../shell/shell'
import { isSmall } from './smallDevice'
import { createStore, useStore } from './store'

export type LightChoice = 'auto' | 'on' | 'off'
const KEY = 'bcr.light'
const SEEN = 'bcr.slow'
const read = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const write = (key: string, v: string) => { try { localStorage.setItem(key, v) } catch { /* storage off or full */ } }

/** (a browser only says how much memory there is on https; the cores it always does) */
const device = navigator as Navigator & { deviceMemory?: number }
const small = isSmall({
  memory: device.deviceMemory,
  cores: device.hardwareConcurrency,
  androidTv: shell?.tv && shell.platform === 'android' ? { memory: shell.memory } : undefined,
})
let slow = read(SEEN) === '1'

const saved = read(KEY)
/** `on`: it is light now. `choice`: what was asked for in Settings. */
export const lightStore = createStore<{ on: boolean, choice: LightChoice }>({
  on: false, choice: saved === 'on' || saved === 'off' ? saved : 'auto',
})
export const isLight = () => lightStore.get().on
export const useLight = () => useStore(lightStore, (s) => s.on)

const still = window.matchMedia('(prefers-reduced-motion: reduce)')
/** Nothing is to slide or fade: this device is light, or whoever uses it asked their system for that */
export const isCalm = () => isLight() || still.matches

/**
 * Might converting a picture to a smaller one be a help here? An Android device, one with few cores, one that is
 * light. On anything else dropped pictures are a busy moment, and it keeps the full picture.
 */
export const modest = () => isLight() || /Android/.test(navigator.userAgent) || (device.hardwareConcurrency || 8) <= 4

function settle () {
  const { choice } = lightStore.get()
  const on = choice === 'on' || (choice === 'auto' && (small || slow))
  document.documentElement.classList.toggle('light', on)
  lightStore.set({ on })
}

export function chooseLight (choice: LightChoice) {
  write(KEY, choice)
  // (Automatic, chosen again: it is looked at afresh)
  if (choice === 'auto') { slow = false; write(SEEN, '0') }
  lightStore.set({ choice })
  settle()
}

/** It was seen to stutter. True: that made it light just now. */
export function seenSlow (): boolean {
  if (slow) return false
  slow = true
  write(SEEN, '1')
  const was = isLight()
  settle()
  return !was && isLight()
}

settle()
