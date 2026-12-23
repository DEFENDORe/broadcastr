// Talking to the broadcastr server.

export class ApiError extends Error {
  constructor (message: string, public status: number, public code?: string, public data?: Record<string, unknown>) {
    super(message)
  }
}

/** Called when the server says we're not signed in (the app shows the profile picker) */
let onAuthLost: () => void = () => undefined
export const setAuthLost = (fn: () => void) => { onAuthLost = fn }

/** Server address: same origin (served by the server / desktop app) */
export const API = ''

export async function api<T = any> (path: string, init: RequestInit & {
  json?: unknown
  quiet?: boolean
  /** A large list the server tags: the browser keeps it, and asks each time whether it is still the same */
  keep?: boolean
} = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) }
  let body = init.body
  if (init.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(init.json) }
  let res: Response
  try {
    const cache = init.keep ? 'no-cache' : 'no-store'
    res = await fetch(API + path, { ...init, headers, body, credentials: 'same-origin', cache })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new ApiError("Can't reach the broadcastr server. Is it running?", 0, 'offline')
  }
  if (!res.ok) {
    let msg = `Server error ${res.status}`
    let code: string | undefined
    let data: Record<string, unknown> | undefined
    try {
      data = await res.json()
      msg = (data?.error as string) || msg
      code = data?.code as string | undefined
    } catch { /* not json */ }
    if (res.status === 401 && code === 'auth') onAuthLost()
    throw new ApiError(msg, res.status, code, data)
  }
  const type = res.headers.get('content-type') || ''
  return (type.includes('json') ? res.json() : res.text()) as Promise<T>
}

export const get = <T = any>(path: string, signal?: AbortSignal) => api<T>(path, { signal })
export const getKept = <T = any>(path: string) => api<T>(path, { keep: true })
export const post = <T = any>(path: string, json?: unknown) => api<T>(path, { method: 'POST', json: json ?? {} })
export const patch = <T = any>(path: string, json: unknown) => api<T>(path, { method: 'PATCH', json })
export const del = <T = any>(path: string) => api<T>(path, { method: 'DELETE' })
export const q = (params: Record<string, string | number | undefined>) => {
  const u = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.set(k, String(v))
  return u.toString()
}
export const enc = encodeURIComponent
