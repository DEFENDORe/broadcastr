// Whose a recording, a booking or a series rule is, and so who may change it.

import { useApp } from '../../app/state'

/** Everybody sees them; who set one up, or an admin, may change it (as the server has it: `theirOwn`) */
export function useMine () {
  const me = useApp((s) => s.user)
  return (x: { userId?: string }) => !x.userId || x.userId === me?.id || me?.role === 'admin'
}
