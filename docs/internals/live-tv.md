# Live TV

How a channel gets from the provider to the people watching it: one connection for all of them, a provider that is full, and changing channel quickly.

## Tuner

One provider connection per live channel, written to a ring buffer on disk. Every viewer and every recording reads that buffer at its own position. This is why two viewers cost one connection and why pause and rewind are per viewer. Nothing else goes into the buffers folder: it is emptied when the server starts and when it stops (`Tuners.clearBuffers`), as a killed server leaves gigabytes there. What goes into the buffer has been through `stream/stitch.ts`: one unbroken clock across the provider's reconnects, repeats and jumps, so nothing that reads it has to know about those. Only a change of what is inside (a codec, the sound gone) is marked (`discontinuities`), and readers start afresh there: whoever begins a little back in the buffer never begins before the last of them. A recording is no viewer: whatever closes a channel that nobody watches asks whether it is being recorded (`recordings`), in any quality (`recordedChannel.test.mjs`). Which sound is converted goes by the track the web player takes, the first it knows (`soundNeedsFix`, `stream/ts.ts`), not by whether there is AAC somewhere.

## Connection limiter

Each source has a connection limit: set by hand, else what the provider reports, else one stream. Anything that opens a provider connection (live, movies, catch-up, proxied HLS) takes a slot from `net/limiter.ts` first.

## Logins

A source may have more than one login (a provider that sells a username and password per stream). Each is counted by itself, a slot belongs to one of them, and the address is rewritten for it: open the connection with `slot.url(address)`, never the bare address (`core/src/lib/logins.ts`).

## Only the last channel counts

Each player says which page it is (`lane`) and counts its requests (`turn`). A new one gives up whatever that player asked for before, also while it still waits for a connection, and closes a channel it only passed (`stream/players.ts`, `Tuners.leave`). The player itself waits for a run of quick steps to end before it asks (`channelStep`). Catch-up goes by the `lane` too: whatever a player asks for next, or closing it, ends its stream at the provider at once (`StreamProxy.endLane`). Don't leave that to the browser: mpegts.js in Chrome only lets go when the next piece arrives, and until then a one-stream provider refuses the next request. Whatever opens a channel for an outside player passes `streamLive`'s signal on, or a channel flicked past is opened for nobody and the next one waits for it; nothing is answered before the first bytes come (`liveZap.test.mjs`).

## Never ask a provider right after hanging up

One was measured: asked 0.1 s after a connection was closed, it refused that and everything else for minutes, and each further try made it last; 0.4 s was always enough, wherever the last request was cut off. So every hang-up on a login is noted (`Slot.hungUp`, giving a slot back does it too), and whoever asks next waits 0.6 s: films `REST_MS` (`soon`, `Slot.rest`), everything else `SETTLE_MS`. That was twice as long once, which everybody who changed channel or left catch-up sat out, and a provider measured gave the next stream half a second after the last one every time. A skip overtaken in that time never reaches the provider. A provider that needs longer is found out (`Slot.refused`, `refusedSoonAfterClose`), for a quarter of an hour or until its source is saved again. One that stays full is left alone for a while, also by the other ways of playing the same film (`Slot.full`). Only a refusal that means it makes the pause longer (`refusedSoonAfterClose`: a limit status, or a "not found" that was over a moment later); whether to ask again, `recentlyFreed` says. One dead channel made every channel change slower for an hour. Don't "try and see" in small steps. A channel skips the pause only where the provider allows so many streams that it couldn't see one too many even if it still counts what ended in the last 4 s (`roomAnyway`), and not once it has refused one for being too soon. The pretend provider in `onestream.test.mjs` fails a test that asks it too soon.

## A provider that says it is full

A provider that says it is full may go on counting a stream for minutes after it ended. `HttpTsInput` (`stream/inputs.ts`) keeps asking for five, and the player says so in words (`player/Working.tsx`, under the spinner and, between channels, on the logo card, which lies over it; `waiting` in the tuner's status; an iPhone, whose playlist can't say why it isn't there, asks for that status too: `followTuner`). Room made for a channel (`Tuners.reclaim`) must never be that channel's own: say who is asking. Only a stream of ours that is really open ends the waiting early. How often it is asked is counted for the login, whichever channel is tried (`channelAskIn` in `net/limiter.ts`): anew with each channel, somebody trying one after the other had it asked every few seconds for a quarter of an hour, and nothing played. A channel just picked waits 10 s at most. Meanwhile it is asked how many streams it counts (`hasRoom`), which opens none, and for the channel as soon as one is free.

## What comes isn't always a channel

An answer counts once there is MPEG-TS in it: a 200 with a page in it was asked for again for ever. A playlist at an address that doesn't look like one goes to ffmpeg. ffmpeg that says nothing for half a minute is started again. What an ffmpeg of ours begins has a clock of its own: `connected(true)`, or the stitcher takes it for the provider repeating itself. The clock is set back once, at the start, if it would run over its end within 13 hours, where mpegts.js stops for good. Sound that is listed and never comes isn't waited for (`soundless`, `SOUND_WITHIN` in `stream/tuner.ts`: 3 s in which the picture did come): where it is converted, the channel goes on without it, and has it again should it come after all, marked as a change of what is inside. Not done for catch-up, nor for an iPhone.

## The limit on conversions

The limit on conversions counts what is watched. Ask `tuners.roomToConvert()` before starting one: it first ends what nobody is on any more, such as the quality a player just left. A channel's conversion is counted from when it is let in (`starting` in `tuners.ts`), as its ffmpeg may start seconds later.

## The tuner is nobody's

HDHomeRun has the whole lineup, adult groups included, except what is locked or left out, whatever the first admin's profile hides; what it plays is in no history. A channel's number, once given, is kept (`api/channelNumbers.ts`, `hdhrNumbers` in `kv`), as Plex knows a channel by nothing else. A long answer to another app goes through `api/longAnswer.ts`, piece by piece and compressed, never `ctx.json`: that held everything up for seconds.

## Greyed-out channels

Greyed-out channels are those this device could not have: `/api/now` says how many of a provider's streams would end by themselves if it asked (`yours`, `Tuners.letGoFor`), and `data/outOfReach.ts` (tested) does the sum. With one stream everything looks in use to whoever is using it, so don't go by `full` alone.

## A channel's first picture is shown at once

A channel's first picture is shown at once (`player/cushion.ts`, tested; `beginLive` in the controller), with a quarter of a second in hand. The second and a half it should have is made up while it plays, at 95% speed. Not with simple graphics, nor while two devices keep in step, as those use the speed themselves: there it is waited for first. Should it run dry meanwhile, `ranDry` fills up as ever. The player reads along from the channel's first byte, before there is any (`RemoteTunerSource.waitForData`), and mpegts.js gathers nothing (`enableStashBuffer: false`): its quarter of a megabyte was most of a second at a live channel's pace. The card between channels goes when the first picture is there (`pictured`), a moment before it moves.

## The seek bar

The seek bar reaches as far as `player/reach.ts` says (its sums, tested). On a live channel with an archive that is the beginning of the programme: what was kept here is jumped to, anything before it is played from the archive (`seekOnBar` in `player/bar.ts`, also for a phone used as the remote). A programme that is still on has the same bar in catch-up, from its beginning to live, so nothing moves when it changes over. Going back must never end with nothing playing: refused, it returns to live (`cameFrom`), and where the archive's copy ends it goes on from there, or live (`archiveEnded`).

## Live or rewound

Live or rewound goes by what the person did (pauses and steps back, added up in `player/behindLive.ts`, tested), not by how far behind the picture is: a channel starts some seconds back, and a provider that sends a dozen at once keeps them in hand all along. Only a minute behind is never live. Ask `atLive`; don't compare `position` with `liveEdge`. A skip forward goes no nearer to live than it plays well (`seekLive`), and every time on a channel is the server's (`serverNow` in `remoteSources.ts`), never this device's.

## An outage isn't the channel's fault

When nothing answers at all, the server says so (`unreachable`, `HttpTsInput`), and a channel that was on is asked for every minute for half an hour (`askAfter` in `player/carryOn.ts`, tested; `waitsForNetwork` in the controller), unless another provider may have it. Otherwise what stopped is given up two minutes after it last played: that once included outages, so a router that started again ended what was left on all night. One failure is one go: whatever the `fatal` handler has seen to must not be thrown as well.

## Starting on the last channel

Starting on the last channel (`app/startLive.ts`), a setting of the device, off unless turned on: the profile's last channel plays when the app opens, in the group that was open here last if that has it. A locked channel is left alone. Not when nothing was playing on this device as the app was last left (`followPlaying`): what the leaving itself ended (a TV's Home button, a closed tab) counts as playing.
