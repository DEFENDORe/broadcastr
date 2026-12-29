# Running it

The first start, updates, notifications, the log, and faults that stay where they are.

## First run

`web/src/views/FirstRun.tsx` stands in for every page until there is a source, and until it is finished (`app/firstRun.ts`). On a TV, `ui/OnYourPhone.tsx` offers to do the typing on a phone; the TV follows because both are the same app.

## Updates

`data/updates.ts` asks GitHub for the last release, and only tells. The desktop app can install it when a person asks in its tray menu (`packages/desktop/src/updates.ts`: Windows and the AppImage; a Mac only once it is signed), so a page can't; it says so first when something records. Raise the version with `VERSION` in `app.ts`, in every `package.json` and in the Android TV app's `build.gradle.kts` (a test compares them), then push a `v*` tag: `release.yml` makes a draft, and publishing that is the release (docs/development.md). Each web build has a number, sent in the `hello` event: an old page starts again by itself when idle (`web/src/app/freshPage.ts`).

## Notifications

`data/notify.ts`, through ntfy, per profile. Use `app.phone?.tell({ kind, title, text }, userId?)`: it decides who wants it and tries again later. The text goes over a public service: programme and channel names, never an address or a login.

## Everything played is told of

`player/diary.ts` (tested) watches the player's state and tells the server how each thing went: until when a picture came, no picture after 15 s, how it ended (`app/tells.ts`, `POST /api/play/diary`, `data/playLog.ts`). It is a line in the log and one in `logs/plays.jsonl`, without titles, counted in Activity → Logs. `app/tells.ts` also tells of faults in the page and of having lost the server. It all stays on the server: nothing is ever sent to us or to anybody else. The time somebody is asked for the PIN is no wait for a picture (`asks`).

## The problem report

The problem report (`data/report.ts`) is what people put in a bug report, so `data/mask.ts` takes names, addresses and titles out of it: by looking them up, and, as a channel for one game is gone the next day, by where the log's own lines have a title (`PLACES`). A new line in the log with a title in it belongs there, with a test. Never log a request's query: it may hold a stream token.

## A fault stays where it is

Each part of the page (`Guarded`, `web/src/app/Guarded.tsx`: the page that is open, the player, a dialog) stands by itself: one that can't be drawn says so in its place, with "Try again", and tells the server's log. Without it React took the whole app off the screen, what played included. A page that didn't load is asked for anew (`lazyView.tsx`), and one that is gone because the server was updated starts the app again. On the server, one entry of a provider's list or one game of a scoreboard that makes no sense costs that entry and not the list (`rowsOf`, `text` in `import/xtream.ts`; `parseScoreboard`): never store or cut up what came from outside without `text` or `num`.

## Changes are pushed

After changing data, call `app.changed([...tables])`; clients refresh those lists. A page that was cut off hears none of it meanwhile: connected again, it bumps every table pages watch and fetches what it keeps itself (`open` in `web/src/backend/events.ts`), so a new table that pages watch belongs in that list. A page that reads nothing more is cut off rather than kept for (`MOST_WAITING` in `http/events.ts`), and one whose sign-in has ended hears no more.

## A Mac asks before an app may use the local network

A Mac asks before an app may use the local network , once, the first time it does: with the server that was when a TV looked for it, on a screen nobody was looking at, and the TV found nothing. `askForNetwork` (`desktop/src/discover.ts`) brings the question up when the app starts.
