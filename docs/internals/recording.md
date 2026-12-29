# Recording

Bookings, series rules, too few streams, and recordings that are fetched from the archive afterwards.

## Recordings and streams

`record/clashes.ts` says which recordings need more streams than the provider allows; the extra minutes around a programme don't count and give way (`sharing.makesRoom`). A recording that finds no stream waits for one rather than failing. None goes on by itself for longer than a day (`LONGEST`), whatever a guide says of when its programme ends, and its file's name is cut by bytes, not letters (`safeName`: 255 bytes is all a name may have on Linux). Whoever is watching is asked before a recording takes their stream (`takeover` event, `web/src/app/clashes.ts`). Book a recording in the web client with `toggleSchedule` (`app/scheduler.ts`), which asks when there is a clash. For a question with more than a yes or no, `askWhich` (`ui/Question.tsx`) works with mouse and controller. With another recordings folder, those there are keep their whole path (`Recorder.folderChanged`). "Keep newest" counts whole recordings only. A recording has a place to go on from, per profile, as films do (`core/src/lib/recordings.ts`); it goes with the recording. A channel that is opened again while it is being recorded has a clock of its own, so what is written goes through a `Stitcher` of the recording's (`joint` in `Recorder.pump`): the time the channel was away was once part of the recording's length, a stretch no player could show. How much a programme in parts misses is worked out from the time all of them cover together (`missingFromAll`), not from each by itself. What begins before the scheduler's next look has a timer (`next`), so a recording begins on time, and of two that begin at the same time the one that had a stream before the server was restarted (`begun`) gets it again.

## A booking is for a programme, not for a time

After every guide import `Scheduler.guideRead` looks each one up again (`record/follow.ts`) and moves it; only what a series rule booked is taken off when the guide no longer has it. Its id holds its start, so a moved booking has another. A rule without a channel only looks among those its owner may watch (`rules.allowed`: no locked ones, nothing for adults on a kids profile). `takeOff` is for a person who doesn't want it: a rule then leaves that showing alone (`skipped`). `cancel` is for the code. A rule knows what it recorded (`made`), also after the recording was deleted, and counts a recording in parts as one when it keeps only the newest (`takesOf`). Every recording has a file of its own (`freeName`). What is being recorded follows the guide too, but is never shortened (`followOn`); its booking keeps the id it had. "Record" on what is on now is a booking as well (`Scheduler.recordNow`); only "the next 30 minutes" is not.

## Except one by time

"Record by time" (`views/recordings/ByTime.tsx`, `byTime` in a booking) is from one time to another, whatever is on: it follows no programme, has no extra minutes, and works on a channel without a guide. A day at most (`LONGEST`). A series rule may be for a time of day (`around`, `record/timeOfDay.ts`): within an hour of it, in the time zone of whoever made the rule, as a server in a container often runs in another. Extra minutes nobody chose for a rule are the server's setting.

## Recording from catch-up

A schedule with `archive` is a programme that has been shown already. `record/archive.ts` saves it, one at a time for each source: only with a slot to spare and after a minute's quiet, never shortly before a booked recording, and it gives its slot back the moment `Tuners.reclaim` asks. So it never counts as "full" or in anybody's way (`tuners.yielding`, `isSpare`). What arrived is kept in a hidden `.part` file and carried on with a `Range` request.

## Lost recordings

A booked recording that comes to nothing, or misses more than a minute (`missing`, measured when it ends: late, broken off, gaps), goes to the archive by itself if the channel has one (`later.rescue`; `instead` says why). Not when somebody stopped it (`byHand`) or the disk failed. The whole copy replaces the parts (`replaceParts`), except one somebody has begun or renamed. Any new way for a recording to fail should end in `rescue` too.

## Recordings of one show

Recordings of one show are one line that opens out (`byShow` in `core/src/lib/recordings.ts`, tested; `views/recordings/RecordingList.tsx`), and at the end of one the next not seen yet follows (`nextRecording`), by the same rules as an episode.
