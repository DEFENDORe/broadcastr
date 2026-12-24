// Reading WebVTT: the lines of subtitles the server sends a stretch at a time (a provider's film, from what was
// read of it), which the player puts on a track itself. Only what ffmpeg writes: times and text.

export interface Cue { start: number, end: number, text: string }

const TIME = /(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})/
const seconds = (t: string): number | undefined => {
  const m = TIME.exec(t)
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000 : undefined
}

/** The cues of a WebVTT text, each moved by `offset` seconds. One that breaks off at the end is left out. */
export function parseVtt (text: string, offset = 0): Cue[] {
  const out: Cue[] = []
  for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n')
    const at = lines.findIndex((l) => l.includes('-->'))
    if (at < 0) continue
    const [from, to] = lines[at].split('-->')
    const start = seconds(from)
    const end = seconds(to ?? '')
    const words = lines.slice(at + 1).join('\n').trim()
    if (start === undefined || end === undefined || end <= start || !words) continue
    out.push({ start: start + offset, end: end + offset, text: words })
  }
  return out
}

/** What tells a cue from another: the same one comes again with every stretch that overlaps the last */
export const cueKey = (c: Cue) => `${c.start.toFixed(1)}|${c.text}`
