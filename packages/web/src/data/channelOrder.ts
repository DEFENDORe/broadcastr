// The order channels are listed in: the provider's own, or A to Z. Kept on this device, as a TV and a phone may
// want different ones. Live TV has a button for it where there is room; Settings has it everywhere.

export type ChannelOrder = 'provider' | 'name'

const KEY = 'broadcastr.liveSort'

export const channelOrder = (): ChannelOrder => (localStorage.getItem(KEY) === 'name' ? 'name' : 'provider')
export const setChannelOrder = (order: ChannelOrder) => localStorage.setItem(KEY, order)
