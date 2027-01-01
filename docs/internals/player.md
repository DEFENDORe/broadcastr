# The player

What the player in the web client does beside playing: subtitles, sound, going on by itself, helping itself, and what is around the picture.

## Playback helps itself

The player looks twice a second whether the picture moves (`player/stall.ts`) and tries the gentlest cure first; a browser that says it can't go on and has decoded nothing since the picture stopped (`dead`) is stuck, not busy, and is nudged after a second, not two and a half; a channel that stops is called again, a file that won't play as it is is repackaged, then converted (`instead` in `player/controller.ts`). What stopped is asked for again from where it was, a little further on each time it stops at the same place (`again`, `goOn`, `player/carryOn.ts`), be it live, catch-up, a film or a recording. Ask `currentSeconds()` for that place, never the video: until it is where it was meant to start (`placed`) its clock says 0:00, and a film that was to go on at an hour would begin again, and be remembered there. What somebody paused stays paused through all this (`held`), so a pause of the player's own has to say so (`ours`, `filling`). An error is shown only when nothing is left. Every time, it tells the server (`POST /api/play/problem`), so the log says what happened on a TV nobody was looking at.

## The sound track and subtitles a film starts with

The sound track and subtitles a film starts with are picked by the server, in the play plan (`pickAudio`, `pickSubtitle` in `core/src/lib/tracks.ts`, tested), from what the profile asked for in Settings → Playback and what the file says of its tracks. A player says which sound track it wants only once it knows (`trackKnown` in `player/controller.ts`): somebody chose one, or a plan said which plays (`audio`, `subtitle` in the plan). So a film just begun follows the settings, and the same film asked for again (a skip, another quality, a stall) keeps what it has. A track that isn't the file's first is repackaged, as when somebody picks one.

## Subtitles and captions

What a film can be played with is one list (`stream/subs.ts`, `filmSubs`): the text tracks in the file, then the files beside a library title (`Film.en.srt`, `Film.fre.forced.srt`: `sidecars`), then the tracks that are pictures (Blu-ray, DVD), which the player can only ask to have drawn into the picture (`burn` in the play request, `videoEncodeArgs({ burn })`: on the processor, and the film is converted for it). A provider's film gets its lines from what was read of it while it plays (`?kept=1`, `keptAddress`), never from the provider a second time, a stretch at a time (`feedSubs` in the controller, `player/vtt.ts`). ffmpeg is always asked for the subtitles' own times (`-copyts`) and they are moved to a converted film's clock here (`vttFrom`): left to ffmpeg, a line on the screen at the place it began from made every later one late. A live channel's closed captions (CEA-608, in the picture's data) are read by the server out of the tuner's buffer where a viewer is (`stream/captions.ts`, `Tuner.captions`, `core/src/lib/cea608.ts`) and put on a track by the stream's own clock (`player/liveCaptions.ts`); on or off is kept on the device for every channel. Not read: the second caption channel, 708's own services, DVB subtitles and teletext, and an iPhone's HLS. The app draws them itself, over the picture (`player/Subtitles.tsx`): the tracks are only `hidden`, so they keep the lines and say which are due. A browser's own drawing can't be given the same size and place everywhere, and one went on showing a caption after its track was gone. They are as big as the player is high, and how and where they stand is a profile's (`subSize`, `subBack`, `subColour`, `subPlace`, Settings → Playback). A Matroska file on this computer has its lines asked for a stretch at a time too (`subStretch.ts`, `x-subs-to`): all of them at once meant reading the whole file. ffmpeg doesn't stop at a time when only subtitles are read, and takes a cut for a fault it can get round: so an address for a part gives nothing more once it was cut (`keptAddress(film, part)`). A subtitle file not in UTF-8 is read by its language's old code page (`oldText`).

## Skipping intros

`core/src/lib/skips.ts` reads what Plex, Jellyfin, Emby and a file's chapters say, and drops what can't be right; `stream/skips.ts` decides whom to ask, when something starts to play. Nothing is ever detected here: a wrong button is worse than none. `web/src/player/skips.ts` offers it; `player.finish()` is "seen to the end, next one".

## What comes after an episode

What comes after an episode is a profile's choice (`afterEpisode`): the next, the next with a question after four that nobody touched anything in, a question each time, or nothing. `player/goesOn.ts` (its sums, tested, in `goesOnSums.ts`) answers `player.mayGoOn`; it is only asked when something ended by itself, never for Next or skipped credits, and after the sleep timer. A press on a phone used as the remote counts as somebody being there.

## Playing speed

Playing speed (`player/speed.ts`; its sums, tested, in `speedSums.ts`): not live, nor while two devices keep in step, as those steer by the speed. It is set as the video's default speed too, or the next source (a skip in a converted film) would play at 1. It goes on to the next episode of a show and to nothing else, and back to normal when the video runs dry twice in a minute.

## Set by hand for one title or channel, on the device

Set by hand for one title or channel, on the device (`player/perThing.ts`): the picture's shape (`player/shape.ts`: whole, zoom, stretch; a phone has its own button and pinch, `fill.tsx`) and by how much a title's subtitles are moved (`player/subTiming.ts`; lines are moved on their track, and asked for from the place they belong to).

## Preview pictures

`stream/stills.ts` takes one frame when somebody looks for a place (`?t=`, every ten seconds; the plan says where to ask: `stills`). Nothing is made beforehand or written to disk, and never over a provider connection. A provider's film has them of the parts that were read (`stillsOfSeen` in the plan; the player knows which: `player/seenParts.ts`), taken from what is kept of it. Which parts those are, only a player can say (the server knows the film in bytes, not in seconds): it says so with its place in the film (`seen` on `/api/progress`), the server keeps that with the film (`noteSeen`) and hands it to whoever plays it next (`stillsOf` in the plan), so the pictures are there after a page was opened again and on another device. The player passes them on to a phone used as its remote (`stillsOf` in `RemoteState`). `web/src/player/stills.ts` asks for one at a time, the newest first. A phone used as the remote shows them over its own line too: the device that plays says where they are asked for (`stills` in `RemoteState`, an address of this server and nothing else: `stillsAt`).

## The system's media controls

`player/mediaKeys.ts` tells the system what plays (`about.ts` has the words and the picture, also for a phone used as the remote) and takes its buttons: keyboards, headphones, the lock screen. A press can arrive there and as a key too: `firstPress()` drops the second. Not in the TV apps, which hand their buttons to the page themselves.

## Sleep timer

`player/sleep.ts` (its sums, tested, in `sleepClock.ts`). It fades the sound with `player.fade`, which keeps that out of the remembered volume: change the volume that way for anything that isn't the person's own setting.

## Even volume

`player/evenSound.ts` (its sums, tested, in `loudness.ts`) sends the video's sound through the browser's audio engine. That can't be undone for a video element, and when the engine stands still so does the video: so nothing is routed until somebody turns it on and the engine runs, and it is kept running from then on. Not on iPhones and iPads.

## Full-screen live TV

The list of channels over the picture is `player/ChannelsPanel.tsx`: it is one of the player's panels (`Panel`), but takes the place of the controls. The last channel (`player/lastChannel.ts`) and a typed number (`player/Typed.tsx`) go by `player/trail.ts` (tested): a channel left within 5 s was only passed, and a number is looked for in the list at hand first. Both play with the list they were found in, so up and down go on from there. Between two channels `ZapCard.tsx` shows the new one's logo over the last picture's colours; the controller keeps that picture (`lastPicture.ts`) before it lets go of the video.

## What is playing is marked

What is playing is marked in the guide, the channel list, on Home and in a show's episodes. Ask `usePlaying()` (`app/playing.ts`), not the player: it also knows what plays on the device being driven. Which programme of a channel that is (live, rewound to, or from the archive) is in `player/whatPlays.ts` (tested); the mark itself is `ui/PlayingMark.tsx`. A "Full screen" button is for what plays on this device: it calls `showFull()` (`player/fullscreen.ts`). Full screen always ends picture in picture (`player/pip.tsx`). Never `player.play` for something that plays already: that opens the stream again.

## Now playing

Now playing in the side menu (`app/nowPlaying.ts`) asks Live TV for a channel, its group and a moment (`liveReveal`). The guide then begins at the half hour of that moment, also when the picture is a little behind; rewound or from the archive, that moment is the place that plays (`watchedAt` in `player/position.tsx`), where the guide has a second, dotted line (`guide/PlayLine.tsx`). `LiveView` waits for that group's own list before it looks for the channel: the list on screen may have it too, but is about to be replaced. The group is scrolled into view by `GroupPanel` (`sought`). The group is the one the channel was started from, while that list still has it: Live TV, the list over the picture and Home say which group each of their lists is (`player/listGroup.ts`), and the player keeps the list. Only without one is it the group its provider has it in. Pressed again while still there, be it at once or a minute later, the button is full screen (`nowPlayingOrFull`), and in the mouse layout it has the full screen's picture while that is so. Somebody who has scrolled or moved about in Live TV since (a wheel, a finger, arrows, a dragged scrollbar, a click in the list of groups: only what a person does, as the list scrolls by itself too) is brought back first. A part of the group list that was folded away opens when the group that is looked for is in it (`soughtKey`), and only then.

## Another stream of the channel that plays

Another stream of the channel that plays is a button in the player's bar (`Controls.tsx`, the panel's `version` page), there whenever the channel has more than one. The list it was started from may know only some of them (a favourite, a provider's group), so the server is asked for all (`Versions.streamsOf`, `player/streams.ts`): use `streamsOf(state)`, not `item.channel.variants`. What marks a row as playing passes them to `rowIdFor`, as the row may be another of them.

## What TMDB knows of what is watched

What TMDB knows of what is watched is beside the picture the same way (`player/AboutPanel.tsx`, an (i) button in the player's bar): a film, an episode with its show, or a channel's programme that is one of TMDB's (`useOnTvKnown`), with its poster, what it is about and who is in it. It and a game's numbers are one frame (`player/SidePanel.tsx`: `isSide`, `OverPage`, the `.gs-side` column), so they look and behave alike and anything new of that kind goes there: never over the big picture, kept open from the small player to full screen and on to the next episode or programme (while that is being found out it stays; it goes when there turns out to be nothing).

## Whose full screen it is

The player asks for the browser's full screen when a picture is made full screen, and leaves it when the picture is made small again only if it was the player that asked (`player/pictureScreen.ts`: `fillScreen`, `leaveScreen`). A window that had the whole screen already keeps it: backing out of a video with a controller used to drop the app into a window. Only the button and the key that are for the screen itself (F) leave it whoever entered it.

The TV layout takes the whole screen and keeps it (`app/couchScreen.ts`, tested). A browser gives it only to a press, so it is taken with the first one and again with the next whenever it was lost; F only makes the picture small there. The ways out are a controller's Menu button, respected until it is pressed again, and leaving the layout with T or in Settings. Moving the mouse puts the layout away and leaves the screen as it is: a nudged table shouldn't shrink the window. Esc is Back there, but a browser keeps it for leaving the full screen unless `navigator.keyboard.lock` has it, which only Chrome and Edge have, and only over https or on `localhost`; elsewhere Esc leaves, and the next press takes the screen back.

## The full-screen picture is a step in the browser's history

The full-screen picture is a step in the browser's history (`app/steps.ts`, tested), so a phone's Back leaves the picture and not the page behind it. `history.back()` only happens a moment later: never call it, or `pushState`, anywhere else. A TV app has no such step, as its Back is ours.

## The small picture on a Fire TV Stick

The picture in the corner and the one beside the guide were a black box on a Fire TV Stick, while the server saw it play and the whole screen was fine. What the small ones had and the large one didn't: rounded corners, a shadow and a layer of their own. In the Android TV app (`html.android-tv`, `tv-player.css`) they have none of those. Found by comparing, not by seeing the fault: an emulator draws both well.

## The Android TV app has a player of its own

A WebView unpacks a video in the page and draws it as one more part of that. A Fire TV Stick could do that or a guide, not both. So in that app everything is played by Android's own player (Media3, `clients/android`: `Picture.java`), which draws with the TV's video chip, and the page is only told how it goes, four times a second. (0.5.0 of the app did so with live channels only: it says no `films`, and the rest plays in the page.)

- **The page's one `<video>` stands for it** (`player/ownVideo.ts`): while it plays, the element's own properties (`currentTime`, `buffered`, `paused`, `play()` …) answer for the app's player, and its events are sent when that does something. `controller.ts` and `recovery.ts` don't know the difference. `OwnTs` has the same face as `TsPlayback` (`tsEngine.ts`): it reads the same bytes of the server's buffer, by their number, and rewinding is starting again at another byte.
- **Films** it opens by their address and reads by itself, MKV included; it jumps in them too (`seek`), and until it says that it is there (`sought`) the video is `seeking`. What the server converts, and catch-up, comes from its beginning and can't be jumped in: then `seekable` is empty and a skip asks the server anew, as in a browser. Recordings are read by their bytes, like a channel.
- **It plays more than a browser**, so the server is told what (`ownCaps`, from `Plays.java`, the chips the device has): Dolby sound in any container, any of a file's sound tracks (`audio` in the plan), and how tall a picture its chip takes (`tallest`; what is taller is made smaller).
- **Subtitles of a film** are on the page's video as ever, but an empty video never says which line is due: `Subtitles.tsx` finds that by the clock (`dueAt`).
- **The picture is behind the page** (`ownPlace.ts`), which is seen through where it paints nothing (`html.own-picture`, `html.own-docked` in `tv-player.css`). Whatever gets a background over the picture hides it. In the TV layout the page lies over the side menu, so beside the guide there is a hole where the picture is, and the page is painted round it. The small picture in the corner lies over the page's lists: that one the app draws in front of the page, so its words are in a strip under it, and it goes away while a dialog is over it. After the last video is closed the app is told to take its picture away: nothing paints over the one in the corner.
- **When not** (`ownPlayer.ts`): turned off in Settings → Playback; a channel it couldn't play (the page's player gets it at once, and after three such channels all of them, until the app is opened again; films are counted by themselves); even volume and two devices in step, which need the video to be the browser's.
- **Captions** it reads itself (CEA-608, the first channel) and passes on as words; `Subtitles.tsx` draws them like any other.
- **Only the server's own streams are opened**: the page says a path, the app puts the server it is showing in front and takes only channels, films, recordings and `/api/proxy`. It sends the page's sign-in to nobody else, and follows no redirect.
- The Android TV emulator's video chip (`c2.goldfish.h264.decoder`) stops after some ten pictures, while the sound goes on. That is the emulator: leave it out with a `MediaCodecSelector` to try things there.
