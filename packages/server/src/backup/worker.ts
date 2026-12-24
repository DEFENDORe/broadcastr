// Backup thread: copies, packs and unpacks away from the main thread, which is busy with streams.

import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import {
  clearHalves, makeBackup, prune, unpack, writeWhole, isDamaged, type BackupFile, type BackupKind,
} from './file'

export type BackupJob =
  | { job: 'make', dbPath: string, dir: string, tmpDir: string, kind: BackupKind, copyDir?: string }
  | { job: 'unpack', file: string, to: string }
export type BackupDone =
  | { ok: true, made?: BackupFile, copyError?: string }
  | { ok: false, error: string, damaged: boolean }

function run (j: BackupJob): BackupDone {
  if (j.job === 'unpack') { unpack(j.file, j.to); return { ok: true } }
  const made = makeBackup(j.dbPath, j.dir, j.tmpDir, j.kind)
  prune(j.dir, made.serverId)
  if (!j.copyDir) return { ok: true, made }
  // The second folder may be on a drive that isn't there tonight: the backup itself has been made
  try {
    mkdirSync(j.copyDir, { recursive: true })
    // (here and not when the server starts: a drive that doesn't answer would hold everything up)
    clearHalves(j.copyDir, made.serverId)
    writeWhole(join(j.copyDir, made.name), readFileSync(join(j.dir, made.name)))
    prune(j.copyDir, made.serverId)
    return { ok: true, made }
  } catch (e) { return { ok: true, made, copyError: (e as Error).message } }
}

let answer: BackupDone
try {
  answer = run(workerData as BackupJob)
} catch (e) {
  answer = { ok: false, error: (e as Error).message, damaged: isDamaged(e) }
}
parentPort!.postMessage(answer)
