// What is on the page for somebody who moves the focus: which controls there are, where they are, whether they can be
// seen or scrolled to, and which list, pane or dialog they belong to. (The attributes are described in spatial.ts.)

export const FOCUSABLE =
  '[data-nav], button:not([disabled]):not([tabindex="-1"]), a[href], summary, input:not([type=hidden]):not([disabled]):not([tabindex="-1"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]'

/**
 * Under a <details> that is closed (its <summary> is not: that is what opens it). Newer browsers keep its
 * place for it, so it has a size all the same, but it can't be seen and won't take the focus.
 */
function folded (el: HTMLElement) {
  const box = el.closest('details, summary')
  return box instanceof HTMLDetailsElement && !box.open
}

/** Where a control is on screen. A switch is a hidden checkbox inside its label: the label stands in for it. */
export function rectOf (el: HTMLElement): DOMRect {
  const r = el.getBoundingClientRect()
  if ((r.width < 2 || r.height < 2) && el instanceof HTMLInputElement) {
    const l = el.closest('label')
    if (l) return l.getBoundingClientRect()
  }
  return r
}

/** On the page, and able to have the focus: a button that has gone dead can't, and takes it nowhere */
export function shown (el: HTMLElement) {
  return !el.matches(':disabled') && visible(el)
}

export function visible (el: HTMLElement) {
  const r = rectOf(el)
  if (r.width === 0 || r.height === 0) return false
  return getComputedStyle(el).visibility !== 'hidden' && !folded(el)
}

export const inView = (r: DOMRect) => r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth

function scrollerOf (el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const cs = getComputedStyle(p)
    if (
      /(auto|scroll)/.test(cs.overflowY + cs.overflowX)
      && (p.scrollHeight > p.clientHeight + 1 || p.scrollWidth > p.clientWidth + 1)
    ) {
      return p
    }
  }
  return null
}

/**
 * On screen, or merely scrolled out of view in a list that is on screen (so a long list can be walked to its end).
 * The list may be a row that is itself further down a page, as on Home.
 */
export function reachable (el: HTMLElement): boolean {
  if (inView(rectOf(el))) return true
  const s = scrollerOf(el)
  return !!s && reachable(s)
}

/** Not buried inside a control that counts as one stop */
export const standalone = (el: HTMLElement) => !el.parentElement?.closest('[data-nav-atomic]')

/** Restrict navigation to the topmost open dialog (or the full-screen player), if any. */
export function scope (): HTMLElement | Document {
  const scopes = document.querySelectorAll<HTMLElement>('[data-nav-scope]')
  return scopes.length ? scopes[scopes.length - 1] : document
}
/** For a dialog that listens to the whole page's keys: are they its own, or is something open over it? */
export function isTopScope (el: Element | null) {
  const top = scope()
  return !!el && top instanceof Element && (top === el || el.contains(top) || top.contains(el))
}
export const within = (sc: HTMLElement | Document, el: Element) => sc === document || (sc as HTMLElement).contains(el)

export const stops = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => shown(el) && standalone(el))

export const groupOf = (el: Element | null) => el?.closest<HTMLElement>('[data-nav-group]') ?? null
export const sectionOf = (el: Element | null) => el?.closest<HTMLElement>('[data-nav-section]') ?? null
const MENUS = ['rail', 'groups']
export const isMenu = (section: HTMLElement | null) => MENUS.includes(section?.dataset.navSection ?? '')
/** In the side menu or the groups, rather than on the page itself */
export const inMenu = (el: Element | null) => isMenu(sectionOf(el))
