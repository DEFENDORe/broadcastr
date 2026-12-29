// The ffmpeg and the graphics chip the settings choose: found and tried out when the server starts and whenever another
// is chosen, and what is being converted then carries on with the new one.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { ServerSettings } from '@broadcastr/core/serverSettings'
import type { App } from '../app'
import type { ServerOptions } from '../config'
import { chipReads } from './chip'
import { initFfmpeg } from './ffmpeg'

/** The ffmpeg broadcastr ships (npm run ffmpeg): beside the server in the Docker image, in vendor/ in a checkout */
function shippedFfmpeg (here: string): string | undefined {
  const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  return [
    join(here, 'ffmpeg', name),
    join(here, '..', '..', '..', 'vendor', 'ffmpeg', name),
  ].find((p) => existsSync(p))
}

/** `here`: the folder the server runs from. `convertAnew`: moves the open channels over to another chip. */
export function followFfmpeg (app: App, opts: ServerOptions, here: string, convertAnew: () => void) {
  const findFfmpeg = () => {
    const bundled = opts.bundledFfmpeg ?? shippedFfmpeg(here)
    const ffi = initFfmpeg({ ffmpeg: opts.ffmpeg, ffprobe: opts.ffprobe, bundled, configured: app.settings.ffmpegPath })
    if (!ffi.ok) {
      app.log(
        'warn',
        `ffmpeg not found (tried ${ffi.tried.map((t) => `${t.path}: ${t.error}`).join('; ')}). Audio conversion, transcoding and recording need it.`
      )
      return ffi
    }
    const whose = ffi.ffmpeg === bundled ? 'the one broadcastr ships' : ffi.ffmpeg
    app.log('info', `ffmpeg ${ffi.version} (${whose})${ffi.probeOk ? '' : ', but ffprobe was not found'}`)
    // Ours is there but another one plays: say why, as it changes what plays smoothly
    const ours = bundled && ffi.tried.find((t) => t.path === bundled)
    if (ours) app.log('warn', `the ffmpeg broadcastr ships did not run (${ours.error}), so ${ffi.ffmpeg} is used`)
    else if (bundled && ffi.ffmpeg !== bundled) {
      app.log('info', `using ${ffi.ffmpeg} as chosen, not the ffmpeg broadcastr ships`)
    }
    return ffi
  }
  // What the chosen graphics chip can decode is tried out now, so that it is known when somebody presses Play
  const tryChip = async (again = false) => {
    const chip = chipReads(app.settings, again)
    if (chip.done) return
    await chip.ready
    const names = [...chip.reads].map((c) => (c === 'h264' ? 'H.264' : c.toUpperCase())).join(' and ')
    if (chip.done) {
      app.log('info', names ? `the graphics chip decodes ${names}` : 'the graphics chip only encodes: the processor decodes')
    }
  }
  findFfmpeg()
  void tryChip()
  // Another graphics chip is chosen, or none: what is being converted right now carries on with it. Not before it is
  // known what the chip reads, and not for every choice passed on the way to the one that is meant.
  const converter = (s: ServerSettings) => s.hwaccel + (s.hwaccel === 'vaapi' ? ' ' + s.vaapiDevice : '')
  let convertsWith = converter(app.settings)
  const carryOn = async () => {
    const chosen = converter(app.settings)
    await Promise.all([tryChip(), new Promise((r) => setTimeout(r, 1000))])
    if (chosen === convertsWith || chosen !== converter(app.settings)) return
    convertsWith = chosen
    // (films can't change over by themselves: their players ask again from where they are)
    convertAnew()
    app.events.send({ type: 'converter' })
  }
  app.onSettings((s, before) => {
    if (s.ffmpegPath !== before.ffmpegPath) findFfmpeg()
    void carryOn()
  })
  app.recheckFfmpeg = () => { findFfmpeg(); void tryChip(true) }
}
