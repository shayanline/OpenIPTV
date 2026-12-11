# TV installation and experimental platform downloads

Use this guide for experimental TV downloads, installation limits and device acceptance. For the main apps, see [Samsung installation](../README.md#install-on-a-samsung-tv) and [Android installation](android.md).

Every target listed below is experimental. A download does not establish device support or store approval.

| Platform | Release files | Installation route |
|:--|:--|:--|
| LG webOS | `OpenIPTV-webos-experimental.ipk` and `.zip`. | Install the IPK through Developer Mode. The ZIP contains the web app sources. |
| Titan OS | `OpenIPTV-titan-experimental.zip`. | Host the app and register its URL in Titan DevView. |
| VIDAA | `OpenIPTV-vidaa-experimental.zip`. | Use the partner testing process and complete vendor integration. |
| VIZIO | `OpenIPTV-vizio-experimental.zip`. | Use an authorised device and complete vendor integration. |
| Amazon Vega | `OpenIPTV-vega-experimental-kit.zip`. | Integrate with the official WebView SDK project and build a VPKG. |

`platform-release.json` identifies each web target and records hardware validation and store publication as false. `OpenIPTV-ports.json` lists experimental artifacts and checksums. Android has separate release metadata and [signing requirements](android.md#release-apks-and-signing).

Release `2.1.0` retains its original filenames and checksums. Substitute those filenames in the commands below when using that release.

## Choose the right download

Download the platform file from a [release](https://github.com/shayanline/OpenIPTV/releases) that includes it. The Samsung WGT and GitHub source archives cannot replace another platform's package.

A manual Actions run places web candidates in `OpenIPTV-TV-ports-experimental` and Android files in `OpenIPTV-Android`. Extract the outer archive, then check the platform file against its accompanying `.sha256` file. The outer archive has a different checksum.

Android builds and web archive smoke checks are separate. See [check selection](testing.md#choosing-local-checks) for their coverage.

## Install on LG webOS

The candidate targets webOS TV 6.0 and later, subject to device validation.

1. Download `OpenIPTV-webos-experimental.ipk` and its `.sha256` file from the same [GitHub release](https://github.com/shayanline/OpenIPTV/releases). Check the checksum with `shasum -a 256 -c OpenIPTV-webos-experimental.ipk.sha256` in the download directory.
2. Follow LG's [Developer Mode setup](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app). Install the Developer Mode app on the TV, sign in locally, enable Developer Mode and restart the TV when instructed.
3. Install the [official webOS CLI](https://www.npmjs.com/package/@webos-tools/cli) on your computer, then register the TV on the same private network.

```sh
npm install --global @webos-tools/cli@3.2.6
ares-config --profile tv
ares-setup-device
```

Choose a device name such as `living-room`. Use the TV address, port `9922` and user `prisoner` as described by LG. Enable Key Server in the TV's Developer Mode app, then retrieve the key locally. Never share the passphrase or the private key.

```sh
ares-novacom --device living-room --getkey
ares-install --device living-room /path/to/OpenIPTV-webos-experimental.ipk
ares-launch --device living-room io.github.shayanline.openiptv
```

From a source checkout, the following helper installs and launches the same package.

```sh
npm run deploy:webos -- --device=living-room --package=/path/to/OpenIPTV-webos-experimental.ipk
```

Developer Mode sessions expire unless extended through LG's supported process. Expiry can remove development apps and their data. Permanent consumer distribution requires LG store approval.

### Build the LG package locally

Install the webOS CLI as described above. Use the Node version in `.nvmrc`, install dependencies with `npm ci`, then run the following build command. Packaging does not require final verification approval.

```sh
npm run package:webos
```

The command builds the shared app, generates icons using Chrome or Chromium, then runs `ares-package`. Files and checksums appear in `build/ports/`. Keep the app ID in `platforms/webos/appinfo.json` stable to preserve access to saved data. The version comes from `package.json`.

## Try Titan OS

1. Obtain a [Titan Partner Portal account](https://www.titanos.tv/partner-portal) and request DevView access.
2. Extract `OpenIPTV-titan-experimental.zip` onto a static HTTPS host that you control. Preserve all relative paths and serve `.js` files as JavaScript, `.css` files as CSS and `.wasm` files as WebAssembly if you add any later.
3. Use a dedicated origin for this application. Add its complete `index.html` URL in the portal's DevView sandbox, pair the TV and launch the app through DevView. Follow the [official device testing guide](https://docs.titanos.tv/devviewinstall).
4. Run the device acceptance checklist below before submitting the URL for [Titan QA](https://docs.titanos.tv/publishing).

Titan uses hosted delivery through DevView or official distribution, without a USB installer. Check the current [device specifications](https://docs.titanos.tv/platform-versions) before including older models. Remote and exit integration follows [Titan's navigation guide](https://docs.titanos.tv/navigation), but Samsung engine checks cannot establish Titan compatibility.

## VIDAA and VIZIO candidates

Contact the [VIDAA partner programme](https://www.vidaa.com/partners/) or [VIZIO content partner team](https://www.vizio.com/en/content-partners) before committing to a launch date. Both candidates contain the shared web app with explicit platform identity, a native HLS preference when available and diagnostics. They do not claim to implement private vendor APIs, certification requirements or a supported sideload installer.

Obtain the current partner documentation and development device access first. Confirm the remote key map, text input, exit API, networking permissions, media support and update process with the vendor. Complete the adapter in this repository when those contracts are available, then run the same device checklist. The current numeric Back mapping for these two targets is deliberately left unimplemented rather than guessed. Standard named `GoBack` and `BrowserBack` events are recognised when the device supplies them.

Use a dedicated origin for each hosted target. Publishing several apps under different paths of one origin shares browser storage and can mix playlists, credentials and preferences.

## Amazon Vega integration kit

The Vega ZIP is an integration kit and is not an installable Fire TV package. It covers Vega OS only. It does not cover Android derived Fire OS devices.

1. Install Amazon's current [Vega developer tools](https://developer.amazon.com/docs/vega/2.0/vega-get-started) and create the official WebView project template. Retain the SDK's dependency versions, project registration and build configuration.
2. Add the WebView dependency supported by that SDK. Copy `vega-wrapper/App.tsx` into the generated project's app entry point.
3. Copy the extracted web app into that project's `assets/openiptv/` directory. Exclude the `vega-wrapper/` directory itself. Keep `index.html`, `assets/`, `fonts/` and licence files together.
4. Merge the services in `vega-wrapper/services.toml` into the generated manifest without duplicating existing tables or removing template declarations. Confirm the services against the [current WebView setup guide](https://developer.amazon.com/docs/vega/0.24/overview-of-webview.html).
5. Build, install and launch through Vega Studio using the generated project's documented workflow. This repository does not generate or publish a VPKG without the official SDK project.

The wrapper enables storage, remote system key delivery and playback after the viewer selects a channel. It removes the WebView before exiting when the shared app calls `window.close()`. See the [WebView API reference](https://developer.amazon.com/docs/vega-api/0.24/webview-component-reference). The kit bundles no Amazon runtime dependencies. Before distributing a VPKG, include the dependency notices and licence texts required by the generated SDK project and any additional libraries.

Amazon disables HTTP communications by default in recent WebView releases. The kit retains that default. Plain HTTP playlists and streams require an explicit networking decision in the SDK project and device testing using Amazon's [HTTP configuration guidance](https://developer.amazon.com/docs/vega/0.24/develop-your-app-with-webview.html). Do not describe this kit as having arbitrary playlist compatibility until that work is complete.

## Update a candidate

For LG, verify the next IPK's checksum and install with the same app ID. Confirm saved data survives on a test TV before distributing it.

For hosted targets, keep the dedicated origin stable because browser storage belongs to it. Follow the [hosted release procedure](#release-and-official-distribution) before changing the launch URL. A different hostname or protocol makes previous data unavailable to the new origin.

For Vega, retain the package identity and follow the SDK update procedure. Verify persistence and playback on the target device.

Keep the previous artifact or hosting directory for recovery. Confirm the vendor's downgrade rules before promotion. Uninstalling or resetting can delete data, and a future store installation may not inherit a development installation's data.

## Troubleshooting a candidate

| Symptom | What to do |
|:--|:--|
| LG installation cannot connect. | Confirm that the TV and computer share a private network, Developer Mode is active and the device is registered with the official CLI. Retrieve a fresh developer key locally if needed. |
| The LG development app disappears. | Check the Developer Mode session. Follow LG's supported session process, then reinstall if necessary. Data from a removed app may no longer be available. |
| Titan DevView cannot load the page. | Confirm portal access and device pairing. Check that the registered URL points to the extracted app's `index.html`, all relative files are present and the host serves JavaScript and CSS with the correct content types. |
| The UI loads but the playlist or stream fails. | Check provider CORS, HTTPS, certificate and codec requirements using the playback limits below. Native playback does not remove restrictions on playlist downloads or provider API calls. |
| A remote key does nothing. | Record its raw code using Settings, About, Support, Diagnostics, then Remote buttons. Include the platform, model, firmware and installation route in the bug report. VIDAA and VIZIO numeric key integration is still pending. |
| Settings appear to reset after a hosted update. | Check whether the origin changed. Restore the previous origin and use the same dedicated origin for future versions. |

When reporting a candidate issue, include its app version, release filename or source commit, checksum if available and the TV model with OS and firmware. Do not post provider URLs containing credentials, private hosting URLs, pairing codes or device identifiers. Use the [bug report form](https://github.com/shayanline/OpenIPTV/issues/new?template=bug_report.yml) for ordinary problems and the [private security reporting channel](https://github.com/shayanline/OpenIPTV/security/advisories/new) for vulnerabilities.

## Direct pairing and the management dashboard

Pairing sessions, authorised devices and dashboard commands are shared across platforms. The app enables direct access only when a native transport is available. No hosted relay or companion service is added by these ports.

| Target | Direct server route | Current limit |
|:--|:--|:--|
| Samsung Tizen | Samsung Network API and the existing native socket worker. | Requires a private IPv4 address and working Samsung socket bindings. |
| Android TV | The Android host's management listener on port 8976. | Requires the app in the foreground and a private IPv4 network. Physical device validation remains pending. |
| LG webOS | No supported listener is included. | [LG's developer guidance](https://forum.webostv.developer.lge.com/t/open-http-server/9585) states that webOS TV cannot be used as a server. A JavaScript service does not establish permission to bypass that restriction. |
| Titan OS, VIDAA and VIZIO | No native listener exists in the hosted candidates. | Browser JavaScript cannot accept incoming HTTP connections. A permitted vendor integration would be required. |
| Amazon Vega | No management listener exists in the SDK integration kit. | An official SDK integration must supply a permitted native transport before direct pairing can be enabled. |
| Desktop browser | No production listener. | The explicit development bridge remains a development tool. It is not bundled as a production relay. |

Use the physical remote and on screen setup where pairing is unavailable. New management transports require documented vendor APIs and device evidence. The [platform architecture](design.md#tv-platform-identity) owns implementation details.

For Android emulator access, follow the [port forwarding guide](android.md#pair-a-browser-with-the-android-app). Its displayed virtual network address is not a phone installation route.

## Playback and feature limits

The LG and hosted TV profiles prefer the native HLS player when the video element reports support. The desktop browser and Vega retain the existing hls.js preference. Both paths use the existing player lifecycle, buffering timeout, stall detection and transport controls. Native codec and HLS support varies by device and firmware.

Audio and subtitle controls use the track lists exposed by the active player. Samsung uses AVPlay, Android uses supported Media3 groups, and web targets use native media track APIs or hls.js. A browser that omits embedded tracks cannot provide selection for them. Validate alternate audio and subtitles with a known fixture on each target before claiming support.

Picture fit follows the [shared framing policy](design.md#picture-fit), including the different Auto behaviour for Live and finite video.

The playlist download is still a web request. A provider must allow the app's origin through CORS where the platform enforces it. Native stream playback does not remove CORS restrictions from M3U downloads, Xtream API calls, programme guide downloads or hls.js requests. An HTTPS host can also block plain HTTP resources as mixed content. Validate these cases on the actual target and explain unsupported providers instead of adding a public proxy or disabling TLS checks.

Samsung's manifest socket is not included in these web candidates. Compatibility mode can use the hls.js repairing loader where MSE and CORS permit it. Native playback alone does not provide manifest repair.

Hosted TV candidates do not use Vite's development HTTP relay. Static production hosting does not supply that endpoint. Hosting the app also introduces a network request to the host at launch, so disclose that hosting arrangement in store privacy information.

## Release and official distribution

The [release workflow](publishing.md#workflow-setup) attaches platform artifacts and checksums to version tags. [CI and smoke checks](testing.md#what-ci-does) cover builds and web archive behaviour, without establishing hardware decoding, Vega wrapper compatibility or store acceptance.

Before cutting a version, rehearse the workflow with its default `dry-run` setting. Complete the device checklist against the exact platform file or hosted bundle from that run. This does not publish to a TV store or deploy the browser demo.

The hosted ZIP files are release artifacts. The workflow does not automatically redeploy their production URLs. GitHub Pages remains the browser demonstration, which has its own demo playlist. Do not submit that demo URL as a TV application.

For a hosted release, upload the candidate into a new immutable version directory on its dedicated origin. Run the device checklist against that exact URL. Change the partner launch URL or the hosting route only after approval. Keep the previous directory available so that you can restore the previous launch URL if the new version fails. Ask the vendor whether URL changes or code updates need another certification pass.

### Required device acceptance evidence

Record the release version, artifact checksum, TV model, OS and firmware, installation route and outcome for each check in the release approval or vendor submission. Do not put provider credentials, playlist URLs containing credentials, serial numbers or device keys into public issues or logs.

| Check | Evidence required before claiming support |
|:--|:--|
| Installation and updates | Install the release artifact or launch URL, launch from the TV home screen, then update an earlier version while preserving playlists and favourites. |
| First use | Add an authorised M3U address and Xtream source using the TV keyboard, then restart the app and confirm that settings persist. |
| Navigation | Exercise every screen using arrows, OK and Back. Check option pickers, input deletion, colour keys where present, channel keys and the final exit confirmation. |
| Live playback | Confirm moving video and audible sound on authorised HLS streams, including variants, representative codecs, HTTP and HTTPS cases, a failed channel and a channel change. |
| Movies and episodes | Check finite playback, pause, seek, resume position and completion for the formats included in the support claim. |
| Lifecycle | Press Home during playback, return, suspend the TV, wake it and relaunch. Confirm that playback releases resources and recovers correctly. |
| Failure and privacy | Check a disconnected network, an unavailable server, a denied CORS request and an expired TLS certificate. Confirm a useful error and no credential disclosure. |
| Device limits | Check long playlists, prolonged playback, rapid channel changes and storage exhaustion on the weakest device included in the support claim. |

Before a store submission, obtain approval of the final app identity, listing text, screenshots and privacy statement. Confirm acceptance of a player where viewers supply their own content. The maintainer then submits the platform's own package or URL to [LG Seller Lounge](https://seller.lgappstv.com/), [Titan's publishing process](https://docs.titanos.tv/publishing), the VIDAA or VIZIO partner team, or [Amazon's developer console](https://developer.amazon.com/). Store accounts, contracts and approval are outside the automated release workflow.

No new target should be described as generally supported until its required device evidence exists and its installation route is usable by the intended audience. Change candidate status only as part of an explicitly reviewed promotion.
