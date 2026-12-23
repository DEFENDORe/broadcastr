// Searching the guide channels a channel can be matched to: by what they are called, and by what they have on now,
// which is often all there is to go by.

export interface GuideChannel { key: string, name: string, source: string }

interface Entry {
  channel: GuideChannel
  name: string
  /** Its name and id, to search */
  called: string
  /** What is on now, to search */
  on: string
}

/** A channel's name as it is searched for: without the country before it and the quality after ("UK| NEWS 1 FHD") */
export const searchName = (name: string) =>
  name.replace(/^\s*(\|[^|]{1,6}\|\s*|[A-Z]{2,4}\s*[:|]\s*)/, '')
    .replace(/\b(f?hd|uhd|sd|4k|hevc|h265|backup|\d{3,4}p)\b|[\[\]()|]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** The id a guide gave its channel (the key has the guide before it) */
export const idOf = (key: string) => key.split('|').slice(1).join('|')

/** As it is compared: small letters, no accents, and no apostrophes, which are written in three ways */
const plain = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f'’`]/g, '')

/** Made once for the whole list, so that typing stays quick. `playing` is what each has on, by key. */
export const searchable = (list: GuideChannel[], playing: Record<string, string>): Entry[] =>
  list.map((channel) => ({
    channel,
    name: plain(channel.name),
    called: plain(channel.name + ' ' + idOf(channel.key)),
    on: plain(playing[channel.key] ?? ''),
  }))

/** Those with every word, the best first: called that, then called something with it, then showing it now */
export function findGuides (entries: Entry[], text: string, limit = 60): GuideChannel[] {
  const q = plain(text).trim()
  const words = q.split(/\s+/).filter(Boolean)
  const rank = (e: Entry) => {
    if (words.every((w) => e.called.includes(w))) {
      return e.name === q ? 0 : e.name.startsWith(q + ' ') ? 1 : e.name.startsWith(q) ? 2 : 3
    }
    if (!words.every((w) => e.called.includes(w) || e.on.includes(w))) return undefined
    return e.on.startsWith(q) ? 4 : 5
  }
  const found: { e: Entry, rank: number }[] = []
  for (const e of entries) {
    const r = rank(e)
    if (r !== undefined) found.push({ e, rank: r })
  }
  return found.sort((a, b) => a.rank - b.rank || a.e.name.length - b.e.name.length)
    .slice(0, limit).map((f) => f.e.channel)
}
