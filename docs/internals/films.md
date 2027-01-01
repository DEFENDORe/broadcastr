# Movies and episodes

How a film is played: over one connection to the provider, as it is or converted, and what is said when it can't be.

## Play plan

The client says what it can play (`ClientCaps`); the server answers how to play this item: direct, remuxed, transcoded, or HLS (`core/src/play.ts`, `POST /api/play`). HLS for an iPhone: Dolby Vision is taken out of a copied picture (HDR10 stays). HDR is not declared in a playlist above, though Apple's rules ask for it: tested on an iPhone, a declared stream never started and the plain one plays (`servePlaylist`). A copied film is cut every 2 s, between keyframes where need be, and a converted one has a keyframe as often (`hlsOutput`): an iPhone fetches a first segment of 7 s or more over and over and never shows it, and films often put keyframes 10 s apart. A Mac's player is more forgiving than an iPhone's, so passing on a Mac proves little. Should a repackaged film still show no picture 10 s after its details, it is converted, and that device converts it straight away from then on (`player/noPicture.ts`, tested, and `player/convertFirst.ts`). Every place skipped to is a stream of its own: whatever is timed belongs to one of them, or a skip at the wrong moment looks like a film that won't play. HEVC off Apple's devices is claimed only where the browser says a chip decodes it (`caps.ts`).

## ffmpeg never fetches a provider's film itself

It opens a connection for the next place in a file before it lets go of the last, and a provider that means it when it says one stream refuses that: nothing came, and no error either. Hand ffmpeg and ffprobe `await overOneConnection(slot, address)` (`stream/oneConnection.ts`) instead: they read it from the server, on an address only they know, which closes the last connection first and asks again when the provider still counts it. It ends with the slot. What Node can't fetch, ffmpeg is sent to itself. When the provider won't give the rest of a film, ffmpeg goes on with what is remembered of it: the beginning, then the last seconds, properly ended, and the player took the film for watched. So whoever starts ffmpeg on one passes `lost` and stops it there: the player shows what came before that, and then asks for the rest. Catch-up is read from front to back (`-seekable 0`) and needs none of it. A film request given up while it waits for a stream leaves the queue (`signal`), or the next skip waits for its turn too.

## A provider's film has one way out

A provider's film has one way out , `sendFilm` (`stream/sendFilm.ts`), for browsers and for ffmpeg. What is read of a film every time it starts (the beginning, the index) is remembered in `stream/filmPieces.ts`, in memory, with a limit: ffprobe has read it before anything plays, so a film then opens one connection, not four. Browsers ask in steps of 32 KB, ffmpeg for exact places: the provider is asked from the step before (`STEP`), or the index would be fetched twice. Whether more is wanted than was remembered can't be seen, only that nobody jumps away: so there is a moment's wait (`stays`) before the provider is asked. A refusal doesn't always say so: it may be a 404, a page, or "200 OK" and nothing at all (`theFilm`), and is asked again a few times, further and further apart. What breaks off is fetched from there on. What a provider lists and never sends is called that (`missing` in `vod.ts`), and no other way of playing it is tried. The connection it was looked into over after Play stays open for that device's player (`stream/handedOn.ts`), 6 s at most, and gives way to anybody else.

## What is read of a provider's film is kept while it plays

What is read of a provider's film is kept while it plays (`stream/filmKept.ts`): a file on the disk with holes in it, filled as the film is handed out (`sendFilm`) and no faster. Nothing is ever fetched for the sake of having it: some providers send a film little faster than it plays, and one that is asked for more than is watched takes that for a download. A place that was read needs no provider again, whoever asks and however it is played; `sendFilm` only tells the reader that somebody reads there once the disk has nothing. The reader puts there what it fetches as it comes (`FilmReader.add`), the half minute it is ahead of whoever reads included: after a pause the connection is gone, and that half minute plays without the provider, who may still be counting it. Gone ten minutes after it was last read, beyond 20 GB, with less than 5 GB of disk left, and when the server starts or stops. It can be turned off (`keepFilms`, Settings → Streaming & recording), and what was kept of a file the provider has since replaced goes with what was remembered of it (`forgetFilm`). Only where the disk leaves holes in a file, which is tried out at start-up (`makesHoles`): a film's index is read from its end before anything plays, and on a disk without holes that would cost the whole film in zeros, uncounted by the limits here. Untried on Windows, where a file has no holes unless it is asked for: there nothing is kept until somebody does that. The tests are in `filmKept.test.mjs`; `onestream.test.mjs` turns it off, as those are about what a provider is asked and answers, which a kept film mostly spares it.

## A film may be read in two places at once

Some have all the sound behind all the picture, a gigabyte away, and Chrome then reads both with a request each. Ended in turn for the sake of one connection, as they once were, they kept asking again, a connection a second: the film stuttered, and the provider refused everything for minutes. So the requests of one player (its lane) share a `FilmReader`: it reads 16 MB ahead into memory and goes elsewhere only when somebody has nothing left to read there. It keeps 8 MB behind them too (`BEHIND`): what they were handed is not what they have read, and they come back 2 to 3 MB before it, which with less kept was asked of the provider again, 16 MB that were here already included. It outlives a request (`BACK_IN`), as a skip is one request ended and another begun, and Chrome hangs up whenever it has enough in hand. The player says when it is done (`endLane`), and whoever else needs the stream meanwhile gets it (`quietFilms`). Every hang-up saved counts: when it is done it tells the log what it asked for, how long that took and how much came (`Slot.note`), and a refusal says how many connections there were in the minute before. A session is one device's (`VodSessions.session`), never the profile's: two may watch the same film. Its tests are in `filmReader.test.mjs`, with a film of that kind made by `test/apart.mjs`. A provider that holds the connection and sends nothing for 10 s while somebody waits is hung up on and asked for the rest (`fellSilent`).

## Some send a film little faster than it plays

Some send a film little faster than it plays , a portion a second, and notice a hang-up only with the next portion. Asked half a second after it, they saw two streams at once and refused everything for three minutes. `FilmReader.lag` sees how a film comes and says so when it hangs up (`Slot.hungUp(lag)`; left out: as the last time), and whoever asks next waits that much longer. That they are full is asked again three times in 8 s (`FULL_AGAIN`), then once at a time for three minutes (`Slot.wasFull`): the more they are asked, the longer it lasts. The player hears that the provider is `full` (`POST /api/play/problem`). A film that was playing then waits and is asked for again every half minute, at the same place, for five minutes (`waitsForRoom`; the player says that it is trying again): a provider goes on counting the stream that ended when the film was paused or skipped in, and people pressed "Try again" into that, which only made it last. One that has waited that long stops with the reason; Play and "Try again" go on from it (`tryAgain`).

## What can't be played says why, once

A file here that is gone or may not be read is refused when Play is pressed (`PlayPlans.of`), before anything is tried. A media server (Plex, Jellyfin, Emby) is no provider: it counts no connections and means what it says, so it is asked once and given five seconds (`own` in `askFilm.ts`), and what it answers is said by its name (`serverSays` in `stream/vodInfo.ts`): it has lost the film (its libraries are read again: `MediaServers.lookAgain`), is switched off, or no longer accepts the sign-in. Switched off, it used to keep the player trying every way for 50 seconds, and then the message was about converting. No stream to be had, as another device has it, is a reason too (`refusedRoom`): without it the player took the film for one it can't play. When no other way of playing will do better, the reason is `final` (`Vod.problem`), and the player stops there and shows it instead of going on to repackaging and converting. A converted film of which nothing comes answers with that reason, not with "200 OK" and nothing. The tests are in `unplayable.test.mjs`. A provider that isn't there at all (nothing answers at its address: `nobodyThere` in `askFilm.ts`) is final too, however the film is played, and the login remembers it for a moment (`Slot.away`), or each way of playing it waited for the same silence.

## Looking ahead

While a film's page is open, the server looks into its file (`stream/ahead.ts`, `POST /api/play/ahead`), which is most of the wait after Play. It is on the provider's connection, so it only takes a spare one (`limiter.takeSpare`, never queueing), one title at a time, not shortly before a booked recording, and stops when the page closes or anything else wants the stream (`tuners.yielding`). Play pressed while it looks takes over its answer (`join`). Anything else done before it is asked for belongs on the same terms.

## An iPhone's film

An iPhone's film is a session of segments (`stream/hls.ts`) that holds the provider's stream until ffmpeg has read it all (`through`). Start one with `hls.take`: what the same player had ends before the new one asks for the stream, and what it still waits for is given up. A paused film asks for nothing, so it is kept for minutes, unless somebody else needs the stream (`endQuiet`).

## A film for an iPhone goes to the disk

A film for an iPhone goes to the disk as fast as it can be copied. With less than 1 GB left ffmpeg is stopped and the playlist closed: the player shows what there is and asks for the rest, which takes its place (`watchDisk`). A live channel's buffer makes do with what there is (`RingBuffer`).

## Chapters stay out of an MP4 made on the way

Chapters stay out of an MP4 made on the way (`-map_chapters -1`): ffmpeg gives them a track of their own, and with `delay_moov` nothing is written before every track has something, which for that one was at the end of the film.

## A file on a media server

A file on a media server is looked into like a provider's (`FilmLooks.media`): what Plex and the others say of it has no subtitles in it, nor how its colours are kept. Their word is taken only until then, or when it can't be read.

## A recording or catch-up whose picture a player can't show

A recording or catch-up whose picture a player can't show is converted on the way, as a film is (`PlayPlans.converted`; `serveStream` takes both as files). What is in a recording is looked up before it plays. What is in an archive isn't known beforehand and looking would cost a connection, so there the player finds out, says so (`force`), and remembers the channel until the page starts again (`unshown`).

## Less than was promised

Less than was promised must never end properly. An answer with a length that breaks off is destroyed (`pipeWeb`, `whole`): ended, the browser takes what it has for the whole film and stops there as if it were over.

## The Android TV app's own player

It plays films itself ([player.md](player.md#the-android-tv-app-has-a-player-of-its-own)), and says so with `own` in its caps. Then Matroska with Dolby sound is sent as it is, and another sound track needs no repackaging: the plan names it. A picture taller than its chip takes (`tallest`) is converted to 1080p, or to 720p if that is as far as it goes, unless something smaller was asked for. What it gives up on is asked for again with the page's own caps.
