# Development

## Setup

Needs **Node.js 22.13 or later** and git.

```sh
git clone https://github.com/DEFENDORe/broadcastr.git
cd broadcastr
npm install
npm run ffmpeg           # the ffmpeg build broadcastr ships, into vendor/ffmpeg
```

## Running it

```sh
npm run dev              # rebuilds on every change; server on :7700, data in ./.dev-data
npm run dev -- --fake    # also starts a fake IPTV provider on :9900
npm run desktop          # the desktop app, built from the source
```

With `--fake`, add an Xtream source with the server `http://localhost:9900`, username `demo` and password `demo`.

### Test stand-ins

You don't need a real IPTV provider or media server to work on broadcastr:

- **`scripts/fake-provider.mjs`** is an IPTV provider: an Xtream API, M3U and XMLTV, live test-pattern channels (including Dolby and MP2 sound, and HLS), movies (MP4, MKV with AC-3, HEVC), a series, catch-up, and a stand-in for TMDB. It enforces a connection limit (`--max`, and per login with `--logins`), which makes tuner sharing easy to exercise. `--archive-rate` sends catch-up at so many kB a second, and opening `/stats/air` adds an episode to the series. `--adult` adds a movie in an adult category, `--logos` gives the channels awkward logos, `--movies N` adds a large movie list, and `--tmdb-delay` and `--tmdb-limit` make the TMDB stand-in slow and rate-limited like the real one.
- **`scripts/fake-media-server.mjs`** stands in for Plex, Jellyfin and Emby.

## Checking your work

```sh
npm run typecheck        # all four packages
npm run lint             # what the compiler doesn't look at: see scripts/lint.mjs
npm run build            # the web app, then the server (the tests run the built server)
npm test                 # a few minutes
```

The tests need ffmpeg on the `PATH`. To test with the same ffmpeg broadcastr ships, put `vendor/ffmpeg` first:

```sh
PATH="$PWD/vendor/ffmpeg:$PATH" npm test
```

The integration tests start real servers on fixed ports in the 7700s and 9900s, so stop any broadcastr you have running first. The same checks run on GitHub for every pull request and every push to `main`.

## Building installers

```sh
npm run dist:desktop     # an installer for the system you're on, in packages/desktop/release/
```

On GitHub, the **Desktop app** workflow builds them for every system: Windows (NSIS), macOS for Apple silicon and Intel (DMG), and Linux (AppImage and .deb). The **Android TV app** and **Xbox app** workflows build those apps when they change; see [clients/android/README.md](../clients/android/README.md) and [clients/xbox/README.md](../clients/xbox/README.md).

The website is the `site/` folder. The **Website** workflow publishes it whenever it changes on `main`.

## Releasing

1. Raise the version in `packages/server/src/app.ts` (`VERSION`), in every `package.json` and in `clients/android/app/build.gradle.kts`. A test checks that they agree. Merge that, and wait for CI.
2. Push a tag `v<version>`, such as `v0.2.0`. The **Release** workflow builds everything and puts it into a draft on the releases page.
3. Try what is in the draft, write what is new, and publish it. From then on the website's links lead to it, and running copies offer it.
4. For the stores, take `play-store` (an `.aab`) and `xbox-store` (an `.msixupload`) from the workflow's run and upload them there.

### Signing keys

These are kept as secrets in the repository's settings (Settings → Secrets and variables → Actions), never in the code.

**Android (needed for a release).** Android only installs an update signed with the same key as the version before it. Make one, once:

```sh
keytool -genkeypair -keystore broadcastr.jks -alias broadcastr -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=broadcastr"
```

Add the file as `ANDROID_KEYSTORE_BASE64` (`base64 -i broadcastr.jks | pbcopy` on a Mac) and its password as `ANDROID_KEYSTORE_PASSWORD`. Keep the file and the password somewhere safe outside the repository: without them, nobody who has the app can ever update it.

**Mac (optional).** With an Apple Developer membership the app opens without a warning and can update itself. Add the "Developer ID Application" certificate as `MAC_CERTIFICATE` (the `.p12` in base64) with `MAC_CERTIFICATE_PASSWORD`, and an App Store Connect API key for notarizing: `MAC_API_KEY` (the text of the `.p8`), `MAC_API_KEY_ID` and `MAC_API_ISSUER`. The name on the certificate can be seen by everybody who has the app.

**TMDB (posters and details).** `TMDB_API_KEY` is the key the desktop apps come with, so nobody has to get one. It is put into the server when it's built (`packages/server/build.mjs`), and only there. A secret keeps it out of the code, not out of the app: somebody who looks for it in a download will find it, so use one made for this and nothing else. If TMDB ever blocks it, posters stop for everybody who has no key of their own, until a version with a new key is out. Without the secret, the apps are built without a key.

**Xbox.** The Store signs the app itself. It needs three variables, not secrets: see [clients/xbox/README.md](../clients/xbox/README.md#for-the-store).

## Where to start reading

[AGENTS.md](../AGENTS.md) is the map of the code: where everything lives, the ideas it's built on, and the rules for changing it, from security to code style. [How it works](how-it-works.md) is the shorter version.
