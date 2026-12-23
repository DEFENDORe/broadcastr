// What kind of picture and sound this is, in the few words of an info bar: "1080p", "50 fps", "5.1".

/** Heights as they are called; a picture is often a few lines short of one */
const CALLED: [from: number, name: string][] = [
  [2000, '4K'], [1300, '1440p'], [1000, '1080p'], [700, '720p'], [560, '576p'], [470, '480p'],
]

export function pictureTags (
  s: {
    width: number
    height: number
    media: { fps?: number, audioChannels?: number } | null
    /** Sound that is made stereo on its way here */
    audio?: { action: string } | null
  }
): string[] {
  const tags: string[] = []
  // (a wide film has black bars cut off: its width says more than its height)
  const height = Math.max(s.height, s.width * 9 / 16 > s.height * 1.1 ? Math.round(s.width * 9 / 16) : 0)
  if (height) tags.push(CALLED.find(([from]) => height >= from)?.[1] ?? `${height}p`)
  // 24, 25 and 30 are what anybody expects; 50 and 60 are worth a word
  const fps = Math.round(s.media?.fps ?? 0)
  if (fps >= 48) tags.push(`${fps} fps`)
  const sound = s.audio?.action === 'convert' ? 0 : s.media?.audioChannels ?? 0
  if (sound >= 6) tags.push(sound >= 8 ? '7.1' : '5.1')
  return tags
}
