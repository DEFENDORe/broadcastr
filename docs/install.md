# Installation

broadcastr is one server. Run it in Docker, as the desktop app, or with Node.js. Whichever you choose, it serves the web app on port **7700** and keeps everything in one data folder.

- [Docker](#docker)
- [Desktop app](#desktop-app)
- [Node.js](#nodejs)
- [Server options](#server-options)
- [ffmpeg](#ffmpeg)
- [Hardware encoding and decoding](#hardware-encoding-and-decoding)
- [Updating](#updating)

## Docker

Build the image from the repository, then run it:

```sh
git clone https://github.com/DEFENDORe/broadcastr.git
cd broadcastr
docker build -t broadcastr .
docker run -d --name broadcastr --restart unless-stopped -p 7700:7700 \
  -v broadcastr-data:/data \
  -v /path/to/recordings:/recordings \
  -v /path/to/movies:/media/movies:ro \
  -v /path/to/tv:/media/tv:ro \
  broadcastr
```

Or with Docker Compose:

```yaml
services:
  broadcastr:
    build: .
    container_name: broadcastr
    restart: unless-stopped
    ports:
      - "7700:7700"
    volumes:
      - broadcastr-data:/data
      - /path/to/recordings:/recordings
      - /path/to/movies:/media/movies:ro
      - /path/to/tv:/media/tv:ro
volumes:
  broadcastr-data:
```

| Path in the container | What it holds |
| --- | --- |
| `/data` | The database, the rewind buffers, the image cache, logs and backups. Keep it on a volume. |
| `/recordings` | Recordings. |
| `/media/...` | Your media folders, mounted read-only. Add them in **Settings → Media library**. |

The image includes the ffmpeg build broadcastr is tested with. Changes in your media folders show up within seconds; on network drives, and with Docker Desktop on Windows or macOS (which don't pass file changes into the container), within 15 minutes.

**Not as root.** The server runs as root inside the container unless you say otherwise. For a new installation, add `--user 1000:1000` (your own numbers: `id -u` and `id -g`; in Compose, `user: "1000:1000"`). The recordings folder has to be writable for that user. Data from a container that ran as root belongs to root, and has to be handed over first.

**On the default Docker network** devices can't find the server by themselves: type its address into the TV apps, and into Plex for the HDHomeRun tuner. With `--network host` (Linux; it replaces the `-p` options) they find it. [Watching away from home](remote-access.md#docker) says what remote access needs.

Docker shows the container as unhealthy when the server no longer answers.

To convert video on an Intel or AMD graphics chip on Linux, pass the device through: `--device /dev/dri:/dev/dri`. See [Hardware encoding and decoding](#hardware-encoding-and-decoding).

## Desktop app

The desktop app is the server, with an icon in the system tray (the menu bar on a Mac). It has no window of its own: **Open Broadcastr** in the icon's menu opens the web app in your browser, as on any other device, and starting the app does the same. The server keeps running in the tray so recordings still happen, and the computer doesn't go to sleep by itself while something is recorded or watched; **Quit** stops it. The menu also has **Start When I Log In**, the recordings and data folders, the server log, **Check for Updates…** and a link to the project on GitHub.

Download the installer for your system from [the website](https://defendore.github.io/broadcastr/#download) or the [releases page](https://github.com/DEFENDORe/broadcastr/releases), which also has the checksums:

| System | Installer |
| --- | --- |
| Windows | `.exe` (NSIS installer) |
| macOS | `.dmg`, for Apple silicon and for Intel |
| Linux | `.AppImage` and `.deb` |

The installers include ffmpeg. They are not code-signed yet, so your computer asks before it opens one:

- **macOS:** open the app once and close the warning. Then go to System Settings → Privacy & Security, scroll to Security, and choose **Open Anyway**.
  When it then asks to find devices on your local network, choose **Allow**: without that, a TV can't find the server by itself. It can be changed later under Privacy & Security → Local Network.
- **Windows:** in the blue SmartScreen window, choose **More info**, then **Run anyway**.
- **Linux:** make the AppImage executable first (`chmod +x Broadcastr-linux.AppImage`).

The desktop app only accepts connections from the computer it runs on until you turn on **Settings → Devices & apps → Let other devices connect**. The menu then has **Copy Address for Other Devices**. To use a broadcastr server on another computer, open its address in a browser: there is nothing to install for that.

To run the desktop app from the source code:

```sh
npm install
npm run ffmpeg
npm run desktop
```

## Node.js

Needs **Node.js 22.13 or later**.

```sh
git clone https://github.com/DEFENDORe/broadcastr.git
cd broadcastr
npm install
npm run ffmpeg    # fetches the ffmpeg build broadcastr ships with, into vendor/ffmpeg
npm run build
npm start
```

Without `npm run ffmpeg`, broadcastr uses an ffmpeg installed on the computer, if it finds one. To keep it running in the background, use your system's service manager (systemd, launchd, a Windows service wrapper) to run `node packages/server/dist/server.mjs` from the repository folder.

## Server options

Each option can be given on the command line or as an environment variable.

| Option | Environment variable | Default |
| --- | --- | --- |
| `--port <n>` | `BROADCASTR_PORT` | `7700` |
| `--host <address>` | `BROADCASTR_HOST` | `0.0.0.0` (every network the computer is on) |
| `--data <dir>` | `BROADCASTR_DATA` | See below |
| `--recordings <dir>` | `BROADCASTR_RECORDINGS` | `recordings` in the data folder |
| (none) | `BROADCASTR_TMDB_KEY` | The TMDB key the desktop apps come with. Docker and Node.js have none: set one here or in **Settings → Posters & details** |
| `--ffmpeg <path>` | `BROADCASTR_FFMPEG` | The bundled ffmpeg, else one installed on the computer |

Where the data folder is by default:

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\broadcastr` |
| macOS | `~/Library/Application Support/broadcastr` |
| Linux | `$XDG_DATA_HOME/broadcastr`, usually `~/.local/share/broadcastr` |

The desktop app keeps its server's data in its own app-data folder, under `server`. Its tray menu opens the recordings folder, the data folder and the server log.

Everything else is set in the app, under **Settings**, by an admin: the rewind buffer's length, transcoding, recordings, backups and more.

## ffmpeg

broadcastr uses ffmpeg to convert sound and video, repackage files, record and make preview pictures. It ships with the ffmpeg build made by the [Jellyfin project](https://github.com/jellyfin/jellyfin-ffmpeg), unchanged. That build plays files well: it has HDR tone mapping, tone mapping on the graphics chip, and the tools for Dolby Vision.

- `npm run ffmpeg` (`scripts/ffmpeg.mjs`) downloads a pinned version for your system into `vendor/ffmpeg` and checks it against its known SHA-256 checksum before installing it. The desktop installers, the Docker image and the automated tests all use the same version.
- The server uses the bundled copy before any ffmpeg that happens to be installed. One you choose on purpose, in **Settings → Streaming & recording** or with `--ffmpeg`, takes precedence.
- Jellyfin's ffmpeg is licensed under the GNU GPL, version 3 or later. Its license (`COPYING.GPLv3`) and a README pointing to its source code are installed beside it.

Without ffmpeg, only what a device can play as it is works: nothing is converted, repackaged or recorded.

## Hardware encoding and decoding

When a device can't play a video as it is, the server converts it to H.264. By default the processor does this. A graphics chip can do it much faster: choose one under **Hardware encoding and decoding** in **Settings → Streaming & recording**. broadcastr tries each one first and says which work on your computer.

| Setting | Hardware |
| --- | --- |
| NVENC | NVIDIA graphics cards |
| Quick Sync (QSV) | Intel graphics |
| AMF | AMD graphics on Windows |
| VAAPI | Intel and AMD graphics on Linux (pick the device, usually `/dev/dri/renderD128`) |
| VideoToolbox | Macs |

The one choice covers both directions: the chip encodes the new video, and also decodes and resizes the original when it can, which takes most of the work off the processor. There is nothing more to set: broadcastr tries out H.264, HEVC and AV1 on the chip you chose and uses it for the ones it gets right; the settings page names them. If the chip can't handle a particular video, it is converted another way by itself. Turning HDR into SDR is always done by the processor, so the colours are the same on every computer; so is deinterlacing, which means an interlaced video is decoded by the processor too. After installing a new graphics driver, press **Check again** under **ffmpeg** to have the chip tried out once more.

You can change the setting while something is playing. Live TV carries on by itself, at most with a short gap in the sound; a film or episode that is being converted loads again for a moment and goes on from where it was.

The same page sets how many conversions may run at once (**Conversions at once**). **Activity → Now** shows each conversion's speed: anything below 1× can't keep up.

## Updating

**Settings → Updates** tells an admin when a new version has been published. broadcastr never updates without asking, as it may be recording. Coming from 0.2.0, read [Updating from 0.2.0](upgrading.md) first: what works differently, and how to go back.

- **Docker:** `git pull`, build the image again and recreate the container. The `/data` volume keeps everything.
- **Desktop app:** choose **Check for Updates…** in the menu of its tray icon. On Windows, and with the AppImage on Linux (in a folder you may write to), the app downloads the new version and restarts into it. On a Mac, and with the `.deb`, it opens the download page: install the new version over the old one.
- **Node.js:** `git pull`, then `npm install`, `npm run ffmpeg`, `npm run build`, and restart.

A page left open on a TV reloads by itself after an update, once nobody is using it.
