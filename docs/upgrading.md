# Updating from 0.2.0

How to update is in [Installation → Updating](install.md#updating). Your profiles, favourites, places in films, recordings, links and app logins come along by themselves. This page has what works differently afterwards, so nothing surprises you.

## Read this before you update

If you only watch at home, and don't use Plex, Jellyfin or Emby for live TV, there is nothing to do.

### You watch away from home

This is about anybody who reaches the server from outside: through a reverse proxy, or a port you opened. A VPN into your home counts as being at home.

- **IPTV apps, playlist links and guide links only work at home** until an admin turns on **Settings → Remote access → Other apps from outside**.
- **A profile without a password only opens at home.** Give it one in **Settings → Profiles** first.
- **The HDHomeRun tuner never answers from outside.**
- **Choosing folders and putting a backup back** is for an admin at home, unless you turn on **Manage the server's computer from outside**.

### You use a reverse proxy

A proxy on the server's own computer is known already. If yours runs on another computer or in another container, everybody who comes through it counts as away from home, also in your living room. Open the server directly (`http://<server-address>:7700`) and add the proxy under **Settings → Remote access → Trusted proxies**. It has to pass on `X-Forwarded-For` and `X-Forwarded-Proto`: see [A reverse proxy instead](remote-access.md#a-reverse-proxy-instead).

### You open the server at home by a domain name of your own

A device that asks for a name such as `tv.example.org` counts as away from home, also on your own Wi-Fi: its profile needs a password, and apps are turned away. Use the server's address at home (`http://192.168.1.10:7700`), or a name that ends in `.local`, `.lan` or `.home.arpa`. If you use **My own domain** in Settings → Remote access, the name you typed there is fine at home too.

### Plex, Jellyfin or Emby use the HDHomeRun tuner

- **The tuner has every channel of the lineup now.** Showing one profile's channels, or only its favourites, is gone. The channels it had keep their numbers, so recordings and guide matches in Plex stay right. The others are new to Plex: it lists them when it scans for channels.
- **Groups for adults are among them.** Lock them, or leave them out, in **Settings → IPTV Manager** if others use your media server.
- **Plex has trouble with more than about 480 channels.** Leave out the groups you don't watch.

### Your own films and shows

File names are read better, so some titles are put right the first time your folders are looked through: a season in a folder of its own joins its show, and a copied disc is one film. What you have seen, your favourites and the matches you chose go with them. Videos in a recycle bin or in a film's "Other" folder are no longer listed.

## Going back to the version you had

The server makes a backup by itself before an update changes anything. To go back:

1. Install the older version over the new one.
2. In **Settings → Backups**, press **Restore** at the one called **Before an update**.

Don't leave out the second step. The older version starts without it, but doesn't know everything the newer one wrote, and places in some shows may be lost. What was watched, booked or changed since the update is gone after it; the recordings made since stay.
