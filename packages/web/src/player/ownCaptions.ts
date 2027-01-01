// What is to be read over the picture while the app's own player plays. The closed captions of a channel it reads
// itself, and says what is on the caption screen just now. (With the page's player the server reads them:
// liveCaptions.ts.) A film's subtitles are on the page's video as ever, but that plays nothing itself: which lines are
// due is found here, by the clock it shows.

import { createStore } from '../lib/store'

export const captionStore = createStore({ text: '' })

/** So often (ms) is looked for the lines that are due */
export const DUE_EVERY = 120

/** The lines to be seen at `time` (s). A track keeps its lines in the order they begin in. */
interface Line { startTime: number, endTime: number }
export function dueAt<T extends Line> (lines: ArrayLike<T> | null, time: number): T[] {
  const due: T[] = []
  for (let i = 0; lines && i < lines.length && lines[i].startTime <= time; i++) {
    if (lines[i].endTime > time) due.push(lines[i])
  }
  return due
}
