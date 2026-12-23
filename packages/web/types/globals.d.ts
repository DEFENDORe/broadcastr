// What the page finds around it besides a browser: the build number, the desktop app, a TV or console app.

declare const __BUILD_ID__: string
declare module '*.css'

/** Present when running inside the broadcastr desktop app (see packages/desktop/src/preload.ts) */
interface BroadcastrDesktopInfo {
  version: string
  platform: string
  mode: 'local' | 'remote'
  serverUrl: string
  lanUrls: string[]
  closeToTray: boolean
  openAtLogin: boolean
  /** It can put a new version in its place by itself (missing: an app from before this) */
  installsUpdates?: boolean
  /** Its window is open (or minimised), not only in the tray (missing: an app from before this) */
  open?: boolean
}
interface Window {
  /** Present when a WebView app (the Xbox or Android TV app) is showing this page: see src/shell/shell.ts */
  broadcastrHost?: { platform: string, version: string, /** "Xbox Series S" */ model?: string, tv?: boolean }
  /** Present on the page around this one when that is tv.html */
  broadcastrTv?: { fit: () => void, screen: () => { width: number, height: number } }
  broadcastrDesktop?: {
    info: () => Promise<BroadcastrDesktopInfo>
    set: (patch: { closeToTray?: boolean, openAtLogin?: boolean }) => Promise<BroadcastrDesktopInfo>
    chooseServer: () => void
    /** Looks for a new version of the app and offers to install it (older desktop builds don't have it) */
    update?: () => void
    /** Draws the window larger, like the browser's own zoom (older desktop builds don't have it) */
    zoom?: (factor: number) => void
    openFolder: (which: 'data' | 'recordings' | 'logs') => void
    /** The window was closed to the tray (older desktop builds don't have it) */
    onHidden?: (fn: () => void) => void
    /** …and is there again */
    onShown?: (fn: () => void) => void
  }
}
