// What every part of the desktop app goes by.

import { lanAddresses } from '../../server/src/net/lan'

/** The app's name everywhere the system shows it (menu bar, Dock, taskbar, window titles) */
export const APP_NAME = 'Broadcastr'
export const DEFAULT_PORT = 7700
export const DISCOVERY_PORT = 7709

// Home Wi-Fi/Ethernet first, VPN and virtual networks last (shared with the server)
export const lanUrls = (port: number) => lanAddresses().map((ip) => `http://${ip}:${port}`)
