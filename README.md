# broadcastr

[Website and downloads](https://defendore.github.io/broadcastr/) · [Documentation](#documentation) · [Releases](https://github.com/DEFENDORe/broadcastr/releases)

![The TV guide, with a channel playing above it](site/img/guide.jpg)

**Your IPTV service and your own media, in one place, on a server you run at home.**

broadcastr is a self-hosted TV server. It brings live TV, movies and series from your IPTV provider together with your own media folders and your Plex, Jellyfin or Emby libraries, and plays them on any device: in a browser, in the desktop app for Windows, macOS and Linux, on an Android TV or Xbox, and in the IPTV apps you already use.

The server does the hard work (sharing connections, converting sound and video, recording, keeping the guide), so every device gets something it can play.

broadcastr comes with no channels, playlists or logins, and doesn't link to any. It plays what you already have; use only sources you have the right to watch.

## Highlights

- **One provider connection per channel.** Everyone watching a channel, and every recording of it, shares one connection to your provider. Each viewer can still pause and rewind on their own.
- **Plays on everything.** Dolby and DTS sound converted to AAC, MKV repackaged, HEVC and HDR converted when a device can't show them, with optional hardware encoding and decoding (NVIDIA, Intel, AMD, Apple, VAAPI).
- **A home page.** What you were watching, your channels and what's on them now, new episodes, upcoming recordings and today's games.
- **A real TV guide.** Your provider's guide, free guides for 32 countries one click away, and careful matching of guides to channels.
- **Recordings.** One-off recordings, series rules, recordings from one time to another, programmes you missed saved from your provider's catch-up, and warnings when two recordings need more streams than your provider allows.
- **Your own library.** Movie and TV folders with artwork from TMDB, plus your Plex, Jellyfin and Emby servers.
- **Away from home.** One switch opens your router's port, gets a certificate and answers over https. From out there every profile needs a password.
- **Chromecast and AirPlay.** Play on a Chromecast or a TV with Google Cast from any device, an iPhone too, or send the picture with AirPlay from Safari.
- **Your phone is the remote.** Browse on the phone and play it on the TV, move what you're watching between devices, and type searches on the phone's keyboard.
- **For the whole household.** Profiles with optional passwords, kids profiles, parental controls, and favourites, history and resume that follow you between devices.
- **A source for other apps.** An Xtream Codes login for IPTV apps, an HDHomeRun tuner for Plex, Jellyfin and Emby, and M3U and XMLTV links.
- **Made for the couch.** A TV layout for a remote or a game controller, with apps for Android TV and Xbox (both early).
- **Looks after itself.** Nightly backups, update notices, phone notifications through [ntfy](https://ntfy.sh), and a live view of every stream and job on the server.

## Quick start

broadcastr listens on port **7700**. Once it's running, open `http://localhost:7700` (or `http://<server-address>:7700` from another device) and follow the first-run setup: create your profile (the first one is the admin), then add your IPTV login or playlist.

**Docker**

```sh
git clone https://github.com/DEFENDORe/broadcastr.git
cd broadcastr
docker build -t broadcastr .
docker run -d --name broadcastr --restart unless-stopped -p 7700:7700 \
  -v broadcastr-data:/data \
  -v /path/to/recordings:/recordings \
  -v /path/to/movies:/media/movies:ro \
  broadcastr
```

**Desktop app**: the server with a tray icon, which opens broadcastr in your browser. Download the installer for your system from [the website](https://defendore.github.io/broadcastr/#download), or run it from the source code (below).

**Node.js 22.13 or later**

```sh
npm install
npm run ffmpeg    # fetches the ffmpeg build broadcastr ships with
npm run build
npm start
```

See [Installation](docs/install.md) for every option, including Docker Compose, the desktop app and converting video on a graphics chip.

## Documentation

| | |
| --- | --- |
| [Installation](docs/install.md) | Docker, the desktop app, Node.js, server options, hardware encoding and decoding |
| [Updating from 0.2.0](docs/upgrading.md) | What works differently, and how to go back |
| [Getting started](docs/getting-started.md) | First run, IPTV sources, guides, profiles, other devices |
| [Watching away from home](docs/remote-access.md) | Remote access with one switch, what is different from outside, reverse proxies |
| [Watching](docs/watching.md) | Live TV and the guide, recordings, movies and series, the player, controllers |
| [Your media](docs/media.md) | Media folders, Plex, Jellyfin and Emby |
| [Other apps](docs/other-apps.md) | IPTV apps, Plex/Jellyfin/Emby live TV, M3U and XMLTV |
| [Running the server](docs/administration.md) | Activity and logs, backups, updates, notifications, security |
| [How it works](docs/how-it-works.md) | Tuners, the connection limiter, how a video gets to your screen |
| [Development](docs/development.md) | Building, testing and contributing |
| [Android TV app](clients/android/README.md) | The Android TV and Google TV client (early) |
| [Xbox app](clients/xbox/README.md) | The Xbox client (early) |

## Contributing

Bug reports and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## Acknowledgements

- broadcastr ships the ffmpeg build made by the [Jellyfin project](https://github.com/jellyfin/jellyfin-ffmpeg), unchanged. It is licensed under the GPL, version 3 or later; its license and a link to its source go with every copy. See [Installation](docs/install.md#ffmpeg).
- The free guides are made by the volunteers of [EPGShare](https://epgshare01.online/) and [Open-EPG](https://www.open-epg.com/).
- Posters and details come from [TMDB](https://www.themoviedb.org/). This product uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.
- Phone notifications go through [ntfy](https://ntfy.sh).

## License

Copyright © 2024-2026 Dan Ferguson and contributors.

broadcastr is free software under the [GNU General Public License](LICENSE), version 3 or later: use it, change it and pass it on, and if you pass on a changed version, pass on its source under the same license. It comes without any warranty. The parts made by others keep their own licenses, which come with every copy (`THIRD-PARTY-NOTICES.txt`, beside the server).
