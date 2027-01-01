# Working on broadcastr

A guide for anyone changing this code, human or AI. The README says what broadcastr does and how to run it; this file says where things are and what the rules are. How each area works is in [docs/internals](docs/internals), one file each: see [Before you change something](#before-you-change-something).

## Check your work

```sh
npm run typecheck    # all four packages; also finds variables, imports and parameters nobody uses
npm run lint         # headers, long lines, circular imports, exports nobody uses (scripts/lint.mjs)
npm run build        # web client, then server (the tests run the built server)
npm test             # needs ffmpeg on the PATH (vendor/ffmpeg after npm run ffmpeg); a few minutes
```

What to run before calling a change finished:

- **Only the web client changed** (`packages/web`): the first three, and its own tests, which take seconds: `node --test packages/web/test/*.test.mjs`.
- **Anything else changed** (the server, `core`, the scripts): all four.
- **Before a commit:** all four, whatever changed.

The tests start real servers on fixed ports (between 7731 and 7797, and 18800 and 18806, with stand-ins for outside services between 9931 and 9983), so they fail if one is already running there.

## Where things are

| Package | What it holds |
| --- | --- |
| `packages/core` | Code the server and the web client share: types, M3U/XMLTV/Xtream parsers, guide matching, sports, TMDB parsing. No Node or browser APIs. |
| `packages/server` | The server. Node 22, `node:sqlite`, ffmpeg as a child process. No web framework. |
| `packages/web` | The web client (React 19). The server serves it, to a browser or a TV app. |
| `packages/desktop` | The desktop app (Electron): runs the server in a utility process and is an icon in the tray. It has no window: its menu opens the web client in the computer's own browser, and has the folders, starting with the computer, updates and GitHub. |
| `site` | The website (GitHub Pages): plain HTML and CSS, nothing fetched from anywhere else. Its download links are the file names set in `electron-builder.yml` and `release.yml`. |
| `scripts` | `dev.mjs`, `lint.mjs`, `ffmpeg.mjs`, `notices.mjs` (the licenses of what is built in), and the fake IPTV provider and fake media server the tests use. |
| `clients/android` | The Android TV app: a small Java shell that shows the web client in a WebView, and plays live TV behind it with Android's own player. Not an npm package; it builds with Gradle (`.github/workflows/android.yml` does it). See its README. |
| `clients/xbox` | The Xbox app: a small C# (UWP) shell that shows the web client in a WebView. Not an npm package; it only builds on Windows (`.github/workflows/xbox.yml` does it). See its README. |

### Server (`packages/server/src`)

| Folder | What it does |
| --- | --- |
| `server.ts`, `services.ts`, `app.ts`, `config.ts` | Starting, listening and stopping; every service made and tied to the others; shared state (database, settings, events); paths and the settings' defaults. |
| `api/routes.ts`, `api/routes/` | Every `/api/` endpoint, one file per area. `context.ts` holds the helpers they share, `items.ts` turns what an address names into what the converter plays. Playing is in five: `playback.ts` (Play, films), `tuners.ts` (an open channel), `hls.ts` (iPhones), `stills.ts` (preview pictures), `apps.ts` (links for other apps). |
| `api/outputs.ts` | broadcastr as a source for other apps: who is asking, what may be offered, and which of the ways an admin has turned off (`off`). Each kind of app has its own file: `xtream.ts` (Xtream Codes API), `hdhr.ts` (HDHomeRun), `lists.ts` (M3U, XMLTV). Its XMLTV has each episode number both ways (Jellyfin only reads `xmltv_ns`) and a plain category beside the guide's own. `longAnswer.ts` writes long lists and guides piece by piece, `channelNumbers.ts` keeps the tuner's channel numbers, `freshEpisodes.ts` says when a show's episodes are fetched again. |
| `http/` | What happens to every request (`handle.ts`), the router, sign-in and sessions, who is asking and from where (`whoAsks.ts`), server-sent events, the image proxy, the web client's own files (`static.ts`), wrong passwords (`tries.ts`). |
| `stream/` | Everything that plays. Live TV: `tuners.ts` (which channels are open), `tuner.ts` (one of them), `inputs.ts` (where its data comes from), `stitch.ts`, `ringbuffer.ts`; `room.ts` waits for a provider that is full; `live.ts` sends a channel to outside players. Movies and episodes: `vod.ts` sends them, with `vodItem.ts` (what one is), `filmLooks.ts` (what is in its file), `playPlan.ts` (how a device is to play it), `filmSubs.ts` (its subtitles, listed by `subs.ts`), `vodSessions.ts` (who watches what), `probe.ts` (what is in a file), `ahead.ts` (looking before Play is pressed), `vodInfo.ts`, `skips.ts`, `stills.ts`, `subStretch.ts` (the subtitles of the next minute of a film here). `proxy.ts` passes on a provider's HLS and catch-up, `hls.ts` makes HLS, `send.ts` sends files, `sendFilm.ts` sends a provider's film to a browser or to ffmpeg, which reads it by way of `oneConnection.ts`; `filmReader.ts` has the one connection it comes over, `filmLanes.ts` a reader for each player, `askFilm.ts` asks for it, `filmPieces.ts` remembers its index, and `filmKept.ts` keeps what was read on the disk while it plays. ffmpeg: `ffmpeg.ts` (finding, starting, stopping it), `chosenFfmpeg.ts` (another one, or another chip, chosen in the settings), `encode.ts` (what it is told), `hardware.ts` (encoding on graphics chips), `chip.ts` (decoding and resizing on them), `fields.ts` (whether a channel is interlaced). |
| `net/` | Outgoing requests (`fetch.ts`), provider connection limits (`limiter.ts`), a per-second pace for outside services such as TMDB (`pace.ts`), how long ago something was (`passed.ts`), apps on the network looking for a server (`discovery.ts`), system stats. |
| `data/` | What is stored and asked for: the sources (`catalog.ts`), the lists the UI shows (`queries.ts`, and what it is made of: `programmes.ts`, `guides.ts` which guide a channel gets, `versions.ts` a channel's streams, `copies.ts` a title's, `managed.ts` the IPTV Manager's list, `groupCounts.ts`, `discover.ts` Movies and Series browsed, `nameSearch.ts` with TMDB's side of it in `searchTmdb.ts`, `steps.ts` for big lists made in steps), the server's lineup (`lineup.ts`), channels merged by hand (`joins.ts`), the name and picture an admin gave one (`looks.ts`), a guide channel whose times are off (`guideShift.ts`), the groups an admin made (`myGroups.ts`), what is popular (`picks.ts`), per-user state (`userdata.ts`), artwork and details (`meta.ts`, which asks by way of `askTmdb.ts`; `titlesHere.ts` says which of TMDB's titles there are here), locks (`parental.ts`), devices, notifications, updates. |
| `import/` | Playlist and guide imports, run in a worker thread: one file per kind (`xtream.ts`, `m3u.ts`, `xmltv.ts`), what they share in `shared.ts`. `itemIds.ts` keeps the ids of a playlist's items when their addresses change, `forget.ts` takes programmes out a few at a time, so nobody waits for the database. |
| `cast/` | Chromecasts and TVs with Google Cast: finding them (`mdns.ts`), the connection to one (`link.ts`) and its messages (`wire.ts`), and what plays on each (`casts.ts`). What they are sent is made in `api/routes/cast.ts`. |
| `record/` | The recorder, the scheduler (reminders, scheduled recordings), series rules (`rules.ts`), keeping what is booked on its programme when the guide changes (`follow.ts`), and saving past programmes from the provider's archive (`archive.ts`). Who gets the streams when there are too few is in `sharing.ts`, what is fetched from the archive afterwards in `afterwards.ts`. |
| `library/` | Local media folders (`library.ts`, kept up to date by `watching.ts`, with a `watch.ts` for each folder; `beside.ts` has the pictures and .nfo files; `look.ts` lists what is in them, `names.ts` reads what file names say, `carry.ts` takes what people have of a show along when its name is read better) and media servers (`servers.ts`; what is asked of one is in `client.ts`, how in `plex.ts` and `jellyfin.ts`, which also does Emby). |
| `remote/` | Reachable from outside the home: `remote.ts` (the whole of it, and the https listener), `portMap.ts` (asking the router for a port), `acme.ts` and `csr.ts` (a certificate from Let's Encrypt). |
| `backup/` | Nightly backups and putting one back: `file.ts` (what is in one), `open.ts` (opens the database at start-up), `backups.ts` (when, and the settings page). |
| `db/` | SQLite wrapper, schema migrations, row mapping. |

### Web client (`packages/web/src`)

| Folder | What it does |
| --- | --- |
| `app/` | The shell: `App.tsx` with the side menu (`Rail.tsx`), the phone's bars (`Phone.tsx`) and the keyboard (`shortcuts.ts`). App-wide state is in `state.ts`, what changes it in `actions.ts`. Navigation (`nav.ts`, wired to browser history), reminders, remotes, the first-run guide. |
| `backend/` | The one object the UI uses to talk to the server (`backend.ts`), its plain requests (`http.ts`) and what the server says by itself (`events.ts`; `line.ts` keeps that connection: made anew the moment the app is on the screen again, as phones cut it when it is put away). |
| `views/` | One file per page. What a page is made of is in a folder of its own: `settings/` (a file per section), `vod/`, `activity/`, `recordings/`, `sports/`, `home/`, `programme/` (what can be done with a programme, used by several pages), and `groups/` (the groups somebody makes themselves). |
| `player/` | One `<video>` for the whole app, owned by `controller.ts`, which tells what it does in `state.ts`. Its parts: `recovery.ts` (what it does when a picture stops or never comes), `subtitleTracks.ts`, `skipping.ts`, `easing.ts` (720p for a slow device), `pictureCheck.ts`, `recordingNow.ts`; each knows the controller as `player`. A channel is played by mpegts.js (`TsPlayback.ts`, taken apart on a thread of its own: `tsTransmuxer.ts`, `tsWorker.ts`) or by the Android TV app's own player (`ownTs.ts`, `ownVideo.ts`, `ownPlace.ts`; `ownPlayer.ts` says which); what both are is `tsEngine.ts`. `PlayerFrame.tsx` is what is on the page, with `Controls.tsx` or `MiniControls.tsx`, `Timeline.tsx`, `PlayerPanel.tsx` (quality, sound, subtitles …) and `ChannelsPanel.tsx` (the channels over the picture). Anything that changes twice a second is in `position.tsx`, so the rest isn't drawn again for it. |
| `guide/` | The TV guide: the grid (`Guide.tsx`), its boxes (`cells.tsx`, `blocks.ts`), its time bar (`ticks.tsx`), dragging and holding (`drag.ts`; `inSight.ts` keeps a title readable at the left edge, and the bar of its kind's colour is drawn on that text there, so it stays in view too), its programme cache (`epg.ts`), the options button above it in the mouse layout (`GuideOptions.tsx`, the same rows as Settings → General: `views/settings/GuideLooks.tsx`), and for a mouse a scrollbar for time along its bottom (`HScrollBar.tsx`: it only sets the time scroller's place, and isn't there in the TV layout or where a finger scrolls, so the two native scrollers that lock a phone's swipe to one direction are as they were). |
| `input/` | Driving the app without a mouse: moving the focus (`spatial.ts`; `onPage.ts` says what there is to move to, `whereYouWere.ts` remembers the last place in each list), the controller (`gamepad.ts`), the highlight, gliding scroll, the on-screen keyboard, and the TV layout (`couch.ts`). |
| `shell/` | The app the page is running inside, if any (the Xbox app, the Android TV app; on a computer it is a browser), and everything the two say to each other. |
| `data/`, `sports/`, `lib/` | Helpers for views. What isn't about a browser is in `@broadcastr/core`; import it from there. |
| `ui/` | Small shared components. |
| `styles.css`, `styles/` | The CSS, a file for each subject. `styles.css` only names them, in the order that counts: a later file wins over an earlier one (the phone and the TV layout, the themes and simple graphics come last). Put a rule in the file of what it is about, beside the rules it belongs with. |

## Before you change something

How each area works, why it is so, and what went wrong before it was, is in a file of its own. **Read the one for what you are about to change:** most of what looks odd in this code is there because a real provider, TV or phone needed it.

| About to change | Read |
| --- | --- |
| A channel: opening, sharing, buffering, a provider that is full, live or rewound | [live-tv.md](docs/internals/live-tv.md) |
| A film or an episode: how it is played, read from the provider, or refused | [films.md](docs/internals/films.md) |
| Programmes from the provider's archive | [catch-up.md](docs/internals/catch-up.md) |
| What ffmpeg is told, graphics chips, HDR, interlaced pictures | [converting.md](docs/internals/converting.md) |
| The player: subtitles, sound, stalls, panels, full screen, Now playing | [player.md](docs/internals/player.md) |
| Chromecast, AirPlay | [casting.md](docs/internals/casting.md) |
| Two devices showing the same picture | [together.md](docs/internals/together.md) |
| The TV guide: matching, kinds of programme, times, the grid | [guide.md](docs/internals/guide.md) |
| Channels and groups: names, versions, order, the IPTV Manager | [lineup.md](docs/internals/lineup.md) |
| Reading playlists, guides and library folders; ids; the database, backups | [imports.md](docs/internals/imports.md) |
| Home, Movies, Series, search, TMDB | [browsing.md](docs/internals/browsing.md) |
| Bookings, series rules, recordings | [recording.md](docs/internals/recording.md) |
| Scores, games, replays | [sports.md](docs/internals/sports.md) |
| Sign-in, profiles, locks, devices, reaching the server from outside | [access.md](docs/internals/access.md) |
| Layouts, the highlight, controller, remote, touch, dialogs, TV shells | [input.md](docs/internals/input.md) |
| Anything that reads many rows, or draws or moves on a slow TV | [speed.md](docs/internals/speed.md) |
| First run, updates, notifications, logs | [running.md](docs/internals/running.md) |

What holds everywhere:

- **Connections to a provider are few.** Often there is one. Whatever opens one takes a slot from `net/limiter.ts` first, asks at `slot.url(address)`, gives it back on every way out, and never asks again right after hanging up. ffmpeg never fetches a provider's film itself (`overOneConnection`).
- **A live channel is one tuner** (`stream/tuner.ts`), however many watch or record it.
- **One thread does it all**, the streams included. Very many rows go through `db.slowly`, big lists are made in steps (`data/steps.ts`), and big writes let others go first (`db/turns.ts`).
- **How long ago something was** goes by `passed()` (`net/passed.ts`), never by `Date.now()`.
- **Ids outlive an import.** Favourites, locks, progress and bookings point at them.
- **A channel is its versions.** HD, FHD and SD copies are one row: ask `joins.key(channel)`, never `versionKey` by itself. What a channel is goes by `givenName`, not by the name it is shown as.
- **The lineup is the server's**, for everybody and for other apps, and an admin's to change. Only favourites are a profile's.
- **Locks and kids limits are the server's.** Whatever hands out something by its id uses `found(ctx, x)`; whatever tells a profile of something by name asks `fitFor`.
- **Outside the home is another place.** Ask `ctx.ip`, `ctx.outside` and `ctx.secure`, never a header or the socket.
- **Provider addresses stay on the server.** Copy a channel, movie or episode with `copyRow`.
- **Changes are pushed, and an open page follows them.** After changing data, call `app.changed([...tables])`, and only when it did change: whoever is told asks again. A page asks anew when `useDataVersion(...)` moves, or uses `useFollowed` (`lib/hooks.ts`); nobody should have to refresh ([browsing.md](docs/internals/browsing.md)).
- **Everything works with a mouse, a keyboard, a controller, a remote and a finger.** A remote has the arrows, OK and Back, and often nothing else. No `alert`, `confirm` or `prompt`: `ask()` and `askWhich`. Every dialog has a `CloseX`. Move the focus with `input/spatial.ts`.
- **It runs on slow TVs.** Move things with `transform` only, ask `isCalm()` before moving anything, and use nothing newer than Chrome 88.
- **An empty list is only called empty once the answer is here**, and one that couldn't be fetched is `ui/Failed.tsx`.

## How to add things

- **An endpoint:** add it to the file for its area in `api/routes/`. What is sent in a body is checked with `shaped` (`http/shape.ts`) before it is used; `nonsense.test.mjs` sends rubbish to nearly every endpoint. The third argument is who may call it: `'user'` (the default), `'admin'`, or `'none'`. Keep handlers thin and put the work in a service.
- **A new area of endpoints:** a new file in `api/routes/` exporting one function that takes `Api`, added to the list in `api/routes.ts`.
- **A server setting:** add it to `ServerSettings` in `core/src/serverSettings.ts`, which the web client's page uses too, and its default to `DEFAULT_SERVER_SETTINGS` in `config.ts` (unknown keys are dropped on save).
- **A database change:** append a new entry to `MIGRATIONS` in `db/schema.ts`. Never edit `SCHEMA` or an entry that has shipped. The first published database is version 13; what came before was never released and is turned down (`tooOld`). The first entry also needs a test that an older database is backed up before it is changed (`backup/open.ts`). Don't add a column to a table 0.2.0 has: it restores the backup made before an update column by column, and fails on one it doesn't know. Put it in a table beside it, as `library_names` is (`upgrade.test.mjs` checks).
- **A type both sides use:** `packages/core/src/types.ts`.
- **A settings panel:** a file in `web/src/views/settings/`, built from `parts.tsx`, registered in `SettingsView.tsx`. A setting is a `Row` in a `Group`, with a switch, a drop-down or a `Pick` (which opens a dialog); a yes or no in a dialog or a list is an `OnOff`. Those work with a mouse, a keyboard, a controller, a remote and a finger alike: no tick boxes, no link-style buttons, and a choice of a few named sizes rather than a number to type. A setting goes with what it is about, not with where it is kept: the TV layout is beside the theme, the order of the channels with the other channel lists, even volume with the player. So what is kept on the device in hand has a row in Settings also when a page has a button for it (the TV and phone layouts leave such buttons out), and says so (`Row scope="device"`). A page says in its heading who its settings are for (`scope` in `SettingsView.tsx`: your profile, this device, everybody); one that mixes them says it group by group (`Group scope`) or row by row. Every language is in one group (Settings → Playback): no language chosen means the device's (`viewer` in `api/routes/context.ts`), and subtitles follow the preferred one. What is typed uses `TextInput` or `FolderInput` (`parts.tsx`), which save the whole text once, not every letter. `useServerSettings().save` says whether it worked: say "done" only then.

## Rules

Security:

- Everything that comes from a provider, a guide or a media server is untrusted: names, URLs, images, playlists, response headers.
- Outgoing requests go through `upstream()` in `net/fetch.ts`. It only speaks http and https. It takes a login in front of the host as a header, and `publicOnly` is checked by the connection's own `lookup`.
- ffmpeg and ffprobe are started with an argument array (`spawnFfmpeg`). Never build a shell command.
- A stream token (`?st=`) opens streams, recordings and the playlist and guide for other players, and nothing else (`STREAMS` in `http/auth.ts`): those links are saved in files and pasted into other apps. A new password ends a profile's other sign-ins and its old links.
- A film's or an episode's address says which of the two it is (`vodItem` in `api/routes/items.ts`): any other word is refused, not looked up as one of them and checked as nothing. The same for a booking's kind.
- Wrong parental PINs are counted for the profile, whatever the address (`beginPin` in `http/tries.ts`), never for a sign-in: both are had anew for the asking. Checking one is asynchronous: `await` it, or a wrong PIN passes.
- Only somebody who was asked may answer for a recording that needs a stream (`Scheduler.answer`).
- A path that an IPTV app asks at has its username and password in it: it is logged through `withoutLogin` (`data/mask.ts`), and never as it came.
- An admin profile without a password only opens on the server's own computer (`local()` in `api/routes/context.ts`). Do not add a way round it.
- From outside the home no profile opens without a password, and what reaches into the server's computer is refused (`ctx.outside`, `fromHome`). Who is outside is decided in `http/whoAsks.ts` and nowhere else; extend `security.test.mjs` when touching it.
- Every answer outside the web client's own files carries a sandbox Content-Security-Policy (`server.ts`). Do not serve HTML from `/api/`.
- Secrets (provider logins, media-server tokens, TMDB key) are never sent to non-admin clients.
- A request can end at any time. Start listening for the response's `close` before the first `await` in a streaming handler, and give back whatever was taken (limiter slot, tuner viewer, ffmpeg) on every way out; a listener added after the client has gone never fires. Files go out through `pipeFile` (`http/router.ts`).

Style:

- TypeScript, strict. No semicolons, single quotes, two-space indent, a space before a function's parentheses.
- Every file starts with a comment saying what it is for (`npm run lint` checks). Comments explain why, in plain words.
- Text shown to people is plain language: say what happened and what to do, not the HTTP status.
- Few dependencies, on purpose. Do not add one for something a few lines can do.
- Lines stay under 120 characters (`npm run lint` checks); only a long text that can't be broken may go past it.
- A new idea, or a lesson learned the hard way, goes into the file for its area in `docs/internals`, in a few lines; here only what holds everywhere.
- One subject per file, styles too (`npm run lint` keeps a stylesheet under 600 lines). When a file is hard to say the purpose of in one sentence, or passes some 600 lines, look for the part that stands by itself and give it its own file.
- Import a thing from the file that defines it. No files that only pass things on, and no circles.

## Tests

- `packages/server/test/*.test.mjs`, run with `node --test`. Integration tests start the built server (`dist/server.mjs`) with a temporary data folder; unit tests bundle one source file with esbuild and import it.
- `security.test.mjs` covers sign-in rules and proxied content. Extend it when touching `http/auth.ts`, `http/whoAsks.ts`, `api/routes/signin.ts`, `http/images.ts` or `net/fetch.ts`.
- A server change needs a test. The web client's are in `packages/web/test` and cover the plain sums behind it, one file for each, on files that need no browser: put what can be worked out without one into a file of its own, and test that. `controller.test.mjs` runs the player itself on a pretend page (`pretendPage.mjs`), `mirror.test.mjs` two devices keeping in step.

## Known rough edges

- **The order of the styles counts.** Two rules that can meet on one element and are equally strong are settled by which comes later, across the files of `styles/` as well. Before moving a rule or a file, look at every page it can show on, on a desktop, a phone and in the TV layout.
- **Long files:** `player/controller.ts` (some 1,900 lines) and `player/recovery.ts` are one class each, because everything in them works on the same `<video>`. They have been tuned on real iPhones, TVs and consoles, so change what they do only with those at hand; their sections are marked. `guide/Guide.tsx` is mostly one component for the same reason: scrolling, focus and drawing hang together. `app/together.ts` and `stream/tuner.ts` are long because their parts share what they know.
- **The ring buffer** writes to disk synchronously on the main thread; untested with many tuners on a slow disk.
- **Image proxy:** with "Allow local network sources" on (the default), any signed-in profile can make the server request an address on the local network. Only images are returned.
