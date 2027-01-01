// The parts of mpegts.js that are used by themselves (src/player/tsWorker.ts, tsTransmuxer.ts). It describes only the
// whole of it.

declare module 'mpegts.js/src/core/transmuxing-controller.js' {
  const TransmuxingController: new (source: object, config: object) => any
  export default TransmuxingController
}
declare module 'mpegts.js/src/core/media-info.js' {
  const MediaInfo: { prototype: object }
  export default MediaInfo
}
declare module 'mpegts.js/src/io/loader.js' {
  export const LoaderStatus: { kIdle: number, kConnecting: number, kBuffering: number, kError: number, kComplete: number }
  export class BaseLoader {
    constructor (name: string)
    protected _status: number
    protected _needStash: boolean
    protected _onDataArrival: ((bytes: ArrayBuffer, at: number, received: number) => void) | null
    protected _onComplete: ((from: number, to: number) => void) | null
    protected _onError: ((type: string, info: unknown) => void) | null
    isWorking (): boolean
  }
}
