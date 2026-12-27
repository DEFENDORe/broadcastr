// The page's connection for what the server says by itself (Server-Sent Events): opened, kept open, and opened
// anew. A browser calls again by itself after a break, but not always, and in its own time. A phone cuts the
// connection of an app that is put away, sometimes without telling the page: back in the app, a red bar said that
// the server couldn't be reached, for up to half a minute, while every button worked.

export interface Line {
  open: () => void
  /** The app is on the screen again */
  back: () => void
}

/** A break this short (ms) is nobody's business */
const GRACE = 4000
/** The server says something every 25 s. Silent for this long (ms), the connection is dead, whatever it looks like */
const SILENT = 40_000
/** A call that is neither answered nor refused gets this long (ms) before it is made anew */
const STUCK = 8000

export function serverLine (url: string, on: {
  /** `again`: after a break, in which something may have been missed */
  open: (again: boolean) => void
  message: (data: string) => void
  /** Whether people are told that the connection is lost */
  online: (yes: boolean) => void
}): Line {
  let es: EventSource | undefined
  let heard = 0
  let before = false
  let wait = 1000
  let calling: ReturnType<typeof setTimeout> | undefined
  let telling: ReturnType<typeof setTimeout> | undefined
  let quiet: ReturnType<typeof setTimeout> | undefined

  const callIn = (ms: number) => { clearTimeout(calling); calling = setTimeout(open, ms) }

  /**
   * It said something. A connection can die without a word (the router started again, the server lost its power):
   * a page that stays on the screen would never find out, and missed every reminder and change until then.
   */
  const alive = () => {
    heard = Date.now()
    clearTimeout(quiet)
    quiet = setTimeout(() => {
      telling ??= setTimeout(() => on.online(false), GRACE)
      open()
    }, SILENT + 15_000)
  }

  function open () {
    clearTimeout(quiet)
    callIn(STUCK)
    es?.close()
    const mine = es = new EventSource(url, { withCredentials: true })
    mine.onopen = () => {
      if (mine !== es) return
      clearTimeout(calling)
      clearTimeout(telling)
      telling = undefined
      wait = 1000
      alive()
      on.online(true)
      on.open(before)
      before = true
    }
    mine.onmessage = (ev) => {
      if (mine !== es) return
      alive()
      on.message(ev.data)
    }
    mine.onerror = () => {
      if (mine !== es) return
      clearTimeout(quiet)
      telling ??= setTimeout(() => on.online(false), GRACE)
      // It doesn't call again once it was answered with something else than events: a proxy saying "bad gateway"
      // while the server starts again
      if (mine.readyState !== EventSource.CLOSED) {
        // (it calls by itself, over and over: from a break on it has that long)
        if (heard) callIn(STUCK)
        heard = 0
        return
      }
      callIn(wait)
      wait = Math.min(30_000, wait * 2)
    }
  }

  return {
    open,
    back: () => {
      if (!es || (es.readyState === EventSource.OPEN && Date.now() - heard < SILENT)) return
      // (what was found while it was put away is no news: it gets its moment first)
      clearTimeout(telling)
      telling = setTimeout(() => on.online(false), GRACE)
      on.online(true)
      wait = 1000
      open()
    },
  }
}
