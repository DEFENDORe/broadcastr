# Playing on a TV: Chromecast and AirPlay

## The server casts, not the browser

A Chromecast, or a TV with Google Cast in it, is driven by the server (`server/src/cast`). Google's own way, a script in the page, works in Chrome only, only on https, and fetches that script from Google; this way it works from every device, and goes on when the phone is put away. To the web client it is one more device to drive (`RemoteDevice.cast`, [input.md](input.md)): the same list, the same commands (`core/src/remote.ts`), sent on to `Casts.send` instead of to a page. It has no pages, so its remote has no arrows (`RemotePad.tsx`).

- **Finding them** (`mdns.ts`) only asks who is there, once a minute while somebody has the app open. Nothing connects to a TV before somebody picks it. None are looked for while the server listens on this computer only, as they couldn't fetch anything from it.
- **Everybody's TV.** Whoever is at home may use it; who is outside doesn't see it. What a profile plays there is that profile's: another one is told `busy` and no more, and may only take it over.
- **What it fetches** is under `/api/cast/<key>/`, a long random key made for that one title. The TV gets no sign-in and no stream token, the key ends with what plays, and it is refused from outside. Those answers alone say `access-control-allow-origin: *`, as Google's player is a page that wouldn't be let read them otherwise.
- **Locks and kids limits** are looked at when it is asked for (`checkParental`), for whoever asked. A TV can't ask for a PIN, so the device that drives does (`tell` in `app/remotes.ts`).

## What it is sent

`api/routes/cast.ts` makes it ready the way an iPhone's is: HLS from the tuner or the file, or an MP4 as it is. A plain Chromecast is taken to show H.264 only, others are tried with HEVC; whatever is refused is converted, once (`start` in `casts.ts`). A copied film is cut on keyframes only, not every two seconds as for an iPhone. The server fetches the playlist once itself before it tells the TV (`warm`): the TV wouldn't wait for a stream to begin, and can't say what was wrong. A skip in anything but a plain MP4 is a new stream from there, so several presses are gathered into one. What the TV says of what was there before is not listened to (`loaded`, and the number in the address), or the old stream's end looked like the new one's.

## AirPlay

Safari does all of it (`player/airplay.tsx`). The TV fetches the video by the address it has in the page, without the page's sign-in, so in Safari that address carries a stream token (`fetchable` in the controller). What is played with Media Source can't be sent: a Mac and an iPad play as an iPhone does from the first press on (`playAsApple` in `engines.ts`), until the player is closed. Safari opens its list only for a press, and starting again may take too long for that one to count: hence the note to press once more.

## Trying it

`test/pretendCast.mjs` is a pretend Chromecast on this computer, and `BROADCASTR_PRETEND_CAST=127.0.0.1:9948:Chromecast` tells a server where it is instead of looking on the network. Don't try things on a real TV in somebody's home without asking them.
