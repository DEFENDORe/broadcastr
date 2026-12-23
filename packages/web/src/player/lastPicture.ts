// The last picture of what played, kept tiny: its colours stand in for a black screen while the next channel starts
// (ZapCard.tsx). The browser drawing it large is what blurs it, which costs a console nothing.

const WIDE = 64
const HIGH = 36
let canvas: HTMLCanvasElement | null = null

export const lastPicture = () => canvas

/** Before the player lets go of what it shows. Nothing on it yet (flicking through channels): the one before stays. */
export function keepPicture (video: HTMLVideoElement) {
  if (video.readyState < 2 || !video.videoWidth) return
  if (!canvas) {
    canvas = document.createElement('canvas')
    canvas.width = WIDE
    canvas.height = HIGH
    canvas.className = 'zap-back'
  }
  try { canvas.getContext('2d')?.drawImage(video, 0, 0, WIDE, HIGH) } catch { /* it stays dark then */ }
}

export function forgetPicture () { canvas?.getContext('2d')?.clearRect(0, 0, WIDE, HIGH) }
