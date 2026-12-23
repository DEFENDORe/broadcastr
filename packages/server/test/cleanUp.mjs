// Takes away what a test made, once the server it started has stopped. Told to stop, a server still puts its things
// in order, and its ffmpeg may write one more file: taking the folder away meanwhile failed now and then.

import { rmSync } from 'node:fs'

/** Stops the server (if it was started), waits until it is gone, and deletes its folder (if it was made) */
export async function cleanUp (server, dir) {
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const gone = new Promise((resolve) => server.once('exit', resolve))
    server.kill()
    const late = setTimeout(() => server.kill('SIGKILL'), 10_000)
    await gone
    clearTimeout(late)
  }
  if (!dir) return
  // (a folder left behind in the system's temporary one is no reason for a test to fail)
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* ignore */ }
}
