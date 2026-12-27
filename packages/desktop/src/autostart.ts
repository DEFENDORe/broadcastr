// Starting with the computer.

import { join } from 'node:path'
import { existsSync, unlinkSync, mkdirSync, writeFileSync } from 'node:fs'
import { app } from 'electron'
import { APP_NAME } from './common'

// Electron handles this on Windows and macOS; Linux desktops use an XDG autostart entry
// (on Windows an entry is only found again by the arguments it was made with)
const HIDDEN = { args: ['--hidden'] }
const autostartFile = () => join(app.getPath('appData'), 'autostart', 'broadcastr.desktop')
export function openAtLogin () {
  return process.platform === 'linux' ? existsSync(autostartFile()) : app.getLoginItemSettings(HIDDEN).openAtLogin
}
export function setOpenAtLogin (on: boolean) {
  if (process.platform !== 'linux') { app.setLoginItemSettings({ openAtLogin: on, ...HIDDEN }); return }
  if (!on) {
    try { unlinkSync(autostartFile()) } catch {}
    return
  }
  const exec = process.env.APPIMAGE || process.execPath
  mkdirSync(join(app.getPath('appData'), 'autostart'), { recursive: true })
  writeFileSync(
    autostartFile(),
    `[Desktop Entry]\nType=Application\nName=${APP_NAME}\nExec="${exec}" --hidden\nX-GNOME-Autostart-enabled=true\n`
  )
}
