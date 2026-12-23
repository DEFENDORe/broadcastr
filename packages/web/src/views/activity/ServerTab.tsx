// Activity → Server (admins): live charts of the computer running the server, and the details
// worth knowing when something is slow. Also the summary strip at the top of the Now tab.

import { useState } from 'react'
import { useSystem, fmtMem, gpuOf, type Sample } from '../../data/system'
import { TimeChart, Sparkline, type Series } from '../../ui/TimeChart'
import { Icon } from '../../ui/Icon'
import { fmtDuration } from '@broadcastr/core/lib/util'

const C = { all: 'var(--viz-1)', app: 'var(--viz-2)', up: 'var(--viz-3)' }

/** Bits a second (how network speeds are usually given), from bytes a second */
const bits = (b: number | undefined) => b === undefined ? undefined : b * 8
const fmtBits = (v: number) =>
  v < 1e3 ? `${Math.round(v)} bit/s`
    : v < 1e6 ? `${+(v / 1e3).toFixed(v < 1e4 ? 1 : 0)} kbit/s`
    : v < 1e9 ? `${+(v / 1e6).toFixed(v < 1e7 ? 1 : 0)} Mbit/s`
    : `${+(v / 1e9).toFixed(2)} Gbit/s`
const fmtPct = (v: number) => `${Math.round(v)}%`
const fmtUp = (sec: number) =>
  sec >= 86400 ? `${Math.floor(sec / 86400)} d ${Math.floor((sec % 86400) / 3600)} h`
    : sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.floor((sec % 3600) / 60)} min`
    : fmtDuration(sec)

const SPANS = [{ label: '5 min', ms: 5 * 60_000 }, { label: '15 min', ms: 15 * 60_000 }]

export function ServerTab () {
  const { samples, info, ffmpeg, clients, error } = useSystem((s) => s)
  const [span, setSpan] = useState(SPANS[0].ms)
  const last = samples[samples.length - 1] as Sample | undefined
  const times = samples.map((s) => s.t)
  const gpu = gpuOf(last)
  const gpuNames = [...new Set(samples.flatMap((s) => (s.gpu ?? []).map((g) => g.name)))]

  if (!last) {
    return (
      <div className="empty-card">
        {error ? <p className="error-text">{error}</p> : <p className="muted">Measuring…</p>}
      </div>
    )
  }

  return (
    <div className="server-tab">
      {info && (
        <div className="srv-host">
          <div className="srv-host-ico"><Icon name="server" size={22} /></div>
          <div className="srv-host-main">
            <div className="srv-host-name">{info.hostname}</div>
            <div className="muted small">
              {info.os} · {info.arch} · {info.cpuModel} · {info.cores} cores · {fmtMem(info.memTotal)}
            </div>
          </div>
          <div className="srv-host-up">
            <span className="muted small">Server running</span>
            <b>{fmtUp(info.serverUptime)}</b>
          </div>
        </div>
      )}

      <div className="srv-head">
        <h2>Last {SPANS.find((s) => s.ms === span)?.label}</h2>
        <div className="seg small" role="tablist" aria-label="Time span">
          {SPANS.map((s) => (
            <button
              key={s.ms}
              role="tab"
              aria-selected={span === s.ms}
              className={span === s.ms ? 'on' : ''}
              onClick={() => setSpan(s.ms)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="srv-grid">
        <ChartCard
          icon="cpu"
          title="Processor"
          big={fmtPct(last.cpu)}
          sub={info?.platform === 'win32' ? `${info.cores} cores` : `Load average ${last.load}`}
          legend={[
            { name: 'Whole computer', color: C.all, value: fmtPct(last.cpu) },
            { name: 'Broadcastr and ffmpeg', color: C.app, value: fmtPct(last.cpuApp) },
          ]}
        >
          <TimeChart times={times} span={span} max={100} format={fmtPct} label="Processor use over time"
            series={[
              { name: 'Whole computer', color: C.all, values: samples.map((s) => s.cpu), area: true },
              { name: 'Broadcastr', color: C.app, values: samples.map((s) => s.cpuApp) },
            ]} />
        </ChartCard>

        <ChartCard
          icon="memory"
          title="Memory"
          big={fmtPct(last.memUsed / last.memTotal * 100)}
          sub={`${fmtMem(last.memUsed)} of ${fmtMem(last.memTotal)} in use`}
          legend={[
            { name: 'Whole computer', color: C.all, value: fmtMem(last.memUsed) },
            { name: 'Broadcastr and ffmpeg', color: C.app, value: fmtMem(last.memApp) },
          ]}
        >
          <TimeChart times={times} span={span} max={100} format={fmtPct} label="Memory use over time"
            series={[
              {
                name: 'Whole computer',
                color: C.all,
                values: samples.map((s) => s.memUsed / s.memTotal * 100),
                area: true,
              },
              { name: 'Broadcastr', color: C.app, values: samples.map((s) => s.memApp / s.memTotal * 100) },
            ]} />
        </ChartCard>

        <ChartCard
          icon="network"
          title="Network"
          big={last.netIn !== undefined ? fmtBits(bits(last.netIn)!) : fmtBits(bits(last.appIn)!)}
          sub={last.netIn !== undefined ? `down · ${fmtBits(bits(last.netOut)!)} up` : 'from providers'}
          legend={[
            ...(last.netIn !== undefined
              ? [
                { name: 'Download', color: C.all, value: fmtBits(bits(last.netIn)!) },
                { name: 'Upload (to your devices)', color: C.up, value: fmtBits(bits(last.netOut)!) },
              ]
              : []),
            { name: 'Live TV from providers', color: C.app, value: fmtBits(bits(last.appIn)!), dashed: true },
          ]}
        >
          <TimeChart times={times} span={span} format={fmtBits} label="Network traffic over time"
            series={[
              ...(last.netIn !== undefined
                ? [
                  { name: 'Download', color: C.all, values: samples.map((s) => bits(s.netIn)), area: true },
                  { name: 'Upload', color: C.up, values: samples.map((s) => bits(s.netOut)) },
                ] as Series[]
                : []),
              { name: 'From providers', color: C.app, values: samples.map((s) => bits(s.appIn)), dashed: true },
            ]} />
        </ChartCard>

        {gpu
          ? (
            <ChartCard icon="gpu" title={gpuNames.length > 1 ? 'Graphics' : gpu.name} big={fmtPct(gpu.busy ?? 0)}
              sub={[
                info?.encoder ? `Video encoder setting: ${info.encoder}` : '',
                gpu.temp !== undefined ? `${gpu.temp} °C` : '',
                gpu.memUsed !== undefined && gpu.memTotal ? `${fmtMem(gpu.memUsed)} of ${fmtMem(gpu.memTotal)}` : '',
              ].filter(Boolean).join(' · ')}
              legend={[
                { name: 'Busy', color: C.all, value: fmtPct(gpu.busy ?? 0) },
                ...(gpu.encoder !== undefined
                  ? [{ name: 'Video encoder', color: C.app, value: fmtPct(gpu.encoder) }]
                  : []),
              ]}>
              <TimeChart times={times} span={span} max={100} format={fmtPct} label="Graphics use over time"
                series={[
                  { name: 'Busy', color: C.all, values: samples.map((s) => gpuOf(s)?.busy), area: true },
                  ...(gpu.encoder !== undefined
                    ? [{ name: 'Video encoder', color: C.app, values: samples.map((s) => gpuOf(s)?.encoder) }]
                    : []),
                ]} />
            </ChartCard>
            )
          : (
            <section className="srv-card srv-card-empty">
              <div className="srv-card-head">
                <span className="srv-card-ico"><Icon name="gpu" size={18} /></span>
                <h3>Graphics</h3>
              </div>
              <p className="muted">No graphics card figures on this computer.</p>
              <p className="muted small">
                Video encoder setting: <b>{info?.encoder ?? '–'}</b>
                . When converting video, the speed of each ffmpeg job (below) shows whether it keeps up: 1× or
                more is fine.
              </p>
            </section>
            )}
      </div>

      <div className="srv-cols">
        <section className="srv-card">
          <div className="srv-card-head">
            <span className="srv-card-ico"><Icon name="sliders" size={18} /></span>
            <h3>ffmpeg now</h3>
            <span className="muted small grow-right">
              {ffmpeg.length ? `${ffmpeg.length} running` : 'nothing running'}
            </span>
          </div>
          {!ffmpeg.length && <p className="muted small">Nothing is being converted or recorded right now.</p>}
          {ffmpeg.map((f) => (
            <div key={f.id} className="srv-ff">
              <div className="srv-ff-main"><b>{f.label}</b><span className="muted small">{f.video}</span></div>
              <SpeedBadge speed={f.speed} />
            </div>
          ))}
        </section>

        <section className="srv-card">
          <div className="srv-card-head">
            <span className="srv-card-ico"><Icon name="disk" size={18} /></span>
            <h3>Storage</h3>
          </div>
          {info?.disks.map((d) => {
            const used = 1 - d.free / d.total
            return (
              <div key={d.path} className="srv-disk">
                <div className="srv-disk-top">
                  <b>{d.label}</b>
                  <span className="muted small">{fmtMem(d.free)} free of {fmtMem(d.total)}</span>
                </div>
                <div className={'srv-meter' + (used > 0.9 ? ' bad' : used > 0.8 ? ' warn' : '')}>
                  <span style={{ width: `${used * 100}%` }} />
                </div>
                <div className="muted small srv-path" title={d.path}>{d.path}</div>
              </div>
            )
          })}
        </section>

        <section className="srv-card">
          <div className="srv-card-head">
            <span className="srv-card-ico"><Icon name="gauge" size={18} /></span>
            <h3>Details</h3>
          </div>
          <dl className="srv-dl">
            <dt>Broadcastr</dt><dd>{info?.version}</dd>
            <dt>ffmpeg</dt><dd>{info?.ffmpeg ?? <span className="error-text">not found</span>}</dd>
            <dt>Video encoder</dt><dd>{info?.encoder}</dd>
            <dt>Node.js</dt><dd>{info?.node}</dd>
            <dt>Apps connected</dt><dd>{clients}</dd>
            <dt>Computer on for</dt><dd>{info ? fmtUp(info.uptime) : ''}</dd>
          </dl>
        </section>
      </div>

      {info?.notes.length
        ? (
          <div className="srv-notes">
            {info.notes.map((n) => <p key={n} className="muted small"><Icon name="info" size={13} /> {n}</p>)}
          </div>
        )
        : null}
    </div>
  )
}

function ChartCard ({ icon, title, big, sub, legend, children }: {
  icon: string
  title: string
  big: string
  sub: string
  legend: { name: string, color: string, value: string, dashed?: boolean }[]
  children: React.ReactNode
}) {
  return (
    <section className="srv-card">
      <div className="srv-card-head">
        <span className="srv-card-ico"><Icon name={icon} size={18} /></span>
        <h3>{title}</h3>
      </div>
      <div className="srv-figure"><span className="srv-big">{big}</span><span className="muted small">{sub}</span></div>
      {children}
      <div className="srv-legend">
        {legend.map((l) => (
          <span key={l.name}>
            <span
              className={'tchart-key' + (l.dashed ? ' dashed' : '')}
              style={{ background: l.dashed ? undefined : l.color, borderColor: l.color }}
            />
            {l.name}
            <b>{l.value}</b>
          </span>
        ))}
      </div>
    </section>
  )
}

/** ffmpeg's speed: 1× keeps up with playback; under that, viewers will wait */
function SpeedBadge ({ speed }: { speed?: number }) {
  if (speed === undefined) return <span className="pill">starting</span>
  const cls = speed >= 1.2 ? 'ok' : speed >= 0.98 ? 'warn' : 'bad'
  return (
    <span
      className={'pill ' + cls}
      title={speed >= 1 ? 'Keeping up' : 'Slower than playback: viewers will see it pause to load'}
    >
      {speed.toFixed(1)}
      ×
    </span>
  )
}

/** The Now tab's summary: four figures with a little history each; each opens the Server tab */
export function Vitals ({ onOpen }: { onOpen: () => void }) {
  const { samples, info } = useSystem((s) => s)
  const rec = info?.disks[0]
  const last = samples[samples.length - 1] as Sample | undefined
  const recent = samples.slice(-90)
  const gpu = gpuOf(last)
  const cards = [
    {
      icon: 'cpu',
      label: 'Processor',
      value: last ? fmtPct(last.cpu) : '–',
      sub: last ? `broadcastr ${fmtPct(last.cpuApp)}` : '',
      values: recent.map((s) => s.cpu),
      max: 100,
    },
    {
      icon: 'memory',
      label: 'Memory',
      value: last ? fmtPct(last.memUsed / last.memTotal * 100) : '–',
      sub: last ? `${fmtMem(last.memUsed)} of ${fmtMem(last.memTotal)}` : '',
      values: recent.map((s) => s.memUsed / s.memTotal * 100),
      max: 100,
    },
    last?.netIn !== undefined
      ? {
        icon: 'network',
        label: 'Network',
        value: fmtBits(bits(last.netIn)!),
        sub: `${fmtBits(bits(last.netOut)!)} up`,
        values: recent.map((s) => bits(s.netIn)),
        max: undefined,
      }
      : {
        icon: 'network',
        label: 'From providers',
        value: last ? fmtBits(bits(last.appIn)!) : '–',
        sub: 'live TV coming in',
        values: recent.map((s) => bits(s.appIn)),
        max: undefined,
      },
    gpu
      ? {
        icon: 'gpu',
        label: 'Graphics',
        value: fmtPct(gpu.busy ?? 0),
        sub: gpu.encoder !== undefined ? `encoder ${fmtPct(gpu.encoder)}` : gpu.name,
        values: recent.map((s) => gpuOf(s)?.busy),
        max: 100,
      }
      : {
        icon: 'disk',
        label: rec?.label ?? 'Storage',
        value: rec ? fmtMem(rec.free) : '–',
        sub: rec ? `free of ${fmtMem(rec.total)}` : '',
        meter: rec ? 1 - rec.free / rec.total : undefined,
      },
  ] as {
    icon: string
    label: string
    value: string
    sub: string
    values?: (number | undefined)[]
    max?: number
    meter?: number
  }[]
  return (
    <div className="vitals">
      {cards.map((c) => (
        <button key={c.label} className="vital" onClick={onOpen} title="Open the Server tab">
          <span className="vital-top"><Icon name={c.icon} size={15} />{c.label}</span>
          <span className="vital-value">{c.value}</span>
          <span className="vital-sub muted small">{c.sub}</span>
          {c.values
            ? <Sparkline values={c.values} color={C.all} max={c.max} />
            : (
              <span className={'srv-meter vital-meter'
                + ((c.meter ?? 0) > 0.9 ? ' bad' : (c.meter ?? 0) > 0.8 ? ' warn' : '')}>
                  <span style={{ width: `${(c.meter ?? 0) * 100}%` }} />
                </span>
            )}
        </button>
      ))}
    </div>
  )
}
