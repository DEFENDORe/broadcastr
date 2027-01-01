// Settings: how the app looks, what it shows, the guide, and the app this page runs in.

import { channelOrder, setChannelOrder, type ChannelOrder } from '../../data/channelOrder'
import { setStartsLive, startsLive } from '../../app/startLive'
import { useEffect, useState } from 'react'
import { tvScreen, shell } from '../../shell/shell'
import { chooseWebSize, hasWebSize, webSize, type WebSize } from '../../shell/webSize'
import { useSticky } from '../../lib/hooks'
import { useStore } from '../../lib/store'
import { couchStore, chooseCouch, type CouchChoice } from '../../input/couch'
import { giveBackScreen } from '../../app/couchScreen'
import { bump, useSettings } from '../../app/state'
import { chooseTheme, useThemeChoice, type ThemeChoice } from '../../app/theme'
import { updateSettings } from '../../app/actions'
import { lightStore, chooseLight, type LightChoice } from '../../lib/light'
import { GuideLooks } from './GuideLooks'
import { ThisApp } from './ThisApp'
import { Row, Group, Toggle } from './parts'

const THEMES: [ThemeChoice, string][] = [['auto', 'Match device'], ['dark', 'Dark'], ['light', 'Light']]

function ThemeRow () {
  const choice = useThemeChoice()
  return (
    <Row label="Theme" scope="device" hint={shell?.tv ? undefined : 'Match device: light or dark as the device itself is.'}>
      <div className="seg small">
        {/* (a TV's own setting is about its menus: there it is one of the two) */}
        {THEMES.filter(([id]) => id !== 'auto' || !shell?.tv).map(([id, label]) => (
          <button
            key={id} aria-pressed={choice === id} className={choice === id ? 'on' : ''} onClick={() => chooseTheme(id)}
          >
            {label}
          </button>
        ))}
      </div>
    </Row>
  )
}

/** On a TV: how large everything is drawn (tv.html does the drawing and reads this choice) */
function TvSize () {
  const [size, setSize] = useSticky<string>('tv.size', 'auto', true)
  useEffect(() => { tvScreen?.fit() }, [size])
  const { width, height } = tvScreen!.screen()
  return (
    <Row
      label="Size on this screen"
      scope="device"
      hint={`Automatic suits most TVs. This screen is ${width} × ${height}.`}
    >
      <select value={size} onChange={(e) => setSize(e.target.value)} aria-label="Size on this screen"
        title="How large everything is drawn. Smaller fits more channels and posters on the screen.">
        <option value="smallest">Smallest</option>
        <option value="small">Small</option>
        <option value="auto">Automatic</option>
        <option value="large">Large</option>
        <option value="largest">Largest</option>
      </select>
    </Row>
  )
}

/** A browser on a computer: its TV layout, by so much more or less than the browser draws by itself (webSize.ts) */
function WebSizeRow () {
  const [size, setSize] = useState(webSize)
  return (
    <Row
      label="Size of the TV layout"
      scope="device"
      hint="How large the TV layout is drawn in this browser. Changing to or from the browser’s own starts the page again."
    >
      <select
        value={size}
        onChange={(e) => { setSize(e.target.value as WebSize); chooseWebSize(e.target.value as WebSize) }}
        aria-label="Size of the TV layout"
        title="Smaller fits more channels and posters in the window; larger reads better from further away."
      >
        <option value="smallest">Smallest</option>
        <option value="small">Small</option>
        <option value="auto">The browser’s own</option>
        <option value="tv">As on a TV</option>
        <option value="large">Large</option>
        <option value="largest">Largest</option>
      </select>
    </Row>
  )
}

/** Computers: when the layout for a TV and a controller shows (a TV app always has it) */
function CouchRow () {
  const choice = useStore(couchStore, (s) => s.choice)
  return (
    <Row
      label="TV layout"
      scope="device"
      hint="Larger and simpler, for a controller and a screen across the room. Automatic shows it when you pick up a controller, or also when you move around with the arrow keys, and puts it away when you move the mouse. It fills the whole screen. The T key turns it on and off whenever you like."
    >
      <select
        value={choice}
        onChange={(e) => { chooseCouch(e.target.value as CouchChoice); giveBackScreen() }}
        aria-label="TV layout"
      >
        <option value="auto">Automatic: with a controller</option>
        <option value="keys">Automatic: with a controller or the keyboard</option>
        <option value="on">Always on</option>
        <option value="off">Off</option>
      </select>
    </Row>
  )
}

/** A to Z, or as the lineup has them: a phone and a TV may want different ones */
function OrderRow () {
  const [order, setOrder] = useState(channelOrder)
  return (
    <Row label="Channel order" scope="device" hint="As the lineup has them (your provider’s order, or the admin’s), or by name.">
      <select
        value={order}
        onChange={(e) => {
          setChannelOrder(e.target.value as ChannelOrder)
          setOrder(e.target.value as ChannelOrder)
          bump(['channels'])
        }}
        aria-label="Order of the channels"
      >
        <option value="provider">The lineup’s order</option>
        <option value="name">A to Z</option>
      </select>
    </Row>
  )
}

/** A device that is there for television starts where it left off (app/startLive.ts) */
function StartRow () {
  const [on, setOn] = useState(startsLive)
  return (
    <Row
      label="Start on the last channel"
      scope="device"
      hint="When the app opens, the channel you watched last plays at once, as on a TV that is switched on, unless nothing was playing on this device when you left. A browser may wait for a first click before it plays sound."
    >
      <Toggle label="Start on the last channel" checked={on} onChange={(v) => { setStartsLive(v); setOn(v) }} />
    </Row>
  )
}

/** For cheap TV boxes and old phones: less to draw, less to keep (lib/light.ts) */
function LightRow () {
  const { on, choice } = useStore(lightStore, (s) => s)
  return (
    <Row
      label="Simple graphics"
      scope="device"
      hint={'For a slow TV box or an old phone: nothing slides or fades, pictures are smaller, and less is kept in '
        + `memory. Automatic turns it on only where it helps${choice === 'auto' ? `, and it is ${on ? 'on' : 'off'} here` : ''}.`}
    >
      <select value={choice} onChange={(e) => chooseLight(e.target.value as LightChoice)} aria-label="Simple graphics">
        <option value="auto">Automatic</option>
        <option value="on">On</option>
        <option value="off">Off</option>
      </select>
    </Row>
  )
}

export function GeneralSettings () {
  const s = useSettings((x) => x)
  return (
    <>
      <Group title="Appearance">
        <ThemeRow />
        {tvScreen && !tvScreen.web && <TvSize />}
        {!shell?.tv && <CouchRow />}
        {hasWebSize() && <WebSizeRow />}
        <LightRow />
        <StartRow />
      </Group>
      <Group title="What is shown">
        <OrderRow />
        <Row
          label="Home page"
          hint="What you were watching, your channels and what is on them, new episodes, what is coming up and today's games, on one page. Turned off, it isn't in the menu."
        >
          <Toggle label="Home page" checked={s.showHome} onChange={(v) => updateSettings({ showHome: v })} />
        </Row>
        <Row
          label="Browse Movies and Series"
          hint="Movies and Series as rows of what is popular, new, on each streaming service and of each genre, of the titles you have, with a switch to the list of categories. Off: by category only. It needs TMDB turned on (Posters & details)."
        >
          <Toggle
            label="Browse Movies and Series" checked={s.showPicks}
            onChange={(v) => updateSettings({ showPicks: v })}
          />
        </Row>
        {s.showHome && (
          <Row
            label="Recommended on Home"
            hint="What is popular and new this week, of the titles you have, as two rows."
          >
            <Toggle
              label="Recommended on Home"
              checked={s.homePicks}
              onChange={(v) => updateSettings({ homePicks: v })}
            />
          </Row>
        )}
        <Row
          label="Hide adult categories"
          hint="Leaves out the groups a provider marks as adult, in Live TV, Movies and Series."
        >
          <Toggle
            label="Hide adult categories"
            checked={s.hideAdult}
            onChange={(v) => updateSettings({ hideAdult: v })}
          />
        </Row>
      </Group>
      <Group title="TV guide">
        <GuideLooks />
      </Group>
      <ThisApp />
    </>
  )
}
