# How it works

broadcastr is a single server with a web app. Every device runs the same web app: in a browser, or inside a thin TV shell such as the Android TV or Xbox app. The server does everything heavy.

```
                ┌───────────────────────── broadcastr server ─────────────────────────┐
IPTV provider ──┤ connection limiter → tuner → rewind buffer on disk ──┬─▶ browser      │
                │                                                      ├─▶ desktop / TV │
media folders ──┤ library ─┐                                           ├─▶ IPTV apps    │
Plex/Jellyfin ──┤ servers ─┴─▶ play plan → as is / repackaged / converted (ffmpeg)      │
                │ recorder, scheduler, guide, SQLite database                           │
                └──────────────────────────────────────────────────────────────────────┘
```

## Live TV: tuners and the rewind buffer

```
provider ──1 connection──▶ tuner ──▶ rewind buffer on disk ──▶ viewer A (live)
                             │                             └──▶ viewer B (paused 5 minutes ago)
                             ├──▶ (when needed) ffmpeg: sound converted to AAC
                             └──▶ recorder ──▶ recordings/<channel>/<title> <date>.ts
```

- A **tuner** opens one connection to the provider for a channel and writes what arrives to a buffer on disk. Every viewer, and every recording, reads that buffer at their own position. That's why two viewers cost one connection, and why everyone can pause and rewind on their own.
- What goes into the buffer has one unbroken clock, even when the provider reconnects, repeats itself or jumps. Viewers only start afresh when what's inside changes, such as a new video format.
- A tuner stays open for a little while after the last viewer leaves, so going back to a channel is instant.

## The connection limiter

Each source has a limit on connections: the number you set, else what the provider reports, else one. Everything that opens a provider connection (live TV, movies, catch-up, recordings) takes a slot from the limiter first. When it's full, broadcastr can close an idle tuner, and asks before a recording takes over a stream someone is watching. Saving a past programme from the catch-up archive comes last: it waits for a spare stream and gives it up as soon as anything else needs one.

The limit also holds inside a film. ffmpeg, which repackages and converts films, jumps about in a file and would open a second connection each time, so it reads a provider's film through the server, which closes one connection before it opens the next. The server also remembers the film's index for a while (in memory, 48 MB at most for all films), so skipping asks the provider only for the place you skip to.

A source can have several logins, for providers that sell a login per stream. Each login is counted on its own.

Only the last channel asked for counts: flicking through channels never leaves a trail of half-opened connections behind.

## Playing a video: the play plan

Each device tells the server what it can play: which video and sound formats, which containers, and whether it plays HLS itself. For each video, the server answers with a plan:

| Plan | When |
| --- | --- |
| **As it is** | The device can play the file directly. |
| **Repackaged** | The video and sound are fine, but not the container (an MKV file, say). ffmpeg copies them into one the device takes, without converting. |
| **Converted** | The device can't play the video (HEVC on most browsers) or the sound (Dolby, DTS). ffmpeg converts it, on the graphics chip if one is set up. HDR is converted to SDR with its colours intact, and an interlaced picture (much of television) is deinterlaced. |
| **HLS** | For iPhones and iPads, which play HLS themselves. Copied HEVC is cut into short segments, which is what an iPhone needs to start quickly. |

The player watches whether the picture is moving. If it stops, the player tries the gentlest fix first: a channel is called again, and a file that won't play as it is gets repackaged, then converted. It only shows an error when nothing is left to try, and every time it tells the server, so **Activity** shows what happened.

## The guide

Guides are read in a background thread. A channel gets its programmes from the first guide in your list that knows it: by guide ID, then by name, from the surest match to the loosest. Only programmes for channels you have are kept, so large guides stay quick.

## ffmpeg

ffmpeg runs as a separate process for each job, always started with a fixed list of arguments, never through a shell. broadcastr ships one pinned, checksum-verified ffmpeg build (Jellyfin's), so what plays is what was tested. See [Installation → ffmpeg](install.md#ffmpeg).

## Data

Everything lives in one data folder: a SQLite database (profiles, sources, the catalogue, the guide, history, settings), the rewind buffers, an image cache and the logs. Images are resized on the server to the size each device shows them at.

Clients learn about changes as they happen over a server-sent events connection, so every screen stays up to date without reloading.

## Code layout

| Package | What it holds |
| --- | --- |
| `packages/core` | Code shared by the server and the web app: types, the M3U, XMLTV and Xtream parsers, guide matching. |
| `packages/server` | The server: Node.js 22, the built-in SQLite, ffmpeg as a child process, no web framework. |
| `packages/web` | The web app (React). |
| `packages/desktop` | The desktop app (Electron): runs the server, and sits in the tray. Its menu opens the web app in the browser. |
| `clients/android` | The Android TV app: a small native shell around the web app. |
| `clients/xbox` | The Xbox app: a small native shell around the web app. |

[AGENTS.md](../AGENTS.md) is the detailed map of the code and the rules for changing it.
