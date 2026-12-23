// Ids remembered on this device, the newest few hundred: what it couldn't play one way, so that it need not be
// found out again (player/convertFirst.ts, player/keepsUp.ts).

const MAX = 300

export function rememberedIds (key: string) {
  const read = (): string[] => {
    try {
      const list: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
    } catch { return [] }
  }
  const write = (list: string[]) => {
    try {
      localStorage.setItem(key, JSON.stringify(list.slice(-MAX)))
    } catch { /* private browsing: it is found out again next time */ }
  }
  return {
    has: (id: string) => read().includes(id),
    add: (id: string) => write([...read().filter((x) => x !== id), id]),
    drop: (id: string) => { const list = read(); if (list.includes(id)) write(list.filter((x) => x !== id)) },
  }
}
