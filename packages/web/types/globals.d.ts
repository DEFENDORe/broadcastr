// What the page finds around it besides a browser: the build number, a TV or console app.

declare const __BUILD_ID__: string
declare module '*.css'

interface Window {
  /** Present when a WebView app (the Xbox or Android TV app) is showing this page: see src/shell/shell.ts */
  broadcastrHost?: { platform: string, version: string, /** "Xbox Series S" */ model?: string, tv?: boolean,
    /** Megabytes */ memory?: number, /** It has a player of its own, for these */ shows?: string[],
    /** …and films with these in them */ films?: import('../src/shell/shell').OwnFilms }
  /** Present on the page around this one when that is tv.html */
  broadcastrTv?: {
    fit: () => void
    screen: () => { width: number, height: number }
    /** In a browser, for a size somebody chose there, and not in a TV app */
    web?: boolean
    /** … where only the TV layout is drawn that size: the page in the frame says when it is on */
    couch?: boolean
  }
}
