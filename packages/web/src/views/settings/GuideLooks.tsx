// Settings: how the guide looks. The same rows are in Settings → General and behind the options button above the
// guide itself, where there is room for one.

import { useSettings } from '../../app/state'
import { updateSettings } from '../../app/actions'
import { KINDS } from '@broadcastr/core/lib/genre'
import { OFF, OWN, PALETTE, shownKinds } from '../../guide/kindColours'
import { Row, Toggle } from './parts'

/** Pixels for an hour, and for a row: a name says more than a number, and needs no typing on a TV */
const WIDTHS: [number, string][] = [
  [200, 'Narrowest'], [260, 'Narrow'], [320, 'Normal'], [440, 'Wide'], [560, 'Widest'],
]
const HEIGHTS: [number, string][] = [[44, 'Shortest'], [54, 'Short'], [64, 'Normal'], [80, 'Tall'], [96, 'Tallest']]

function Size ({ value, sizes, label, onChange }: {
  value: number
  sizes: [number, string][]
  label: string
  onChange: (v: number) => void
}) {
  return (
    <select value={value} onChange={(e) => onChange(Number(e.target.value))} aria-label={label}>
      {/* (a size from before there were names for them) */}
      {!sizes.some(([n]) => n === value) && <option value={value}>As it is now</option>}
      {sizes.map(([n, name]) => <option key={n} value={n}>{name}</option>)}
    </select>
  )
}

/** What the bar at the beginning of a programme says: only the kinds that have one */
function ColourKey ({ shown }: { shown: Set<string> }) {
  if (!shown.size) return null
  return (
    <div className="kind-key">
      <b>Colours in the guide</b>
      <ul>
        {KINDS.filter(([kind]) => shown.has(kind)).map(([kind, name]) => (
          <li key={kind} className={'genre-' + kind}>{name}</li>
        ))}
      </ul>
    </div>
  )
}

/** Each kind with the colour it has, to give it another or none */
function KindColours ({ chosen }: { chosen: Record<string, string> }) {
  const set = (kind: string, colour: string) => {
    const next = { ...chosen }
    if (colour) next[kind] = colour
    else delete next[kind]
    updateSettings({ guideKindColours: next })
  }
  return (
    <div className="kind-rows kind-key" data-nav-lines>
      {KINDS.map(([kind, name]) => {
        const now = chosen[kind] ?? ''
        const own = PALETTE.find(([key]) => key === OWN[kind])?.[1] ?? ''
        return (
          <label key={kind} className={'kind-row genre-' + kind + (now === OFF ? ' none' : '')}>
            <span>{name}</span>
            <select value={now} aria-label={`Colour of ${name}`} onChange={(e) => set(kind, e.target.value)}>
              <option value="">{own} (its own)</option>
              {PALETTE.filter(([key]) => key !== OWN[kind]).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
              <option value={OFF}>No colour</option>
            </select>
          </label>
        )
      })}
    </div>
  )
}

/** `brief`: without the explanations, for the small box above the guide */
export function GuideLooks ({ brief }: { brief?: boolean }) {
  const s = useSettings((x) => x)
  const hint = (text: string) => (brief ? undefined : text)
  return (
    <>
      <Row label="Width of an hour" hint={hint('Narrower fits more hours on the screen; wider gives titles more room.')}>
        <Size
          value={s.guidePxPerHour}
          sizes={WIDTHS}
          label="Width of an hour"
          onChange={(v) => updateSettings({ guidePxPerHour: v })}
        />
      </Row>
      <Row label="Height of a row" hint={hint('Shorter fits more channels on the screen.')}>
        <Size
          value={s.guideRowHeight}
          sizes={HEIGHTS}
          label="Height of a row"
          onChange={(v) => updateSettings({ guideRowHeight: v })}
        />
      </Row>
      <Row
        label={brief ? 'Join empty stretches' : 'Join empty stretches into one block'}
        hint={hint('Where a guide has nothing listed: one long “No information” block instead of a row of half-hours.')}
      >
        <Toggle
          label="Join empty stretches into one block"
          checked={s.guideContinuousFiller}
          onChange={(v) => updateSettings({ guideContinuousFiller: v })}
        />
      </Row>
      <Row
        label={brief ? 'Colours by kind' : 'Colours by kind of programme'}
        hint={hint('A bar of colour at the beginning of each programme says what it is: a movie, sport, news… Off: the guide has none.')}
      >
        <Toggle
          label="Colours by kind of programme"
          checked={s.guideKinds}
          onChange={(v) => updateSettings({ guideKinds: v })}
        />
      </Row>
      {s.guideKinds && (brief
        ? <ColourKey shown={shownKinds(true, s.guideKindColours)} />
        : <KindColours chosen={s.guideKindColours} />)}
    </>
  )
}
