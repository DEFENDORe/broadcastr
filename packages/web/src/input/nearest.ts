// Which control is next in a direction. Plain geometry with no page to touch, so it can be tested
// (packages/web/test/nearest.test.mjs); spatial.ts gathers the candidates and moves the focus.

export type Dir = 'up' | 'down' | 'left' | 'right'
export interface Rect { left: number, top: number, right: number, bottom: number }

/** Two controls may overlap by this much and still count as one past the other */
const SLACK = 2
/** Left and right may go on to a row this far above or below (px), where one column is shorter than the next */
const NEXT_ROW = 64
/** …and only when there is nothing at all along the row: further off than any screen is wide */
const OTHER_ROW = 10_000

/**
 * How good a place to land `to` is, coming from `from`: lower is better, null when it isn't that
 * way at all. What lines up with where you are comes first (the same row going sideways, the same
 * column going up or down), nearest first; otherwise the nearest thing off to one side.
 *
 * `wide`: something as wide as the page (a search box, a full row) has no column of its own. What is
 * under its start comes next, not whatever happens to sit below its middle.
 *
 * `lines`: the page is read line by line (a form, a section of Settings), its controls at the left of
 * one line and the right of the next. Up and down go to the very next line, wherever on it that is.
 *
 * `beside`: both are in the same part of the page. Left and right mean "along this row" there, or at most the
 * row next to it: at the end of a title's buttons, right went to a poster far down the page.
 */
export function distance (
  dir: Dir, from: Rect, to: Rect, { wide = false, lines = false, beside = false } = {}
): number | null {
  const vertical = dir === 'up' || dir === 'down'
  const gap = dir === 'up' ? from.top - to.bottom
    : dir === 'down' ? to.top - from.bottom
      : dir === 'left' ? from.left - to.right
        : to.left - from.right
  if (gap < -SLACK) return null
  const along = Math.max(0, gap)
  if (vertical && lines) return along + Math.abs(to.left + to.right - from.left - from.right) / 2 * 0.015
  const overlap = vertical
    ? Math.min(from.right, to.right) - Math.max(from.left, to.left)
    : Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top)
  if (overlap > 0) {
    const start = wide ? from.left + 30 : (from.left + from.right) / 2
    // (from something wide: how far its start is from what is under it. Measured to the middle of the next one, an
    // episode's line was further off than the small tick at the end of it, and down went there.)
    const aside = !vertical ? Math.abs((to.top + to.bottom - from.top - from.bottom) / 2)
      : wide ? Math.max(0, to.left - start, start - to.right)
      : Math.abs((to.left + to.right) / 2 - start)
    return along + aside * (wide ? 0.4 : 0.05)
  }
  // Off the line altogether. Up and down may drift to the nearest thing, but left and right mean
  // "along this row", so only if there is nothing at all on it.
  if (beside && !vertical && -overlap > Math.max(NEXT_ROW, from.bottom - from.top)) return null
  // (however far off that is, in the same part of the page: from the last button under a film, left was the seek bar
  // above it, not the buttons at the other end)
  return along + (vertical ? 40 - overlap : (beside ? OTHER_ROW : 300) - overlap * 3)
}

/**
 * In a page that is read line by line: whether a press up or down should move the page instead of
 * the focus, because there is something to read that way first. `from` is where the focus is, `to`
 * the next control that way (null: there is none) and `view` the part of the page on screen.
 */
export function readFirst (dir: 'up' | 'down', from: Rect, to: Rect | null, view: Rect): boolean {
  // What has the focus is itself out of sight that way, or not all of it has been seen
  if (dir === 'down' ? from.bottom > view.bottom + 4 : from.top < view.top - 4) return true
  if (!to) return true
  const height = view.bottom - view.top
  const unseen = dir === 'down' ? to.top > view.bottom : to.bottom < view.top
  const between = dir === 'down' ? to.top - from.bottom : from.top - to.bottom
  return unseen && between > height * 0.5
}

/** The item `by` places along a list from the one at `at`, stopping at its ends (nothing chosen: the first) */
export function stepTo<T> (list: T[], at: number, by: number): T | undefined {
  return list[Math.min(Math.max(0, at + by), list.length - 1)]
}
