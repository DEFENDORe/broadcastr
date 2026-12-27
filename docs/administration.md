# Running the server

Everything here is for admins.

## Activity

**Activity → Now** shows what the server is doing:

- every stream, who is watching it, on which device, and how it's delivered: as it is, repackaged, or converted;
- each ffmpeg job: what goes in, what is converted, and its speed (below 1× means it can't keep up, and viewers see stutter);
- recent ffmpeg failures, with ffmpeg's own error;
- the connections to each provider that are in use.

An admin can stop any stream from here. The app it was playing in is told, and doesn't reconnect by itself.

**Activity → Devices** lists every device and app that has used the server: what it watched, how much it was sent, and any playback problems it reported. Players report what went wrong and how they recovered, so you can find out why a TV stuttered when nobody was looking.

**Activity → Logs** shows how playback went on each device over the last 7 days (how often no picture came, how long people waited, how often it stopped), and the server's log, which you can filter, search and download. The log says when each thing that was played got its picture, or why it didn't. All of this stays on your server. **Problem report** saves a file for a bug report, with names, addresses and titles taken out. It can miss some, so read it before you share it.

The log is also written to `logs/server.log` in the data folder. The desktop app's tray menu has **Open Server Log**.

## Backups

The server backs itself up every night, around 4 in the morning: profiles, favourites, watch history, sources, series rules, libraries and settings. Recordings and media files are not included, and nor is anything broadcastr can fetch again by itself.

- The last 7 nights, and one a week for a month, are kept in `backups` in the data folder.
- **Settings → Backups** can also keep a copy in a second folder, on another drive in case one fails.
- **Back up now** makes one straight away.
- **Restore** puts a backup back. How things are at that moment is backed up first, so you can go back.
- Before an update changes the database, the server makes a backup by itself: **Before an update** in the list. It is what you need to [go back to the older version](upgrading.md#going-back-to-the-version-you-had).
- If the database is found damaged at start-up, the latest good backup takes its place automatically.

Backups contain your provider logins and media-server keys. Keep the backup folder private.

**Moving to another computer:** on the new server, set **Also keep a copy in** to a folder holding the old server's backups, and restore from there.

Each profile can also download a backup file of their own favourites, positions and settings from **Settings → Profile**.

## Updates

**Settings → Updates** shows the version you have, and says when a newer one has been published. The server checks GitHub once a day, sends nothing about you, and installs nothing by itself; the page says how to update, and the desktop app can do it from there. The check can be turned off. See [Installation → Updating](install.md#updating).

## Notifications

broadcastr can send notifications to your phone through [ntfy](https://ntfy.sh), a free app with no account. Each profile sets up its own in **Settings → Notifications** and chooses what it hears about:

- a reminder: a programme or a game about to start;
- a recording that failed or is saved from catch-up instead, or one that's ready;
- a new episode of a series in your favourites (off until you turn it on);
- for admins: problems with the server, such as a disk that's nearly full, and new versions.

Notifications contain programme and channel names, never addresses or logins. They go through the public ntfy service unless an admin sets your own ntfy server.

## Security

- **Passwords.** Give every admin profile a password. An admin profile without one only opens on the server's own computer, and that can't be worked around from the network.
- **What other devices can see.** Your provider's addresses and logins, media-server keys and the TMDB key stay on the server. Devices only ever get broadcastr addresses, and only admins see the logins in Settings.
- **Posters and details.** For these, the server sends the names of your movies and shows, and of programs in your guide that no guide has a category for, to [TMDB](https://www.themoviedb.org/), and nothing about you, your provider or your logins. The desktop apps come with a TMDB key and do this from the start; turn it off in **Settings → Posters & details**. Details and pictures are deleted after a few months and asked for again when needed.
- **App passwords and links.** Each profile's app password, and the playlist and guide links that contain it, open that profile's streams and nothing else. Making a new app password, or a new sign-in password, ends the old ones.
- **The HDHomeRun tuner** can't ask for a password, so anyone on your network can use it while it's on.
- **Outside your home**, turn on Settings → Remote access, or use a VPN or a reverse proxy: see [Watching away from home](remote-access.md). A reverse proxy has to pass on who is asking (`X-Forwarded-For` and `X-Forwarded-Proto`, which nginx only does when told): without that, strangers count as at home.
- **Local network sources.** By default, playlists, streams and images may come from addresses on your home network (such as a tuner box). Turn off **Sources on your home network** in **Settings → IPTV Manager → Sources** if you don't need it.

To report a security problem, see [SECURITY.md](../SECURITY.md).
