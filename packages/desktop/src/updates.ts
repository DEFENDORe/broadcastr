// Getting a new version of the desktop app: asked for in the tray's menu, never by itself,
// as this computer may be recording. The installers come from broadcastr's releases on GitHub; the updater checks
// each against the SHA-512 published with it.
//
// Windows and the AppImage install it themselves. A Mac only lets a signed app replace itself, and a .deb belongs to
// the system's package manager: there the page with the downloads opens.

import { app, dialog, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import { spawnSync } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { dirname, join } from 'node:path'
import { APP_NAME } from './common'

const PAGE = 'https://github.com/DEFENDORe/broadcastr/releases/latest'

/** What the updater needs of the app around it */
interface Around {
  /** What would be cut off: "a recording is running" (empty: nothing) */
  busy: () => string
  /** How far the download is, 0 to 1 (null: none is running): the tray says so */
  progress: (done: number | null) => void
  /** Stops the server */
  prepareToQuit: () => Promise<void>
  /** It couldn't be installed after all, and the app goes on: the server has to as well */
  stayed: () => void
}

let signed: boolean | undefined
/** Signed with a developer's certificate: only then does macOS let the app replace itself */
function macSigned () {
  signed ??= /TeamIdentifier=(?!not set)\S/.test(
    spawnSync('codesign', ['-dv', join(process.resourcesPath, '..', '..')], { encoding: 'utf8' }).stderr || ''
  )
  return signed
}

/** Whether this copy of the app can install a new version by itself */
function canInstall () {
  if (!app.isPackaged) return false
  if (process.platform === 'darwin') return macSigned()
  if (process.platform === 'win32') return true
  // The AppImage takes its own file's place, which it can't in a folder that is somebody else's (/opt)
  if (!process.env.APPIMAGE) return false
  try { accessSync(dirname(process.env.APPIMAGE), constants.W_OK); return true } catch { return false }
}

let running = false

/** Looks for a new version, and installs it if the person says so */
export async function update (around: Around) {
  if (running) return
  running = true
  try {
    await lookAndInstall(around)
  } catch (e) {
    const r = await dialog.showMessageBox({
      type: 'error',
      message: 'The new version could not be installed.',
      detail: `${(e as Error).message.split('\n')[0]}\n\nYou can download it yourself and install it over this one.`,
      buttons: ['Open the download page', 'Close'],
      cancelId: 1,
    })
    if (r.response === 0) void shell.openExternal(PAGE)
  } finally {
    around.progress(null)
    running = false
  }
}

async function lookAndInstall (around: Around) {
  if (!app.isPackaged) { await shell.openExternal(PAGE); return }
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.logger = null
  const found = await autoUpdater.checkForUpdates()
  if (!found?.isUpdateAvailable) {
    await dialog.showMessageBox({ message: `${APP_NAME} ${app.getVersion()} is the newest version.` })
    return
  }
  const itself = canInstall()
  const first = await dialog.showMessageBox({
    message: `${APP_NAME} ${found.updateInfo.version} is out.`,
    detail: itself
      ? `You have ${app.getVersion()}. ${APP_NAME} asks again before it restarts.`
      : `You have ${app.getVersion()}. Download the new version and install it over this one. Your data stays.`,
    buttons: [itself ? 'Download' : 'Open the download page', 'Later'],
    cancelId: 1,
  })
  if (first.response !== 0) return
  if (!itself) { await shell.openExternal(PAGE); return }

  const told = (p: { percent: number }) => around.progress(p.percent / 100)
  autoUpdater.on('download-progress', told)
  around.progress(0)
  try { await autoUpdater.downloadUpdate() } finally { autoUpdater.off('download-progress', told) }
  around.progress(null)

  const busy = around.busy()
  const second = await dialog.showMessageBox({
    type: busy ? 'warning' : 'info',
    message: `${APP_NAME} ${found.updateInfo.version} is ready.`,
    detail: busy
      ? `Right now ${busy}. Restarting stops that.`
      : `${APP_NAME} closes, installs it and starts again.`,
    buttons: [busy ? 'Restart anyway' : 'Restart now', 'Later'],
    defaultId: busy ? 1 : 0,
    cancelId: 1,
  })
  if (second.response !== 0) return
  await around.prepareToQuit()
  try {
    // (the app ends here. Only when that fails does this end: the updater says so by an event and nothing else)
    await new Promise<never>((_, reject) => {
      autoUpdater.once('error', reject)
      autoUpdater.quitAndInstall(true, true)
    })
  } catch (e) {
    around.stayed()
    throw e
  }
}
