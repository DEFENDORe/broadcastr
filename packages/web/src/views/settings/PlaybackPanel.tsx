// Settings: how things play.

import { useSettings, useIsAdmin } from '../../app/state'
import { updateSettings } from '../../app/actions'
import { LANGUAGES } from '@broadcastr/core/lib/tracks'
import { settingsSection } from '../../app/nav'
import { Icon } from '../../ui/Icon'
import { useEvenness, canEven, chooseEvenness, EVENNESS, type Evenness } from '../../player/evenSound'
import { openTab } from './IptvManager'
import { chooseOwnPlayer, ownPlayerStore } from '../../player/ownPlayer'
import { player } from '../../player/controller'
import { useStore } from '../../lib/store'
import { shell } from '../../shell/shell'
import { Group, Row } from './parts'
import { SUB_SIZES } from '../../player/Subtitles'

/** How high the sample of the subtitles is (px): a picture in small */
const SAMPLE_HEIGHT = 200

function EvenRow () {
  const even = useEvenness()
  return (
    <Row
      label="Even volume"
      scope="device"
      hint="On: adverts no louder than the programme, and quiet channels brought up. Night: voices up and loud scenes down as well, for low volumes. Plays in stereo. Also in the player's options."
    >
      <select value={even} onChange={(e) => chooseEvenness(e.target.value as Evenness)} aria-label="Even volume">
        {EVENNESS.map(([e, label]) => <option key={e} value={e}>{label}</option>)}
      </select>
    </Row>
  )
}

/** The Android TV app, which has a player of its own */
function OwnPlayerRow () {
  const on = useStore(ownPlayerStore, (s) => s.on)
  return (
    <Row
      label="This TV's own player"
      scope="device"
      hint="Plays video with the TV's own chip: lighter and smoother, above all on a small stick. Turn it off if something looks wrong here. Even volume, and watching in step with another device, use the other player by themselves."
    >
      <select
        value={on ? 'on' : 'off'}
        aria-label="This TV's own player"
        onChange={(e) => { chooseOwnPlayer(e.target.value === 'on'); player.otherPlayer() }}
      >
        <option value="on">On</option>
        <option value="off">Off</option>
      </select>
    </Row>
  )
}

export function PlaybackSettings () {
  const s = useSettings((x) => x)
  const admin = useIsAdmin()
  return (
    <>
      <Group title="Player">
        <Row
          label="Streaming quality"
          hint="Lower qualities are converted by the server (handy on mobile data or a slow connection). Original passes the stream through untouched."
        >
          <select
            value={s.streamQuality}
            aria-label="Streaming quality"
            onChange={(e) => updateSettings({ streamQuality: e.target.value as typeof s.streamQuality })}
          >
            <option value="original">Original</option>
            <option value="1080p">1080p</option>
            <option value="720p">720p (saves data)</option>
            <option value="480p">480p (mobile data)</option>
          </select>
        </Row>
        {shell?.ownPlayer && <OwnPlayerRow />}
        {canEven() && <EvenRow />}
        <Row
          label="Intros and recaps"
          hint="Where they are comes from your Plex, Jellyfin or Emby server, or from the chapters in your own files. Credits always ask first, and go on to the next episode."
        >
          <select
            value={s.skipIntros}
            aria-label="Intros and recaps"
            onChange={(e) => updateSettings({ skipIntros: e.target.value as typeof s.skipIntros })}
          >
            <option value="button">Show a button to skip</option>
            <option value="auto">Skip by themselves</option>
            <option value="off">Leave them alone</option>
          </select>
        </Row>
        <Row
          label="When an episode ends"
          hint="Also a recording, when there is another of the same show. Asking frees your provider’s stream when somebody has fallen asleep: without an answer the video closes after two minutes."
        >
          <select
            value={s.afterEpisode}
            aria-label="When an episode ends"
            onChange={(e) => updateSettings({ afterEpisode: e.target.value as typeof s.afterEpisode })}
          >
            <option value="next">Play the next one</option>
            <option value="check">Play the next, ask after four</option>
            <option value="ask">Ask each time</option>
            <option value="stop">Stop</option>
          </select>
        </Row>
      </Group>
      <Group title="Language">
        <Row
          label="Preferred language"
          hint="A movie or a show that comes in several languages is listed in this one first, and subtitles are in it."
        >
          <select
            value={s.lang}
            onChange={(e) => updateSettings({ lang: e.target.value })}
            aria-label="Preferred language"
          >
            <option value="">This device’s language</option>
            {LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          </select>
        </Row>
        <Row
          label="Sound language"
          hint="A movie or an episode with several sound tracks starts in this one, when it has it."
        >
          <select
            value={s.audioLang}
            onChange={(e) => updateSettings({ audioLang: e.target.value })}
            aria-label="Sound language"
          >
            <option value="">As the file has it</option>
            {LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          </select>
        </Row>
        <Row
          label="Subtitles"
          hint="For movies and episodes that come with subtitles. “Only for other languages” shows them when the sound isn’t in your language. They can always be turned on or off in the player."
        >
          <select
            value={s.subtitles}
            onChange={(e) => updateSettings({ subtitles: e.target.value as typeof s.subtitles })}
            aria-label="Subtitles"
          >
            <option value="off">Off</option>
            <option value="foreign">Only for other languages</option>
            <option value="on">Always</option>
          </select>
        </Row>
        {s.subtitles !== 'off' && (
          <Row
            label="Subtitle language"
            hint={s.subtitles === 'foreign'
              ? 'The language you read. A file has to say which language its sound is in, or it is taken for yours.'
              : undefined}
          >
            <select
              value={s.subLang}
              onChange={(e) => updateSettings({ subLang: e.target.value })}
              aria-label="Subtitle language"
            >
              <option value="">Same as preferred language</option>
              {LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
            </select>
          </Row>
        )}
        <Row
          label="Subtitle size"
          hint="Also for the captions of a TV channel. They are as big as the picture is high, so they grow with it."
        >
          <select
            value={s.subSize}
            onChange={(e) => updateSettings({ subSize: e.target.value as typeof s.subSize })}
            aria-label="Subtitle size"
          >
            <option value="small">Small</option>
            <option value="normal">Normal</option>
            <option value="large">Large</option>
            <option value="largest">Largest</option>
          </select>
        </Row>
        <Row label="Behind the words" hint="What the words stand on, so they can be read over a bright picture.">
          <select
            value={s.subBack}
            onChange={(e) => updateSettings({ subBack: e.target.value as typeof s.subBack })}
            aria-label="Behind the words of subtitles"
          >
            <option value="none">Nothing (an outline)</option>
            <option value="shade">A dark shade</option>
            <option value="solid">Black</option>
          </select>
        </Row>
        <Row label="Subtitle colour">
          <select
            value={s.subColour}
            onChange={(e) => updateSettings({ subColour: e.target.value as typeof s.subColour })}
            aria-label="Subtitle colour"
          >
            <option value="white">White</option>
            <option value="yellow">Yellow</option>
          </select>
        </Row>
        <Row label="Where they stand" hint="Higher keeps them clear of a channel’s own ticker or scores.">
          <select
            value={s.subPlace}
            onChange={(e) => updateSettings({ subPlace: e.target.value as typeof s.subPlace })}
            aria-label="Where subtitles stand"
          >
            <option value="bottom">At the bottom</option>
            <option value="raised">A little higher</option>
            <option value="higher">Higher</option>
            <option value="top">At the top</option>
          </select>
        </Row>
        <div className="sub-sample" aria-hidden="true">
          <div
            className={`subs-over back-${s.subBack} colour-${s.subColour} place-${s.subPlace}`}
            style={{ fontSize: Math.round(SAMPLE_HEIGHT * SUB_SIZES[s.subSize]) }}
          >
            <div>This is how subtitles look.</div>
          </div>
        </div>
      </Group>
      {/* (both are the server's: nothing there for anybody else to open) */}
      {admin && (
        <Group title="Elsewhere">
          <Row
            label="Default stream"
            hint="Which one plays of a channel, movie or show that comes in several. Set for the whole server, so for everybody."
          >
            <button
              className="btn ghost small"
              onClick={() => { openTab('options'); settingsSection.set('iptv') }}
            >
              IPTV Manager<Icon name="right" size={15} />
            </button>
          </Row>
          <Row
            label="Rewind buffer, recording padding, converting"
            hint="Set for the whole server, so for everybody."
          >
            <button className="btn ghost small" onClick={() => settingsSection.set('server')}>
              Streaming &amp; recording<Icon name="right" size={15} />
            </button>
          </Row>
        </Group>
      )}
    </>
  )
}
