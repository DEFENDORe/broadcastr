// A search / filter box: a magnifier, the text, and an × that clears it (Esc clears too).

import { forwardRef, type ReactNode } from 'react'
import { Icon } from './Icon'

interface Props {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  label?: string
  size?: 'small' | 'big'
  className?: string
  autoFocus?: boolean
  /** Shown before the × (a spinner while searching, say) */
  extra?: ReactNode
}

export const SearchField = forwardRef<HTMLInputElement, Props>(function SearchField (
  { value, onChange, placeholder, label, size, className, autoFocus, extra },
  ref
) {
  return (
    <div className={'sfield' + (size ? ' ' + size : '') + (value ? ' has' : '') + (className ? ' ' + className : '')}>
      <Icon name="search" size={size === 'big' ? 22 : 16} />
      <input
        ref={ref}
        type="text"
        value={value}
        placeholder={placeholder}
        aria-label={label ?? placeholder}
        autoFocus={autoFocus}
        spellCheck={false} autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value && e.nativeEvent.isTrusted) { e.stopPropagation(); onChange('') }
        }}
      />
      {extra}
      {value && (
        <button
          type="button"
          className="sfield-clear"
          onClick={(e) => { onChange(''); e.currentTarget.parentElement?.querySelector('input')?.focus() }}
          aria-label="Clear"
          title="Clear (Esc)"
        >
          <Icon name="close" size={size === 'big' ? 18 : 14} />
        </button>
      )}
    </div>
  )
})
