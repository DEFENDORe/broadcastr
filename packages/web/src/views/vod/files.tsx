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

/** A file's own name, without its folders */
export const nameOf = (file: string) => file.split(/[\\/]/).pop() ?? file

/** What is to be said of them in a line: the one file, or the folder they are in and how many */
export function filesInWords (files: Record<string, string>): { label: string, text: string } | undefined {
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
