// A list to pick from, for whoever has no mouse: a game controller (or a TV remote) can't open the
// browser's own list of choices, so Enter on a drop-down shows this one instead. Up and down move,
// Enter chooses, Back closes. It is a navigation scope, so the arrows can't wander off behind it.
// (Whoever has a mouse in the TV layout all the same has an X in its corner.)

const X = '<svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>'

export interface Choice { label: string, run: () => void, /** the one chosen now: the list opens on it */ on?: boolean }
/** A title between choices */
interface Heading { heading: string }

/** A few things to choose from: what can be done with the item the focus is on, say. `left`: closed without choosing */
export function openChoices (title: string, items: (Choice | Heading)[], left?: () => void) {
  if (document.querySelector('.nav-picker')) { left?.(); return }
  const from = document.activeElement as HTMLElement | null
  const shade = document.createElement('div')
  shade.className = 'nav-picker'
  shade.setAttribute('data-nav-scope', '')
  const box = document.createElement('div')
  box.className = 'nav-picker-box'
  box.setAttribute('role', 'listbox')
  if (title) {
    box.setAttribute('aria-label', title)
    const h = document.createElement('div')
    h.className = 'nav-picker-title'
    h.textContent = title
    box.appendChild(h)
  }
  const list = document.createElement('div')
  list.className = 'nav-picker-list'
  box.appendChild(list)
  shade.appendChild(box)

  const close = () => { shade.remove(); from?.focus({ preventScroll: true }) }
  let current: HTMLButtonElement | null = null
  for (const item of items) {
    if ('heading' in item) {
      const h = document.createElement('div')
      h.className = 'nav-picker-group'
      h.textContent = item.heading
      list.appendChild(h)
      continue
    }
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'nav-picker-item' + (item.on ? ' active' : '')
    b.setAttribute('role', 'option')
    b.setAttribute('aria-selected', String(!!item.on))
    b.textContent = item.label
    b.addEventListener('click', () => { close(); item.run() })
    if (item.on) current = b
    list.appendChild(b)
  }
  const leave = () => { close(); left?.() }
  const x = document.createElement('button')
  x.type = 'button'
  x.className = 'ib close-x'
  x.tabIndex = -1
  x.title = 'Close'
  x.setAttribute('aria-label', 'Close')
  x.innerHTML = X
  x.addEventListener('click', leave)
  box.appendChild(x)
  shade.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    leave()
  })
  shade.addEventListener('pointerdown', (e) => { if (e.target === shade) leave() })
  document.body.appendChild(shade)
  const first = current ?? list.querySelector<HTMLButtonElement>('button')
  first?.focus({ preventScroll: true })
  first?.scrollIntoView({ block: 'center' })
}

/** The choices of a drop-down */
export function openPicker (sel: HTMLSelectElement) {
  const items: (Choice | Heading)[] = []
  const add = (o: HTMLOptionElement) => {
    if (o.disabled || o.hidden) return
    const run = () => {
      if (sel.value === o.value) return
      sel.value = o.value
      sel.dispatchEvent(new Event('change', { bubbles: true }))
    }
    items.push({ label: o.textContent ?? '', on: o.selected, run })
  }
  for (const child of sel.children) {
    if (child instanceof HTMLOptGroupElement) {
      items.push({ heading: child.label })
      for (const o of child.children) if (o instanceof HTMLOptionElement) add(o)
    } else if (child instanceof HTMLOptionElement) add(child)
  }
  openChoices(sel.getAttribute('aria-label') || sel.labels?.[0]?.textContent?.trim() || sel.title, items)
}

/** The times of day, by the half hour: the browser's own box for a time can't be filled in with a controller */
export function openTimes (box: HTMLInputElement, write: (value: string) => void) {
  const times = Array.from({ length: 48 }, (_, i) => `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`)
  const near = times.filter((t) => t <= box.value).pop()
  openChoices(
    box.getAttribute('aria-label') || 'Time',
    times.map((t) => ({ label: t, on: t === near, run: () => write(t) }))
  )
}
