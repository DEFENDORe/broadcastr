// The mark on what is playing: a round one with a play sign, or with the sign for another device when it plays there.

import { Icon } from './Icon'

/** "Playing now", or "Playing on Living Room" */
export const playingWords = (device?: string) => (device ? `Playing on ${device}` : 'Playing now')

export const PlayingMark = ({ device }: { device?: string }) => (
  <span
    className={'playing-mark' + (device ? ' there' : '')}
    role="img"
    aria-label={playingWords(device)}
    title={playingWords(device)}
  >
    <Icon name={device ? 'cast' : 'play'} size={device ? 11 : 9} />
  </span>
)

/** The same with its words, for where there is room */
export const PlayingTag = ({ device }: { device?: string }) => (
  <span className="playing-tag">
    <Icon name={device ? 'cast' : 'play'} size={device ? 13 : 10} />{playingWords(device)}
  </span>
)
