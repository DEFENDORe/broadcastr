# broadcastr for Xbox

A small Windows (UWP) app that shows the broadcastr web client on an Xbox One or Series console. The web client is the whole app; this shell finds your server, shows it full screen, and does the few things a page can't: the controller's Back button and keeping the screen on while something plays.

**Status: early.** It installs and runs on a console in Developer Mode, finds the server and shows the web client. Not everything has been confirmed on a console yet: "What to check first" below lists what still needs checking.

## What is here

| File | What it does |
| --- | --- |
| `Broadcastr/App.xaml.cs` | Start-up: controller mode, real pixels, the whole screen. |
| `Broadcastr/MainPage.xaml`, `.cs` | The one page: the "where is your server?" screen, and the WebView with the web client. |
| `Broadcastr/Servers.cs` | Finds servers on the network and checks that an address is a broadcastr server. |
| `Broadcastr/Settings.cs` | What is remembered: the server. |
| `Broadcastr/Package.appxmanifest` | The app's name, images and permissions. |

What the shell and the web client say to each other is written down in one place: `packages/web/src/shell/shell.ts`.

## Getting it onto a console

The console has to be in Developer Mode (the "Xbox Dev Mode" app from the Store; a restart switches between it and normal use, and your games are untouched).

**Without a Windows PC.** Every release has a package, `Broadcastr-xbox-devmode.zip`. In between, the "Xbox app" workflow on GitHub builds a package whenever this folder changes on `main`, or when started by hand from the Actions tab. Download its `broadcastr-xbox` artifact and unzip it. Then, with the console in Developer Mode:

1. In Dev Home on the console, turn on the Xbox Device Portal and note the address it shows.
2. Open that address in a browser on any computer (the browser will warn about the console's certificate).
3. Under "My games & apps", choose Add, pick the `.msixbundle` (or `.appxbundle`) from the artifact, then add the files from its `Dependencies/x64` folder when asked.
4. Start "broadcastr" from the list, or from the console's Dev Home.

The package is signed with a certificate made for that one build. A console in Developer Mode accepts it; nothing else will. Each build has a higher version number than the last, so a newer package installs over an older one.

**With a Windows PC.** Open `Broadcastr.sln` in Visual Studio 2022 with the "Universal Windows Platform development" workload. Choose `x64` and "Remote Machine", enter the console's address, and run. The same project runs on the PC itself ("Local Machine"), which is the quickest way to try a change.

## What to check first

These are the parts most likely to need work, most likely first:

- **The controller.** A console can deliver a button press to the page in three ways (the browser's controller interface, Windows' own "gamepad" keys, or ordinary arrow keys), and which one a WebView uses is not documented. The web client accepts all three and ignores a press that arrives twice. Settings → Keyboard & controller → "Check a controller" shows each press and how it arrived. If one press moves two steps, or none, that line says why.
- **How big things are.** On a console the app opens the server's `/tv.html`, which runs the web client in a 720-high window and enlarges that to cover the screen, whatever its resolution. Settings → General → "Size on this screen" changes it. (The first two builds did this with the WebView's developer-tools interface, which shrinks the WebView itself: don't go back to that.) This needs a server from the same version or later; an older one shows everything at computer size.
- **Back.** B should close a dialog, leave full screen or step out one pane, and in the side menu close the video. It should never leave the app from inside the web client.
- **Vibration.** A light tap when something is chosen and a bump at the end of a list (Settings → Controller). The app drives the motors (`buzz:` messages); the page decides how long and how hard.
- **The guide.** With the console's guide open over the app, the controller belongs to the guide and nothing in the page may move. The app watches whether its window is in front and tells the page (`away`, `here`).
- **Video.** Live TV, a movie that plays directly, and one the server has to convert.
- **Typing.** A on a text box opens broadcastr's own keyboard. The console's should not appear by itself.
- **The edges of the picture.** The app draws to the edge of the screen. A TV that crops the picture will cut into the side menu; nothing accounts for that yet.

**Missing text on a Series S.** The WebView on that model sometimes starts up drawing wrongly: text and whole parts of the page are missing, and only closing the app helps. It happens to every app built this way. `App.xaml.cs` turns off GPU rasterization there, which the Jellyfin app's developers measured as going from 8 bad starts in 50 to none ([their issue](https://github.com/jellyfin/jellyfin-xbox/issues/126)). Settings → Profile → "This app" shows the console model the app sees, which is how it decides.

## For the Store

1. Register as a developer in Microsoft's Partner Center and reserve a name for the app.
2. Partner Center shows the app's identity (Product management → Product identity). Add it to this repository under Settings → Secrets and variables → Actions → Variables: `XBOX_IDENTITY_NAME` (Package/Identity/Name), `XBOX_PUBLISHER` (Package/Identity/Publisher, the whole `CN=…`) and `XBOX_PUBLISHER_NAME` (the publisher's display name).
3. Run the "Xbox app" workflow. It then also makes an `xbox-store` artifact, whose `.msixupload` is what to upload. The Store doesn't take versions that begin with 0, so its version has 1 added in front: 0.1.0 is 1.1.0.0 there.

Still to do before that:

- `hevcPlayback` is a restricted capability: the submission has to say why it is needed.
- Tile and splash images at the larger sizes the Store asks for.
- A way for reviewers to see it working without a server of their own.
