# Converting with ffmpeg

ffmpeg and the graphics chip: colours, interlaced pictures, and another chip while something plays.

## The ffmpeg we ship

Jellyfin's build (`scripts/ffmpeg.mjs`, `npm run ffmpeg` → `vendor/ffmpeg`), a pinned version checked against its SHA-256, in the desktop installers, the Docker image and CI. The server takes it before an installed ffmpeg (`initFfmpeg`), so what plays is what was tested; only one set on purpose (settings, `--ffmpeg`) wins over it. Raise the version there, with the new digests; never let a build fetch whatever is newest.

## The graphics chip

`videoEncodeArgs` (`stream/encode.ts`) gives one of three ways to convert a video: `chip` (decoded, resized and encoded there), `encoder` (only encoded there), `processor`. Pass `video` (what is known of it) and `id`; when ffmpeg ends without a picture, `convertOtherwise(id, args)` moves that video on to the next way for ten minutes, and the caller starts again. Whatever converts must do that. A format goes to the chip only after it was tried out there and the colours came back right (`stream/chip.ts`), so a kind of chip nobody here has can't do harm. Two things ffmpeg doesn't do for pictures on a chip: turn a video filmed sideways (`turned`, kept off the chip), and stop when every picture fails (`spawnFfmpeg` ends it: `brokeOff`). `test/chip.test.mjs` plays a chip with a stand-in for ffmpeg. Measure with two conversions at once too: Apple's encoder is slow with pictures handed to it on the chip.

## Another chip while something plays

Choosing one (`carryOn` in `stream/chosenFfmpeg.ts`, once the chip has been tried out) moves everything that is being converted over to it. A channel changes over by itself (`convertAnew` in `stream/inputs.ts`): the old ffmpeg gets everything up to a keyframe and the new one goes on from there, so nothing is marked and no player has to start again (the sound has a gap of a quarter of a second or so). A film can't, as its MP4 has one header: a `converter` event tells the players, and they ask again from where they are (`player.convertAnew`). What isn't converted is left alone. Any new place that converts video has to do one or the other.

## Interlaced made whole

Much of television comes as fields, two moments woven into each picture: converted as it is, whatever moves has a comb's teeth along its edges. `videoEncodeArgs` puts `bwdif` before everything else (`deinterlaceFilter`, `stream/encode.ts`) unless the video is known to have whole pictures (`interlaced: false`), and only pictures marked as fields are touched, as channels mix both: on anything else it costs nothing that could be measured. As many pictures come out as went in: one for each field is smoother for sport, and took 2.4 times as long. The processor does it, so what is known to be interlaced stays off the chip's decoder (`chipCanRead`), which was only tried out with whole pictures. A film says so in its probe; a channel's H.264 says so with each keyframe (`stream/fields.ts`, `Tuner.fields`), and a channel only just opened is waited for, since by the time ffmpeg knows, who decodes is settled. Pass `video` to `videoEncodeArgs` with what is known. The tests are in `chip.test.mjs`.

## HDR made SDR

An HDR picture converted to H.264 (any client without HEVC, the iPhone's last resort) goes through `toneMapFilter` (`stream/encode.ts`): pass `hdr` (`hdrOf(probe.video)`) to `videoEncodeArgs`. It needs ffmpeg's `zscale` and `tonemap` (`ff().filters`; not Jellyfin's faster `tonemapx`, which makes films about a fifth darker); without them the picture is converted as it is, washed out but playing (the stream for browsers also tries again that way if making it SDR fails). Dolby Vision profile 5 has no ordinary picture underneath (`dolby5` in the probe): it is always converted, with `tonemapx`, the only filter that reads its colours. Untried with a real file.

## A channel going into ffmpeg

A channel going into ffmpeg starts with `CHANNEL_IN` (`stream/encode.ts`). ffmpeg by itself studies a stream for five seconds before anything comes out, and a live channel arrives no faster than it plays: everybody waited that long for a lower quality, and for any channel with Dolby sound. Half a second gives the same output, packet for packet (late sound, joined between keyframes, HEVC, several tracks, headers that say nothing); a fifth of a second shifted the sound. Only for MPEG-TS, which lists what is inside: other formats are found out by looking.
