// Gives the web client (and the server chooser page) a small, safe bridge to the desktop app.
// Nothing from Node is exposed: just these calls, each handled in main.ts.

import { contextBridge, ipcRenderer, webFrame } from 'electron'

contextBridge.exposeInMainWorld('broadcastrDesktop', {
  info: () => ipcRenderer.invoke('desktop:info'),
  set: (patch: { closeToTray?: boolean, openAtLogin?: boolean }) => ipcRenderer.invoke('desktop:set', patch),
  chooseServer: () => ipcRenderer.send('desktop:choose-server'),
  /** Looks for a new version of the app and offers to install it, in windows of the app's own */
  update: () => ipcRenderer.send('desktop:update'),
  /** The web client's TV layout draws itself larger (a sane range: the page is only trusted so far) */
  zoom: (factor: number) => { if (factor >= 0.5 && factor <= 3) webFrame.setZoomFactor(factor) },
  openFolder: (which: 'data' | 'recordings' | 'logs') => ipcRenderer.send('desktop:open-folder', which),
  /** The window was closed to the tray */
  onHidden: (fn: () => void) => { ipcRenderer.on('desktop:hidden', () => fn()) },
  /** …and is there again */
  onShown: (fn: () => void) => { ipcRenderer.on('desktop:shown', () => fn()) },
})

// Only used by the "Choose server" window
contextBridge.exposeInMainWorld('broadcastrChooser', {
  state: () => ipcRenderer.invoke('chooser:state'),
  discover: () => ipcRenderer.invoke('chooser:discover'),
  test: (url: string) => ipcRenderer.invoke('chooser:test', url),
  choose: (choice: { mode: 'local' } | { mode: 'remote', url: string }) => ipcRenderer.invoke('chooser:choose', choice),
  close: () => ipcRenderer.send('chooser:close'),
})
