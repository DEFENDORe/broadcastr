// What this device is, as far as a page can tell: sent once after signing in, for Activity → Devices.

import { clientCaps } from '../player/caps'
import { shell, tvScreen } from '../shell/shell'
import { isLight } from '../lib/light'

const NAMES: Record<string, string> = {
  hevc: 'HEVC',
  'hevc-10': 'HEVC 10-bit',
  av1: 'AV1',
  vp9: 'VP9',
  ac3: 'Dolby Digital',
  eac3: 'Dolby Digital Plus',
  flac: 'FLAC',
}

export function describeDevice () {
  const { width, height } = tvScreen?.screen() ?? {
    width: Math.round(screen.width * devicePixelRatio),
    height: Math.round(screen.height * devicePixelRatio),
  }
  const caps = clientCaps(document.createElement('video'))
  return {
    screen: `${width} × ${height}`,
    model: shell?.model,
    touch: navigator.maxTouchPoints,
    cores: navigator.hardwareConcurrency,
    light: isLight(),
    can: [...caps.video, ...caps.audio].map((c) => NAMES[c]).filter(Boolean),
  }
}
