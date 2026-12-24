// Waiting for a provider that is full. Asking for the stream makes some go on counting the one that ended, asking how
// many they count doesn't: so that is asked meanwhile, and the stream as soon as one is free.

/** While it is waited for a stream, the provider is asked this often how many it still counts (ms) */
const LOOK_EVERY = 5000

/** Waits so long (ms), or until `free` says that there is a stream: true. Ends early once `over`. */
export async function untilRoom (
  ms: number,
  over: () => boolean,
  free?: () => Promise<boolean | undefined>
): Promise<boolean> {
  const until = Date.now() + ms
  let looked = Date.now()
  for (let left = ms; left > 0 && !over(); left = until - Date.now()) {
    // (in short steps: whoever has gone shouldn't be waited for)
    await new Promise((r) => setTimeout(r, Math.min(left, 500)))
    if (!free || over() || Date.now() - looked < LOOK_EVERY || until - Date.now() < 1000) continue
    looked = Date.now()
    if (await free().catch(() => undefined)) return true
  }
  return false
}
