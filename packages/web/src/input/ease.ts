// How much of the way that is left a gliding list covers in one frame. A plain sum, tested
// (packages/web/test/ease.test.mjs); input/glide.ts moves the lists by it.

/** Time (ms) to cover about two thirds of the way */
const EASE = 62
/** A long frame must not turn into one big jump (ms) */
const LONGEST = 50

/**
 * `ms`: since the last frame, or since the press that began it. That can be less than nothing: a frame's time is
 * when it began, and on a slow device the press is handled later within it. Taken as it is, the list went backwards;
 * at its top it couldn't, which looked like somebody else scrolling, and it gave up: on a Fire TV Stick the list of
 * groups never moved while the highlight went on off the screen.
 */
export const partOfWay = (ms: number) => 1 - Math.exp(-Math.min(Math.max(ms, 0), LONGEST) / EASE)
