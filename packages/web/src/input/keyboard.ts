// The on-screen keyboard: how a controller types. A on a text box opens it along the bottom of the
// screen, so the page above (search results, say) keeps up with what is typed.
//
//   A types the letter, X deletes, Y is a space, Menu is Done, B closes.
//   A remote has only OK and Back: the keyboard's own keys delete, space and finish.
//
// Our own rather than the console's: it works the same in the desktop app (which has none), and a
// console's keyboard pops up as soon as a box is merely passed over. It writes into the real text
// box, letter by letter, so the page needs to know nothing about it. Like picker.ts it is a
// navigation scope: the arrows stay on the keys.

import { createStore } from '../lib/store'
import { remoteMode } from './mode'

const NOT_TEXT = [
  'checkbox', 'radio', 'button', 'submit', 'range', 'file', 'color', 'hidden', 'image', 'reset', 'date',
  'time',
]

export const isTextBox = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !NOT_TEXT.includes(el.type))

const LETTERS = ['1234567890', 'qwertyuiop', "asdfghjkl'", 'zxcvbnm,.-']
const SYMBOLS = ['1234567890', '!@#$%^&*()', '/:;"?=+_~|', '\\<>[]{}`€£']
const DIGITS = ['123', '456', '789']

/** Puts text in a box the way typing does, so React and everything else listening hears of it */
export function write (box: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = box instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(box, value)
  box.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Is this the only thing to fill in on its form? Then Done also sends it (a PIN, a password) */
function alone (box: HTMLInputElement | HTMLTextAreaElement) {
  if (!box.form) return false
  return [...box.form.elements].filter((el) => isTextBox(el)).length === 1
}

/**
 * The keyboard while it is open, for somebody typing on a phone instead (app/driven.ts): what is
 * asked for, and the way to fill it in. `type` puts a text in place of what is there.
 */
export const typingStore = createStore<{
  open: { label: string, secret: boolean, digits: boolean, type: (text: string) => void, done: () => void } | null
}>({ open: null })

export function openKeyboard (box: HTMLInputElement | HTMLTextAreaElement) {
  if (document.querySelector('.osk') || box.disabled || box.readOnly) return
  const secret = box instanceof HTMLInputElement && box.type === 'password'
  const digits = box.inputMode === 'numeric'
    || (box instanceof HTMLInputElement && box.type === 'number')
    || box.dataset.keys === 'digits'
  const name = box.getAttribute('aria-label') || box.labels?.[0]?.textContent?.trim() ||
    box.closest('.set-row')?.querySelector('.set-label b')?.textContent || box.placeholder || 'Type here'
  const address = (box instanceof HTMLInputElement && box.type === 'url')
    || /address|server|url|http/i.test(name + ' ' + box.placeholder)
  const max = box.maxLength > 0 ? box.maxLength : Infinity

  // A box for a number refuses what is out of its range, and "1" on the way to "16" may be: it gets
  // the number when it is finished. The first digit replaces the number that was there.
  const number = box instanceof HTMLInputElement && box.type === 'number'
  let replace = number

  let text = box.value
  let shift = !secret && !digits && !address && !text
  let symbols = false

  const shade = document.createElement('div')
  shade.className = 'osk'
  shade.setAttribute('data-nav-scope', '')
  shade.setAttribute('role', 'dialog')
  shade.setAttribute('aria-label', name)
  const panel = document.createElement('div')
  panel.className = 'osk-panel' + (digits ? ' digits' : '')
  const line = document.createElement('div')
  line.className = 'osk-line'
  const label = document.createElement('small')
  label.textContent = name
  const shown = document.createElement('span')
  shown.className = 'osk-text'
  line.append(label, shown)
  const keys = document.createElement('div')
  keys.className = 'osk-keys'
  // What the buttons do here (with a mouse or a real keyboard there is no need)
  const hints = document.createElement('div')
  hints.className = 'pad-hints'
  const buttons = remoteMode() ? [['b', 'Back', 'Close']]
    : [['x', 'X', 'Delete'], ...(digits ? [] : [['y', 'Y', 'Space']]), ['menu', '☰', 'Done'], ['b', 'B', 'Close']]
  hints.innerHTML = buttons.map(([cls, key, does]) =>
    `<span class="pad-hint"><kbd class="pad-btn b-${cls}">${key}</kbd>${does}</span>`).join('')
  panel.append(line, keys, hints)
  shade.appendChild(panel)

  const show = (fresh = false) => {
    // A password shows only the letter just typed, long enough to see it was the right one
    const dots = secret ? '•'.repeat(Math.max(0, text.length - (fresh ? 1 : 0))) + (fresh ? text.slice(-1) : '') : text
    shown.textContent = dots
    shown.classList.toggle('empty', !text)
    if (!text) shown.textContent = box.placeholder || ' '
  }
  let hide: ReturnType<typeof setTimeout>
  const set = (next: string, typed = false) => {
    text = next.slice(0, max)
    replace = false
    if (!number) {
      write(box, text)
      // (a box may tidy what it is given: a PIN keeps only digits)
      text = box.value
    }
    show(typed)
    clearTimeout(hide)
    if (secret && typed) hide = setTimeout(() => show(), 900)
  }
  const type = (what: string) => {
    set((replace ? '' : text) + (shift ? what.toUpperCase() : what), true)
    if (shift) { shift = false; letters() }
  }
  const erase = () => set(text.slice(0, -1))
  const away = () => { shade.remove(); typingStore.set({ open: null }) }
  const close = () => {
    clearTimeout(hide)
    away()
    if (number && text !== box.value) write(box, text)
    box.focus({ preventScroll: true })
  }
  const done = () => {
    const form = box.form
    const send = alone(box) && text
    close()
    box.dispatchEvent(new Event('change', { bubbles: true }))
    if (send) form!.requestSubmit()
  }

  const button = (text: string, run: () => void, cls = '', says = text) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'osk-key' + (cls ? ' ' + cls : '')
    b.textContent = text
    b.setAttribute('aria-label', says)
    b.addEventListener('click', run)
    keys.appendChild(b)
    return b
  }
  /** The letters again in the other case, or the signs: the same keys, so the highlight stays put */
  const faces: { b: HTMLButtonElement, at: [number, number] }[] = []
  const face = ([row, col]: [number, number]) => {
    const c = (digits ? DIGITS : symbols ? SYMBOLS : LETTERS)[row][col]
    return shift ? c.toUpperCase() : c
  }
  const letters = () => {
    for (const { b, at } of faces) { b.textContent = face(at); b.setAttribute('aria-label', face(at)) }
    capital?.classList.toggle('on', shift)
    other?.classList.toggle('on', symbols)
    if (other) other.textContent = symbols ? 'abc' : '#+='
  }
  let capital: HTMLButtonElement | undefined
  let other: HTMLButtonElement | undefined
  ;(digits ? DIGITS : LETTERS).forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      const at: [number, number] = [r, c]
      faces.push({ at, b: button(face(at), () => type((digits ? DIGITS : symbols ? SYMBOLS : LETTERS)[r][c])) })
    }
  })
  if (digits) {
    button('⌫', erase, 'side', 'Delete')
    button('0', () => type('0'))
    button('Done', done, 'go')
  } else {
    capital = button('⇧', () => { shift = !shift; letters() }, 'side', 'Capital letter')
    other = button(
      '#+=',
      () => {
        symbols = !symbols
        shift = false
        letters()
      },
      'side',
      'Signs'
    )
    if (address) {
      button(':', () => type(':'))
      button('/', () => type('/'))
      button('.com', () => { shift = false; type('.com') }, 'side')
      button('http://', () => { shift = false; type('http://') }, 'side')
    } else button('space', () => type(' '), 'space', 'Space')
    button('⌫', erase, 'side', 'Delete')
    button('Done', done, 'go')
  }

  shade.addEventListener('keydown', (e) => {
    const took = () => { e.preventDefault(); e.stopPropagation() }
    if (e.isTrusted && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // A real keyboard, for whoever has one to hand
      if (e.key.length === 1) {
        if (!digits || /\d/.test(e.key)) set((replace ? '' : text) + e.key, true)
        took()
        return
      }
      if (e.key === 'Backspace') {
        erase()
        took()
        return
      }
    }
    switch (e.key) {
      case 'Escape': close(); took(); break
      case 'i': if (!e.isTrusted) { erase(); took() } break
      case 'BrowserSearch': type(' '); took(); break
      case 'ContextMenu': case 'ZoomToggle': done(); took(); break
    }
  })
  shade.addEventListener('pointerdown', (e) => { if (e.target === shade) close() })
  document.body.appendChild(shade)
  // The box can go away underneath (the page was changed some other way): then so does this
  const gone = setInterval(() => { if (!box.isConnected) away(); if (!shade.isConnected) clearInterval(gone) }, 250)
  show()
  letters()
  typingStore.set({ open: { label: name, secret, digits, type: (what) => set(what), done } })
  // Start where most words do not: the middle of the letters is nearest to everything
  const start = digits ? faces[4] : faces.find((f) => f.at[0] === 2 && f.at[1] === 4)
  start?.b.focus({ preventScroll: true })
}
