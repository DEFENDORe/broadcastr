// broadcastr on a computer: the server, and an icon in the tray / menu bar. There is no window of its own: the
// web client opens in the computer's own browser, as it does on every other device, so a browser's video, its
// full screen and its extensions are what plays. The icon's menu opens it, says what the server is doing, looks
// for a new version, and quits. Started with the computer, it only sits in the tray so recordings happen.

import {
  app, Menu, Tray, clipboard, dialog, nativeImage, net, powerSaveBlocker, shell, utilityProcess,
  type UtilityProcess,
} from 'electron'
import { randomBytes } from 'node:crypto'
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, createWriteStream, statSync, renameSync,
  type WriteStream,
} from 'node:fs'
import { join } from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { askForNetwork } from './discover'
import { openAtLogin, setOpenAtLogin } from './autostart'
import { APP_NAME, DEFAULT_PORT, lanUrls } from './common'
import { update } from './updates'

const OWNER_COOKIE = 'bcr_owner'
const GITHUB = 'https://github.com/DEFENDORe/broadcastr'
const isMac = process.platform === 'darwin'

app.setName(APP_NAME)
// Settings, the server's data and logs stay where earlier versions kept them, whatever the name's capitals
app.setPath('userData', join(app.getPath('appData'), 'broadcastr'))
if (process.platform === 'darwin') app.setAppLogsPath(join(app.getPath('home'), 'Library', 'Logs', 'broadcastr'))
else app.setAppLogsPath(join(app.getPath('appData'), 'broadcastr', 'logs'))
app.setAboutPanelOptions({
  applicationName: APP_NAME,
  applicationVersion: app.getVersion(),
  copyright: 'Live TV, movies and shows from your provider and your own media.',
})
if (process.platform === 'win32') app.setAppUserModelId('app.broadcastr.desktop')

// ---------------------------------------------------------------- settings

interface DesktopConfig {
  /** A secret of this computer's own: the app asks the server things with it (where the recordings are) */
  ownerToken: string
}

const configFile = () => join(app.getPath('userData'), 'desktop.json')
function loadConfig (): DesktopConfig {
  let c: Partial<DesktopConfig> = {}
  try { c = JSON.parse(readFileSync(configFile(), 'utf8')) } catch {}
  return { ownerToken: c.ownerToken || randomBytes(32).toString('base64url') }
}
let config: DesktopConfig
const saveConfig = () => { try { writeFileSync(configFile(), JSON.stringify(config, null, 2)) } catch {} }

// ---------------------------------------------------------------- paths

const resources = () => app.isPackaged ? process.resourcesPath : join(__dirname, '..')
const serverDir = () =>
  app.isPackaged ? join(process.resourcesPath, 'server') : join(__dirname, '..', '..', 'server', 'dist')
const dataDir = () => join(app.getPath('userData'), 'server')
const logFile = () => join(app.getPath('logs'), 'server.log')
const exe = (name: string) => name + (process.platform === 'win32' ? '.exe' : '')
function bundledFfmpeg () {
  // Packaged: the copy shipped with the app. Running from a checkout: the one npm run ffmpeg fetched.
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'ffmpeg')
    : join(__dirname, '..', '..', '..', 'vendor', 'ffmpeg')
  const ffmpeg = join(dir, exe('ffmpeg'))
  // The server uses it before any ffmpeg that happens to be installed; one set in its settings still wins
  return existsSync(ffmpeg) ? { bundledFfmpeg: ffmpeg } : {}
}

/**
 * Apps started from the Dock / a desktop launcher don't get the PATH your terminal has, so
 * Homebrew's ffmpeg (/opt/homebrew/bin) isn't found. Ask the login shell for its PATH once.
 */
function shellPath (): string | undefined {
  if (process.platform === 'win32') return undefined
  try {
    const shell = process.env.SHELL || (isMac ? '/bin/zsh' : '/bin/bash')
    const r = spawnSync(shell, ['-ilc', 'printf "__PATH__%s__PATH__" "$PATH"'], { encoding: 'utf8', timeout: 4000 })
    return /__PATH__(.*?)__PATH__/.exec(r.stdout || '')?.[1] || undefined
  } catch { return undefined }
}

// ---------------------------------------------------------------- built-in server

interface Activity { tuners: number, viewers: number, recordings: number, allowRemote: boolean }
let server: { proc: UtilityProcess, url: string, port: number } | null = null
let starting: Promise<string> | null = null
let activity: Activity = { tuners: 0, viewers: 0, recordings: 0, allowRemote: false }
let awakeId: number | null = null
let log: WriteStream | null = null

function openLog () {
  if (log) return log
  mkdirSync(app.getPath('logs'), { recursive: true })
  try { if (statSync(logFile()).size > 5e6) renameSync(logFile(), logFile() + '.1') } catch {}
  log = createWriteStream(logFile(), { flags: 'a' })
  return log
}

function startServer (): Promise<string> {
  if (server) return Promise.resolve(server.url)
  if (starting) return starting
  starting = new Promise<string>((resolve, reject) => {
    const path = [shellPath(), process.env.PATH].filter(Boolean).join(process.platform === 'win32' ? ';' : ':')
    const proc = utilityProcess.fork(join(__dirname, 'server-host.mjs'), [], {
      serviceName: 'broadcastr server',
      stdio: 'pipe',
      env: { ...process.env, PATH: path },
    })
    const out = openLog()
    proc.stdout?.pipe(out, { end: false })
    proc.stderr?.pipe(out, { end: false })
    proc.on('message', (m: {
      type: string
      url?: string
      port?: number
      error?: string
      level?: string
      msg?: string
    } & Partial<Activity>) => {
      if (m.type === 'ready') {
        server = { proc, url: m.url!, port: m.port! }
        starting = null
        resolve(m.url!)
      } else if (m.type === 'failed') {
        starting = null
        reject(new Error(m.error))
      } else if (m.type === 'activity') {
        activity = {
          tuners: m.tuners ?? 0,
          viewers: m.viewers ?? 0,
          recordings: m.recordings ?? 0,
          allowRemote: !!m.allowRemote,
        }
        onActivity()
      }
    })
    proc.on('exit', (code) => {
      const wasRunning = server?.proc === proc
      server = null
      if (starting) {
        starting = null
        reject(new Error(`The server stopped while starting (code ${code}). See ${logFile()}`))
      }
      activity = { tuners: 0, viewers: 0, recordings: 0, allowRemote: false }
      onActivity()
      if (wasRunning && !quitting) {
        // Crashed: bring it back (a page that is open finds it again by itself)
        out.write(`${new Date().toISOString()} [error] server exited (code ${code}), restarting\n`)
        setTimeout(() => { void startServer().catch(showStartError) }, 1500)
      }
    })
    proc.postMessage({
      type: 'start',
      serverDir: serverDir(),
      ports: [DEFAULT_PORT, DEFAULT_PORT + 1, DEFAULT_PORT + 2, DEFAULT_PORT + 3],
      opts: { dataDir: dataDir(), ownerToken: config.ownerToken, ownerName: ownerName(), ...bundledFfmpeg() },
    })
  })
  return starting
}

function stopServer (): Promise<void> {
  const s = server
  if (!s) return Promise.resolve()
  server = null
  return new Promise((resolve) => {
    const t = setTimeout(() => { s.proc.kill(); resolve() }, 5000)
    s.proc.once('exit', () => { clearTimeout(t); resolve() })
    s.proc.postMessage({ type: 'stop' })
  })
}

function ownerName () {
  const n = (() => { try { return os.userInfo().username } catch { return '' } })() || 'Me'
  return n.charAt(0).toUpperCase() + n.slice(1)
}

/** Keeps the computer from sleeping during a recording, and keeps the tray menu current. */
function onActivity () {
  if (activity.recordings > 0 && awakeId === null) awakeId = powerSaveBlocker.start('prevent-app-suspension')
  if (activity.recordings === 0 && awakeId !== null) { powerSaveBlocker.stop(awakeId); awakeId = null }
  updateTray()
}

function showStartError (e: unknown) {
  const msg = e instanceof Error ? e.message : String(e)
  const r = dialog.showMessageBoxSync({
    type: 'error',
    title: APP_NAME,
    message: `The ${APP_NAME} server could not start.`,
    detail: `${msg}\n\nThe log may say why.`,
    buttons: ['Open log', 'Quit'],
    defaultId: 0,
  })
  if (r === 0) void shell.openPath(logFile())
  app.quit()
}

// ---------------------------------------------------------------- the tray

let tray: Tray | null = null
let quitting = false
/** A new version is being fetched: how far, 0 to 1 */
let fetching: number | null = null

const icon = () => nativeImage.createFromPath(join(resources(), app.isPackaged ? 'icon.png' : 'build/icon.png'))

/** The web client, in the computer's own browser */
function open () {
  if (server) { void shell.openExternal(server.url); return }
  void startServer().then((url) => shell.openExternal(url), showStartError)
}

/** An address phones, tablets and other computers on the network can use */
function copyNetworkAddress () {
  if (!server) return
  const url = lanUrls(server.port)[0] ?? server.url
  clipboard.writeText(url)
  void dialog.showMessageBox({
    type: 'info',
    message: 'Address copied',
    detail: `${url}\n\nOpen it in a browser on any device on your network.`,
  })
}

const lookForUpdate = () => void update({
  busy: () => activity.recordings ? 'a recording is running' : activity.viewers ? 'somebody is watching' : '',
  progress: (done) => { fetching = done; updateTray() },
  prepareToQuit: async () => {
    quitting = true
    await stopServer()
  },
})

function openFolder (which: 'logs' | 'data' | 'recordings') {
  if (which === 'logs') { void shell.openPath(existsSync(logFile()) ? logFile() : app.getPath('logs')); return }
  if (which === 'data') { void shell.openPath(dataDir()); return }
  // The recordings folder can be changed in the server settings; ask the server where it is
  void (async () => {
    let dir = join(dataDir(), 'recordings')
    try {
      const r = await net.fetch(`${server?.url}/api/admin/settings`, {
        headers: { cookie: `${OWNER_COOKIE}=${config.ownerToken}` },
      })
      if (r.ok) { const s = await r.json() as { recordingsDir?: string }; if (s.recordingsDir) dir = s.recordingsDir }
    } catch {}
    mkdirSync(dir, { recursive: true })
    void shell.openPath(dir)
  })()
}

function updateTray () {
  if (!tray) return
  const parts: string[] = []
  if (activity.recordings) parts.push(`${activity.recordings} recording`)
  if (activity.viewers) parts.push(`${activity.viewers} watching`)
  const status = fetching !== null ? `Fetching the new version: ${Math.round(fetching * 100)}%`
    : server ? (parts.length ? parts.join(' · ') : 'Server running')
      : starting ? 'Server starting…' : 'Server stopped'
  tray.setToolTip(`${APP_NAME}: ${status}`)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${APP_NAME}`, click: open },
    { label: status, enabled: false },
    { type: 'separator' },
    ...(server && activity.allowRemote
      ? [{ label: 'Copy Address for Other Devices', click: copyNetworkAddress }]
      : []),
    { label: 'Open Recordings Folder', click: () => openFolder('recordings'), enabled: !!server },
    { label: 'Open Data Folder', click: () => openFolder('data') },
    { label: 'Open Server Log', click: () => openFolder('logs') },
    { type: 'separator' },
    {
      label: 'Start When I Log In',
      type: 'checkbox',
      checked: openAtLogin(),
      click: (item) => { setOpenAtLogin(item.checked); updateTray() },
    },
    { label: 'Check for Updates…', click: lookForUpdate },
    { label: `${APP_NAME} on GitHub`, click: () => void shell.openExternal(GITHUB) },
    { type: 'separator' },
    { label: activity.recordings ? 'Quit (stops recording)' : 'Quit', click: () => void quit() },
  ]))
}

function createTray () {
  const img = icon().resize({ width: isMac ? 18 : 16, height: isMac ? 18 : 16 })
  tray = new Tray(img)
  // (a Mac's menu bar icon opens its menu on a click; elsewhere a click is the thing itself)
  tray.on('click', () => { if (!isMac) open() })
  updateTray()
}

// ---------------------------------------------------------------- lifecycle

async function quit () {
  quitting = true
  await stopServer()
  app.quit()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // Started again while it runs (its icon on the desktop, the Start menu): that is asking for the web client
  app.on('second-instance', open)
  app.whenReady().then(async () => {
    config = loadConfig()
    saveConfig()
    // A menu bar app on a Mac: no Dock icon, and no window to have a menu of its own
    if (isMac) app.dock?.hide()
    Menu.setApplicationMenu(null)
    createTray()
    const hidden = process.argv.includes('--hidden')
      || !!(app.getLoginItemSettings() as { wasOpenedAtLogin?: boolean }).wasOpenedAtLogin
    let url: string
    try { url = await startServer() } catch (e) { showStartError(e); return }
    updateTray()
    // Started by somebody, not with the computer: they want to see it
    if (!hidden) void shell.openExternal(url)
    // (the Mac's question about the local network, so a TV finds this server later)
    if (isMac) setTimeout(askForNetwork, 1500)
  })
  app.on('activate', open)
  app.on('before-quit', (e) => {
    if (quitting) return
    e.preventDefault()
    void quit()
  })
  // (there are no windows but a dialog's now and then: the tray keeps the app running)
  app.on('window-all-closed', () => undefined)
}
