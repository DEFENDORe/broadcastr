// Keeps a fault in one part of the app to that part. Without it React takes everything off the screen when a page
// can't be drawn, what plays included, and a TV shows nothing at all until somebody starts the app again.

import { Component, type ReactNode } from 'react'
import { post } from '../backend/http'
import { playerStore } from '../player/state'
import { outdated } from './freshPage'
import { retryViews } from './lazyView'

interface Props {
  /** Which part this is, for the server's log */
  what: string
  /** It lies over the page, so what is said in its place does too */
  over?: boolean
  /** Puts this part away */
  close?: () => void
  children: ReactNode
}

export class Guarded extends Component<Props, { broken: boolean }> {
  override state = { broken: false }

  static getDerivedStateFromError () { return { broken: true } }

  override componentDidCatch (e: unknown) {
    const detail = `${this.props.what}: ${e instanceof Error ? e.message : String(e)}`
    void post('/api/play/problem', { what: 'could not draw a part of itself', detail, kind: 'page' })
      .catch(() => undefined)
    // The server has been updated since this page was opened, and a part it hadn't loaded yet is gone
    if (outdated() && !playerStore.get().item) location.reload()
  }

  // (the next time this part is needed it is tried afresh, whichever way somebody left it)
  override componentWillUnmount () { if (this.state.broken) retryViews() }

  private again = () => {
    if (outdated()) { location.reload(); return }
    retryViews()
    this.setState({ broken: false })
  }

  override render () {
    if (!this.state.broken) return this.props.children
    const { over, close } = this.props
    const said = (
      <div className="empty-card broken" role="alert" data-nav-scope={over || undefined}>
        <b>Something went wrong here</b>
        <p>The rest of the app still works. If it happens again, the server's log says what it was.</p>
        <div className="broken-do">
          <button className="btn primary" onClick={this.again}>Try again</button>
          {close && (
            <button className="btn" onClick={() => { close(); this.setState({ broken: false }) }}>Close</button>
          )}
        </div>
      </div>
    )
    return over ? <div className="dialog-backdrop">{said}</div> : said
  }
}
