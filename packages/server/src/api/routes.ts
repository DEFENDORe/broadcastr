// Every HTTP endpoint under /api/, one file per area in routes/. Thin handlers: the work happens
// in the services. (The Xtream Codes, HDHomeRun and playlist addresses other apps use are in outputs.ts.)
//
// The areas are added in this order, and within one router the first matching pattern wins.

import type { App } from '../app'
import type { Router } from '../http/router'
import { makeApi, type Services } from './routes/context'
import { signInRoutes } from './routes/signin'
import { sourceRoutes } from './routes/sources'
import { browseRoutes } from './routes/browse'
import { userDataRoutes } from './routes/userdata'
import { myGroupRoutes } from './routes/myGroups'
import { artRoutes } from './routes/art'
import { playbackRoutes } from './routes/playback'
import { tunerRoutes } from './routes/tuners'
import { stillRoutes } from './routes/stills'
import { appRoutes } from './routes/apps'
import { hlsRoutes } from './routes/hls'
import { recordingRoutes } from './routes/recordings'
import { libraryRoutes } from './routes/library'
import { castRoutes } from './routes/cast'
import { deviceRoutes } from './routes/devices'
import { adminRoutes } from './routes/admin'
import { remoteRoutes } from './routes/remote'

export function routes (app: App, s: Services): Router {
  const api = makeApi(app, s)
  signInRoutes(api)
  sourceRoutes(api)
  browseRoutes(api)
  userDataRoutes(api)
  myGroupRoutes(api)
  artRoutes(api)
  playbackRoutes(api)
  tunerRoutes(api)
  stillRoutes(api)
  appRoutes(api)
  hlsRoutes(api)
  recordingRoutes(api)
  libraryRoutes(api)
  deviceRoutes(api)
  castRoutes(api)
  adminRoutes(api)
  remoteRoutes(api)
  return api.r
}
