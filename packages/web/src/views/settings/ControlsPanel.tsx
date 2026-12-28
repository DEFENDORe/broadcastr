// Settings: the controller and the keyboard.

import { shell } from '../../shell/shell'
import { useStore } from '../../lib/store'
import { feedbackStore, chooseFeedback, feedback, type Loudness, type Strength } from '../../input/feedback'
import { useRemote } from '../../input/mode'
import { Group, Row } from './parts'

/** What each key and controller button does (input/spatial.ts, input/gamepad.ts and app/shortcuts.ts) */
// (a console has no keyboard column, and leaves out what only a keyboard can do)
const CONTROLS: { title: string, rows: [string, string, string][] }[] = [
  { title: 'Getting around', rows: [
    ['Move', 'Arrow keys', 'D-pad or left stick'],
    ['Select', 'Enter', 'A'],
    ['Back: out of what is open, then the groups, then the side menu. The video keeps playing', 'Esc', 'B'],
    ['Next area, previous area', 'Tab, Shift+Tab', ''],
    ['Show the groups or categories; then the next or previous one', '', 'RB, LB'],
    ['Next or previous section or tab', '', 'RB, LB'],
    ['Next pane: side menu, groups, the page', 'F6, Shift+F6', 'Left, right'],
    ['Search', '', 'Y'],
    ['The TV layout, and back', 'T', ''],
    [shell?.tv ? 'What you can do with this' : 'The whole screen', '', shell?.tv ? 'X or Menu' : 'Menu'],
    ['A page up or down the list you are in', 'Page Up, Page Down', 'LT, RT'],
  ] },
  { title: 'TV guide', rows: [
    ['Watch the channel; once more for full screen', 'Enter', 'A'],
    ['What you can do with a programme', 'I', 'X'],
    ['Jump to now', 'Home', 'View'],
    ['TV layout: the groups', '←', 'Left'],
    ['TV layout: back in time', 'Hold ←', 'Hold left'],
    ['A page of channels up or down', 'Page Up, Page Down', 'LT, RT'],
    ['Go to a channel number', '0–9', ''],
  ] },
  { title: 'Typing with a controller', rows: [
    ['Open the keyboard on a text box', '', 'A'],
    ['Delete, space', '', 'X, Y'],
    ['Done, close', '', 'Menu, B'],
  ] },
  { title: 'Player', rows: [
    ['Play or pause', 'Space or K', 'Y'],
    ['Back or forward 10 seconds (full screen)', '← →', 'Left, right'],
    ['Back or forward 30 seconds (full screen)', 'J, L', 'LT, RT'],
    ['Channel up or down (live TV, full screen)', '↑ ↓', 'Up, down or LB, RB'],
    ['The list of channels over the picture (full screen)', 'C', 'Right while it is live, or A, then down'],
    ['The last channel; again to return (full screen)', 'Backspace, or 0', 'Press the right stick'],
    ['A channel by its number (full screen)', '0–9', ''],
    ['Record, favourite, details of the stream (full screen)', 'I', 'X'],
    ['Playback options (full screen)', 'O', 'Menu'],
    ["A game's score by period, scorers and numbers", '', 'The trophy button, while a game plays'],
    ['Browse while it keeps playing (full screen)', 'Esc', 'B or View'],
    ['Go to what is playing: its channel, or its movie or show page', '', 'Now playing in the side menu'],
    ['Back to full screen', 'F', 'View (not in the TV guide), or A on what is playing'],
    ['Close the video', '', shell?.tv ? 'Hold View, or B in the side menu' : 'Hold View'],
    ['Volume', '+ −  (a movie in full screen: ↑ ↓)', 'Right stick up, down'],
    ['Mute', 'M', ''],
    ['Faster, slower (not live)', '> <', ''],
    ['Show the controls (full screen)', 'Enter', 'A'],
    ['Full screen', 'F', 'A on the channel that is playing'],
    ['Picture in picture', 'P', ''],
    ['Record (live TV)', 'R', ''],
  ] },
]
/**
 * What a TV's remote does, for whoever has one in hand: it has none of a controller's buttons but the arrows, OK and
 * Back (input/remote.ts). The rest is for remotes that have those buttons.
 */
const REMOTE: { title: string, rows: [string, string][] }[] = [
  { title: 'Getting around', rows: [
    ['Move', 'Arrows'],
    ['Choose', 'OK'],
    ['What you can do with this', 'Hold OK'],
    ['Back: out of what is open, then the groups, then the side menu', 'Back'],
    ['Close the video', 'Back in the side menu'],
    ['Leave the app', 'Back twice in the side menu'],
  ] },
  { title: 'TV guide', rows: [
    ['Watch what is on', 'OK'],
    ['Record, remind, favourite, lock', 'Hold OK'],
    ['Back in time', 'Hold ◂'],
    ['The groups of channels', '◂'],
    ['Back to now', 'Back'],
  ] },
  { title: 'Watching full screen', rows: [
    ['Channel up or down', '▴ ▾'],
    ['Back or forward 10 seconds', '◂ ▸'],
    ['The list of channels over the picture', '▸ while it is live, or ▾ below the buttons'],
    ['Pause, subtitles and the other buttons', 'OK'],
    ['Record this, favourite, lock, details of the stream', 'Hold OK'],
    ['Go on browsing, with the video small', 'Back'],
  ] },
  { title: 'If your remote has them', rows: [
    ['Pause and play, stop', 'Play/pause, stop'],
    ['Back or forward 30 seconds', 'Rewind, fast forward'],
    ['Channel up or down, or a page of a list', 'Channel + −'],
    ['The channel before this one', 'Last channel'],
    ['What you can do with this', 'Info or Menu'],
  ] },
]
/** What a controller answers with: clicks and vibration (input/feedback.ts) */
function ControllerFeel () {
  const { sound, touch } = useStore(feedbackStore, (s) => s)
  return (
    <Group title="Controller">
      <Row
        label="Sounds"
        hint="A soft click as you move and choose. Never over what you are watching in full screen. Kept on this device."
      >
        <select
          value={sound}
          aria-label="Controller sounds"
          onChange={(e) => { chooseFeedback({ sound: e.target.value as Loudness }); feedback('select') }}
        >
          <option value="normal">On</option>
          <option value="quiet">Quiet</option>
          <option value="off">Off</option>
        </select>
      </Row>
      <Row
        label="Vibration"
        hint="A light touch when you choose something or reach the end of a list. Not every controller can."
      >
        <select
          value={touch}
          aria-label="Vibration"
          onChange={(e) => {
            chooseFeedback({ touch: e.target.value as Strength })
            feedback('edge', { silent: true })
          }}
        >
          <option value="light">Light</option>
          <option value="strong">Stronger</option>
          <option value="off">Off</option>
        </select>
      </Row>
    </Group>
  )
}

export function ControlsHelp () {
  const tv = !!shell?.tv
  const remote = useRemote()
  if (remote) {
    // (what can be changed comes first: the highlight goes to it, and the page would begin at its end)
    return <>
      <ControllerFeel />
      {REMOTE.map((g) => (
        <section key={g.title} className="card-section set-group">
          <h3>{g.title}</h3>
          <div className="keys-table pad-only" role="table">
            {g.rows.map(([what, button]) => (
              <div key={what} className="keys-row" role="row">
                <span role="cell">{what}</span>
                <span role="cell">{button}</span>
              </div>
            ))}
          </div>
        </section>
      ))}
      <p className="muted small">With a controller in hand, this page tells its buttons instead.</p>
    </>
  }
  return <>
    <ControllerFeel />
    {CONTROLS.map((g) => (
      <section key={g.title} className="card-section set-group">
        <h3>{g.title}</h3>
        <div className={'keys-table' + (tv ? ' pad-only' : '')} role="table">
          <div className="keys-row keys-head" role="row">
            <span role="columnheader" />
            {!tv && <span role="columnheader">Keyboard</span>}
            <span role="columnheader">Controller</span>
          </div>
          {g.rows.filter(([, , pad]) => pad || !tv).map(([what, key, pad]) => (
            <div key={what} className="keys-row" role="row">
              <span role="cell">{what}</span>
              {!tv && <span role="cell">{key || '—'}</span>}
              <span role="cell">{pad || '—'}</span>
            </div>
          ))}
        </div>
      </section>
    ))}
    <p className="muted small">
      The bright ring shows where you are.
      {!tv && ' It appears when you use the keyboard or a controller and goes away when you use the mouse.'}
    </p>
  </>
}
