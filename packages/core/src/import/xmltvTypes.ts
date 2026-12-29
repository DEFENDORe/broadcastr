// What an XMLTV guide holds, element by element, as the format describes it (xmltv.dtd).

export interface TV {
  date?: string
  'source-info-url'?: string
  'source-info-name'?: string
  'source-data-url'?: string
  'generator-info-name'?: string
  'generator-info-url'?: string
}

export interface Channel {
  id: string
  'display-name': TextValue[]
  icon?: Icon[]
  url?: Url[]
}

export interface Programme {
  start: string
  stop?: string
  channel: string
  title: TextValue[]
  'sub-title'?: TextValue[]
  desc?: TextValue[]
  credits?: Credits
  date?: string
  category?: TextValue[]
  keyword?: TextValue[]
  language?: TextValue
  'orig-language'?: TextValue
  length?: Length
  icon?: Icon[]
  url?: Url[]
  country?: TextValue[]
  'episode-num'?: EpisodeNum[]
  video?: Video
  audio?: Audio
  'previously-shown'?: PreviouslyShown
  premiere?: TextValue
  'last-chance'?: TextValue
  new?: boolean
  subtitles?: Subtitles[]
  rating?: Rating[]
  'star-rating'?: StarRating[]
  review?: Review[]
  image?: Image[]
  'pdc-start'?: string
  'vps-start'?: string
  showview?: string
  videoplus?: string
  clumpidx?: string
}

interface TextValue {
  value: string
  lang?: string
}

interface Icon {
  src: string
  width?: string
  height?: string
}

interface Url {
  value: string
  system?: string
}

interface Credits {
  director?: Person[]
  actor?: Actor[]
  writer?: Person[]
  adapter?: Person[]
  producer?: Person[]
  composer?: Person[]
  editor?: Person[]
  presenter?: Person[]
  commentator?: Person[]
  guest?: Person[]
}

interface Person extends WithUrl, WithImage {
  value: string
}

interface Actor extends Person {
  role?: string
  guest?: 'yes' | 'no'
}

interface Length {
  value: string
  units: 'seconds' | 'minutes' | 'hours'
}

interface EpisodeNum {
  value: string
  system?: string
}

interface Video {
  present?: string
  colour?: string
  aspect?: string
  quality?: string
}

interface Audio {
  present?: string
  stereo?: string
}

interface PreviouslyShown {
  start?: string
  channel?: string
}

interface Subtitles {
  language?: TextValue
  type?: 'teletext' | 'onscreen' | 'deaf-signed'
}

interface Rating {
  value: string
  system?: string
  icon?: Icon[]
}

interface StarRating extends Rating { }

interface Review {
  value: string
  type: 'text' | 'url'
  lang?: string
  source?: string
  reviewer?: string
}

interface WithUrl {
  url?: Url[]
}

interface WithImage {
  image?: Image[]
}

export interface Image {
  value: string
  type?: 'poster' | 'backdrop' | 'still' | 'person' | 'character'
  size?: '1' | '2' | '3'
  orient?: 'P' | 'L'
  system?: string
}

export interface Progress {
  bytesRead: number
  programmesParsed: number
  channelsParsed: number
  percent: number
  fileSize: number
}
