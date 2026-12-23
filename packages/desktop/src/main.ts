// broadcastr desktop app.
//
// By default it runs the broadcastr server itself (in a utility process) and shows the web client
// from it, signed in as the computer's owner. It can instead connect to a broadcastr server on
// another computer ("Choose server…"). While the built-in server runs, closing the window keeps
// it going in the tray / menu bar so recordings and other devices keep working.

import {
  app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, nativeImage, net, powerSaveBlocker, session,
  shell, utilityProcess, type MenuItemConstructorOptions, type UtilityProcess,
} from 'electron'
import { randomBytes } from 'node:crypto'
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, createWriteStream, statSync, renameSync,
  type WriteStream,
} from 'node:fs'
import { join } from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { hostOf, testServer, discover, askForNetwork } from './discover'
import { openAtLogin, setOpenAtLogin } from './autostart'
import { APP_NAME, DEFAULT_PORT, lanUrls } from './common'
import { canInstall, update } from './updates'

const OWNER_COOKIE = 'bcr_owner'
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
  mode: 'local' | 'remote'
  remoteUrl: string
  /** Secret that lets this app's window act as the owner of the built-in server */
  ownerToken: string
  closeToTray: boolean
  bounds?: { x?: number, y?: number, width: number, height: number, maximized?: boolean }
}

const configFile = () => join(app.getPath('userData'), 'desktop.json')
function loadConfig (): DesktopConfig {
  let c: Partial<DesktopConfig> = {}
  try { c = JSON.parse(readFileSync(configFile(), 'utf8')) } catch {}
  return {
    mode: c.mode === 'remote' && c.remoteUrl ? 'remote' : 'local',
    remoteUrl: c.remoteUrl || '',
    ownerToken: c.ownerToken || randomBytes(32).toString('base64url'),
    closeToTray: c.closeToTray ?? true,
    bounds: c.bounds,
  }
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
      if (wasRunning && !quitting && config.mode === 'local') {
        // Crashed: bring it back and reload the window
        out.write(`${new Date().toISOString()} [error] server exited (code ${code}), restarting\n`)
        setTimeout(() => { void startServer().then(() => mainWindow?.reload()).catch(showStartError) }, 1500)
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
    message: `The ${APP_NAME} server on this computer could not start.`,
    detail: `${msg}\n\nYou can connect to a ${APP_NAME} server on another computer instead, or look at the log.`,
    buttons: ['Choose server…', 'Open log', 'Quit'],
    defaultId: 0,
  })
  if (r === 0) openChooser()
  else if (r === 1) { void shell.openPath(logFile()); app.quit() } else app.quit()
}

// ---------------------------------------------------------------- windows

let mainWindow: BrowserWindow | null = null
let chooserWindow: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
let currentUrl = ''
let toldAboutTray = false

const icon = () => nativeImage.createFromPath(join(resources(), app.isPackaged ? 'icon.png' : 'build/icon.png'))

function webPrefs () {
  return {
    preload: join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    spellcheck: false,
  }
}

async function targetUrl (): Promise<string> {
  if (config.mode === 'remote') return config.remoteUrl
  const url = await startServer()
  // Sign this window in as the owner: the cookie only works for the built-in server
  await session.defaultSession.cookies.set({
    url,
    name: OWNER_COOKIE,
    value: config.ownerToken,
    httpOnly: true,
    sameSite: 'strict',
    expirationDate: Date.now() / 1000 + 10 * 365 * 86400,
  })
  return url
}

async function showMain (opts: { hidden?: boolean } = {}) {
  let url: string
  try { url = await targetUrl() } catch (e) { showStartError(e); return }
  const changed = url !== currentUrl
  currentUrl = url
  if (mainWindow) {
    // Showing the window again must not reload it (that would stop what's playing)
    let showing = ''
    try { showing = new URL(mainWindow.webContents.getURL()).origin } catch { /* error page */ }
    if (changed || showing !== new URL(url).origin) await mainWindow.loadURL(url).catch(() => undefined)
    if (!opts.hidden) { mainWindow.show(); mainWindow.focus() }
    return
  }
  const b = config.bounds
  const win = new BrowserWindow({
    width: b?.width ?? 1360, height: b?.height ?? 860, x: b?.x, y: b?.y,
    minWidth: 720, minHeight: 480,
    show: false,
    title: APP_NAME,
    backgroundColor: '#0b0d12',
    icon: isMac ? undefined : icon(),
    autoHideMenuBar: !isMac,
    webPreferences: webPrefs(),
  })
  mainWindow = win
  if (b?.maximized) win.maximize()
  win.once('ready-to-show', () => { if (!opts.hidden) win.show() })
  guardNavigation(win)
  win.on('close', (e) => {
    rememberBounds(win)
    if (!quitting && config.mode === 'local' && config.closeToTray && server) {
      e.preventDefault()
      // Hidden in the tray: nothing should keep playing in a window you closed
      win.webContents.send('desktop:hidden')
      win.hide()
      if (process.platform === 'win32' && !toldAboutTray) {
        toldAboutTray = true
        tray?.displayBalloon({
          title: APP_NAME,
          content: `${APP_NAME} is still running so recordings keep working. Right-click the tray icon to quit.`,
        })
      }
      if (isMac) app.dock?.hide()
    }
  })
  win.on('show', () => {
    win.webContents.send('desktop:shown')
    if (isMac) void app.dock?.show()
  })
  win.on('closed', () => { mainWindow = null })
  win.webContents.on('did-fail-load', (_e, code, desc, failed) => {
    if (code === -3) return // aborted by a newer navigation
    if (failed.startsWith(currentUrl)) void win.loadURL(offlinePage(desc))
  })
  await win.loadURL(url).catch(() => {})
}

/** Links to other sites open in the normal browser; the window only shows broadcastr. */
function guardNavigation (win: BrowserWindow) {
  const sameOrigin = (u: string) => {
    try { return new URL(u).origin === new URL(currentUrl).origin } catch { return false }
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (sameOrigin(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: webPrefs() } }
    }
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (sameOrigin(url) || url.startsWith('data:')) return
    e.preventDefault()
    if (/^https?:/i.test(url)) void shell.openExternal(url)
  })
}

function rememberBounds (win: BrowserWindow) {
  if (win.isDestroyed() || win.isMinimized()) return
  const n = win.getNormalBounds()
  config.bounds = { ...n, maximized: win.isMaximized() }
  saveConfig()
}

function offlinePage (reason: string) {
  const html = `<!doctype html><meta charset="utf-8"><title>${APP_NAME}</title>
<style>body{background:#0b0d12;color:#e6e9ef;font:15px system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0}
div{max-width:440px;text-align:center}h1{font-size:22px}p{color:#98a2b3}button{background:#4ea1ff;color:#06101f;border:0;border-radius:999px;padding:10px 20px;font-weight:600;margin:6px;cursor:pointer}
button.g{background:#1d2330;color:#e6e9ef}</style>
<div><h1>Can't reach the server</h1><p>${escapeHtml(
  config.mode === 'remote' ? config.remoteUrl : 'the server on this computer'
)} isn't answering (${escapeHtml(reason)}).</p>
<button onclick="location.href=${escapeHtml(JSON.stringify(currentUrl))}">Try again</button><button class="g" onclick="broadcastrDesktop.chooseServer()">Choose server…</button></div>`
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
}
const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

function openChooser () {
  if (chooserWindow) { chooserWindow.focus(); return }
  chooserWindow = new BrowserWindow({
    width: 560, height: 640, resizable: false, minimizable: false, maximizable: false,
    parent: mainWindow?.isVisible() ? mainWindow : undefined,
    modal: !!mainWindow?.isVisible(),
    title: 'Choose server',
    backgroundColor: '#0b0d12',
    autoHideMenuBar: true,
    icon: isMac ? undefined : icon(),
    webPreferences: webPrefs(),
  })
  chooserWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  chooserWindow.webContents.on('will-navigate', (e) => e.preventDefault())
  void chooserWindow.loadFile(join(__dirname, 'chooser.html'))
  chooserWindow.on('closed', () => {
    chooserWindow = null
    if (!mainWindow && !server && config.mode === 'local') app.quit()
  })
}

// ---------------------------------------------------------------- a new version

const lookForUpdate = () => void update({
  busy: () => activity.recordings ? 'a recording is running' : activity.viewers ? 'somebody is watching' : '',
  progress: (done) => mainWindow?.setProgressBar(done ?? -1),
  prepareToQuit: async () => {
    quitting = true
    if (mainWindow && !mainWindow.isDestroyed()) rememberBounds(mainWindow)
    await stopServer()
  },
})

// ---------------------------------------------------------------- tray & menus

/** The web interface: this computer's own server (or the remote one) in the default browser */
function webAddress () { return config.mode === 'remote' ? currentUrl || config.remoteUrl : server?.url ?? '' }
function openWebInterface () {
  const url = webAddress()
  if (!url) {
    void dialog.showMessageBox({
      type: 'info',
      message: 'The server isn\'t running yet.',
      detail: 'Give it a moment to start, or choose a server first.',
    })
    return
  }
  void shell.openExternal(url)
}
/** An address phones, tablets and other computers on the network can use */
function copyNetworkAddress () {
  if (config.mode === 'remote') { clipboard.writeText(webAddress()); return }
  if (!server) return
  if (!activity.allowRemote) {
    void dialog.showMessageBox({
      type: 'info',
      message: 'Other devices can\'t reach this server yet.',
      detail: 'Turn on "Let other devices connect" in Settings → Devices & apps, then try again.',
    })
    return
  }
  const url = lanUrls(server.port)[0] ?? server.url
  clipboard.writeText(url)
  void dialog.showMessageBox({
    type: 'info',
    message: 'Address copied',
    detail: `${url}\n\nOpen it in a browser on any device on your network.`,
  })
}
const webItems = (): MenuItemConstructorOptions[] => [
  { label: 'Open Web Interface in Browser', accelerator: 'CmdOrCtrl+Shift+B', click: openWebInterface },
  { label: 'Copy Web Address for Other Devices', click: copyNetworkAddress },
]

function updateTray () {
  if (!tray) return
  const parts: string[] = []
  if (activity.recordings) parts.push(`${activity.recordings} recording`)
  if (activity.viewers) parts.push(`${activity.viewers} watching`)
  const status = config.mode === 'remote' ? `Connected to ${hostOf(config.remoteUrl)}`
    : server ? (parts.length ? parts.join(' · ') : 'Server running')
    : 'Server stopped'
  tray.setToolTip(`${APP_NAME}: ${status}`)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${APP_NAME}`, click: () => void showMain() },
    { label: status, enabled: false },
    { type: 'separator' },
    { label: 'Open Web Interface in Browser', click: openWebInterface, enabled: !!webAddress() },
    ...(config.mode === 'local' && server && activity.allowRemote
      ? [{ label: 'Copy Web Address for Other Devices', click: copyNetworkAddress }]
      : []),
    { type: 'separator' },
    { label: 'Choose server…', click: openChooser },
    { label: 'Check for Updates…', click: lookForUpdate },
    { type: 'separator' },
    { label: activity.recordings ? 'Quit (stops recording)' : 'Quit', click: () => void quit() },
  ]))
}

function createTray () {
  const img = icon().resize({ width: isMac ? 18 : 16, height: isMac ? 18 : 16 })
  tray = new Tray(img)
  tray.on('click', () => { if (!isMac) void showMain() })
  updateTray()
}

function buildMenu () {
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{
      label: APP_NAME,
      submenu: [
        { role: 'about' as const },
        { label: 'Check for Updates…', click: lookForUpdate },
        { type: 'separator' as const },
        { label: 'Open Web Interface in Browser', click: openWebInterface },
        { type: 'separator' as const },
        { role: 'services' as const },
        { type: 'separator' as const },
        { role: 'hide' as const }, { role: 'hideOthers' as const }, { role: 'unhide' as const },
        { type: 'separator' as const },
        { role: 'quit' as const },
      ],
    }] : []),
    {
      label: isMac ? 'Server' : APP_NAME,
      submenu: [
        ...webItems(),
        { type: 'separator' },
        { label: 'Choose server…', accelerator: 'CmdOrCtrl+Shift+S', click: openChooser },
        { type: 'separator' },
        { label: 'Open recordings folder', click: () => openFolder('recordings') },
        { label: 'Open server log', click: () => openFolder('logs') },
        ...(isMac
          ? []
          : [
            { type: 'separator' as const },
            { label: 'Check for Updates…', click: lookForUpdate },
            { label: 'Quit', accelerator: 'Ctrl+Q', click: () => void quit() }]),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' },
        { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  // Right-click on the Dock icon (Mac)
  if (isMac) {
    app.dock?.setMenu(Menu.buildFromTemplate([
      { label: 'Open Web Interface in Browser', click: openWebInterface },
      { label: 'Choose server…', click: openChooser },
    ]))
  }
}

function openFolder (which: string) {
  if (which === 'logs') { void shell.openPath(existsSync(logFile()) ? logFile() : app.getPath('logs')); return }
  if (config.mode !== 'local') return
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

async function choose (choice: { mode: 'local' } | { mode: 'remote', url: string }) {
  if (choice.mode === 'remote') {
    const t = await testServer(choice.url)
    if (!t.ok) return t
    if (server && activity.recordings) {
      const r = await dialog.showMessageBox(chooserWindow ?? mainWindow!, {
        type: 'warning',
        message: 'A recording is in progress on this computer.',
        detail: 'Switching servers stops the server on this computer, and the recording with it.',
        buttons: ['Switch anyway', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      })
      if (r.response === 1) return { ok: false, url: t.url, error: 'Cancelled.' }
    }
    config.mode = 'remote'
    config.remoteUrl = t.url
    saveConfig()
    await stopServer()
  } else {
    config.mode = 'local'
    saveConfig()
  }
  chooserWindow?.close()
  updateTray()
  await showMain()
  return { ok: true }
}

// ---------------------------------------------------------------- IPC

function info () {
  const port = server?.port ?? DEFAULT_PORT
  return {
    version: app.getVersion(),
    platform: process.platform,
    mode: config.mode,
    serverUrl: config.mode === 'remote' ? config.remoteUrl : server?.url ?? '',
    lanUrls: lanUrls(port),
    closeToTray: config.closeToTray,
    openAtLogin: openAtLogin(),
    installsUpdates: canInstall(),
    // (started with the computer, it begins in the tray: the page is there, and nobody sees it)
    open: !!mainWindow && (mainWindow.isVisible() || mainWindow.isMinimized()),
  }
}

function setupIpc () {
  const fromChooser = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) =>
    !!chooserWindow && e.sender === chooserWindow.webContents
  ipcMain.handle('desktop:info', () => info())
  ipcMain.handle('desktop:set', (_e, p: { closeToTray?: boolean, openAtLogin?: boolean }) => {
    if (typeof p.closeToTray === 'boolean') { config.closeToTray = p.closeToTray; saveConfig() }
    if (typeof p.openAtLogin === 'boolean') setOpenAtLogin(p.openAtLogin)
    return info()
  })
  ipcMain.on('desktop:choose-server', () => openChooser())
  // (it asks the person itself, twice: a page can't install anything)
  ipcMain.on('desktop:update', lookForUpdate)
  ipcMain.on('desktop:open-folder', (_e, which: string) => openFolder(which))

  ipcMain.handle('chooser:state', (e) =>
    fromChooser(e)
      ? {
        mode: config.mode,
        remoteUrl: config.remoteUrl,
        localRunning: !!server,
        recordings: activity.recordings,
        lanUrls: server ? lanUrls(server.port) : [],
        allowRemote: activity.allowRemote,
      }
      : null)
  ipcMain.handle('chooser:discover', (e) => fromChooser(e) ? discover(server?.port) : [])
  ipcMain.handle('chooser:test', (e, url: string) =>
    fromChooser(e) ? testServer(url).catch((err) => ({ ok: false, error: String(err?.message ?? err) })) : null)
  ipcMain.handle('chooser:choose', (e, c) =>
    fromChooser(e) ? choose(c).catch((err) => ({ ok: false, error: String(err?.message ?? err) })) : null)
  ipcMain.on('chooser:close', (e) => { if (fromChooser(e)) chooserWindow?.close() })
}

// ---------------------------------------------------------------- lifecycle

async function quit () {
  quitting = true
  if (mainWindow && !mainWindow.isDestroyed()) rememberBounds(mainWindow)
  await stopServer()
  app.quit()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => void showMain())
  // The window's own cache had no limit, and was mostly pictures the server keeps anyway: 800 MB within weeks
  app.commandLine.appendSwitch('disk-cache-size', String(150 * 1024 * 1024))
  app.whenReady().then(async () => {
    // Run from source (npm run desktop), macOS would show Electron's own icon in the Dock; the
    // installed app gets its icon from the bundle instead
    if (isMac && !app.isPackaged) app.dock?.setIcon(nativeImage.createFromPath(join(resources(), 'build/icon-mac.png')))
    config = loadConfig()
    saveConfig()
    setupIpc()
    buildMenu()
    createTray()
    // Reminders use notifications; the player uses fullscreen and the clipboard
    session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) =>
      cb(['notifications', 'fullscreen', 'clipboard-sanitized-write', 'clipboard-read'].includes(perm)))
    const hidden = process.argv.includes('--hidden')
      || !!(app.getLoginItemSettings() as { wasOpenedAtLogin?: boolean }).wasOpenedAtLogin
    await showMain({ hidden })
    // With the window there, so it is plain who asks
    if (isMac) setTimeout(askForNetwork, 1500)
  })
  app.on('activate', () => void showMain())
  app.on('before-quit', (e) => {
    if (quitting) return
    e.preventDefault()
    void quit()
  })
  app.on('window-all-closed', () => {
    // Without the built-in server running there is nothing to keep alive
    if (config.mode === 'remote' || !server || !config.closeToTray) void quit()
  })
}
