// A password that somebody copies from a message (a provider's login): with a button that shows what was typed, as
// a long one can't be got right on a phone unseen.

import { useState } from 'react'

export function SecretInput ({ value, onChange }: { value: string, onChange: (v: string) => void }) {
  const [seen, setSeen] = useState(false)
  return (
    <span className="secret">
      <input
        value={value}
        aria-label="Password"
        onChange={(e) => onChange(e.target.value)}
        type={seen ? 'text' : 'password'}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
      />
      <button type="button" className="link-btn small" aria-pressed={seen} onClick={() => setSeen((s) => !s)}>
        {seen ? 'Hide' : 'Show'}
      </button>
    </span>
  )
}
