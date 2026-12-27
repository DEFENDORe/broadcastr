# Watching away from home

broadcastr can make itself reachable from outside your home, over https, with one switch: **Settings → Remote access**. This page says what that does, what to do when your router won't play along, and how to use a reverse proxy or a VPN instead.

## The switch

Choose how the server is called out there:

| | What you get | What it needs |
| --- | --- | --- |
| **My own domain** | `https://tv.yourdomain.org`. | A name of a domain you own, which you keep pointed at your home yourself. |
| **My home's address** | `https://203.0.113.7`. No name at all. | Nothing to buy. But when your provider gives your home another address, every device away from home needs the new one, and an installed app has to be installed again. |

Then the server does the rest by itself:

1. **It asks your router to open a port** (UPnP, NAT-PMP or PCP, whichever the router knows), and takes it away again when you turn remote access off.
2. **It gets a certificate** from [Let's Encrypt](https://letsencrypt.org), a free certificate authority, and renews it by itself. Turning remote access on accepts Let's Encrypt's subscriber agreement.
3. **It answers over https** on a second port (the server's port + 1: `7701`), which is what the router's port leads to. Your home network keeps using `http://…:7700` as before.
4. **It looks again every few minutes**: a new address, a router that forgot the port, a certificate about to run out.

The page shows the address with a QR code. Try it from a phone on mobile data, not on your Wi-Fi: many routers don't let a device at home reach the home's own outside address.

No video and no sign-in ever goes through anybody else's servers. Let's Encrypt hears the name or the address the certificate is for, and nothing more.

## What is different from outside

Anybody who isn't on your home network is treated with more care, however they reach the server:

- **A profile needs a password** to be opened from outside. One without a password only opens at home.
- **Profiles aren't shown to strangers.** A browser that was never signed in types a profile's name and its password; one that was signed in before picks from the profiles as at home.
- **Wrong passwords are counted**, for each address and for each profile. A profile that many addresses are guessing at closes to new browsers for a quarter of an hour; you, at home or in a browser you used before, are not kept out.
- **Other apps** (IPTV apps, the M3U playlist, the XMLTV guide) only work at home unless you allow them from outside. The HDHomeRun tuner never answers from outside.
- **The server's own computer is managed from home**: choosing library folders, putting a backup back, and the settings that say which programs it runs. An admin can allow that from outside too, from home.
- **A new server can't be set up from outside.**

A VPN into your home (WireGuard, Tailscale) counts as being at home.

**A device at home that uses the outside address is treated as outside too**: its profile needs a password there. Activity → Sign-ins says that its address is one of your home. The same goes for opening the server at home by a domain name of your own, unless it is the name typed in Settings → Remote access. At home, `http://<server-address>:7700` is the address without these rules.

**Activity → Sign-ins** (admins) shows which devices are connected from outside right now, and every sign-in and every try at one: when, which profile, from which address and how it went. Wrong passwords from one address are one line with a count. What somebody typed is never kept.

## When it doesn't work

- **"A certificate is checked on port 80, which your router would not open by itself"**: many routers open no port below 1024 when asked. Forward port 80 (TCP) to the server's port + 2 (`7702`) by hand, then press Try again.
- **"The router didn't answer"**: opening ports by itself is turned off on your router (look for UPnP or NAT-PMP in its settings), or it can't. Forward the port by hand: the page says which. Port 80 has to be forwarded too (to the server's port + 2: `7702`), which is where Let's Encrypt looks; nothing but that proof is ever served there.
- **"Your internet provider shares one address between several homes"** (carrier NAT): nothing can reach your home from outside. Some providers give you an address of your own if asked. Otherwise use a VPN.
- **Your provider blocks port 443**: choose another port on the page (any but 80, where the certificate is checked). Port 80 is still needed for the certificate; where that is blocked too, use a reverse proxy or a VPN.
- **Two routers behind each other**: the inner one opens its port, the outer one doesn't know. Forward the port on the outer one to the inner one, and port 80 as well, and use a domain of your own: the bare address can't be found out behind a second router.

### Docker

A container on Docker's default network can't find the router, and may see every visitor as the same address. Either run it with `--network host`, or publish the ports (`-p 7701:7701 -p 7702:7702`), turn "Open the port on my router by itself" off, and forward the ports on your router by hand: 443 to 7701, and 80 to 7702. Without `--network host` choose **my own domain**: the server can't ask the router which address your home has. Never forward port 7700: in a container, whoever comes in by it may look like a device at home. Whoever comes in over the https port is always treated as from outside, so the rules above hold either way.

## A reverse proxy instead

If you already run Caddy, nginx, Traefik or a tunnel, leave the switch off and point the proxy at `http://<server>:7700`. Then tell broadcastr about the proxy, or it can't know who is really asking:

- A proxy **on the server's own computer** is trusted already.
- Any other goes into **Settings → Remote access → Trusted proxies** (its address, or its network such as `172.18.0.0/16`). Until it is there, everything that comes through it counts as from outside. The page tells you when it sees such a proxy, and shows how your own request arrived: it should say your device's own address, and https.

**The proxy has to pass on `X-Forwarded-For` and `X-Forwarded-Proto`.** Caddy and Traefik do so by themselves; nginx only when told. Without them the server sees nothing but the proxy's own address, which is one of your home network, and **a stranger counts as at home**: a profile without a password opens for them (also an admin's, when the proxy runs on the server's own computer), and all profiles are listed. Check it under **How this device reaches the server** in Settings → Remote access, from a phone on mobile data: it has to say "outside your home". The proxy must not buffer responses either, as live TV never ends.

Caddy:

```
tv.example.org {
    reverse_proxy 192.168.1.10:7700 {
        flush_interval -1
    }
}
```

nginx, inside the `server` block that has your certificate:

```
location / {
    proxy_pass http://192.168.1.10:7700;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    client_max_body_size 0;
}
```

If people reach nginx on another port than 443, name it: `proxy_set_header Host $host:8443;`. Otherwise the server takes what they do for another site's doing, and refuses it.

If the page shows your own request with your container network's gateway address (such as `172.18.0.1`), the proxy never sees who is really asking. Everybody then counts as from outside when they use your public name. Run the proxy with `--network host`, or publish its ports in a way that keeps visitors' addresses.

List the proxy's own address, not your whole home network: a device whose address is in that list is taken for a proxy. Only list proxies you run yourself: whatever is listed can say that a request comes from anywhere.
