// Whether something that failed, and that no page took up, is to be said to whoever pressed for it. Without this a
// button that the server refused did nothing at all. (Kept apart from tells.ts so that it can be tested.)

/** What failed is the answer to a press for this long (ms): what the page asks by itself fails on its own */
const PRESSED = 10_000

export interface Failed {
  /** What was thrown (an ApiError has the server's answer: see backend/http.ts) */
  reason: unknown
  /** How long ago somebody last pressed anything (ms) */
  since: number
  /** What the note on the screen says already */
  shown?: string
}

/** The words for it, or nothing when it needs none */
export function untold ({ reason, since, shown }: Failed): string | undefined {
  if (!(reason instanceof Error) || since > PRESSED) return undefined
  const { status } = reason as Error & { status?: unknown }
  // Only what the server said. Not signed in any more: the sign-in page says that. No answer at all (0): the bar
  // about the lost connection does.
  if (typeof status !== 'number' || status === 0 || status === 401) return undefined
  // (a page that caught it has said it already)
  return reason.message && reason.message !== shown ? reason.message : undefined
}
