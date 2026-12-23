// Copying text. Browsers only offer the clipboard to https pages and to localhost, and broadcastr is
// mostly opened at a plain http address on the home network: there, the old way still works.

/** False when it could not be copied */
export async function copyText (text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch { /* not offered here, or refused: the old way */ }
  const from = document.activeElement as HTMLElement | null
  const box = document.createElement('textarea')
  box.value = text
  box.style.position = 'fixed'
  box.style.opacity = '0'
  // (inside the open dialog, if there is one: focus outside it is taken straight back)
  const scopes = document.querySelectorAll('[data-nav-scope]')
  ;(scopes[scopes.length - 1] ?? document.body).appendChild(box)
  box.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch { /* refused as well */ }
  box.remove()
  from?.focus({ preventScroll: true })
  return ok
}
