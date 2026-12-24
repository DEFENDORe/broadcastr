// The files a title of your own is made of. Its poster and details were matched by their names, so whoever
// may put a match right (an admin) is shown them: with the title on its page, and in the dialog that fixes it.

import type { Movie, Series } from '@broadcastr/core/types'
import { useAsync } from '../../lib/hooks'
import { useIsAdmin } from '../../app/state'
import { backend } from '../../backend'

const NONE: Record<string, string> = {}

/** Where each file is, from its library's folder on: by movie, or by episode of a show. Empty for anything else. */
export function useFiles (kind: 'movie' | 'series', item: Movie | Series | undefined) {
  const admin = useIsAdmin()
  const id = admin && item?.sourceId.startsWith('lib:') ? item.id : ''
  const [files] = useAsync(() => (id ? backend.libraryFiles(kind, id).catch(() => NONE) : Promise.resolve(NONE)), [
    kind, id,
  ], NONE)
  return files
}

/**
 * Where each of these copies is, in a line each: a movie's file, or the folder a show's episodes are in. Only for
 * those from your own folders, and only an admin is told. It is what tells two copies of one title apart.
 */
export function usePlaces (kind: 'movie' | 'series', copies: (Movie | Series)[]): Record<string, string> {
  const admin = useIsAdmin()
  const ids = admin ? copies.filter((c) => c.sourceId.startsWith('lib:')).map((c) => c.id) : []
  const [places] = useAsync(
    async () => Object.fromEntries(await Promise.all(ids.map(async (id) =>
      [id, filesInWords(await backend.libraryFiles(kind, id).catch(() => NONE))?.text ?? ''] as const))),
    [kind, ids.join('\n')],
    NONE
  )
  return places
}

/** A file's own name, without its folders */
export const nameOf = (file: string) => file.split(/[\\/]/).pop() ?? file

/** What is to be said of them in a line: the one file, or the folder they are in and how many */
function filesInWords (files: Record<string, string>): { label: string, text: string } | undefined {
  const all = Object.values(files)
  if (!all.length) return undefined
  if (all.length === 1) return { label: 'File', text: all[0] }
  const folders = all.map((f) => f.split(/[\\/]/).slice(0, -1))
  let shared = folders[0]
  for (const f of folders) {
    let i = 0
    while (i < shared.length && shared[i] === f[i]) i++
    shared = shared.slice(0, i)
  }
  return { label: 'Folder', text: `${shared.join('/') || 'the library’s own'} · ${all.length} files` }
}

export function FileLine ({ files }: { files: Record<string, string> }) {
  const said = filesInWords(files)
  if (!said) return null
  return <p className="file-line" title="Where this is in your library">{said.label}: <code>{said.text}</code></p>
}
