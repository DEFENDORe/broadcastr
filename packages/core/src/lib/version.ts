// Comparing version numbers: "0.10.0" is newer than "0.9.2", and "1.0.0-beta" older than "1.0.0".

/** The parts of "v1.2.3-beta", or null if it isn't a version */
function parts (v: string): { n: number[], pre: string } | null {
  const m = /^v?(\d{1,6})(?:\.(\d{1,6}))?(?:\.(\d{1,6}))?(?:-([\w.]+))?(?:\+[\w.]+)?$/.exec(v.trim())
  return m && { n: [m[1], m[2], m[3]].map((x) => Number(x ?? 0)), pre: m[4] ?? '' }
}

/** Is `a` a newer version than `b`? (Not when either can't be read.) */
export function newer (a: string, b: string): boolean {
  const x = parts(a), y = parts(b)
  if (!x || !y) return false
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] > y.n[i]
  if (x.pre === y.pre) return false
  // (a version without a suffix is the finished one)
  if (!x.pre || !y.pre) return !x.pre
  return x.pre.localeCompare(y.pre, 'en', { numeric: true }) > 0
}
