# Other apps

broadcastr can be the source for the apps you already use. **Settings → Devices & apps** shows the addresses, usernames and passwords each one needs.

An admin can turn each of them off there with its own switch: the Xtream Codes login, the M3U playlist, the XMLTV guide and the HDHomeRun tuner. The first three are on to begin with, the tuner is off. What is turned off answers that it is, and stops working in the apps that used it until it is turned on again.

Everything these apps play goes through broadcastr. A channel watched in several apps at once uses one connection to your provider, Dolby and DTS sound is converted for them too, and the apps never see your provider's address or login.

## IPTV apps (Xtream Codes)

Most IPTV apps can sign in to broadcastr as if it were an IPTV provider. Add an **Xtream Codes** login with:

| | |
| --- | --- |
| Server | `http://<server-address>:7700` |
| Username | as shown in **Settings → Devices & apps** |
| Password | your profile's **app password**, shown there too |

The app gets your live channels with the guide, and your movies and series. Catch-up isn't offered to other apps: programmes that have been on play in broadcastr itself. The app password is not your sign-in password. **New app password** replaces it, and apps using the old one stop working until they're given the new one.

## M3U playlist and XMLTV guide

For apps that take a playlist and a guide address, **Settings → Devices & apps** has both links. They include your app password, so keep them private. The playlist has your channels and movies; series are only in apps that sign in with Xtream Codes. For a playlist of channels alone, add `&vod=0` to its address.

The guide goes as far ahead as the server keeps it (**Settings → Server → Days of guide data**).

## Plex, Jellyfin and Emby live TV (HDHomeRun)

broadcastr can act as an HDHomeRun network tuner, so Plex, Jellyfin and Emby can show your channels in their live TV and record them.

1. In **Settings → Devices & apps**, an admin turns on the **HDHomeRun tuner**, and chooses how many channels may play at once. The tuner offers every channel of the server's lineup (Settings → IPTV Manager), the same for everybody. Groups for adults are among them, so leave those out of the lineup or lock them if others use your media server: what is locked isn't offered.
2. Add the tuner in your media server. Plex usually finds it on the network by itself (not when the server runs in Docker on its default network); otherwise enter `http://<server-address>:7700/hdhr`.
3. Use `http://<server-address>:7700/hdhr/guide.xml` as the XMLTV guide.

Plex is known to have trouble setting up a tuner with more than about 480 channels. If yours has more, leave out the groups you don't watch in **Settings → IPTV Manager → Groups**.

A channel keeps its number once the tuner has given it one, so what your media server has set up stays right when your provider changes its list. When no stream is free, the tuner says so as an HDHomeRun does. What is played through it goes in nobody's watch history.

A tuner can't sign in, so anyone on your network can use it while it's on. If you use the desktop app and your media server runs on another computer, turn on **Let other devices connect** too.

## What other apps are doing

**Activity** shows every stream, including those played in other apps, with the app's name where it gives one. **Activity → Devices** lists every device and app that has used the server, with what it watched and any playback problems.
