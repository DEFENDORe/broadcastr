// A guide whose times are off: the drop-down that says by how much, in half hours either way.

const STEP = 30
const MOST = 12 * 60

const amount = (minutes: number) => {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ')
}

/** "On time", "1 h later", "30 min earlier" */
export const shiftWords = (minutes: number) =>
  !minutes ? 'On time' : `${amount(Math.abs(minutes))} ${minutes > 0 ? 'later' : 'earlier'}`

const CHOICES: number[] = []
for (let m = MOST; m >= -MOST; m -= STEP) CHOICES.push(m)

export function ShiftSelect ({ value, onChange, label, disabled }: {
  value: number
  onChange: (minutes: number) => void
  label: string
  disabled?: boolean
}) {
  // (one set by another way, a quarter of an hour say, is in the list too)
  const choices = CHOICES.includes(value) ? CHOICES : [...CHOICES, value].sort((a, b) => b - a)
  return (
    <select value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(Number(e.target.value))}>
      {choices.map((m) => <option key={m} value={m}>{shiftWords(m)}</option>)}
    </select>
  )
}
