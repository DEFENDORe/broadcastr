// Makes an MP4 whose sound is all behind its picture, as some providers have them, out of an ordinary one: whoever
// plays it has to read in two places at once. ffmpeg doesn't write such files, so the pieces are moved here.

/** `film`: an MP4 whose index comes last. Returns the new one, and where its sound begins. */
export function soundApart (film) {
  const tops = boxes(film, 0, film.length)
  const data = tops.find((b) => b.type === 'mdat'), index = tops.find((b) => b.type === 'moov')
  const out = Buffer.from(film)
  const tracks = boxes(film, index.at + 8, index.end).filter((b) => b.type === 'trak').map((t) => {
    const media = inside(film, t, 'mdia')
    const table = inside(film, inside(film, media, 'minf'), 'stbl')
    return { sound: film.toString('latin1', inside(film, media, 'hdlr').at + 16).startsWith('soun'), table }
  })
  let to = data.at + 8, sound
  for (const track of tracks.sort((a, b) => a.sound - b.sound)) {
    if (track.sound) sound = to
    const places = inside(film, track.table, 'stco')
    for (const [n, length] of chunks(film, track.table).entries()) {
      const at = places.at + 16 + 4 * n
      film.copy(out, to, film.readUInt32BE(at), film.readUInt32BE(at) + length)
      out.writeUInt32BE(to, at)
      to += length
    }
  }
  return { film: out, sound }
}

/** How long each chunk of a track is, in bytes */
function chunks (film, table) {
  const sizes = inside(film, table, 'stsz').at, runs = inside(film, table, 'stsc').at
  const count = film.readUInt32BE(inside(film, table, 'stco').at + 12)
  const same = film.readUInt32BE(sizes + 12)
  const out = []
  let sample = 0, run = 0
  for (let n = 1; n <= count; n++) {
    if (run + 1 < film.readUInt32BE(runs + 12) && film.readUInt32BE(runs + 16 + 12 * (run + 1)) === n) run++
    let length = 0
    for (let i = film.readUInt32BE(runs + 20 + 12 * run); i > 0; i--) {
      length += same || film.readUInt32BE(sizes + 20 + 4 * sample)
      sample++
    }
    out.push(length)
  }
  return out
}

function boxes (film, at, end) {
  const out = []
  while (at + 8 <= end) {
    const length = film.readUInt32BE(at)
    out.push({ type: film.toString('latin1', at + 4, at + 8), at, end: at + length })
    at += length
  }
  return out
}
const inside = (film, box, type) => boxes(film, box.at + 8, box.end).find((b) => b.type === type)
