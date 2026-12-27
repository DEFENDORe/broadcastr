// Settings → Notifications: being told on your phone, also when broadcastr isn't open on it.

import { useEffect, useState } from 'react'
import type { NotifyKind, NotifyState } from '@broadcastr/core/types'
import { toast, useIsAdmin } from '../../app/state'
import { get, post } from '../../backend/http'
import { copyText } from '../../lib/clipboard'
import { errMsg } from '@broadcastr/core/lib/util'
import { canOpenLinks } from '../../shell/shell'
import { Icon } from '../../ui/Icon'
import { useServerSettings } from './ServerPanel'
import { ask } from '../../ui/ask'
import { Group, Row, TextInput, Toggle } from './parts'

const KINDS: Record<NotifyKind, { label: string, hint: string }> = {
  reminder: {
    label: 'A game or programme is about to start',
    hint: 'The ones you set a reminder for, five minutes before.',
  },
  failed: { label: 'A recording went wrong', hint: 'It failed, stopped early, or found no free stream.' },
  recorded: { label: 'A recording is ready', hint: 'Arrives without a sound.' },
  episode: { label: 'A series has a new episode', hint: 'The ones in your Favourites. Arrives without a sound.' },
  server: {
    label: 'The server needs you',
    hint: 'The disk is nearly full, the nightly backup failed, or the address for away from home changed.',
  },
  update: { label: 'There is a new version', hint: 'Arrives without a sound.' },
}

const IPHONE = 'https://apps.apple.com/us/app/ntfy/id1625396347'
const ANDROID = 'https://play.google.com/store/apps/details?id=io.heckel.ntfy'

/** An admin can send them through a server of their own */
function OwnServer ({ changed }: { changed: () => void }) {
  const { s, save } = useServerSettings()
  if (!s) return null
  const done = async (v: string) => {
    // (without its beginning it is still plain what is meant)
    const url = v && !/^[a-z]+:\/\//i.test(v) ? 'https://' + v : v
    if (url && !/^https?:\/\/[^/\s]+(\/\S*)?$/i.test(url)) {
      toast('That should be an address like https://ntfy.example.com', 'error')
      return false
    }
    if (!await save({ notifyServer: url })) return false
    changed()
    return true
  }
  return (
    <Row
      label="ntfy server"
      hint="For everyone on this broadcastr server. Leave blank for the free public one. If you run ntfy yourself, put its address here."
    >
      <TextInput value={s.notifyServer} placeholder="https://ntfy.sh" inputMode="url" onSave={done} />
    </Row>
  )
}

export function NotifyPanel () {
  const admin = useIsAdmin()
  const [s, setS] = useState<NotifyState | null>(null)
  const [busy, setBusy] = useState(false)
  const load = () => { get<NotifyState>('/api/notify').then(setS, (e) => toast(errMsg(e), 'error')) }
  useEffect(load, [])
  if (!s) return <div className="spinner inline" />

  const save = async (p: { on?: NotifyKind[], renew?: boolean }) => {
    try { setS(await post<NotifyState>('/api/notify', p)) } catch (e) { toast(errMsg(e), 'error') }
  }
  const test = async () => {
    setBusy(true)
    try {
      await post('/api/notify/test')
      toast('Sent. It should be on your phone in a moment.')
    } catch (e) {
      toast(errMsg(e), 'error')
    }
    setBusy(false)
    load()
  }
  const renew = async () => {
    const question = 'Make a new topic? Your phone hears nothing more until you enter the new one in the ntfy app.'
    if (await ask(question, 'Make a new one', 'danger')) await save({ renew: true })
  }
  const copy = async () => {
    if (await copyText(s.topic!)) toast('Topic copied.')
    else toast('Could not copy. Select it and copy it by hand.', 'error')
  }
  const host = s.server.replace(/^https?:\/\//, '')
  const app = (url: string, name: string) =>
    canOpenLinks ? <a href={url} target="_blank" rel="noreferrer">{name}</a> : name

  return (
    <>
      <Group title="On your phone">
        <Row
          label="Send notifications to my phone"
          hint="Through ntfy, a free app without an account or ads. For this profile; everyone can set up their own."
        >
          <Toggle
            label="Send notifications to my phone"
            checked={!!s.topic}
            onChange={(on) => void save(on ? {} : { on: [] })}
          />
        </Row>
        {s.topic && (
          <>
            <ol className="notify-steps">
              <li>
                Get the app called <b>ntfy</b> on your phone: {app(IPHONE, 'iPhone')} or {app(ANDROID, 'Android')}
                .
              </li>
              <li>
                In the app, press <b>+</b> and enter this topic
                {host === 'ntfy.sh' ? '' : <> with the server <code>{s.server}</code></>}
                :
              </li>
            </ol>
            <div className="notify-topic">
              <code>{s.topic}</code>
              <button
                className="btn ghost small"
                onClick={() => void copy()}
                title="Copy the topic, to paste it in the app"
              >
                <Icon name="copy" size={15} />
                Copy
              </button>
            </div>
            <div className="row">
              <button
                className="btn"
                disabled={busy}
                onClick={() => void test()}
                title="Send one now, to see whether it arrives"
              >
                {busy ? 'Sending…' : 'Send a test'}
              </button>
              <button
                className="btn ghost"
                onClick={() => void renew()}
                title="Use this if someone else has seen the topic. The old one stops working."
              >
                New topic
              </button>
            </div>
            {s.error && (
              <p className="backup-note"><Icon name="info" size={16} />The last one could not be sent: {s.error}</p>
            )}
            <p className="muted small">
              Messages go through {host}
              . They name the programme and the channel, never your server's address or your logins. Anyone
              who knows the topic can read them, so keep it to yourself.
            </p>
          </>
        )}
      </Group>
      {s.topic && (
        <Group title="Tell me when">
          {s.kinds.map((k) => (
            <Row key={k} label={KINDS[k].label} hint={KINDS[k].hint}>
              <Toggle
                label={KINDS[k].label}
                checked={s.on.includes(k)}
                onChange={(on) => void save({ on: on ? [...s.on, k] : s.on.filter((x) => x !== k) })}
              />
            </Row>
          ))}
        </Group>
      )}
      {admin && s.topic && <Group title="Where they go through" scope="all"><OwnServer changed={load} /></Group>}
    </>
  )
}
