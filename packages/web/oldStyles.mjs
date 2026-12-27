// The styles for browsers from before 2023: Android TV boxes and phones keep the browser they were made with. Those
// don't know color-mix() (Chrome 111) or @container (105), and leave out every rule that has one: panels without a
// background, buttons without an edge. So the build makes a second stylesheet from the first, with both written the
// old way, and index.html takes it only where it is needed. Nobody else loads it, or sees any difference.
//
// A mixed colour is worked out by the browser with calc(), which needs the red, green and blue of every colour that
// has a name. So each `--panel: #151c27` gets `--panel-r: 21` and so on beside it, themes included.

const NAMED = { white: [255, 255, 255, 1], black: [0, 0, 0, 1], transparent: [0, 0, 0, 0] }
const PARTS = ['r', 'g', 'b', 'a']

/** A colour as it is written, in numbers; null for anything else */
function numbers (colour) {
  const c = colour.trim()
  if (NAMED[c]) return NAMED[c]
  const hex = /^#([0-9a-f]{3,8})$/i.exec(c)?.[1]
  if (hex) {
    const full = hex.length < 5 ? [...hex].map((x) => x + x).join('') : hex
    const n = (i) => parseInt(full.slice(i, i + 2), 16)
    return [n(0), n(2), n(4), full.length === 8 ? +(n(6) / 255).toFixed(3) : 1]
  }
  const rgb = /^rgba?\(([^()]*)\)$/i.exec(c)?.[1].split(/[\s,/]+/).filter(Boolean)
  if (!rgb || rgb.length < 3) return null
  const alpha = rgb[3] === undefined ? 1 : rgb[3].endsWith('%') ? parseFloat(rgb[3]) / 100 : Number(rgb[3])
  return [...rgb.slice(0, 3).map(Number), alpha]
}

/** `text` cut at its commas, but not at those inside brackets */
function split (text) {
  const out = ['']
  let depth = 0
  for (const ch of text) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && !depth) out.push('')
    else out[out.length - 1] += ch
  }
  return out.map((x) => x.trim())
}

/** One part (0 to 3: red, green, blue, how solid) of a colour, as something calc() takes */
function part (colour, i) {
  const known = numbers(colour)
  if (known) return String(known[i])
  const [name, ...otherwise] = split(/^var\((.*)\)$/s.exec(colour)?.[1] ?? '')
  if (!name) throw new Error(`oldStyles.mjs can't write this colour the old way: ${colour}`)
  return `var(${name}-${PARTS[i]}${otherwise.length ? ',' + part(otherwise.join(','), i) : ''})`
}

function mix (inside, seeThrough) {
  const [space, first, second] = split(inside)
  const [, a, share] = /^(.*?)\s+([\d.]+)%$/s.exec(first) ?? []
  if (space !== 'in srgb' || !share || !second || /%$/.test(second)) {
    throw new Error(`oldStyles.mjs only knows "in srgb, colour 40%, colour": color-mix(${inside})`)
  }
  const p = +(share / 100).toFixed(4)
  const q = +(1 - p).toFixed(4)
  const thin = (c) => { const n = numbers(c); return n ? n[3] < 1 : seeThrough.has(/--[\w-]+/.exec(c)?.[0]) }
  const three = (f) => [0, 1, 2].map(f).join(',')
  if (numbers(second)?.[3] === 0) {
    return `rgba(${three((i) => part(a, i))},${thin(a) ? `calc(${part(a, 3)}*${p})` : p})`
  }
  if (!thin(a) && !thin(second)) return `rgb(${three((i) => `calc(${part(a, i)}*${p} + ${part(second, i)}*${q})`)})`
  // (one of them lets things through: what it adds counts for that much less)
  const [wa, wb] = [`${part(a, 3)}*${p}`, `${part(second, 3)}*${q}`]
  return `rgba(${three((i) => `calc((${part(a, i)}*${wa} + ${part(second, i)}*${wb})/(${wa} + ${wb}))`)},calc(${wa} + ${wb}))`
}

export function oldStyles (css) {
  // Every colour with a name, in numbers beside it; and which of those are see-through, by another name too
  const seeThrough = new Set()
  const aliases = []
  let out = css.replace(/(--[\w-]+):\s*([^;{}]+)(?=[;}])/g, (all, name, value) => {
    const n = numbers(value)
    if (n) {
      if (n[3] < 1) seeThrough.add(name)
      return all + PARTS.map((x, i) => `;${name}-${x}:${n[i]}`).join('')
    }
    const other = /^var\((--[\w-]+)\)$/.exec(value.trim())?.[1]
    if (!other) return all
    aliases.push([name, other])
    return all + PARTS.map((x) => `;${name}-${x}:var(${other}-${x})`).join('')
  })
  for (let more = true; more;) {
    more = false
    for (const [name, other] of aliases) {
      if (seeThrough.has(other) && !seeThrough.has(name)) { seeThrough.add(name); more = true }
    }
  }
  // (asked whether it is known, an old browser says no by itself)
  for (let at = 0; (at = out.indexOf('color-mix(', at)) >= 0;) {
    if (/@supports[^{]*$/.test(out.slice(Math.max(0, at - 120), at))) { at++; continue }
    let end = at + 'color-mix('.length
    for (let depth = 1; depth; end++) depth += out[end] === '(' ? 1 : out[end] === ')' ? -1 : 0
    out = out.slice(0, at) + mix(out.slice(at + 'color-mix('.length, end - 1), seeThrough) + out.slice(end)
  }
  // By the window instead of by the player: the same on a phone or a TV, where the player is as wide as that.
  // (Its hundredths of the player's width, cqw, likewise: a rule with one is left out whole)
  return out.replace(/@container\s*(?:[a-z][\w-]*\s*)?\(/gi, '@media (').replace(/(\d)cqw\b/gi, '$1vw')
}
