# Imports and what is stored

Playlists, guides and library folders being read in, and the database they end up in.

## Imports take their turn

What the timer finds old is read one after another (`Catalog.autoRefresh`, `due`): read together they go stale together, and all at once, each in a thread of its own, they wrote to the database back to back, so that whatever the main thread writes waited for seconds, and with it every channel that was on. What a person asks for starts at once. One that somebody cancelled is left alone for an hour. What is being read in is one list for the pages: playlists and guides, library folders and media servers each add their part (`app.reads`), and none sends its own alone (`app.importsChanged`), or a library scan that ended took a playlist's progress off the screen. A provider that is read again says once for each list that it has changed, not with every batch, as every open page fetches its lists each time.

## A list with nothing in it is not taken at its word

A list with nothing in it is not taken at its word (nor a show without its episodes, nor a guide that breaks off: what came of it is taken out again). A provider in trouble answers properly, with an empty list. Where there was something before (`hasAny`, `import/shared.ts`), that stays, the source says so, and an Xtream one is asked again soon; the same for a playlist and a guide.

## Ids must outlive an import

Favourites, locks, progress, bookings and chosen guides all point at them. Xtream ids are the provider's numbers. A playlist's are made from the address, login and all, so `import/itemIds.ts` gives an item with a new address the id of the one that is gone if they are plainly the same: ask it for an id, never hash an address yourself. A playlist's show goes by its group and name; renamed, it is known again by its episodes (`import/showIds.ts`, before the episodes' own `carryOver`). A library item goes by its path below the library's folder. The library's name is the group its titles are in, and what a lock on it goes by: given another, titles, group and lock move to it at once (`fileUnder` in `library/library.ts`), as a scan leaves out files that haven't changed. A list that doesn't come (`incomplete`) leaves what was there, groups too, and is asked for again soon. A playlist that is read again is written only once all of it is here, so one that breaks off leaves everything as it was.

## Library folders update by themselves

A change in a watched folder leads to a quiet scan once things are still, and folders are looked through every 15 minutes anyway, because network drives report nothing. A scan nobody asked for (`auto`) never takes an empty or unreachable folder for deleted files, and a file that is still growing waits. A folder that goes while its library is looked through may be the drive going: its root is read once more, and unreadable or empty it is taken for lost, as is a file that was listed and can't be looked at (`found.gone`, `libraryScan.test.mjs`). A library or media server removed while it is read takes what was put in since with it (`forget`). Raise `READ_BY` in `library/names.ts` when names are read differently: every library reads its names again, without looking into the files, and progress, favourites and matches move with what gets another id (`libraryCarry.test.mjs`).

## Backups

A copy of the database without what is fetched again by itself (`LEFT_OUT` in `backup/file.ts`): a new table is backed up unless it is added there. Restoring checks the file first, then starts the server again (`app.restart`) and swaps the contents in one transaction before anything else has read them. A database found broken at start-up is put aside and the latest good backup takes its place. Backups hold sign-ins and provider logins: never serve one.

## A full disk

A full disk is made room on for recordings first: kept films go and rewind buffers shrink (`diskRoom.test.mjs`). An error about a file is said with `diskSays` (`disk.ts`), as the system's own has the path in it.
