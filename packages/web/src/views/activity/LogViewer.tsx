// The server's log, as it is written.

import { useState, useRef, useEffect } from 'react'
import { get } from '../../backend/http'
import { canUseFiles } from '../../shell/shell'
import { Icon } from '../../ui/Icon'
import { SearchField } from '../../ui/SearchField'

interface LogLine { t: number, level: 'info' | 'warn' | 'error', msg: string }

/** The server's log, live, with a level filter and (where files can be saved) a download for bug reports */
export function LogViewer () {
  const open = true
  const [level, setLevel] = useState<'all' | 'warn' | 'error'>('all')
  const [q, setQ] = useState('')
  const [lines, setLines] = useState<LogLine[]>([])
  const [follow, setFollow] = useState(true)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    let alive = true
    const load = () =>
      get<LogLine[]>(
        `/api/admin/logs?tail=1000${level !== 'all' ? '&level=' + level : ''}`
      ).then((l) => { if (alive) setLines(l) }).catch(() => undefined)
    void load()
    const t = setInterval(load, 3000)
    return () => { alive = false; clearInterval(t) }
  }, [open, level])
  useEffect(() => { if (follow && box.current) box.current.scrollTop = box.current.scrollHeight }, [lines, follow])
  const shown = q ? lines.filter((l) => l.msg.toLowerCase().includes(q.toLowerCase())) : lines
  const counts = {
    warn: lines.filter((l) => l.level === 'warn').length,
    error: lines.filter((l) => l.level === 'error').length,
  }
  return (
    <section className="card-section log-section">
      <div className="section-head">
        <h3>Server log</h3>
        <div className="row" style={{ margin: 0 }}>
          {canUseFiles && (
            <a
              className="btn small"
              href="/api/admin/report"
              download
              title="The log and how the server is doing, without names, addresses and titles: for a bug report"
            >
              <Icon name="download" size={14} />
              Problem report
            </a>
          )}
          {canUseFiles && (
            <a className="btn ghost small" href="/api/admin/logs/download" download>
              <Icon name="download" size={14} />
              Download log
            </a>
          )}
          {window.broadcastrDesktop && (
            <button
              title="Show the log file on this computer, for attaching to a bug report"
              className="btn ghost small"
              onClick={() => window.broadcastrDesktop!.openFolder('logs')}
            >
              <Icon name="folder" size={14} />
              Open log file
            </button>
          )}
        </div>
      </div>
      {canUseFiles && (
        <p className="muted small">
          For a bug report, use the problem report: names, addresses and what was watched are taken out of it. It can
          miss some, so read it before you share it. The log itself has all of them.
        </p>
      )}
      {open && (
        <div className="log-viewer">
          <div className="log-tools">
            <div className="seg small">
              {(['all', 'warn', 'error'] as const).map((l) => (
                <button key={l} className={level === l ? 'on' : ''} onClick={() => setLevel(l)}>
                  {l === 'all' ? 'Everything'
                    : l === 'warn' ? `Problems${counts.warn + counts.error ? ` (${counts.warn + counts.error})` : ''}`
                    : `Errors${counts.error ? ` (${counts.error})` : ''}`}
                </button>
              ))}
            </div>
            <SearchField className="grow" value={q} onChange={setQ} placeholder="Filter…" />
            <label className="check small">
              <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow
            </label>
          </div>
          <div
            className="log-lines"
            ref={box}
            tabIndex={0}
            role="log"
            aria-live="off"
            aria-label="Server log"
            data-nav-lines
            onWheel={() => setFollow(false)}
            onScroll={(e) => {
              // Scrolled up (a controller, the arrows): stay there rather than jumping to each new line
              const b = e.currentTarget
              if (b.scrollHeight - b.clientHeight - b.scrollTop > 40) setFollow(false)
            }}
          >
            {!shown.length && <div className="muted small">Nothing here.</div>}
            {shown.map((l, i) => (
              <div key={i} className={'log-line ' + l.level}>
                <span className="log-t">{new Date(l.t).toLocaleTimeString([], { hour12: false })}</span>
                <span className="log-lvl">{l.level}</span>
                <span className="log-msg">{l.msg}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
