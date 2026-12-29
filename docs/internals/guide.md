# The guide

Which guide a channel gets, what its programmes are, and the grid they are shown in.

## Which guide

A channel gets its programmes from the first guide in the list that knows it and has some: by tvg-id, then by name, from the surest name to the loosest (`core/src/lib/epgMatch.ts`, `findGuide` in `data/guides.ts`). A programme without an end lasts until the next one of its channel, 6 hours at most. Only programmes for channels you have are kept, so a change to the matching shows once guides are read again: raise `MATCHING` and every server does that by itself. A guide chosen by hand (`views/programme/GuideMatchDialog.tsx`, `setPins` in `data/guides.ts`) goes before all that, for every version of the channel, as they are one row in the guide; the import keeps its programmes, and series rules look again (`rules.guideChanged`). The player holds on to a channel as it was when it started: ask `playingGuide` (`player/channelGuide.ts`) for the guide of what plays, not the channel. Event channels get a guide made from their names (`eventName.ts`, stored under `event|<channel id>`). The free guides to pick from are in `freeGuides.ts`: volunteers run them, so they are off until turned on, and fetched once a day at most.

## What kind of programme something is

What kind of programme something is colours the guide (`Kind`, `core/src/lib/genre.ts`; the colour key goes by `KINDS`, the colours are `.genre-…` in the styles). The colours are a profile's to turn off (`guideKinds`). The filter in Live TV's bar ("On now") lists only the channels of the group with one kind on right now (`GET /api/guide/kinds-now`); for sport, a game the scoreboards know counts too. Four are asked in turn. Its own categories: what they mean together, not the first word that fits. What the other guides here call that title, as some send no categories at all (`import/kinds.ts`: two in three must agree, or nothing is said). The title, where it is plain. And TMDB for what is left (`data/kinds.ts`), the most frequent titles first, one at a time, 2,000 a day at most, only while TMDB is on. No colour is better than a wrong one: a film must be long enough, and "Paid Programming" is nothing. A change to these rules shows once guides are read again: raise `MATCHING`.

## A guide whose times are off

A whole guide says by how many minutes itself (`shift` of the guide, Settings → IPTV Manager), and is read again when that changes. One guide channel has its own on top (`data/guideShift.ts`, `epg_shifts`, in the dialog that picks a channel's guide): what is in the guide moves at once, what is read later is moved as it is read (`import/xmltv.ts`), and what is booked follows (`afterShift`). It is the guide channel that moves, so for every channel that has it; never while that guide is being read.

## Searching the guide

Searching the guide goes by an index of its words (`programmes_words`, FTS5, kept up to date by triggers; `programmesWith` in `data/guideWords.ts`): every word, as the beginning of one. Titles in scripts without spaces are looked through one by one, as the index has a whole title for one word there. It isn't backed up. A search runs in a thread of its own (`Catalog.aside`, `data/guideWords.ts`), one at a time for each device: a newer one takes its place (409). A small guide is searched where it is; the thread for a big one is kept for a minute (never call `removeAllListeners` on a Worker: the next question to it gets no answer).

## A programme on TV has TMDB's details too

Looked at (Live TV's top, the whole card, the TV layout's sheet: `views/programme/OnTv.tsx`), a programme that may be a film or a show gets its poster, year, rating and cast (`data/onTv.ts`, `GET /api/tmdb/programme`). Only the one somebody stays on is asked about, never a guide, and by the rule that colours the guide (`hitOfTmdb` in `core/src/lib/genre.ts`): the title must be TMDB's, and a film must be long enough, or there is nothing. Which title it is, is kept with TMDB's other answers; its details are those a copy among the movies and series has (`Meta.byTmdb`), and when there is one the card has the way to its page (`here`). None of it takes the focus. A card of things to do has who is in it as one line of names; the faces and parts, or a game's numbers, are a line of that card (`views/programme/Details.tsx`: the Sports page's dialog, or what is beside the picture as a dialog).

## The guide goes on with the clock

Left open, a guide that stands at the current half hour moves to the next when it comes, and a highlight on what was on goes to what is on now (`clock` in `guide/Guide.tsx`). Anywhere else somebody put it there, and it stays.

## The guide's programmes

The guide's programmes (`guide/epg.ts`, tested) are asked for four days ahead and 600 channels are kept, 150 with simple graphics. Ask `programmeAt` for a moment further ahead.

## A finger held on the guide

A finger held on the guide (`startHold` in `guide/Guide.tsx`) opens what can be done with the channel or the programme under it, as `i` does: the only way there for a channel without a guide, and on an iPhone, which sends no `contextmenu`. Scrolling is the browser's own and ends it; an Android phone's own right click for the same hold is swallowed, and so is the click when the finger lifts. A line of any other list does the same with `useHold` (`input/hold.ts`).
