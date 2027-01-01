# broadcastr for Android TV

A small Android app that shows the broadcastr web client on an Android TV or Google TV: a TV with it built in, or a box or stick such as a Chromecast with Google TV, a Google TV Streamer or an NVIDIA SHIELD. The web client is the whole app; this shell finds your server, shows it full screen, and does what a page can't: playing live TV with the TV's own video chip, the remote's buttons, Back, keeping the screen on while something plays, and leaving.

**Status: early.** It has been tried on a Fire TV Stick and in the Android TV emulator: "What to check first" below lists what needs checking on others.

## The remote

Most Android TV remotes have the arrows, OK and Back, and little else. The web client's TV layout works with those alone:

| Remote | Does |
| --- | --- |
| Arrows | Move; in the full-screen player, skip (left, right) and change channel (up, down) |
| OK | Choose; in the full-screen player, show the controls (then down for the channels, over the picture) |
| Hold OK | What you can do with this (options); in the player, what is on |
| Back | Close or step out one level. In the side menu: closes the video, and pressed again leaves the app |
| Play/pause, rewind, fast-forward, stop | As they say, on remotes that have them |
| Channel up, down | Change channel while something plays; otherwise a page up or down the list |
| Last channel | Back to the channel watched before this one, in the full-screen player |
| Number keys | Go to a channel number: in the guide, or while watching in full screen. A 0 by itself is the last channel |

**Back to the video.** While something plays, the side menu opens on Now playing: from anywhere, Back (or ◂) until you are in the menu, then OK. A film goes to full screen; a channel is shown in the guide with its programme selected, where OK again is full screen. Back (or holding OK) in the menu closes the video. In the full-screen player, Back returns to where you were.

What a controller has buttons for, a remote reaches another way: Search and Now playing are in the side menu, the groups are one step left of the guide, Back in the guide returns to now from later on or from the past, and the full-screen player has a Stop button. The hints along the bottom of the screen name the remote's buttons.

A controller paired with the TV works as it does on an Xbox.

## What is here

| File | What it does |
| --- | --- |
| `app/src/main/java/app/broadcastr/tv/MainActivity.java` | The one screen: the "where is your server?" panel, the WebView with the web client, the remote's buttons. |
| `app/src/main/java/app/broadcastr/tv/Bridge.java` | What the app and the page say to each other, and only to pages from your server. |
| `app/src/main/java/app/broadcastr/tv/Picture.java` | The app's own player, which draws behind the page. Why, and what the page does for it: `docs/internals/player.md`. |
| `app/src/main/java/app/broadcastr/tv/ServerSource.java` | Reads a channel or a file from the server for it, and goes on at the same byte when the connection broke. |
| `app/src/main/java/app/broadcastr/tv/Plays.java` | What this device can play by itself, for the server to go by. |
| `app/src/main/java/app/broadcastr/tv/Servers.java` | Finds servers on the network and checks that an address is a broadcastr server. |
| `app/src/main/AndroidManifest.xml` | The app's name, pictures and permissions. |
| `app/build.gradle.kts` | Its version, and the two libraries it uses (AndroidX WebKit and Media3, both under the Apache License 2.0). |

What the app and the web client say to each other is written down in one place: `packages/web/src/shell/shell.ts`. Buttons from the remote are turned into the controller's in `packages/web/src/input/remote.ts`.

## Getting it onto a TV

**The APK.** Every release has one: `Broadcastr-androidtv.apk`. For a test build, the "Android TV app" workflow on GitHub makes one whenever this folder changes on `main`, or when started by hand from the Actions tab. Download its `broadcastr-androidtv` artifact and unzip it. To build it yourself instead you need JDK 21 and the Android SDK (Android Studio has both): open this folder in Android Studio, or run `gradle assembleDebug` here.

**With the Downloader app.** The quickest way, straight on the TV: install [Downloader](https://www.aftvnews.com/downloader/) by AFTVnews from the TV's app store and enter the code **1286456**. It leads to the newest release's APK. The TV asks once whether Downloader may install apps.

**In Android Studio.** Open this folder (`clients/android`, not the whole repository) and let it sync. Then Run puts the app on whichever device is chosen at the top: a TV emulator, or the TV once `adb` is connected to it (below). For an emulator, add one in Device Manager under Television, with an Android TV or Google TV system image. The emulator can't find a server by itself; type the address `10.0.2.2:7700`, which is the computer the emulator runs on. The computer's arrow keys, Enter and Esc work as the remote's arrows, OK and Back, and the emulator's extended controls (`⋯`) have a remote too.

**From a computer** needs the TV's developer options:

1. On the TV: Settings → System → About, then select "Android TV OS build" seven times. "Developer options" then appears under Settings → System. Turn on "USB debugging" there (on some TVs it is called "Network debugging"), and note the TV's address (Settings → Network & Internet).
2. On a computer with Android's `adb` (in Android Studio, or `brew install --cask android-platform-tools` on a Mac):

   ```sh
   adb connect 192.168.1.30        # the TV's address; accept the question on the TV
   adb install -r broadcastr-androidtv.apk
   ```

3. broadcastr is in the TV's list of apps.

A new release installs over an older one (`-r`), and a test build over an older test build. The two are signed with different keys, so going from one to the other means uninstalling first. If `adb` says the signatures don't match, uninstall the old one first (`adb uninstall app.broadcastr.tv`).

**Looking inside.** A test build lets Chrome's developer tools into the page: with the TV connected through `adb`, open `chrome://inspect` in Chrome on the computer.

## What to check first

- **The remote.** Every button of the remote that comes with the TV: arrows, OK, holding OK, Back.
- **Back.** It should close one thing at a time and never leave the app from inside it; in the side menu the first press closes the video, if there is one, and the second leaves.
- **A controller**, if there is one: that it moves one step per press, and B goes back once.
- **The TV's own player.** It plays channels, films, recordings and catch-up. A picture beside the guide, in full screen and in the corner, gone when it is closed; captions and subtitles; another sound track; skipping; changing channel quickly. If something is wrong, Settings → Playback → "This TV's own player" turns it off, and what it ran into is in the server's log.
- **Video.** Live TV, a movie that plays directly, one the server converts, and one in HEVC (what a TV can play differs a lot).
- **The Home button** while something plays: it should stop, and the server should show the stream ended (Activity).
- **How big things are.** The app opens the server's `/tv.html`, like the Xbox app. Settings → General → "Size on this screen" changes it.
- **The edges.** A TV that crops the picture cuts into the side menu; nothing accounts for that yet.
- **A server that isn't there yet.** With the server off, open the app: it says so, and opens by itself within some seconds of the server being back.
- **Finding the server.** Some networks don't pass on the question the app asks; the address can always be typed.

## Before a Play Store release

- The bundle to upload is the `play-store` artifact of the Release workflow. The package name `app.broadcastr.tv` can't be changed once it is there.
- In the Play Console, hand over the release key when it asks about app signing. If Google makes a key of its own instead, somebody with the APK from GitHub can't update to the Play Store's version.
- The Play Store's TV requirements: the banner, `android.software.leanback`, and screenshots of it on a TV.
- A way for reviewers to see it working without a server of their own.
