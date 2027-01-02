# <img src="public/icon.svg" alt="OpenIPTV icon" width="48" align="absmiddle"> OpenIPTV

[![CI](https://github.com/shayanline/OpenIPTV/actions/workflows/ci.yml/badge.svg)](https://github.com/shayanline/OpenIPTV/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/shayanline/OpenIPTV?label=release)](https://github.com/shayanline/OpenIPTV/releases/latest)
[![Licence](https://img.shields.io/github/license/shayanline/OpenIPTV)](LICENSE)

OpenIPTV is a free, open source IPTV player for Samsung Tizen and Android TV (with [experimental builds for other platforms](#other-tv-platforms)). It plays M3U live channels and Xtream Codes live TV, movies and series. The app does not collect data or gather analytics.

[Try the browser demo](https://shayanline.github.io/OpenIPTV) | [Install on Samsung TV](#install-on-a-samsung-tv) | [Install on Android TV](#install-on-android-tv)

> [!IMPORTANT]
> OpenIPTV includes no channels or subscriptions. You must supply your own playlist or provider account and have the right to access its content. The project is not affiliated with any broadcaster or provider.

| Movie and Series Playback | Movies |
|:--|:--|
| [![OpenIPTV Demo episode playing Big Buck Bunny with its timeline and playback controls](docs/screenshots/episode-playback.png)](docs/screenshots/episode-playback.png) | [![OpenIPTV Movies library with provider posters, release years and ratings](docs/screenshots/movies.png)](docs/screenshots/movies.png) |
| Welcome Page | Live Channels |
| [![Welcome screen with playlist setup and a remote QR code](docs/screenshots/welcome.png)](docs/screenshots/welcome.png) | [![Live channel browser with channel logos and eleven categories](docs/screenshots/live-channels.png)](docs/screenshots/live-channels.png) |
| Live TV | Series Details |
| [![OpenIPTV Demo channel playing Big Buck Bunny with the channel banner](docs/screenshots/live-playback.png)](docs/screenshots/live-playback.png) | [![Blue Lights series details with cover, backdrop, synopsis and cast](docs/screenshots/series-details.png)](docs/screenshots/series-details.png) |

Screenshots use a user supplied catalogue. The labelled OpenIPTV Demo channel and episode play [Big Buck Bunny](https://peach.blender.org/), copyright 2008 [Blender Foundation](https://www.blender.org/), under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Neither the catalogue nor the demo stream is bundled with the app.

## Features

- Search channels, save favourites and organise your lineup by renaming, numbering, hiding or reordering items.
- Resume movies and episodes from Continue watching, or return to your last channel.
- Choose Adaptive, Highest or Lowest in Settings > Playback, or remember a quality choice for an individual channel, movie or episode when the stream and player support it.
- Use programme guides, catchup, audio tracks and subtitles when your provider and device support them.
- Open **Guide** in the playback controls for M3U channels when the playlist includes an XMLTV guide. Plain XML, gzip and XZ guides work automatically, including guide names and time shifts supplied by the playlist.
- Customise subtitle text size, colour, background and position from your TV or a paired phone. TV Settings include an image preview that does not interrupt playback.
- Choose whether the clock stays visible during playback, appears with menus or remains hidden.
- Manage playlists and control playback from a paired phone on Samsung and Android TV.
- Choose an interface language, with right to left layouts for Arabic and Persian.

## Install on a Samsung TV

Keep the TV and installation device on the same local network.

### Prepare the television

1. Open Apps on the TV and press `12345` on the remote.
2. Enable Developer mode and enter your computer's IP address.
3. Restart the TV. If it remains unreachable, unplug it for ten to fifteen seconds before turning it on again.

### Install with Apps2Samsung

1. Install [Apps2Samsung](https://github.com/Apps2Samsung/Apps2Samsung/releases/latest) on your computer and connect to the TV's IP address.
2. Download `OpenIPTV.wgt` from the [latest release](https://github.com/shayanline/OpenIPTV/releases/latest).
3. Enable Custom WGT under Advanced options, select the file and install it.
4. Launch OpenIPTV from the TV's application list.

Apps2Samsung signs the package for your TV and may ask for a Samsung account to create a certificate. Keep that certificate for updates. Its Android app can also install the widget. When using it, enter your phone's IP address in Developer mode.

<a id="build-and-sign-manually"></a>

Alternatively, use [TizenBrew Installer Desktop](https://github.com/reisxd/TizenBrewInstaller/releases/latest) with the repository `shayanline/OpenIPTV`, or follow the [manual build and signing guide](CONTRIBUTING.md#build-and-sign-a-samsung-tv-package).

<a id="try-android-tv"></a>

## Install on Android TV

Download `OpenIPTV-android.apk` from the [latest release](https://github.com/shayanline/OpenIPTV/releases/latest) and install it on your TV. See the [Android installation guide](docs/android.md#install-on-a-tv) for details.

## Other TV platforms

LG webOS, Titan OS, VIDAA, VIZIO and Amazon Vega have experimental downloads with additional installation or partner requirements. See the [TV platform guide](docs/tv-platforms.md) for packages, limitations and setup. Compatibility varies by TV.

## Updates

OpenIPTV checks for a newer version once a day when it starts and tells you when one is available. Open **Settings > Updates** to see your installed and latest versions, check manually, or choose whether the app shows a message, only marks Settings with a dot, or stops checking.

To update on a Samsung TV, install the latest `OpenIPTV.wgt` from the [latest release](https://github.com/shayanline/OpenIPTV/releases/latest) with the same installer and author certificate you used before, so your saved data is kept. If an update reports a certificate mismatch, return to the original computer and installer. For Android, follow the [update instructions](docs/android.md#updates-and-rollback). The Google Play edition updates through Google Play.

> [!WARNING]
> Uninstalling deletes your playlists, favourites and settings. Keep your playlist addresses and provider logins before removing the app.

## Support

The browser demo needs HTTPS provider addresses that allow browser access through CORS. Browser codec and audio or subtitle track support can also differ from the TV app, so a source that fails in the demo may still work on your TV.

OpenIPTV reads supported Kodi M3U playback and DRM settings, including inline ClearKey and license server configuration. Availability depends on the device's codecs, CDM and request support. [Kodi playlist compatibility](docs/kodi-playback.md) lists the exact mappings and platform limits for Android, Samsung and the shared web builds.

Phone pairing uses HTTP on your local network. Use it only on a trusted network and never expose the dashboard to the internet.

[Report a bug](https://github.com/shayanline/OpenIPTV/issues/new?template=bug_report.yml) with your app version, TV model and what happened. Do not include provider passwords, playlist addresses containing credentials, DRM keys or pairing codes. Report security issues through the [security policy](SECURITY.md).

## Contributing and licence

Issues and pull requests are welcome. Start with the [contributing guide](CONTRIBUTING.md). The [design notes](docs/design.md) and [testing notes](docs/testing.md) cover implementation and verification.

OpenIPTV uses the [MIT licence](LICENSE). Bundled dependencies are listed in the [third party notices](public/THIRD-PARTY-NOTICES.md).
