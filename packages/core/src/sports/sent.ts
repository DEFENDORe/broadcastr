// The channels a game can be watched on, as they go from the server to a page: each channel once. A few dozen
// games have thousands of them between them, mostly the same channels, and with a channel written out in every
// one the answer was megabytes long, every minute while a game is on.

import type { Channel } from '../types'
import type { WatchOption } from './match'

/** As it is sent: the channel by its id */
type Sent = Omit<WatchOption, 'channel'> & { channel: string }
interface SentOptions { channels: Channel[], watch: [game: string, options: Sent[]][] }

export function packOptions (options: Iterable<[string, WatchOption[]]>): SentOptions {
  const channels = new Map<string, Channel>()
  const watch: SentOptions['watch'] = []
  for (const [game, list] of options) {
    watch.push([game, list.map((o) => {
      channels.set(o.channel.id, o.channel)
      return { ...o, channel: o.channel.id }
    })])
  }
  return { channels: [...channels.values()], watch }
}

/** (a server from before this has neither: no channels then, until it is the new one) */
export function unpackOptions (sent: Partial<SentOptions>): Map<string, WatchOption[]> {
  const channels = new Map((sent.channels ?? []).map((c) => [c.id, c]))
  return new Map((sent.watch ?? []).map(([game, list]) => [game, list.flatMap((o) => {
    const channel = channels.get(o.channel)
    return channel ? [{ ...o, channel }] : []
  })]))
}
