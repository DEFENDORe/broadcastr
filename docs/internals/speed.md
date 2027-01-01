# Staying fast

One thread serves everybody, and the client runs on slow TVs: what keeps both quick.

## One thread does it all

One thread does it all , the streams included: whatever reads very many rows goes through `db.slowly` (a connection of its own, a few milliseconds at a time). What a list is kept under names no profile, so whatever it leaves out for somebody must be in the key (`listKeys.test.mjs`). The key for a `ListCache` has the data's version in a fixed place (`listedIn` in `data/queries.ts`), so that a newer list takes the older one's place. What is made of every channel or every title is made in steps (`paced` in `data/steps.ts`: a generator that says where others may go first, for 8 ms at a time), and what such a list needs of all of them is made ready before it the same way (`Guides.guidesFirst`, `NameSearch.first`, `Meta.titlesFirst`). Between two steps anything may have changed: what is made then goes under the version it was asked for. With 40,000 channels a list in one go held up every stream for two seconds. The rules book in steps too, and look again after each at what is booked and what they are for (`rest` in `record/rules.ts`).

## An import lets the server write first

An import lets the server write first (`db/turns.ts`). Only one may write at once, and whatever the main thread writes meanwhile waits, the streams with it. So whatever writes many rows goes through `inTurns` or calls `letOthers` between its steps, and whatever writes many programmes goes through `joiningWords` (`import/words.ts`), which puts the index of words together once, at the end.

## The database is compacted

The database is compacted after the night's backup when a fifth of it or more is empty, and only while nothing plays (`Backups.compact`): everything waits for the second or two it takes. One with more than 150 MB in it isn't: that took a minute and a gigabyte of memory, and the next guide has the room again anyway.

## How long ago something was

How long ago something was goes by `passed()` (`net/passed.ts`), never by `Date.now()`: a computer's clock that was put back by an hour had every stream in use for an hour. What is shown, stored or meant for a time of day goes by the wall clock.

## The server does the heavy lifting

Pictures are asked for at the width they are shown (`imageUrl(src, width)`); the server makes and keeps the small copies (`http/shrink.ts`). A whole list of channels or titles is kept as it was sent, compressed, with a tag (`http/kept.ts`): the page asks with `getKept`, and one that still has the list is told so in a few bytes. What an answer is kept under must name everything it is made from (`Queries.channelsKey`, `vodKey`, `Parental.marksKey`); a profile's own lists have no key and are made each time. A title in a list has its copies by id alone and no plot unless the list shows plots (`forList` in `api/routes/browse.ts`): its page asks for the rest. In the page a list is kept by what it is of, and a newer one takes the older's place (`cached` in `web/src/data/queries.ts`).

## The client's own files

What has its version in its address is kept for a year, the rest is asked for each time and answered with a 304. `build.mjs` names in the page what the app and Home start with, lists it in the service worker, and writes a brotli copy of each file. The service worker keeps one build together and never mixes two. A poster on its way stands still: those out of sight stay that way for good. White words go on `--accent-strong`, never `--accent`. No pattern in `core` or `web` may look back (Safari before 16.4; lint checks).

## Weak devices adapt, the others don't notice

Three things, each of them only where a device needs it. *Simple graphics* (`lib/light.ts`, `html.light`; Settings → General, kept on the device): nothing slides, nothing is blurred, smaller pictures, fewer rows, less video in memory, and no layers in the guide, which halved the work of a step. Automatic turns it on where a device is small (`lib/smallDevice.ts`, tested), or stuttered at ten of its last twelve slides (`lib/slowScreen.ts`, tested). Ask `isCalm()` before moving anything, `isLight()` before keeping much. *720p* (`player/keepsUp.ts`, tested): a picture a fifth of which isn't shown for half a minute is asked for in 720p, and what needed it is remembered. Only on Android, few cores or simple graphics (`modest()`), never against a quality somebody chose, never while two devices keep in step, and the full picture comes back when the server can't convert. *Older browsers*: the build aims at Chrome 88 and writes a second stylesheet from `styles.css` (`oldStyles.mjs`, tested) without `color-mix()` and `@container`, which `index.html` takes where they aren't known. It stops the build at a `color-mix()` it can't write. A newer function of the browser's (`.at()`, `AbortSignal.timeout`) isn't rewritten: don't use one from after Chrome 88. `:has()` is only for what may be missing there.

## A TV stick doesn't say that it is small

On plain http a browser keeps its memory to itself, and a Fire TV Stick with one gigabyte has four cores: it passed for any other device, and drew everything. So in the Android TV app Automatic means simple graphics, unless the app says there are 2.5 GB or more (`memory` in `broadcastrHost`, which versions up to 0.4.0 don't send).

A press in the guide is to draw what it changed and no more. What the highlight is on is a store of its own (`selectedStore` in `LiveView.tsx`), not the page's state; a channel's programmes are a piece of their own (`guide/GuideRow.tsx`) that is only looked at again when something of its own is another; and with simple graphics the words above the guide come just after the highlight, not with it.

## A channel is taken apart on a thread of its own

mpegts.js takes MPEG-TS apart and puts it together for the browser, on the page, where every press waits for it. It has a background thread, but not for a loader of ours. So `build.mjs` builds it from its source with its `transmuxer.js` replaced by `player/tsTransmuxer.ts`: the loader stays on the page and hands its bytes to `tsWorker.ts`, one thread for whatever plays. Without one (it didn't start within a second and a half, or broke) everything happens on the page, as it did. With the processor slowed down 12 times, a 7 Mbit/s channel kept the page busy for 361 ms of every second instead of 743. A step in the guide hardly got shorter by it: that is drawing. When the library is updated, look at what its `transmuxer.js` does first (`tsThread.test.mjs` uses the real parts).

## A page opens once

The guide was drawn for no size at twelve hours ago, then measured, moved to now, and drawn again. It now begins where it is going to be (`opensAt`), at the size it had the last time (`useElementSize(ref, as)`), with the list that is here already (`groupsHere`, `channelsHere` in `data/queries.ts`): a third less work. With simple graphics the page comes first and the guide a moment later, so that the press is answered, and the rows out of sight after that.

## A console is slow at drawing

An Xbox Series S draws the page with its processor (`clients/xbox`, `App.xaml.cs`). Move things with `transform` only (the TV layout's menus slide the page aside as a whole); never animate a size or a shadow, and no `backdrop-filter` or large `filter: blur` there. In the guide every sticky, clipped or stacked box is a layer of its own, times a few hundred programmes: give one only to the boxes that need it (`.g-prog.cut`). Measure with the processor slowed down and `--disable-gpu-rasterization`.

## A frame may have begun before the press

What `requestAnimationFrame` hands over is when the frame began, and on a slow device a press is handled later than that: the time since is then less than nothing. A list glided backwards for it, and at its top gave up, so on a Fire TV Stick it never scrolled (`input/ease.ts`, tested). Never let such a time go below 0. To see what a slow TV does, slow the processor of the Android TV emulator's page down (`Emulation.setCPUThrottlingRate`, 12 times).
