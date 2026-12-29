# Sports

Scores, games in the guide and the player, replays, and keeping scores hidden.

## Scores

No page asks ESPN (or TMDB) anything: the server does, once for everybody (`data/sports.ts`). Each scoreboard is kept for as long as nothing on it can change (`core/src/sports/fresh.ts`, tested: half a minute while a game is on or about to be, an hour when all of it is over), since yesterday's and tomorrow's are read with today's every time. A page asks the server twice a minute during games, and most of the answer is where each game can be watched, which is the same for minutes: it has a `tag`, the page says which one it `have`s, and is sent the scores alone until it is another. A game that is over is offered only where it can still be watched: from the archive, shown again, or on a channel whose programme of it is still on (`afterGame`, `core/src/sports/match.ts`), as the others show something else by then. While a guide is being read in, they go by the one from before (`guideRead`): each look at the scores went through the whole guide again, as its version changes every few seconds then.

## A game's numbers while it is watched

The player has a trophy button for them (`player/StatsPanel.tsx`), only there while the programme that plays is a game the Sports page knows (`usePlayingGame`: the same `progGame` as the guide's score badges; a programme from the archive goes by its own times, loosely; and a game that runs over its programme, into overtime, stays the channel's game for as long as the scoreboards call it live, whatever the guide says is on: `sports/stillOn.ts`, tested). They never lie over the picture: in the big player the video and its controls give up a column at the right (`.split`, `--side` in the styles), and the small player on a page has them as a dialog over the page, the one a programme's card opens for "Game details" and "Cast and details" (`StatsOver`, `AboutOver`, inside `OverPage`, so what is pressed there isn't pressed on the player). In that dialog the cast is a row to scroll along (`.ab-cast.along`; not `.row`, which is a class of the page's own). So `stats` is the one `Panel` that doesn't keep the controls up, isn't closed by a click on the picture or by another channel with a game on, and is carried from the small player to full screen (`sideOpen` in `PlayerFrame.tsx`). In the TV layout the buttons for both come right after Play, where the highlight starts; the picture keeps the focus and hands the arrows on (`StatsKeys`); there they are for full screen only, as the small player's page is the guide. What is inside is what the Sports page's dialog shows (`GameDetails` in `views/sports/GameStats.tsx`). It is dark whatever the theme, so `.gs-side` sets the dark theme's colours.

## Favourite teams

Favourite teams (`sportsTeams`, a setting per profile) are kept as `teamKey` says (`core/src/sports/teams.ts`): a league and ESPN's number, but for football clubs the sport, as they have one number in every competition. The server asks for a league's teams once a day at most, and only when somebody opens the list of them (`TeamsDialog.tsx`). `isFavouriteGame` puts their games first on the Sports page and on Home.

## Hidden scores

All, or those of some days (`spoilerDays`): the rule is in `web/src/sports/spoilers.ts`. Whatever shows a score or how a game ended asks `useHidden()` (`sports/store.ts`), not the setting.

## Replays of games

A game that is over is offered from the provider's archive. `core/src/sports/replay.ts` picks the channels out of what `matchGames` finds and says from when to when (a guide's end is not to be trusted: overtime); `Sports.findReplays` looks for each game once. Most guides begin today, so the import keeps programmes that may be a game for `REPLAY_SPAN` (others 12 hours) and takes them over from the guide it replaces, if any channel has an archive.

## Old games shown again

`core/src/sports/rerun.ts` finds programmes that name two teams after a game of theirs was over, among the games of the last week (`Sports.findReruns`; those scoreboards are only asked for when the guide has something that may be one). Which game it is, a guide rarely says: a date in the title decides, else the last one if it was within a day and a half, else the only one there was. In doubt it is none. They go to the page as `replayed`, with the programmes a replay is in, and never as `progGame`: the guide puts the score on those, and a rerun would be spoiled. The player finds a game's stats by both, and shows how it ended only when asked (`useWatchedAgain`). On the Sports page they are a line of their own on the game's card (`ShownAgain.tsx`). Yesterday goes on with the two days before it, but only with games that can still be watched (`older`, `REPLAY_DAYS`).
