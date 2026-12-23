# Your media

broadcastr plays your own movies and shows alongside your IPTV service: from folders on the server, and from Plex, Jellyfin and Emby servers. They appear in **Movies** and **Series** with posters, resume and continue watching. When the same title is also in your provider's catalogue, your own copy is preferred.

## Media folders

**Settings → Media library → Add library** (admins). Choose whether a library holds movies or TV shows, and add one or more folders on the server's computer. In Docker, those are the folders you mounted into the container, such as `/media/movies`.

Name things the way most media servers expect:

```
Movies/The Matrix (1999)/The Matrix (1999).mkv
Movies/The.Matrix.1999.1080p.mkv
TV/Show Name (2005)/Season 01/Show Name - S01E02 - Title.mkv
```

- `poster.jpg` and `fanart.jpg` beside the files, and `.nfo` files, are used when present. Otherwise artwork and details come from TMDB.
- Samples, trailers and extras are skipped: folders with those names inside a title's folder, and files ending in `-trailer`, `-sample` and the like.
- New, renamed and removed files show up within seconds. Folders are also checked every 15 minutes, for network drives that don't report changes. A file that's still being copied waits until it's complete, and a folder that's missing or unreachable is never taken to mean its files were deleted.

Files play as they are when a device can play them, and are repackaged or converted on the fly when it can't.

## Plex, Jellyfin and Emby

**Settings → Media library → Media servers → Add server.** Enter the server's address and sign in:

- **Plex:** **Sign in with Plex** opens Plex's own approval page, so your password never passes through broadcastr. Or paste a token.
- **Jellyfin and Emby:** a username and password (used once to get a key, not kept), or an API key.

Choose which libraries to bring in. Their movies and shows appear with the artwork, plots, genres and ratings the media server already has, and are refreshed every six hours. They play from your media server as the original file, through broadcastr, so the media server's login never reaches a device.
