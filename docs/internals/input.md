# Mouse, touch, remote and controller

The layouts, the highlight, dialogs, and what differs between a phone, a TV and a console.

## Mouse layout, TV layout

The first press of a controller turns on the TV layout (`isCouch()` / `useCouch()`, `html.couch` in the styles); moving the mouse turns it off. The T key turns it on and off whatever the setting (`toggleCouch`). In the guide there, left on what is on now or earlier is the way out to the groups, and held down it walks back in time: which it is shows when the key comes up or repeats (`leftTap` in `guide/Guide.tsx`). If chosen in Settings (`keys` in `input/couch.ts`), getting about with the keyboard's arrows does the same, though not while typing in a box, nor in a TV app, whose remote may arrive as those keys. With a keyboard in hand the hints name its keys (`useKeyboard`, `PadKey` in `ui/ButtonHints.tsx`) and leave out what it has no key for: whoever shows a hint for a button other than A, B and X says which key that is there. What is started there goes to full screen at once, a channel too (`dockOrFull` in `player/controller.ts`), and Back is the way to the guide. It is the same pages with less on them, menus that slide in, a line of button hints, and a small player that is a picture in the corner (`player/MiniPicture.tsx`) rather than a bar: it can't be highlighted, has one button of the controller to itself (View; in the guide that stays "now"), and moves out of the way of the highlight. What plays carries on wherever you go, until View is held down. Back (B, Esc) takes away one layer at a time. Settings is a list of sections there, as on phones; mark a page of settings or a form `data-nav-lines`, so up and down go line by line. When adding something to a page, decide whether it belongs in the TV layout, and give it a button of its own there only if it is worth a stop on the way past. The smallest text there is 13.3px before it is enlarged: a new small label joins the list at the end of `styles.css`. Coming back somewhere, the highlight is where it was: `spatial.ts` keeps a trail of the last stops, a dialog's included, and finds them again by `data-nav-id`; give one to whatever is drawn anew when somebody comes back. A sub-page of a player's panel goes back to the list it was opened from (`panelWay` in `PlayerFrame.tsx`). A press asks of the nearest stop first whether it can be had, then of the next (`nearest` in `step`): asked of all 700 posters of Movies, it took a slow TV half a second.

## A remote is not a controller

An Android TV remote has the arrows, OK and Back, and often nothing else. The Android TV app hands its buttons to the page (`key:` messages, `input/remote.ts`), which makes them a controller's: holding OK is X. Anything a controller has a button for must also be reachable on screen or by those three (`useRemote()`, `html.remote`), and the hints name the remote's buttons (`PadKey` in `ui/ButtonHints.tsx`). With a remote, the side menu opens on Now playing while something plays (`data-nav-chosen`), and there OK puts a film on the full screen (a channel: its programme in the guide, where OK is full screen) and holding OK closes the video: the remote's stand-in for View. Back with nothing left to close leaves an Android app (`shell.leave`, twice, from the side menu); the first of the two closes the video. On the Xbox, where B never leaves the app, it closes the video there too (`atTheTop` in `input/spatial.ts`). Nowhere else does Back close it, nor in a browser or the desktop app. Holding OK (X, `i`) while a channel is full screen opens the programme's sheet (`player/onScreen.ts`, `over` in `programmeStore`), Record first and the stream's own details a line in it; Right at live opens the channel list.

## Whose key it is

Typing is typing; a slider or a switch only has the keys that move or flip it, and everything else is the player's as anywhere (`app/shortcuts.ts`), or K and F were dead after a click on the seek bar. A remote's own buttons for the video mean the video wherever the highlight is. A dialog or the on-screen keyboard over the full-screen picture has the keys and buttons, not the player behind it (`fullPlayerOnTop` in `player/fullscreen.ts`). OK on a text box opens its keyboard and is no Enter for the box (`send` in `input/gamepad.ts`). Under a dialog no key reaches the page or the player but the remote's own for the video and the channels (`dialogOnTop`).

## The highlight is drawn, not styled

`input/highlight.ts` floats one ring over whatever has the focus. Don't give controls focus outlines: anything they sit in would cut them off. Move the focus with `spatial.ts`, scroll with `glide`, and the ring follows. A controller's clicks and vibration come from `input/feedback.ts`, called by `gamepad.ts` (and where holding a button does something of its own): when nothing further is that way, call `bump`, which is also what makes the "end of the list" sound. What a page says about it: `data-nav-top` is the first row under a picture of what is highlighted (the page stays at its top there), `data-nav-entry="always"` a row always entered at its `data-nav-chosen`. In one part of a page left and right never go further than the row beside (`nearest.ts`).

## Three widths

The phone layout is everything up to 900px wide (tabs along the bottom, the groups in a drawer). From 700px, when the screen is at least 600px tall (a tablet held upright, not a phone on its side), the list of groups is always there beside the guide or the posters, and the button that opens the drawer is gone; nothing else differs from the phone's. Wider than 900px is the mouse layout.

## A finger is not a mouse

In the styles (`styles/base.css`, `styles/input.css`): two quick taps are no zoom (`touch-action: manipulation` on the page; panning and pinching are as they were, and so are the guide's two scrollers), a tap has no browser's flash but a pressed look of ours, a long press neither selects the app's own labels nor offers to save a poster (what is there to be read still can be selected), and on iPhones and iPads a box or a list has text of 16px, as anything smaller makes them zoom the page in when it is tapped. A new kind of row or card that can be tapped joins the pressed look there; a new box needs nothing. On the big player a tap only brings the controls; a mouse click pauses.

## What a console can't do

It has no browser for links to other sites, no files to save or choose, and the browser's own question boxes can't be answered with a controller. Those are not used anywhere: over a full-screen video they end the full screen or don't show at all. So no `alert`, `confirm`, `prompt`, browser notification or `required` box (lint checks). Use `canOpenLinks` and `canUseFiles` (`shell/shell.ts`), `ask()` (`ui/ask.ts`) in place of `confirm()`, and `copyText()` (`lib/clipboard.ts`), which also works on plain http.

## A console's page may not have the focus

The Xbox app can start without the system's focus. The controller works all the same, but then a browser sends no `focusin`, and `document.hasFocus()` is false and `:focus` matches nothing. `input/focusEvents.ts` sends the events itself; ask `listening()` (`shell/shell.ts`), not `document.hasFocus()`, whether input is ours; and don't let anything essential hang on `:focus`. Nor on a `focusin` arriving in time: a text box is told to keep the console's own keyboard away before it is given the focus (`noSystemKeyboard` in `input/spatial.ts`, which every `focus()` goes through), since told a frame later the Xbox's keyboard was already up on Search. A test rig that always emulates focus won't show such a fault.

## Shells

The web client is the app on every device. A TV or console app is a thin shell around it that follows the contract in `web/src/shell/shell.ts`: it says which app it is before the page starts, and the two exchange a handful of one-word messages. A new shell implements that contract; a new need goes into the contract first, not into one shell. A TV shell opens `/tv.html` (`web/src/tv.html`), which runs the client in a frame and enlarges it to fill whatever screen it is on: the client itself never deals with TV sizes. A browser on a computer can have the same for its TV layout ("Size of the TV layout", Settings → General, kept on the device: `shell/webSize.ts`): with a size chosen the browser is sent to `tv.html`, which draws the client by so much larger or smaller while the TV layout is on (`followLayout` says when) and as the browser does otherwise, and back when none is. With none chosen, a large browser that used the TV layout is drawn as on a TV from its next start (`bcr.web.couched`). So the client may be in a frame in a browser too: the browser's full screen is asked of `screenDoc` (`shell/shell.ts`: tv.html's document there) and heard of with `onScreenChange`, never of `document`, or the frame is shown without its enlarging.

## One device drives another

A phone as the TV's remote, and "play this over there". What is said is in `core/src/remote.ts`, which also checks it: a new command starts there. It goes through the server (`data/remotes.ts`, `/api/remotes`) and down the event connection of the page that is driven, only between devices signed in to the same profile; only ids are sent, and the device that plays asks for them itself, so locks and kids limits hold. `web/src/app/remotes.ts` is the side that drives (`player.elsewhere`: while a device is picked, every `player.play` goes there, so a new Play button needs nothing; the page says so all the while with a bar in the app's own colour, `RemoteBar`, and it lets go by itself after half an hour with nothing on there; what the player goes on to by itself, the next episode, channel up and down, a typed number, another stream, says `here`, as it is this device's own picture that moves on), `app/driven.ts` the side that is driven and tells what its player does, `ui/Remote.tsx` what is shown. The arrows arrive as a TV remote's messages (`input/distant.ts`), so whatever works with a remote works with a phone. Its Search button is the one that does more than a remote's would: the keyboard is open at once (`search` in `app/driven.ts`), as whoever pressed it came to type. The TV layout only gets driven. The button (`RemoteButton`) is only there while there is another device.

## What must lie over everything

What must lie over everything (a question, the PIN, a message) goes through `OnTop` in `app/App.tsx`. A dialog that listens to the whole page's keys asks `isTopScope` first.

## Every dialog and pop-up has an X

Every dialog and pop-up has an X in its top corner (`ui/CloseX.tsx`), for a mouse or a finger. It is no stop for the arrows (`tabIndex={-1}`): a keyboard has Esc and a controller B. A new dialog gets one as its first child. `CloseX` is also what makes something a dialog for a screen reader, with its name, and gives the focus back when it goes.

## A note with a button

A note with a button ("Starting now: Watch") goes through `offer` (`ui/offer.ts`), not `toast`: the arrows of a controller or a remote never reach a note, so there it is a question. A dialog opened from inside a title's page is put on the body (`createPortal`), or the phone's bars lie over it.

## What is on its way has its shape

A list that hasn't arrived shows grey shapes of what is coming (`ui/Skeleton.tsx`: Home's rows, posters, the guide, the lines of a group list), never nothing and never "none yet": that is only said once the answer is here, the categories' as well as the list's. The shapes come after a moment, breathe as one layer, and stand still in the TV layout. What is shown already stays while it is fetched again. A list that couldn't be fetched is `ui/Failed.tsx`, by the third value of `useAsync`: never "none yet". What a press asked for and the server refused is said by `app/untold.ts` where the page doesn't.

## The theme is the device's

The theme is the device's (`app/theme.ts`): dark, light or as the device itself; TV apps are dark.

## A browser that wants a click before it plays sound

It plays muted, and the first click or key brings the sound (`refusedSound`), unless it is silent on purpose.

## What sizes itself by its box must not change the box

The posters (`views/vod/TitleGrid.tsx`) are as wide as their scrolling box allows, and as tall as they are wide: with a scrollbar that came and went as they did, a list about as tall as the window grew and shrank for ever, every poster twitching. The box keeps the scrollbar's room whether it shows or not (`scrollbar-gutter`). Anything new that measures a scrolling box to lay out what is in it needs the same.
