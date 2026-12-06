# Contributing

Pull requests are welcome. OpenIPTV shares its React application across the Samsung build, the desktop browser, the experimental Android TV host and other TV candidates. The supported Samsung engine range is owned by [the platform matrix](scripts/tv/platforms.json). Changes to the shared code must preserve that range and remain usable with a directional remote.

Read [the design notes](docs/design.md) for the architecture and [AGENTS.md](AGENTS.md) for the invariants. The [TV platform guide](docs/tv-platforms.md) owns candidate status, installation routes and the evidence required before claiming support.

## Before opening a pull request

Choose the checks the change justifies from the selection table in [testing and measurement](docs/testing.md), under the approval rules in [AGENTS.md](AGENTS.md). What each gate measures and how to read its output is in the same document.

Preparing a pull request does not invalidate results from checks that already passed on the same inputs, so nothing needs to rerun just because a pull request is being opened.

CI runs application checks for code changes and skips application jobs for documentation only paths. Required checks must pass before merging. Desktop diagnostics do not establish TV performance, and the former simulated performance budget gate has been retired.

## Things that will be asked of a change

Keep one shared application, with one artifact per platform and no branching by model year. Select a web candidate through package metadata and a native host through its existing bridge. Do not create a second set of screens or infer privileged platform behaviour from the browser user agent. Additional runtime capability probes need a justification and appropriate engine coverage.

**Do not interpret playlist content.** Names, groups and languages appear exactly as the file writes
them. This app does not know what a country is, and it should not learn.

**Say why in the code.** The comments here explain decisions rather than mechanics, and a measured
number beats an adjective. If you found something out by testing it on a television, write down what
you measured, because the next person cannot repeat it without your set.

**Nothing new on an interaction path.** A key press has to be answered before anything expensive
happens. If your change adds work while a key is held, it needs the same treatment the rail and the
search already have.

## Reporting a problem instead

An issue is just as useful as a patch, especially from a television this has never run on. The one
thing that makes a report actionable is Settings, then Diagnostics: it lists what the set reports
about itself and every key its remote sends, and the bug report template asks for it.

Security problems go through [SECURITY.md](SECURITY.md) rather than the issue tracker.

## Working on a TV port

Keep web candidate identities and delivery types in [tvTargets.ts](src/services/tvTargets.ts). Runtime identity and exit handling belong in [tvPlatform.ts](src/services/tvPlatform.ts), while remote key translation belongs in [useRemote.ts](src/hooks/useRemote.ts). Playback continues through the existing player interface. A native wrapper should host the shared application and supply platform integration without duplicating its UI.

The [Android host](android/) supplies an origin restricted WebView bridge and Media3 playback through [android.ts](src/services/android.ts) and [androidPlayer.ts](src/services/androidPlayer.ts). Keep recovery policy in the shared playback controller. Provider and artwork requests use the native network route, which preserves HTTP addresses without changing TLS certificate validation. Follow the [Android guide](docs/android.md) for SDK setup, emulator installation, signing and native checks. Android release artifacts are owned by [android-release.mjs](scripts/android-release.mjs).

Direct pairing uses [remoteTransport.ts](src/services/remoteTransport.ts), while authentication and request routing stay in [remoteServer.ts](src/services/remoteServer.ts). A new host should implement that transport boundary without copying dashboard commands or device credentials into another state store. Android owns its listener in `AndroidRemoteServer.kt` and tests the HTTP boundary on the JVM. Respect the [vendor restrictions in the support matrix](docs/tv-platforms.md#direct-pairing-and-the-management-dashboard) rather than assuming every TV can host a server.

The LG manifest template in [platforms/webos/appinfo.json](platforms/webos/appinfo.json) owns the app ID. The packager replaces its placeholder version from `package.json`. Keep a published app ID stable. The [Vega wrapper](platforms/vega/App.tsx) is an integration kit for an official SDK project, which owns its dependency versions and VPKG configuration.

For local packaging prerequisites and commands, follow the [LG build guide](docs/tv-platforms.md#build-the-lg-package-locally) and the [Vega integration guide](docs/tv-platforms.md#amazon-vega-integration-kit). Builds and packaging may run when preparing an installation. Smoke checks, lint, tests and other verification wait for the approved final phase described above. The [testing selection table](docs/testing.md#choosing-local-checks) owns which checks a change requires.

The release workflow packages the candidates from the shared build. It also assembles and lints the unsigned Android release APK. `npm run ports:smoke` checks the resulting web archives without Samsung shims or a development proxy, and does not exercise the Android host. A passing result does not establish TV decoding, installation or SDK wrapper compatibility. Before promoting a candidate, provide the [required device evidence](docs/tv-platforms.md#required-device-acceptance-evidence) for the exact artifact and device range.

Do not guess private VIDAA or VIZIO APIs. Obtain partner documentation and device access before completing those integrations. Keep candidate labels until that work and device validation are complete. Do not commit signing keys, device credentials, provider logins or SDK account material.

## Build and sign a Samsung TV package

Install the Node.js version in [`.nvmrc`](.nvmrc), Tizen Studio and its Samsung Certificate Extension. Prepare the television using the [Samsung installation guide](README.md#prepare-the-television).

Use Tizen Studio's Certificate Manager to create an author certificate and a Samsung distributor certificate for your TV. Sign in to your Samsung account locally and keep the TV on and connected during certificate creation. Keep the author certificate and its password backed up outside the repository because updates require the same signing identity.

Name the signing profile `OpenIPTV`, or set `SIGNING_PROFILE` to its name. Replace the example IP address with the address of your own TV.

```bash
git clone https://github.com/shayanline/OpenIPTV.git
cd OpenIPTV
npm ci
TV_IP=192.168.0.10 npm run deploy
```

Run `npm run package` when you only need `build/OpenIPTV.wgt`. The deployment command installs and launches the app on the selected TV, so use it only when you intend to update that device.

## Refresh README screenshots

Use the Node.js version in `.nvmrc`, install dependencies with `npm ci` and make Chrome or Chromium available. Build and capture the current application with these commands:

```bash
npm run build
npm run screenshots
```

The capture script writes fifteen images under `docs/screenshots/`. It uses an isolated browser profile with fictional playlists, a local demo catalogue and original generated artwork. It does not use a provider account or establish physical TV compatibility. Playback information uses example reports, and playback captures have no video picture.

Keep the screenshot captions and alternative text aligned with the captured screens. Retain the README's demo content disclosure, and never use real provider credentials or an active pairing session in a public capture.

## Keeping guidance current

Update the README when installation routes or viewer features change. Update the TV platform guide when a target's status, prerequisites or distribution route changes. Record user facing changes under Unreleased in the changelog until a release is explicitly prepared.

The design and testing notes serve contributors. Dated plans and proposals under `docs/superpowers/` record design history and do not replace the current installation or support guidance.
