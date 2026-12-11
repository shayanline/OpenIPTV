# Contributing

Pull requests are welcome. OpenIPTV shares one React application across Samsung Tizen, Android TV, the browser and experimental TV targets. Preserve the engine range in [the platform matrix](scripts/tv/platforms.json) and keep the interface usable with a directional remote.

Read [AGENTS.md](AGENTS.md) for repository rules and [the design notes](docs/design.md) for architecture.

## Before opening a pull request

Follow the approval rules in [AGENTS.md](AGENTS.md), then choose checks from [testing and measurement](docs/testing.md#choosing-local-checks). That guide also explains result reuse, CI and the limits of desktop diagnostics.

Required checks must pass before merging. Do not rerun passing checks merely because a pull request is being opened.

## Design requirements

- Keep one application and one artifact per platform, without branches by model year or duplicate screens. Select web targets through package metadata and native hosts through their bridges, never the browser user agent.
- Preserve playlist names, groups and languages exactly as supplied.
- Explain nonobvious decisions in code comments and record measurements when a change depends on real TV behaviour.
- Keep expensive work off the input path. A key press must receive feedback before deferred work begins.
- Justify new capability probes and cover them in the engine matrix.

## Reporting problems

Use the [bug report form](https://github.com/shayanline/OpenIPTV/issues/new?template=bug_report.yml). Include the app version, TV model, installation route and relevant information from Settings, About, Support, Diagnostics. Remove credentials and device identifiers.

Report vulnerabilities privately through the [security policy](SECURITY.md).

## Working on a TV port

Follow the [platform architecture](docs/design.md#tv-platform-identity) for identity, remote keys, playback and native management transports. Keep recovery and pairing policy in the shared application.

Use the [Android guide](docs/android.md) for native setup and signing, the [LG build guide](docs/tv-platforms.md#build-the-lg-package-locally) for IPK packaging, and the [Vega guide](docs/tv-platforms.md#amazon-vega-integration-kit) for SDK integration. Preserve published app IDs and signing identities.

Keep experimental labels until the [device acceptance requirements](docs/tv-platforms.md#required-device-acceptance-evidence) are met. Respect the [direct pairing restrictions](docs/tv-platforms.md#direct-pairing-and-the-management-dashboard) and obtain partner documentation before implementing private VIDAA or VIZIO APIs. Never commit signing keys, device credentials, provider logins or SDK account material.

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

The script writes fifteen images under `docs/screenshots/` using an isolated browser profile, fictional playlists and original demo artwork. Playback captures contain no video picture, and diagnostic values are examples. These images do not establish TV compatibility.

Keep the screenshot captions and alternative text aligned with the captured screens. Retain the README's demo content disclosure, and never use real provider credentials or an active pairing session in a public capture.

## Keeping guidance current

Update the README when installation routes or viewer features change. Update the TV platform guide when a target's status, prerequisites or distribution route changes. Record user facing changes under Unreleased in the changelog until a release is explicitly prepared.

The design and testing notes serve contributors. Dated plans and proposals under `docs/superpowers/` record design history and do not replace the current installation or support guidance.
