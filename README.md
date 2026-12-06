# <img src="public/icon.svg" alt="OpenIPTV icon" width="48" align="absmiddle"> OpenIPTV: IPTV for Samsung Tizen TVs and Android TV

[![CI](https://github.com/shayanline/OpenIPTV/actions/workflows/ci.yml/badge.svg)](https://github.com/shayanline/OpenIPTV/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/shayanline/OpenIPTV?label=release)](https://github.com/shayanline/OpenIPTV/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/shayanline/OpenIPTV/total)](https://github.com/shayanline/OpenIPTV/releases)
[![Licence](https://img.shields.io/github/license/shayanline/OpenIPTV)](LICENSE)
[![Tizen](https://img.shields.io/badge/Tizen-5.5%2B-00a4ef)](https://developer.samsung.com/smarttv/develop/specifications/tv-model-groups.html)
[![Android TV](https://img.shields.io/badge/Android_TV-6.0%2B-3ddc84)](docs/android.md)

OpenIPTV is a free, open source IPTV player for Samsung Smart TVs running Tizen and for Android TV. Add an [extended M3U playlist](#add-playlists) to watch live channels, or connect an Xtream Codes account to browse the live TV, movies and series your provider offers.

Use your TV remote to browse, search and organise channels. On Samsung and Android TVs, you can also [pair a phone or tablet](#remote-access) on the same local network to manage playlists and control playback.

Your playlists, preferences and favourites stay on your device. No OpenIPTV account is required, and the app has no advertising, analytics or project operated service.

Start with [Samsung TV installation](#install-on-a-samsung-tv), or see [Android TV installation](#install-on-android-tv). The [other TV platforms](#other-tv-platforms), including LG webOS, Titan OS, VIDAA, VIZIO and Amazon Vega, have experimental downloads with separate installation requirements.

> [!TIP]
> [Try OpenIPTV in your browser](https://shayanline.github.io/OpenIPTV) using the arrow keys and Enter as the directional pad and OK button. To try a sample, copy the address of the [demo playlist](https://shayanline.github.io/OpenIPTV/demo/nasa.m3u) into the playlist field. Some providers work only in the TV app because of [browser limitations](#browser-limitations).

> [!IMPORTANT]
> OpenIPTV includes no channels, subscriptions or other content. You provide your own playlist or provider account and must have the right to access that content. The project is not affiliated with any broadcaster, channel, streaming service or playlist provider.

## See OpenIPTV

### On the television

Browse movies from your Xtream provider, then open a title for details or continue watching from where you left off.

[<img src="docs/screenshots/11-movies.png" alt="OpenIPTV Movies library with categories, illustrated posters and title ratings" width="960">](docs/screenshots/11-movies.png)

These screenshots show the app in a browser using fictional playlists, titles and original demo artwork. OpenIPTV does not include this content. Playback captures show the controls without a video picture, and diagnostic values are examples.

<details>
<summary>Live TV, movies, series, setup and settings screenshots</summary>

|  |  |
|:--|:--|
| [<img src="docs/screenshots/02-channels.png" alt="Live TV channel browser with playlist categories and channel numbers">](docs/screenshots/02-channels.png) | [<img src="docs/screenshots/12-movie-details.png" alt="Movie details with artwork, a description and a Resume action">](docs/screenshots/12-movie-details.png) |
| Browse live channels. | Read about a movie before watching. |
| [<img src="docs/screenshots/13-series.png" alt="Series library with illustrated posters and categories">](docs/screenshots/13-series.png) | [<img src="docs/screenshots/14-series-episodes.png" alt="Series details with seasons and episode choices">](docs/screenshots/14-series-episodes.png) |
| Explore your provider's series. | Choose a season and episode. |
| [<img src="docs/screenshots/15-continue-watching.png" alt="Continue watching category showing saved movie progress">](docs/screenshots/15-continue-watching.png) | [<img src="docs/screenshots/01-first-run.png" alt="First setup with M3U, Xtream and pairing from another device">](docs/screenshots/01-first-run.png) |
| Pick up where you left off. | [Add your first playlist](#add-playlists). |
| [<img src="docs/screenshots/03-categories.png" alt="Playlist categories with Sport selected">](docs/screenshots/03-categories.png) | [<img src="docs/screenshots/04-search.png" alt="Channel search results for news">](docs/screenshots/04-search.png) |
| Browse playlist categories. | Search channels. |
| [<img src="docs/screenshots/05-favourites.png" alt="A channel saved to Favourites">](docs/screenshots/05-favourites.png) | [<img src="docs/screenshots/06-settings.png" alt="Playback settings with Auto, Fit, Fill and Stretch picture options">](docs/screenshots/06-settings.png) |
| Save favourites. | Change playback settings. |
| [<img src="docs/screenshots/07-category-management.png" alt="Category visibility controls for a playlist">](docs/screenshots/07-category-management.png) | [<img src="docs/screenshots/08-playback-information.png" alt="Example playback information displayed beside the channel controls">](docs/screenshots/08-playback-information.png) |
| Manage playlist categories. | Check playback information when troubleshooting. |

</details>

### Remote access on a phone

The phone interface is available on Samsung and Android TV. Keep OpenIPTV open on the TV while using your paired phone.

<details>
<summary>Phone management and Smart Remote screenshots</summary>

|  |  |
|:--:|:--:|
| [<img src="docs/screenshots/09-remote-access.png" alt="Paired phone showing saved playlists and management controls" width="215">](docs/screenshots/09-remote-access.png) | [<img src="docs/screenshots/10-smart-remote.png" alt="Smart Remote main page with navigation, channel, volume and playback controls" width="215">](docs/screenshots/10-smart-remote.png) |
| [Manage OpenIPTV from another device](#remote-access) | [Use the Smart Remote](#remote-button-reference) |

</details>

## What you can do

- Watch live TV, movies, series and episodes from your Xtream provider, including programme information and catchup when available.
- Search every live channel, tune using the channel numbers shown in the list, and save favourites.
- Browse the original playlist categories, rename or number channels, hide items and change their order.
- Continue movies and episodes from saved progress through Continue watching or Favourites, and resume the last channel or video.
- Pause movies, episodes and catchup, or seek in ten second steps. The playback controls also provide the Guide, audio tracks, subtitles, diagnostics and transport controls.
- Use the TV or a paired phone to manage the same saved channel organisation without changing the provider playlist.
- Choose from 17 interface languages, including complete right to left layouts for Arabic and Persian.

You can adjust the picture under Settings, then Playback. Auto fills narrower Live pictures and preserves movie and series proportions. Choose Fit if you want to keep the original shape of older 4:3 channels.

## Install on a Samsung TV

OpenIPTV supports Samsung TVs from 2020 onwards, running Tizen 5.5 or later. Keep the TV and the device used for installation on the same local network.

The steps below use Apps2Samsung, which is available for Windows, macOS, Linux and Android. [Other installation options](#other-installation-options) are described later.

### Prepare the television

1. Open Apps on the TV and press `12345` on the remote.
2. Turn Developer mode on and enter the computer's IP address.
3. Restart the TV. If the installer cannot connect afterwards, unplug the TV for ten to fifteen seconds before turning it on again.

### Install with Apps2Samsung

1. Install [Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung/releases/latest) on your computer, then let it find the TV or enter the TV's IP address.
2. Download `OpenIPTV.wgt` from the [latest release](https://github.com/shayanline/OpenIPTV/releases/latest).
3. Turn **Custom WGT** on under Advanced options and select the downloaded file.
4. Install OpenIPTV, then launch it from the TV's application list.

Apps2Samsung signs the package for your TV because retail TVs require a signature for the connected set. It asks for a Samsung account when it needs to create a certificate, which it reuses for later installations.

You can also install through the Apps2Samsung Android app. When installing from a phone, enter the phone's IP address in Developer mode instead of the computer's.

<a id="try-android-tv"></a>

## Install on Android TV

Download the [Android TV APK](https://github.com/shayanline/OpenIPTV/releases/latest/download/OpenIPTV-android-unsigned.apk) from the latest release, then follow the [signing and installation guide](docs/android.md#release-apks-and-signing). The release APK is unsigned and needs a local signature before installation. OpenIPTV is not distributed through Google Play.

The Android TV app targets Android 6.0 and newer and shares the Samsung app's interface and playlist features. Physical Android TV compatibility still needs device acceptance testing.

Android 8 and newer can use software audio decoding when the device cannot decode a supported format such as Dolby Digital Plus. Older Android versions rely on their native audio decoders.

If you prefer to evaluate the app in an emulator, the [Android setup guide](docs/android.md#prepare-android-studio) explains how to build and install a debug APK. The guide also covers [phone pairing](docs/android.md#pair-a-browser-with-the-android-app), [controls](docs/android.md#controls) and [updates](docs/android.md#updates-and-rollback).

## Other TV platforms

Every platform in this section is experimental. These targets share the application source, but they still require real TV validation and official store approval.

New releases include `-experimental` in these filenames. Release `2.1.0` retains its original filenames and checksums, with experimental display labels in the GitHub download list.

| Your platform | Release artifact | Installation route and current limit |
|:--|:--|:--|
| LG webOS (experimental) | `OpenIPTV-webos-experimental.ipk` | Use [LG Developer Mode](docs/tv-platforms.md#install-on-lg-webos), which requires an active development session. |
| Titan OS (experimental) | `OpenIPTV-titan-experimental.zip` | Host the extracted app and launch it through [Titan DevView](docs/tv-platforms.md#try-titan-os), which requires portal access and a paired TV. |
| VIDAA (experimental) | `OpenIPTV-vidaa-experimental.zip` | Complete the [VIDAA partner integration](docs/tv-platforms.md#vidaa-and-vizio-candidates) before claiming device compatibility. |
| VIZIO (experimental) | `OpenIPTV-vizio-experimental.zip` | Complete the [VIZIO partner integration](docs/tv-platforms.md#vidaa-and-vizio-candidates) before claiming device compatibility. |
| Amazon Vega (experimental) | `OpenIPTV-vega-experimental-kit.zip` | Use the [SDK integration kit](docs/tv-platforms.md#amazon-vega-integration-kit) to build a VPKG. The ZIP itself cannot be installed on Fire TV. |

Check the [release assets](https://github.com/shayanline/OpenIPTV/releases) for your platform's download. Earlier releases may contain only Samsung's `OpenIPTV.wgt`, which cannot be installed on other platforms.

The [TV installation guide](docs/tv-platforms.md) covers updates, provider networking restrictions and troubleshooting. The [browser demo](https://shayanline.github.io/OpenIPTV) remains the quickest way to explore the interface.

## Add playlists

On first launch, choose M3U playlist or Xtream login and enter the details below. To add another playlist later, open Settings, then Content & playlists, then Manage playlists.

| Source | What to enter | Available content |
|:--|:--|:--|
| **Extended M3U** | A complete HTTP or HTTPS playlist address. | Live channels from the playlist. |
| **Xtream login** | The server address, username and password. Choose HLS or MPEG TS for the live stream format. | Live TV, movies, series, episodes, programme information and catchup supplied by your provider. |

You can save several playlists and activate one at a time. Each playlist keeps its own category visibility, and passwords stay concealed in the interface.

For Xtream sources, choose Live, Movies or Series from the navigation. You can search the full movie or series catalogue and view category counts without opening each category.

## Remote access

Remote access is available on Samsung Tizen and Android TV. Other TV targets do not currently offer direct pairing. See the [direct pairing support matrix](docs/tv-platforms.md#direct-pairing-and-the-management-dashboard) for platform restrictions.

Open Remote access from the first run screen or from Settings. Keep OpenIPTV running and connect your phone or tablet to the same trusted local network, then scan the QR code or enter the displayed address and pairing code.

From a paired device, you can manage playlists, settings, application data and authorised devices. You can also control playback or rename, number, hide and reorder channels. The TV and phone use the same saved channel organisation, which leaves the provider playlist unchanged.

The TV serves the interface at its private network address, with no hosted relay or cloud copy. Authorised devices can view playlist information, including provider server addresses and usernames. Saved Xtream passwords are not returned in dashboard snapshots. The dashboard uses HTTP, so pair devices only on a trusted local network and never expose its address to the internet.

On Android, keep the app open while using the dashboard. Dashboard connections close when you press Home, but paired devices can reconnect when you return. When using an emulator, follow the [Android port forwarding instructions](docs/android.md#pair-a-browser-with-the-android-app) because its virtual network address is not directly reachable from your phone.

The [Smart Remote](#remote-button-reference) includes navigation, number, colour, channel, volume and playback controls.

### Remote button reference

<details>
<summary>TV and Smart Remote controls</summary>

| Key | Live TV picture | Movies, episodes and catchup | Browsing and forms |
|:--|:--|:--|:--|
| <kbd>↑</kbd> <kbd>↓</kbd> | Change channel. | No action. | Move between items in the current section. |
| <kbd>←</kbd> | Open the Live channel browser. | Seek back ten seconds. | Move to the previous section or move the text cursor. |
| <kbd>→</kbd> | Open the playback controls. | Seek forward ten seconds. | Move to the next section or move the text cursor. |
| <kbd>OK</kbd> | Open the Live channel browser. | Open the playback controls. | Activate the selected item. |
| <kbd>Return</kbd> | Clear any message, then offer to close the app. | Return to the details page that opened the video. | Go back one level. |
| <kbd>Ch+</kbd> <kbd>Ch-</kbd> | Change channel. | No action. | Change channel while Live TV is playing. |
| <kbd>0</kbd> to <kbd>9</kbd> | Tune to the channel number shown in the list. | No action. | Enter numbers when a text field is active. |
| <kbd>Green</kbd> | Add or remove a favourite. | Use the favourite action where available. | Add or remove a favourite where available. |
| <kbd>Yellow</kbd> | Open Settings. | Open Settings. | Open Settings. |

<kbd>Play</kbd>, <kbd>Pause</kbd>, <kbd>Stop</kbd>, <kbd>Rewind</kbd>, <kbd>Fast Forward</kbd>, <kbd>Previous</kbd> and <kbd>Next</kbd> keep their playback functions throughout the app. Back closes the topmost open controls, panel or dialog before it changes playback or leaves the app.

</details>

## Update an installed copy

On Samsung TVs, install the new release using the same author certificate to keep your playlists, favourites and settings. Using the same computer and installer helps retain that certificate. For Android TV, follow the separate [signing and update instructions](docs/android.md#updates-and-rollback).

If a Samsung update reports a different author certificate, return to the original installer and signing identity first. Replacing that identity requires removing the existing app, which deletes its saved data.

> [!WARNING]
> Removing OpenIPTV deletes its saved data, and the app does not create a backup file. Keep your playlist addresses and provider logins before uninstalling. You will need to add your playlists again after reinstalling, either on the TV or through [remote access](#remote-access).

## Other installation options

Both options start with [preparing the television](#prepare-the-television).

### Install with TizenBrew

<details>
<summary>TizenBrew Installer Desktop instructions</summary>

[TizenBrew Installer Desktop](https://github.com/reisxd/TizenBrewInstaller/releases/latest) runs on Windows, macOS and Linux. It downloads the release from this repository for you, so you do not need to find the package yourself.

1. Open TizenBrew Installer Desktop.
2. Enter the TV's IP address from its Network Status screen and connect.
3. Enter `shayanline/OpenIPTV` as the GitHub repository.
4. Follow the certificate prompts, install OpenIPTV and launch it from the TV's application list.

Tizen 7 and later can sign the released package for the connected TV. Earlier versions may need a [locally signed build](#build-and-sign-manually).

</details>

### Build and sign manually

If you want to build from source or use your own certificate, follow the [Samsung build and signing instructions](CONTRIBUTING.md#build-and-sign-a-samsung-tv-package). Most viewers can use [Apps2Samsung](#install-with-apps2samsung) with the released widget.

## Help

For a problem that the troubleshooting steps do not resolve, [report a bug](https://github.com/shayanline/OpenIPTV/issues/new?template=bug_report.yml) with the app version, TV model and what happened. Do not include provider passwords, playlist addresses containing credentials or pairing codes. Report security problems through the [private security channel](SECURITY.md).

### Browser limitations

The hosted HTTPS demo requires provider API, artwork and stream addresses to support HTTPS and allow browser access through Cross Origin Resource Sharing (CORS). A provider that does not meet these requirements can still work in the packaged TV app.

Browsers can also support fewer codecs and containers than the TV's Samsung AVPlay player, especially for movie and episode files.

Embedded audio and subtitle tracks may be unavailable to the browser even when the TV can select them. Use a provider HLS source with alternate tracks when one is available.

Exit app asks the browser to close the current tab. Browsers can refuse this for tabs they did not open through a script. If the app reports that the tab stayed open, close it using the browser's tab controls.

### Common issues

<details>
<summary>Installation, playlist and playback troubleshooting</summary>

- **The installer cannot connect to the TV.** Repeat [Prepare the television](#prepare-the-television), including the restart, and avoid guest networks that isolate devices. Some TVs store the address in reverse, so try entering the IP address backwards if the installer still cannot find the set.
- **Installation reports certificate error 118 or -12.** The package was not signed for your TV. [Apps2Samsung](#install-with-apps2samsung) signs it for the connected set on every supported version. [TizenBrew](#install-with-tizenbrew) does so from Tizen 7 onwards. Otherwise, follow [Build and sign manually](#build-and-sign-manually).
- **Installation reports that the author certificate does not match.** The existing copy and the replacement use different author certificates. Follow [Update an installed copy](#update-an-installed-copy), including its warning about saved data.
- **A playlist address is refused.** Check the supported source details under [Add playlists](#add-playlists).
- **An Xtream stream will not play.** Try the other live stream format under [Add playlists](#add-playlists). The packaged Samsung app retries eligible HTTPS connection failures once over HTTP. The hosted HTTPS demo cannot do this because browsers block mixed content. Android keeps the configured provider protocol and validates HTTPS certificates. See the [design notes](docs/design.md) and [testing notes](docs/testing.md) for development and simulator behaviour.
- **A channel shows one frame and stops.** Turn on Compatibility mode under Settings, then Playback.
- **A remote key does nothing.** Open Settings, About, Support, Diagnostics, then Remote buttons. Compare the result with the [remote button reference](#remote-button-reference).
- **Logos are slow to appear.** Turn Show channel logos off under Settings, then Appearance.

</details>

## Contributing

Issues and pull requests are welcome. Read the [contributing guide](CONTRIBUTING.md) for the development workflow, the [design notes](docs/design.md) for interface decisions, and the [testing notes](docs/testing.md) for compatibility checks. Report security problems through the [security policy](SECURITY.md).

## Licence

OpenIPTV is available under the [MIT licence](LICENSE). Runtime projects included in the app are listed in the [third party notices](public/THIRD-PARTY-NOTICES.md).
