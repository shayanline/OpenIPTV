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

Use the [Android development guide](docs/android-development.md) for native setup, the [LG build instructions](#build-an-lg-webos-package) for IPK packaging, and the [Vega integration instructions](#integrate-amazon-vega) for SDK projects. The [publishing guide](docs/publishing.md) covers release signing and store submission. Preserve published app IDs and signing identities.

Keep experimental labels until the [device acceptance requirements](docs/testing.md#platform-acceptance-evidence) are met. Respect the [native management restrictions](docs/design.md#native-management-support) and obtain partner documentation before implementing private VIDAA or VIZIO APIs. Confirm remote keys, text input, exit, networking permissions, media support and updates against those vendor contracts. Never commit signing keys, device credentials, provider logins or SDK account material.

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

## Build an LG webOS package

Install the [webOS CLI](https://www.npmjs.com/package/@webos-tools/cli) and select its TV profile. Use the Node version in `.nvmrc`, install dependencies with `npm ci`, and make Chrome or Chromium available for icon generation.

```sh
npm run package:webos
```

The command builds the shared app and runs `ares-package`. Files and checksums appear in `build/ports/`. Keep the app ID in `platforms/webos/appinfo.json` stable for updates. The displayed version comes from `package.json`.

To install the package on a registered TV, use the [LG setup instructions](docs/tv-platforms.md#install-on-lg-webos), then run the deployment helper with that device's name.

```sh
npm run deploy:webos -- --device=living-room --package=/path/to/OpenIPTV-webos-experimental.ipk
```

## Integrate Amazon Vega

1. Install Amazon's [Vega developer tools](https://developer.amazon.com/docs/vega/2.0/vega-get-started) and create the official WebView project template. Retain its dependencies, registration and build configuration.
2. Add the WebView dependency supported by that SDK. Copy `vega-wrapper/App.tsx` from the integration kit into the generated project's app entry point.
3. Copy the extracted web app into `assets/openiptv/`, excluding `vega-wrapper/`. Keep `index.html`, assets, fonts and licence files together.
4. Merge `vega-wrapper/services.toml` into the generated manifest without duplicating tables or removing template declarations. Confirm services against the [WebView setup guide](https://developer.amazon.com/docs/vega/0.24/overview-of-webview.html).
5. Build and install through Vega Studio using the generated project's documented workflow. This repository does not generate a VPKG without that SDK project.

The wrapper enables storage, remote system keys and playback after channel selection. It removes the WebView before the shared app exits. See the [WebView API reference](https://developer.amazon.com/docs/vega-api/0.24/webview-component-reference). Include the SDK dependency notices and licence texts before distributing a VPKG.

Configure provider networking using Amazon's [HTTP guidance](https://developer.amazon.com/docs/vega/0.24/develop-your-app-with-webview.html), then test it on the device before claiming playlist compatibility.

## Refresh README screenshots

Use the Node.js version in `.nvmrc`, install dependencies with `npm ci` and make Chrome or Chromium available. Build and capture the application with these commands:

```bash
npm run build
npm run screenshots
```

The script writes images under `docs/screenshots/` using an isolated browser profile, fictional playlists and original demo artwork. Playback captures contain no video picture, and diagnostic values are examples. These images do not establish TV compatibility.

Keep the screenshot captions and alternative text aligned with the captured screens. Retain the README's demo content disclosure, and never use real provider credentials or an active pairing session in a public capture.

## Keeping guidance current

Update the README when installation routes or viewer features change. Update the TV platform guide when a target's status, prerequisites or distribution route changes. Record user facing changes under Unreleased in the changelog until a release is explicitly prepared.

Link to configuration files for version requirements instead of duplicating them. Keep release specific details in the changelog and measurements with their reports.

The design and testing notes serve contributors. Dated plans and proposals under `docs/superpowers/` record design history and do not replace the current installation or support guidance.
