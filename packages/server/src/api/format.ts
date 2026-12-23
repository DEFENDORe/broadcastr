// Small pieces the answers to other apps are written with: text made safe for playlists and XML, times as each
// kind of app wants them.

// Names come from providers. In a playlist a line break would start a new entry of the provider's
// choosing; in XML a control character makes the whole guide unreadable to strict parsers.
export const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ')
export const xmlEsc = (s: string) =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[<>&"']/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!)
export const attr = (s: string | undefined) => oneLine(s ?? '').replace(/"/g, "'")
export const xmltvTime = (t: number) => {
  const d = new Date(t)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())} +0000`
}
/** In the server's own time zone, which is the one apps are told */
export const sqlTime = (t: number) =>
  new Date(t - new Date(t).getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace('T', ' ')
export const safeDecode = (x: string) => { try { return decodeURIComponent(x) } catch { return x } }
export const b64 = (s: string | undefined) => Buffer.from(s ?? '', 'utf8').toString('base64')

/** What apps may be offered: not locked (they can't ask for the PIN) */
export const open = <T extends { locked?: boolean }>(list: T[]) => list.filter((x) => !x.locked)
