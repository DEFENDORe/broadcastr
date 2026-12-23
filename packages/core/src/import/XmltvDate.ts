// Fast XMLTV date parser (replaces moment.js, which was the slowest part of EPG parsing).
//
// XMLTV dates look like "20241020143000 +0100". Trailing fields may be omitted
// ("202410201430", "20241020"), and the offset may be "+0100", "+01:00", "Z", "UTC" or "GMT".
// With no offset we fall back to the browser's local time, matching the previous moment.js behaviour.

const num = (s: string, from: number, len: number, fallback: number) => {
  if (s.length < from + len) return fallback
  const n = +s.substr(from, len)
  return Number.isNaN(n) ? fallback : n
}

export function parseXmltvDate (value: string | undefined | null): number | undefined {
  if (!value) return undefined
  const str = value.trim()
  const m = /^(\d{4,14})\s*(.*)$/.exec(str)
  if (!m) return undefined
  const d = m[1]
  const tz = m[2].trim()

  const year = num(d, 0, 4, NaN)
  if (Number.isNaN(year)) return undefined
  const month = num(d, 4, 2, 1) - 1
  const day = num(d, 6, 2, 1)
  const hour = num(d, 8, 2, 0)
  const minute = num(d, 10, 2, 0)
  const second = num(d, 12, 2, 0)

  if (!tz) return new Date(year, month, day, hour, minute, second).getTime()

  const utc = Date.UTC(year, month, day, hour, minute, second)
  if (/^(z|utc|gmt)$/i.test(tz)) return utc

  const o = /^([+-])(\d{2}):?(\d{2})?$/.exec(tz)
  if (!o) return new Date(year, month, day, hour, minute, second).getTime()
  const offsetMinutes = (+o[2] * 60 + (o[3] ? +o[3] : 0)) * (o[1] === '-' ? -1 : 1)
  return utc - offsetMinutes * 60000
}

export default parseXmltvDate
