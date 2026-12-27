// The texts of the programmes the guide's left edge runs through. They stick to that edge (.g-prog.cut in the
// styles); here each is made as wide as what still shows of its programme, so a line too long for that ends
// in "…" rather than behind the next programme.

/** Less than this of a programme in sight shows no text (px) */
const LEAST = 30

/** `cut` are those programmes, `edge` is where the left edge is, on the scale they are placed by */
export function fitTexts (cut: Iterable<Element>, edge: number) {
  for (const cell of cut) {
    // (from its style, not measured: measuring would make the browser lay the guide out in mid-scroll)
    const { left, width } = (cell as HTMLElement).style
    const gone = edge - parseFloat(left)
    const seen = gone > 0 ? Math.max(0, Math.round(parseFloat(width) - gone)) + 'px' : ''
    const text = cell.firstElementChild as HTMLElement
    if (text.style.getPropertyValue('--seen') === seen) continue
    text.style.setProperty('--seen', seen)
    // (too little for a single letter: what was left of the text was a dot or two)
    text.toggleAttribute('data-sliver', !!seen && parseFloat(seen) < LEAST)
  }
}
