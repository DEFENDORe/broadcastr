// Hand-drawn icon set (no icon font download).

const paths: Record<string, string> = {
  home: 'M3.5 11.5 12 4l8.5 7.5M6 9.5V20h12V9.5M10 20v-5.5h4V20',
  live: 'M4 7h16v11H4zM9 3l3 3 3-3',
  folder: 'M3 6h6l2 2h10v11H3z',
  spark: 'M11 3l1.9 5.6L18.5 10.5l-5.6 1.9L11 18l-1.9-5.6L3.5 10.5l5.6-1.9zM18.5 15l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 20c1.5-4 4.5-6 8-6s6.5 2 8 6',
  users: 'M9 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM2.5 19c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5M16 5.5a3 3 0 0 1 0 6M18 14c2 .7 3.2 2.4 3.8 5',
  server: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  gauge: 'M4 16a8 8 0 1 1 16 0M12 16l4-5',
  cpu: 'M7 7h10v10H7zM10 10h4v4h-4zM9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4',
  memory: 'M3 8h18v8H3zM7 8v8M11 8v8M15 8v8M5 16v3M19 16v3',
  network: 'M7 4v14M4 15l3 3 3-3M17 20V6M14 9l3-3 3 3',
  gpu: 'M2 6h20v12H2zM6 18v3M10 18v3M14 18v3M18 18v3M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM17 9h2',
  disk: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3v12c0 1.7-3.6 3-8 3s-8-1.3-8-3zM4 6c0 1.7 3.6 3 8 3s8-1.3 8-3M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  phone: 'M8.5 3h7A1.5 1.5 0 0 1 17 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 7 19.5v-15A1.5 1.5 0 0 1 8.5 3zM11 18h2',
  tablet: 'M6.5 3h11A1.5 1.5 0 0 1 19 4.5v15a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-15A1.5 1.5 0 0 1 6.5 3zM11 18h2',
  desktop: 'M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM12 16v4M8.5 20h7',
  gamepad: 'M7 7h10a5 5 0 0 1 5 5v1a4 4 0 0 1-7.2 2.4L14 14h-4l-.8 1.4A4 4 0 0 1 2 13v-1a5 5 0 0 1 5-5zM7.5 9.5v3M6 11h3M16 10.2v.1M18 12v.1',
  airplay: 'M7.5 17H5.7A1.7 1.7 0 0 1 4 15.3V6.2a1.7 1.7 0 0 1 1.7-1.7h12.6A1.7 1.7 0 0 1 20 6.2v9.1a1.7 1.7 0 0 1-1.7 1.7h-1.8M12 15l4.5 5h-9z',
  cast: 'M3 8.5V6.2A1.7 1.7 0 0 1 4.7 4.5h14.6A1.7 1.7 0 0 1 21 6.2v11.6a1.7 1.7 0 0 1-1.7 1.7H14.5M3 12.2a7.3 7.3 0 0 1 7.3 7.3M3 15.9a3.6 3.6 0 0 1 3.6 3.6M3 19.5h.01',
  remote: 'M9 2.5h6A1.5 1.5 0 0 1 16.5 4v16a1.5 1.5 0 0 1-1.5 1.5H9A1.5 1.5 0 0 1 7.5 20V4A1.5 1.5 0 0 1 9 2.5zM12 5.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4zM10.3 14h.01M13.7 14h.01M10.3 17.5h.01M13.7 17.5h.01',
  devices: 'M3 5h13v10H3zM7 19h5M18 9h3v10h-3z',
  library: 'M4 4h4v16H4zM10 4h4v16h-4zM16 5l3.5-.8 3 15.6-3.5.8z',
  movie: 'M4 5h16v14H4zM8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4',
  series: 'M3 6h14v11H3zM7 20h6M20 9v10',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5 20 20',
  record: 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z',
  recordings: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z',
  // a cog (the old one read as a sun)
  settings: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  play: 'M8 5v14l11-7z',
  pause: 'M7 5h3v14H7zM14 5h3v14h-3z',
  stop: 'M6 6h12v12H6z',
  next: 'M6 5v14l10-7zM16.5 5h2.5v14h-2.5z',
  back10: 'M11 7 6 12l5 5M18 7l-5 5 5 5',
  fwd10: 'M13 7l5 5-5 5M6 7l5 5-5 5',
  fullscreen: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  exitfs: 'M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5',
  mini: 'M3 4h18v16H3zM3 15h18M10 8l2 2.5 2-2.5',
  close: 'M6 6l12 12M18 6 6 18',
  volume: 'M4 9h4l5-4v14l-5-4H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11',
  mute: 'M4 9h4l5-4v14l-5-4H4zM16 9l5 6M21 9l-5 6',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.8z',
  swap: 'M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  // how Movies and Series are laid out: posters in three sizes, and rows
  postersSmall: 'M4 4h4v4H4zM10 4h4v4h-4zM16 4h4v4h-4zM4 10h4v4H4zM10 10h4v4h-4zM16 10h4v4h-4zM4 16h4v4H4zM10 16h4v4h-4zM16 16h4v4h-4z',
  postersMedium: 'M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z',
  postersLarge: 'M4 4h6.5v16H4zM13.5 4H20v16h-6.5z',
  rows: 'M4 5h4v5.5H4zM4 13.5h4V19H4zM11.5 6.5H20M11.5 9.5h5M11.5 15H20M11.5 18h5',
  guide: 'M3 5h18v14H3zM3 10h18M8 10v9M14 10v9',
  sort: 'M8 19V5M5 8l3-3 3 3M16 5v14M13 16l3 3 3-3',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  live2: 'M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5v.5',
  menu: 'M4 6h16M4 12h16M4 18h16',
  more: 'M4.7 12a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M10.7 12a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0M16.7 12a1.3 1.3 0 1 0 2.6 0a1.3 1.3 0 1 0-2.6 0',
  pip: 'M3 5h18v14H3zM12 12h7v5h-7z',
  /** Video: fill the whole screen / fit it inside the safe area (clear of the camera) */
  fill: 'M3 8V5h3M18 5h3v3M21 16v3h-3M6 19H3v-3M7 9h10v6H7z',
  fit: 'M6 5v3H3M18 5v3h3M18 19v-3h3M6 19v-3H3M9 9h6v6H9z',
  rewind: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4 4v4h4',
  forward: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M20 4v4h-4',
  cc: 'M3 6h18v12H3zM10.5 10a2.2 2.2 0 1 0 0 4M17 10a2.2 2.2 0 1 0 0 4',
  arrowLeft: 'M19 12H5M11 6l-6 6 6 6',
  sliders: 'M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4',
  signal: 'M4 19v-3M9 19v-7M14 19v-11M19 19V4',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  streams: 'M12 3 3 7.5l9 4.5 9-4.5zM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5',
  copy: 'M8 8h12v12H8zM4 16V4h12',
  check: 'M5 12l5 5 9-10',
  tv: 'M3 6h18v12H3zM8 21h8',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  trophy: 'M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M9 20h6M10 17h4',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0',
  catchup: 'M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4M12 8v4l3 2',
  eye: 'M3 12c0-2 4-7 9-7s9 5 9 7-4 7-9 7-9-5-9-7zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  hide: 'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.7 9.7 0 0 1 12 5c5 0 9 5 9 7a11 11 0 0 1-2.2 3.2M6.6 6.6C4.4 8 3 10.4 3 12c0 2 4 7 9 7a9.6 9.6 0 0 0 4.4-1.1',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  moon: 'M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  lock: 'M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zM8 11V7a4 4 0 0 1 8 0v4',
  unlock: 'M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zM8 11V7a4 4 0 0 1 7.8-1.2',
  clockPlus: 'M11 3.06A9 9 0 1 0 20.94 13M12 7v5l3 2M18 2v6M15 5h6',
  clockMinus: 'M11 3.06A9 9 0 1 0 20.94 13M12 7v5l3 2M15 5h6',
  clockLive: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 12h.01M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7',
}

/**
 * Skip back / forward: an arrow around a circle with the seconds drawn inside it, in the same
 * drawing so the number is always centred and in proportion at any size.
 */
export function SkipIcon ({ dir, seconds, size = 22 }: { dir: 'back' | 'forward', seconds: number, size?: number }) {
  const back = dir === 'back'
  const arc = back ? 'M12 4.5A8.5 8.5 0 1 1 4.64 8.75' : 'M12 4.5A8.5 8.5 0 1 0 19.36 8.75'
  const head = back ? 'M14.6 2.2 12 4.5l2.6 2.3' : 'M9.4 2.2 12 4.5 9.4 6.8'
  return (
    <svg
      className="icon skip"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={arc + head} />
      <text
        x="12"
        y="13"
        dy="0.36em"
        textAnchor="middle"
        fill="currentColor"
        stroke="none"
        fontSize={seconds >= 100 ? 6 : 7.6}
        fontWeight={750}
        letterSpacing="-0.3"
        style={{ fontVariantNumeric: 'tabular-nums' }}
      >
        {seconds}
      </text>
    </svg>
  )
}

export function Icon ({ name, size = 20, filled, className, title }: {
  name: string
  size?: number
  filled?: boolean
  className?: string
  /** a tooltip, for an icon that is a mark by itself and not inside a labelled button */
  title?: string
}) {
  const fill = filled || name === 'play' || name === 'pause' || name === 'stop' || name === 'record' || name === 'next'
  const sw = name === 'rewind' || name === 'forward' ? 2 : 1.8
  return (
    <svg
      className={'icon ' + (className || '')}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      fill={fill ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={fill ? 0 : sw}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {title && <title>{title}</title>}
      <path d={paths[name] || paths.info} />
    </svg>
  )
}
