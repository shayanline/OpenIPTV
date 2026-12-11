# TV installation and experimental platform downloads

Use this guide for experimental TV downloads and installation limits. For the main apps, see [Samsung installation](../README.md#install-on-a-samsung-tv) and [Android installation](android.md).

Every target listed below is experimental. These builds may not work on every TV and are not available from TV app stores.

| Platform | Release files | Installation route |
|:--|:--|:--|
| LG webOS | `OpenIPTV-webos-experimental.ipk` and `.zip`. | Install the IPK through Developer Mode. The ZIP contains the web app sources. |
| Titan OS | `OpenIPTV-titan-experimental.zip`. | Host the app and register its URL in Titan DevView. |
| VIDAA | `OpenIPTV-vidaa-experimental.zip`. | Use the partner testing process and complete vendor integration. |
| VIZIO | `OpenIPTV-vizio-experimental.zip`. | Use an authorised device and complete vendor integration. |
| Amazon Vega | `OpenIPTV-vega-experimental-kit.zip`. | Integrate with the official WebView SDK project and build a VPKG. |

Release `2.1.0` retains its original filenames and checksums. Substitute those filenames in the commands below when using that release.

## Choose the right download

Download the platform file from a [release](https://github.com/shayanline/OpenIPTV/releases) that includes it. The Samsung WGT and GitHub source archives cannot replace another platform's package.

Check the platform file against its accompanying `.sha256` file before installation.

## Install on LG webOS

The LG build targets webOS TV 6.0 and later. Compatibility varies by model.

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

Developer Mode sessions expire unless extended through LG's supported process. Expiry can remove development apps and their data. Permanent consumer distribution requires LG store approval.

## Try Titan OS

1. Obtain a [Titan Partner Portal account](https://www.titanos.tv/partner-portal) and request DevView access.
2. Extract `OpenIPTV-titan-experimental.zip` onto a static HTTPS host that you control. Preserve all relative paths and serve `.js` files as JavaScript, `.css` files as CSS and `.wasm` files as WebAssembly if you add any later.
3. Use a dedicated origin for this application. Add its complete `index.html` URL in the portal's DevView sandbox, pair the TV and launch the app through DevView. Follow the [official device testing guide](https://docs.titanos.tv/devviewinstall).
Titan uses hosted delivery through DevView or official distribution, without a USB installer. Check the current [device specifications](https://docs.titanos.tv/platform-versions) for your model.

## VIDAA and VIZIO candidates

These downloads have no supported consumer installer. They require partner access and further integration with the [VIDAA partner programme](https://www.vidaa.com/partners/) or [VIZIO content partner team](https://www.vizio.com/en/content-partners).

## Amazon Vega integration kit

The Vega ZIP is an integration kit and is not an installable Fire TV package. It covers Vega OS only. It does not cover Android derived Fire OS devices.

Developers can follow the [Vega integration instructions](../CONTRIBUTING.md#integrate-amazon-vega) to build a package with Amazon's SDK.

## Update a candidate

For LG, check the new IPK's checksum and install it over the existing app to preserve saved data.

For hosted targets, changing the app's hostname or protocol makes its previous saved data unavailable. Keep the existing address when updating your installation.

Keep the previous download for recovery, although the TV may prevent a downgrade. Uninstalling or resetting can delete data, and a store installation may not inherit a development installation's data.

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

## Phone control

Phone pairing is available on Samsung and Android TV while the app is open on a trusted local network. It is not available in the experimental LG, Titan, VIDAA, VIZIO or Vega downloads.

## Playback and feature limits

Supported codecs, audio tracks and subtitles vary by device and firmware.

Some providers block requests from browser based apps through CORS, and HTTPS hosted apps may be unable to load plain HTTP streams. A stream that works on Samsung or Android TV may therefore fail on an experimental platform.

Source builds and vendor integrations are covered in [Contributing](../CONTRIBUTING.md#working-on-a-tv-port). Release maintainers should use the [publishing guide](publishing.md#experimental-tv-releases).
