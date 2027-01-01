// What the page and the thread that unpacks MPEG-TS say to each other (tsTransmuxer.ts and tsWorker.ts).

/** Everything the library's controller tells its player */
export const TS_EVENTS = [
  'io_error', 'demux_error', 'init_segment', 'media_segment', 'loading_complete', 'recovered_early_eof', 'media_info',
  'metadata_arrived', 'scriptdata_arrived', 'timed_id3_metadata_arrived', 'smpte2038_metadata_arrived',
  'scte35_metadata_arrived', 'pes_private_data_descriptor', 'pes_private_data_arrived', 'statistics_info',
  'recommend_seekpoint',
] as const

/** `id`: what plays. `loader`: whose bytes they are; what comes for one that was dropped since is left alone. */
export type ToWorker = { id: number } & (
  | { begin: object, config: object }
  | { ask: 'start' | 'stop' | 'pause' | 'resume' | 'destroy' }
  | { ask: 'seek', ms: number }
  | { loader: number, bytes: ArrayBuffer, at: number, received: number }
  | { loader: number, over: [from: number, to: number] }
  | { loader: number, broke: string, info: unknown }
)

export type FromWorker =
  | { ready: true }
  | { id: number, open: number, range: { from: number, to: number } }
  | { id: number, abort: number }
  /** `base`: the stream's own time that the video's 0 stands for (ms), once that is known */
  | { id: number, event: string, args: any[], base?: number }
