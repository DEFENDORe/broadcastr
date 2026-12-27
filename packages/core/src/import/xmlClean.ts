// Makes the XML of a guide readable. Our parser goes by the rules, and one letter against them ended the whole
// guide: an "&" somebody forgot to write as "&amp;", a control character in a description, "&nbsp;", which only web
// pages know. Many guides have one of those somewhere, every day. So such a letter costs itself and nothing else.
// What is really broken (a guide that ends in the middle, tags that don't close) stays an error.

/** What web pages call the letters from 160 on, in order */
const LATIN = ('nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 '
  + 'acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring '
  + 'AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times '
  + 'Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave '
  + 'eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave '
  + 'uacute ucirc uuml yacute thorn yuml').split(' ')
const NAMED = new Map<string, string>([
  ...LATIN.map((name, i): [string, string] => [name, String.fromCharCode(160 + i)]),
  ['ndash', '–'], ['mdash', '—'], ['lsquo', '‘'], ['rsquo', '’'], ['sbquo', '‚'], ['ldquo', '“'], ['rdquo', '”'],
  ['bdquo', '„'], ['hellip', '…'], ['bull', '•'], ['euro', '€'], ['trade', '™'], ['OElig', 'Œ'], ['oelig', 'œ'],
  ['Scaron', 'Š'], ['scaron', 'š'], ['Yuml', 'Ÿ'],
])
/** Those XML knows itself */
const OWN = /^(?:amp|lt|gt|quot|apos)$/

/** What XML can't have at all */
// eslint-disable-next-line no-control-regex
const NEVER = /[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g
/** A text put in as it is, written like any other: the parser then has the two in one */
const plain = (text: string) =>
  text.replace(NEVER, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A letter by its number is fine unless XML has none by that number */
function numbered (ref: string): boolean {
  const n = /^#x/i.test(ref) ? parseInt(ref.slice(2), 16) : Number(ref.slice(1))
  return n === 9 || n === 10 || n === 13 || (n >= 32 && n < 0xd800) || (n >= 0xe000 && n <= 0x10ffff && n !== 0xfffe
    && n !== 0xffff)
}

const CDATA = '<![CDATA['
/** Longer than any text in a guide: one that is still open then was never closed */
const LONGEST = 4 * 1024 * 1024

// Text put in as it is (CDATA), an "&" with what it stands for, a "<" that begins nothing, and what XML can't have
// eslint-disable-next-line no-control-regex
const ODD = /<!\[CDATA\[([\s\S]*?)\]\]>|&(?:(#\d{1,9}|#x[\da-f]{1,8}|\w{1,31});)?|<(?![\p{L}_:/!?])|[\0-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/giu

const clean = (xml: string) => xml.replace(ODD, (all: string, cdata?: string, ref?: string) => {
  if (cdata !== undefined) return plain(cdata)
  if (all[0] === '<') return '&lt;'
  if (all[0] !== '&') return ''
  if (!ref) return '&amp;'
  if (ref[0] === '#') return numbered(ref) ? all : ''
  return OWN.test(ref) ? all : NAMED.get(ref) ?? '&amp;' + all.slice(1)
})

/** Cleans a guide that arrives in pieces: what may go on in the next piece is kept back until then */
export class XmlCleaner {
  private rest = ''

  push (piece: string, last = false): string {
    const xml = this.rest + piece
    this.rest = ''
    if (last) return clean(xml)
    let cut = xml.length
    for (let at = xml.indexOf(CDATA); at >= 0;) {
      const end = xml.indexOf(']]>', at)
      if (end < 0) { cut = at; break }
      at = xml.indexOf(CDATA, end)
    }
    if (cut === xml.length) cut -= /(?:&[#\w]{0,31}|<(?:!(?:\[\w{0,5})?)?)?$/.exec(xml.slice(-40))![0].length
    else if (xml.length - cut > LONGEST) throw new Error('The guide is broken: a text in it never ends.')
    this.rest = xml.slice(cut)
    return clean(xml.slice(0, cut))
  }
}
