// Is what a page sent what it should be? The types here say so and nothing makes sure of it: a page gone wrong, an old
// one or somebody trying things sends whatever it likes, and that failed deep inside, as a fault of the server's.

import { HttpError } from './router'

type Kind = 'text' | 'number' | 'texts' | 'thing'
/** With a `?` it may be left out (or be null) */
export type Shape = Record<string, Kind | `${Kind}?`>

const thing = (v: unknown) => typeof v === 'object' && !Array.isArray(v)
const IS: Record<Kind, (v: unknown) => boolean> = {
  text: (v) => typeof v === 'string',
  number: (v) => Number.isFinite(v),
  texts: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  thing,
}

/** Gives back what was sent if each of these is in it as it should be; else it is refused, saying which isn't */
export function shaped<T extends object> (sent: T, shape: Shape): T {
  for (const [name, kind] of Object.entries(shape)) {
    const v = (sent as Record<string, unknown>)[name]
    if (v === undefined || v === null) {
      if (!kind.endsWith('?')) throw new HttpError(400, `Something is missing from what was sent (${name}).`)
      continue
    }
    if (!IS[kind.replace('?', '') as Kind](v)) throw new HttpError(400, `What was sent makes no sense (${name}).`)
  }
  return sent
}
