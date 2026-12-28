// What a playlist says a stream has to be asked for with: some answer only a certain player, or a page they are shown
// on. Lists say so in several ways (#EXTVLCOPT:http-user-agent=…, #KODIPROP, user-agent="…", or behind the address:
// "http://…|User-Agent=…&Referer=…"). Here it stays with the address, behind a "#|", which is no part of what is
// asked for: so whatever hands an address on hands this on too, and whoever asks takes it off (`headersIn`).

const MARK = '#|'
/** Only these: a playlist has no business with the others */
const NAMES: Record<string, string> = {
  'user-agent': 'user-agent', 'http-user-agent': 'user-agent', useragent: 'user-agent',
  referer: 'referer', referrer: 'referer', 'http-referrer': 'referer', 'http-referer': 'referer',
  origin: 'origin', 'http-origin': 'origin',
}
/** The header a word in a playlist stands for */
export const headerNamed = (said: string): string | undefined => NAMES[said.trim().toLowerCase()]

/** A value that can be sent: one line, plain letters */
const clean = (v: string) => v.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 400)

export function withHeaders (url: string, headers: Record<string, string>): string {
  const said = new URLSearchParams()
  for (const [k, v] of Object.entries(headers)) {
    const name = headerNamed(k)
    if (name && clean(v)) said.set(name, clean(v))
  }
  return [...said].length ? url + MARK + said : url
}

/** An address as it is asked for, and what with */
export function headersIn (url: string): { url: string, headers: Record<string, string> } {
  const at = url.indexOf(MARK)
  if (at < 0) return { url, headers: {} }
  const headers: Record<string, string> = {}
  for (const [k, v] of new URLSearchParams(url.slice(at + MARK.length))) {
    const name = headerNamed(k)
    if (name && clean(v)) headers[name] = clean(v)
  }
  return { url: url.slice(0, at), headers }
}

/** Kodi's way: what follows a "|" at the end of an address */
export function headersBehind (url: string): { url: string, headers: Record<string, string> } {
  const m = /^([a-z]+:\/\/[^|]+)\|([\w-]+=.*)$/i.exec(url)
  return m ? { url: m[1], headers: headersIn(MARK + m[2]).headers } : { url, headers: {} }
}
