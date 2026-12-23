# Getting started

## First run

Open broadcastr in a browser (`http://localhost:7700` on the server itself, or `http://<server-address>:7700` from another device) or start the desktop app. A short setup guides you through it:

1. **Create your profile.** The first profile is the admin: it manages sources, profiles and the server.
2. **Choose what to watch.** An IPTV service with a username and password (Xtream Codes), an IPTV playlist (M3U), your own media folders, or a Plex, Jellyfin or Emby server. You can add the others later.
3. **Pick a guide.** broadcastr uses your provider's guide if it has one, and offers free guides for your country.

On a TV, setup offers to let you do the typing on your phone instead.

## IPTV sources

**Settings → IPTV sources** (admins).

- **Xtream Codes:** the server address, username and password your provider gave you. Channels, movies, series and catch-up come from the provider, along with its guide. Once the login is accepted, setup shows what the provider offers: how many streams at once, catch-up and how far back it goes, movies, series, its guide, and whether live TV can be paused and recorded. The same list is in **Settings → IPTV sources**, in the source's edit window; **Test** there asks again.
- **M3U playlist:** a playlist address or file. Add an XMLTV guide address if the playlist doesn't name one. When your login changes, put the new address in the same source: favourites, locks and resume positions stay.

Sources are read again every 24 hours by default, and guides every 12; you can refresh one at any time. If a provider doesn't send its movies or series, those from before stay, and broadcastr asks again soon.

### Connections

Most providers allow a fixed number of streams at once. broadcastr counts every connection it makes per source: the number you set on the source, else what an Xtream provider reports, else one. Everyone watching the same channel, and every recording of it, shares a single connection. When all connections are in use, broadcastr says what is using them.

Some providers sell **a separate username and password for each stream**. Add them to one source under **More logins**: each login is counted on its own, and a new stream goes out on whichever login is free.

## Guides

broadcastr gives each channel the programmes of the first guide in your list that knows it: matched by the channel's guide ID first, then by its name, from the surest match to the loosest. Only programmes for channels you have are kept, so even large guides stay quick.

- **Free guides:** **Settings → IPTV sources** lists free guides for 32 countries, made by the volunteers of [EPGShare](https://epgshare01.online/) and [Open-EPG](https://www.open-epg.com/). They are off until you turn one on, and fetched at most once a day.
- **Guide match:** when a channel has the wrong programmes, open one of them and choose **Guide match** (admins). Each guide channel in the list says what it has on now: pick the one that has what the channel is showing. You can search for that programme, too.
- **Event channels** (a match or a pay-per-view event that changes from day to day) get a guide made from their own names.
- **How the guide looks** (how wide an hour is, how high a row) is under **General** in Settings. On a computer the options button above the guide has the same, along with the order of the channels.
- **Channels** in Settings has how channels are listed (their order, whether the HD / FHD / SD streams of a channel appear as one channel and which is its default stream, what is hidden) and, below that, every channel. Search for one to hide it or bring it back, to give it another guide (admins), or to open its streams and choose the default. The filters show what is hidden, which channels have a custom guide or a custom default stream (one you chose yourself), and every channel that is made of several streams, so each can be changed or undone there. The list scrolls in a box of its own and goes on as you reach its end.
- **Merging channels:** when the same channel is listed twice because its two names don't show that it is one (or it comes from two providers), an admin can open either one's streams in **Settings → Channels** and merge the other into it. They are one channel from then on, for everybody: the streams of both, one row in every list, one lock, and the archive of either. **Take out** undoes it. It works the other way too: when two channels were taken for one because their names are alike, **Take out** makes a stream a channel of its own, and **Put it back** undoes that.

## Profiles

**Settings → Profiles** (admins). Everyone at home can have their own profile, with their own favourites, history, resume positions and settings.

- A profile can have a **password**, or none. **An admin profile without a password only opens on the server's own computer**: give yours a password (**Settings → Profile**) before using broadcastr from other devices.
- **Kids profiles** only see programmes up to the age rating you choose.
- **Parental controls** (**Settings → Parental controls**) lock channels (in every quality) and categories behind a PIN. The right PIN unlocks them on that device for an hour.
- Each profile has an **app password** for the IPTV apps it signs in to (see [Other apps](other-apps.md)). It isn't the sign-in password. **New app password** in **Settings → Devices & apps** replaces it; apps using the old one stop working until they're given the new one.

## Using it from other devices

Phones, tablets, TVs and other computers open `http://<server-address>:7700`. The server's log lists the addresses it can be reached at when it starts, and the desktop app's menu has **Copy Web Address for Other Devices**.

The desktop app accepts connections only from its own computer until you turn on **Settings → Devices & apps → Let other devices connect**.

On a phone, add broadcastr to your home screen from the browser's share menu for a full-screen app.

### From outside your home

broadcastr is built for your home network and does not provide HTTPS itself. To reach it from elsewhere, use a VPN into your home network (such as WireGuard or Tailscale), or put it behind a reverse proxy that provides HTTPS. broadcastr treats any request that comes through a proxy as coming from another device, so an admin profile without a password stays limited to the server's own computer.
