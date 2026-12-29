// Admin only: server settings, ffmpeg, Activity (what is playing, logs, system charts), stopping streams.

import os from 'node:os'
import { existsSync as fileExists, createReadStream as readStream, statSync as fileStat } from 'node:fs'
import { stat } from 'node:fs/promises'
import { VERSION } from '../../app'
import type { ServerSettings } from '@broadcastr/core/serverSettings'
import { sumUp } from '../../data/playLog'
import { problemReport } from '../../data/report'
import { fitFor } from '../../data/parental'
import { keyIncluded } from '../../data/tmdbKey'
import { HttpError } from '../../http/router'
import { chipReads } from '../../stream/chip'
import { hwStatus } from '../../stream/hardware'
import { ff, running as ffRunning, finished as ffFinished, jobOutput } from '../../stream/ffmpeg'
import type { Api } from './context'

export function adminRoutes ({ r, app, s, me, isAdmin, fromHome, maySet, unlockKey }: Api) {
  const ffInfo = () => {
    const f = ff()
    const chip = chipReads(app.settings)
    return {
      ok: f.ok,
      probeOk: f.probeOk,
      version: f.version,
      path: f.ffmpeg,
      probePath: f.ffprobe,
      tried: f.tried,
      hw: [...f.encoders].filter((e) => /h264_(vaapi|nvenc|qsv|videotoolbox|amf)/.test(e)),
      hwStatus: hwStatus(app.settings.vaapiDevice),
      // What the chosen graphics chip decodes as well (not there until that has been tried out)
      hwReads: chip.done ? [...chip.reads] : undefined,
    }
  }
  r.post(
    '/api/admin/ffmpeg/recheck',
    (ctx) => {
      app.recheckFfmpeg()
      app.changed(['serverSettings'])
      return ctx.json(ffInfo())
    },
    'admin'
  )
  r.get(
    '/api/admin/settings',
    (ctx) =>
      ctx.json({
        ...app.settings,
        tmdbIncluded: keyIncluded,
        ffmpeg: ffInfo(),
        dataDir: app.paths.data,
        defaultRecordingsDir: app.paths.recordings,
      }),
    'admin'
  )
  r.patch('/api/admin/settings', async (ctx) => {
    const b = await ctx.body<Partial<ServerSettings>>()
    maySet(ctx, b)
    // (a folder that isn't there, or a drive that isn't plugged in, would be found out by the first recording)
    const to = b.recordingsDir
    if (to && to !== app.settings.recordingsDir && !(await stat(to).catch(() => undefined))?.isDirectory()) {
      throw new HttpError(400, 'There is no such folder on the server.')
    }
    return ctx.json(app.updateSettings(b))
  }, 'admin')
  r.get('/api/admin/update', (ctx) => ctx.json(s.updates.state()), 'admin')
  r.post('/api/admin/update/check', async (ctx) => ctx.json(await s.updates.check()), 'admin')
  // Backups. They hold sign-ins and provider logins, so there is no address that hands one out.
  r.get(
    '/api/admin/backups',
    (ctx) => ctx.json({ ...s.backups.status(), recording: s.recorder.activeAll().length }),
    'admin'
  )
  r.post(
    '/api/admin/backups',
    async (ctx) => { await s.backups.make('manual'); return ctx.json({ ok: true }) },
    'admin'
  )
  r.post('/api/admin/backups/restore', async (ctx) => {
    fromHome(ctx, 'Putting a backup back')
    await s.backups.restore(String((await ctx.body<{ name: string }>()).name ?? ''))
    return ctx.json({ ok: true })
  }, 'admin')
  // What's playing right now. Everyone sees which channels are on (so they can join one when the
  // provider is full); admins also see who, the movies being streamed, ffmpeg jobs and the server.
  r.get('/api/now', (ctx) => {
    const admin = isAdmin(ctx)
    const tuners = s.tuners.info()
    const sources = app.sources().filter((src) => src.enabled !== false).map((src) => {
      // what the provider allows: set by hand, from the account, or learned when it refused one
      const limit = app.limiter.limitFor(src.id) || 0
      const inUse = app.limiter.inUse(src.id)
      const films = [...s.vod.watching.all.values()].filter((x) =>
        x.sourceId === src.id && x.open > 0 && !!ctx.device && x.device === ctx.device)
      // (what gives way to anybody, such as a programme being saved from the archive, makes no full provider)
      return {
        id: src.id,
        name: src.name,
        limit,
        inUse,
        full: !!limit && inUse >= limit && !s.tuners.isSpare(src.id),
        // Those that end by themselves when this device asks for a channel: they are in nobody's way
        yours: s.tuners.letGoFor(src.id, ctx.device, s.remotes.following(ctx.device)) + films.length,
        ...(admin ? { users: app.limiter.users(src.id) } : {}),
      }
    })
    // (the names of those this profile may watch; how many streams are in use, above, counts them all)
    const maySee = (channelId: string) => {
      const ch = s.queries.channel(channelId)
      return !!ch && fitFor(me(ctx), ch) && (!s.parental.channelLocked(ch) || s.parental.isUnlocked(unlockKey(ctx)))
    }
    const shown = tuners.filter((t) => t.profile === 'original' && (admin || maySee(t.channelId)))
    const channels = shown.map((t) => ({
      channelId: t.channelId,
      name: t.channelName,
      sourceId: t.sourceId,
      viewers: t.viewers,
      recording: t.recordings > 0,
    }))
    const base = { channels, sources }
    if (!admin) return ctx.json(base)
    return ctx.json({
      ...base,
      tuners,
      sessions: [...s.vod.watching.all.values()],
      ffmpeg: [...ffRunning.values()],
      ffmpegRecent: ffFinished.slice(0, 15),
      recordings: s.recorder.activeAll(),
      clients: app.events.count,
      uptime: process.uptime(),
      memory: process.memoryUsage().rss,
      load: os.loadavg()[0],
      cpus: os.cpus().length,
    })
  })
  // Logs: the latest messages (Activity → Server log) and the whole file to download
  // ffmpeg's own output for one job (Activity → "Show ffmpeg output")
  r.get('/api/admin/ffmpeg/:id/output', (ctx) => {
    const lines = jobOutput(Number(ctx.params.id))
    if (!lines) throw new HttpError(404, 'That ffmpeg job has gone (only recent jobs are kept).')
    return ctx.json({ lines, running: ffRunning.has(Number(ctx.params.id)) })
  }, 'admin')
  r.get('/api/admin/logs', (ctx) => {
    const level = ctx.query.get('level')
    const since = Number(ctx.query.get('since')) || 0
    let lines = app.logLines.filter((l) => l.t > since)
    if (level === 'warn') lines = lines.filter((l) => l.level !== 'info')
    else if (level === 'error') lines = lines.filter((l) => l.level === 'error')
    return ctx.json(lines.slice(-Math.min(2000, Number(ctx.query.get('tail')) || 500)))
  }, 'admin')
  r.get('/api/admin/logs/download', (ctx) => {
    const files = [app.logFile + '.1', app.logFile].filter((f) => fileExists(f))
    ctx.res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="broadcastr-log-${new Date().toISOString().slice(0, 10)}.txt"`,
      'cache-control': 'no-store',
    })
    const header = `broadcastr ${VERSION} · ${process.platform} ${process.arch} · Node ${process.versions.node} · ffmpeg ${ff().version ?? 'not found'} (${ff().ffmpeg})\n`
      + `log files: ${files.map((f) => `${f} (${Math.round(fileStat(f).size / 1024)} KB)`).join(', ') || 'none'}\n\n`
    ctx.res.write(header)
    const next = () => {
      const f = files.shift()
      if (!f) { ctx.res.end(); return }
      const rs = readStream(f)
      rs.on('end', next)
      rs.on('error', next)
      rs.pipe(ctx.res, { end: false })
    }
    next()
  }, 'admin')
  // How playing went lately, for each device; and a report to hand on, with what is private taken out of it
  r.get('/api/admin/playback', (ctx) => ctx.json(sumUp(s.playLog.last(7)).map((p) => ({
    ...p, device: (p.device && s.devices.brief(p.device)?.name) || 'A device that has gone',
  }))), 'admin')
  r.get('/api/admin/report', (ctx) => {
    const text = problemReport(app, { ...s, limiter: app.limiter })
    ctx.res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="broadcastr-report-${new Date().toISOString().slice(0, 10)}.txt"`,
      'cache-control': 'no-store',
    })
    ctx.res.end(text)
  }, 'admin')
  // Activity → Server: how the computer is doing. ?since=<time> returns only newer samples.
  r.get('/api/admin/system', (ctx) => {
    s.system.watch()
    const since = Number(ctx.query.get('since')) || 0
    const f = ff()
    const hw = app.settings.hwaccel
    return ctx.json({
      samples: s.system.since(since),
      info: since ? undefined : {
        ...s.system.info(),
        version: VERSION,
        ffmpeg: f.ok ? f.version ?? 'found' : null,
        encoder: hw === 'none'
          ? 'Processor (software)'
          : ({
            vaapi: 'VAAPI',
            nvenc: 'NVIDIA NVENC',
            qsv: 'Intel Quick Sync',
            videotoolbox: 'VideoToolbox',
            amf: 'AMD AMF',
          } as Record<string, string>)[hw]
            ?? hw,
      },
      ffmpeg: [...ffRunning.values()].map((j) => ({
        id: j.id,
        label: j.label,
        kind: j.kind,
        video: j.video,
        speed: j.stats.speed,
        fps: j.stats.fps,
      })),
      clients: app.events.count,
    })
  }, 'admin')
  r.post(
    '/api/admin/tuners/:id/stop',
    (ctx) => { s.tuners.stop(ctx.params.id, me(ctx).name); return ctx.json({ ok: true }) },
    'admin'
  )
  r.post(
    '/api/admin/sessions/:id/stop',
    (ctx) => { s.vod.watching.stopSession(ctx.params.id, me(ctx).name); return ctx.json({ ok: true }) },
    'admin'
  )
}
