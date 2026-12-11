# Android TV

OpenIPTV targets Android TV 6.0 and newer. A signed direct download does not require Android Studio or developer tools. Device and codec compatibility still depend on the TV, with support claims subject to [device acceptance evidence](tv-platforms.md#required-device-acceptance-evidence).

## Install on a TV

1. Download `OpenIPTV-android.apk` from a [release](https://github.com/shayanline/OpenIPTV/releases) containing the signed APK.
2. Transfer it to the TV using USB or an installer you trust, then open the file.
3. Allow installation from that installer if Android asks, then install OpenIPTV Direct.

The APK contains the supported ARM and Intel architectures in one download. Older releases named `OpenIPTV-android-unsigned.apk` are developer artifacts and cannot be installed directly.

## Direct downloads and Google Play

The two editions use separate Android package identities and can be installed together.

| Edition | Launcher name | Application ID |
|:--|:--|:--|
| Direct APK | OpenIPTV Direct | `apk.shayanline.openiptv`. |
| Google Play | OpenIPTV | `googleplay.shayanline.openiptv`. |

Each edition has its own playlists, preferences and paired devices. Neither replaces the other or shares its saved data. The Google Play bundle is prepared for submission, but no Play Store listing is published by this workflow.

The remaining sections cover development, signing and emulator access.

## Prepare Android Studio

1. Install [Android Studio](https://developer.android.com/studio) and complete its setup.
2. Open SDK Manager and install Android SDK Platform 36, Android SDK Build Tools 36.0.0, Android SDK Platform Tools and Android Emulator. Set `ANDROID_HOME` to the SDK location shown there if it differs from the default.
3. Open Device Manager and create an Android TV or Google TV virtual device. A 1080p Google TV image on API 36 is a suitable starting point. Choose `arm64-v8a` on Apple Silicon or `x86_64` on an Intel host.
4. Start the virtual device and wait for its home screen. Update Android System WebView through the emulator's Play Store if the application asks for it.

Use the Node.js version in [`.nvmrc`](../.nvmrc) and JDK 17 through 25. The npm commands find Android Studio's bundled JDK in its standard location unless `JAVA_HOME` is set. The Gradle wrapper downloads its pinned distribution and verifies its checksum on first use.

SDK Manager may ask you to accept Android SDK licences. Complete that step yourself before building.

## Build and open the app

Run these commands from the repository root:

```bash
npm ci
npm run android:run
```

The run command selects one running Android TV emulator, builds the shared web application and Android host, installs the debug APK, then opens OpenIPTV. It refuses to choose a phone emulator or a physical device. If several TV emulators are running, select one explicitly:

```bash
npm run android:run -- --serial=emulator-5554
```

Use `adb devices` to find the serial. The command also respects `ANDROID_SERIAL` when no explicit serial is supplied.

To build without an emulator:

```bash
npm run android:build
```

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk` with application ID `apk.shayanline.openiptv`. Updates preserve saved data when the signing certificate and version code satisfy the [update requirements](#updates-and-rollback). Keep your local debug keystore because another computer may use a different key.

You can also open the repository's `android/` directory in Android Studio and run the `app` configuration. Run `npm ci` from the repository root first. Gradle invokes `npm run build` automatically, so Node and npm must be on the IDE's Gradle process path. If macOS launches Android Studio without your shell's Node configuration, use the npm command from your terminal instead. Gradle also accepts `-PnpmExecutable=/absolute/path/to/npm` when you configure the corresponding Node directory on `PATH`.

## Release APKs and signing

Maintainers create a permanent release identity once, before distributing the first signed APK.

```bash
npm run android:signing
```

The command creates `.signing/android-release.p12` and `.signing/android-release.json` without printing credentials or replacing existing keys. Both files are ignored by Git. Back them up securely outside the checkout. Losing or replacing the key prevents updates to existing direct installations.

Build a signed direct APK with a version code greater than the previous distributed build.

```bash
OPENIPTV_ANDROID_VERSION_CODE=42 npm run android:release
```

The APK, checksum, metadata and corresponding FFmpeg source are written to `build/android/`. The displayed version comes from `package.json`. GitHub releases use the workflow run number as the version code, while local builds default to 1. Gradle also accepts `-PandroidVersionCode=42`. Keep one increasing sequence for each edition.

For CI, configure these repository or `release` environment secrets through [GitHub Actions settings](https://github.com/shayanline/OpenIPTV/settings/secrets/actions).

| Secret | Value |
|:--|:--|
| `ANDROID_RELEASE_KEYSTORE_BASE64` | The base64 encoded permanent PKCS12 keystore containing alias `openiptv`. |
| `ANDROID_RELEASE_KEYSTORE_PASSWORD` | Its password, also used by the private key. |

CI restores the key only for release packaging and removes its temporary copy afterwards. Missing credentials fail the release instead of publishing an unsigned APK. Never put keys or passwords in source, public logs or downloadable artifacts.

External signing systems can set `OPENIPTV_ANDROID_KEYSTORE`, `OPENIPTV_ANDROID_STORE_PASSWORD`, `OPENIPTV_ANDROID_KEY_ALIAS` and `OPENIPTV_ANDROID_KEY_PASSWORD` without local JSON credentials.

## Google Play submission

Build the separate Play edition using the same protected key as its upload identity.

```bash
OPENIPTV_ANDROID_VERSION_CODE=42 npm run android:play
```

Upload `build/android-play/OpenIPTV-google-play.aab` to the app registered as `googleplay.shayanline.openiptv`. Enable Play App Signing and let Google manage the distribution key. The direct APK retains its own package identity and project signing key. CI provides the bundle and corresponding FFmpeg source in the `OpenIPTV-Google-Play` Actions artifact without submitting it automatically.

Complete developer account verification, the TV listing, privacy policy, Data safety, content rating and app access declarations before requesting review. Google may require testing before production access. Obtain approval of the exact listing and declarations before submission.

TV submissions require an AAB, 32 bit and 64 bit native support, and 16 KB page size compatibility under the current [TV quality requirements](https://developer.android.com/docs/quality-guidelines/tv-app-quality). The FFmpeg native binaries must meet these requirements. A successful build does not establish compliance or store approval.

## Updates and rollback

Updates within an edition retain its application ID and signing certificate and use an accepted version code. A project signed APK cannot replace an old debug or personally signed build with a different certificate. Do not remove the old installation without preserving its provider details and accepting data loss.

Do not uninstall the existing app or clear its storage to bypass a signature or downgrade error without accepting the loss of its saved data. Keep the previous APK, its checksum and its signing identity for recovery. Android can refuse an older version code, so retaining an APK does not guarantee that an in place downgrade is possible.

Google Play updates apply only to the Play edition. Install the signed APK to update the direct edition.

Earlier development packages used `dev.openiptv.tv`. The new editions install separately and do not migrate its saved data.

## Pair a browser with the Android app

The management dashboard listens on port 8976 while Remote access is enabled. A physical TV needs a trusted private IPv4 network. Follow the pairing prompts in the app.

Keep the app in the foreground. Home closes the listener and cancels unfinished pairing, while authorised devices retain their credentials. Returning restarts the listener if enabled. Reopen the app after changing networks to refresh its advertised address.

The emulator's address, often `10.0.2.15`, belongs to its virtual network. A phone on the host computer's Wi-Fi cannot normally reach it. To try pairing in a browser on the computer, forward a local port to the selected TV emulator:

```bash
adb -s emulator-5554 forward tcp:18976 tcp:8976
```

With Remote access open on the emulator, visit the [forwarded management dashboard](http://127.0.0.1:18976) and enter the pairing code displayed on the TV. Use that address rather than the emulator's QR code. The forward does not make the emulator reachable from a separate phone.

After testing, remove only that forward:

```bash
adb -s emulator-5554 forward --remove tcp:18976
```

Do not expose port 8976 or an adb forward to the internet. If the server cannot start, check its private IPv4 connection and whether another process is using the port.

## Test media

Use the [public demo playlist](https://shayanline.github.io/OpenIPTV/demo/nasa.m3u) for basic playback checks. It contains Blender Foundation's Tears of Steel under CC BY 3.0.

To test the [same playlist from your computer](../demo/nasa.m3u), run this command in the repository root:

```bash
python3 -m http.server 8080 --bind 127.0.0.1
```

Enter this address in the emulator:

```text
http://10.0.2.2:8080/demo/nasa.m3u
```

Android Emulator maps `10.0.2.2` to the host computer's loopback interface. `localhost` inside the emulator points to the emulator itself. The sample film still needs internet access because the playlist references an external stream.

Provider requests support HTTP and HTTPS, including redirects and private network addresses. The native network path does not require providers to allow browser CORS requests. Android still validates HTTPS certificates. It does not accept invalid certificates or silently downgrade HTTPS connections.

## Emulator input

Use the emulator or computer keyboard for text entry. Ordinary fields open the software keyboard only after OK or Enter. Done or Enter confirms editing, while Back dismisses it. Search opens its keyboard on focus and applies queries only on confirmation.

Android volume buttons control media volume. Other remote keys use the shared application handlers.

## What is included

Media3 supplies HLS, DASH and progressive playback, seeking, picture fit and playback information. Android media controller requests use the shared app controls.

Audio and subtitle tracks retain saved language choices, including subtitle Off. Text cues use the shared caption layer, while bitmap subtitles use Media3's native renderer. Android 8 and newer also support the software audio fallback below.

Playback information follows current format and track changes. SDR, PQ, HDR10, HLG and Dolby Vision labels require matching metadata. Missing values remain unreported, and a format label does not establish the display's HDR output. Shared track naming and selection rules are documented in [the design notes](design.md#seeking-where-it-can-be-honest).

## Software audio decoding

Native audio decoding remains preferred. On Android 8 or newer, the Media3 FFmpeg audio renderer can decode supported formats such as EAC3 when the platform has no suitable decoder. Video remains on the normal Media3 video path. Android 6 and 7 keep their native audio path because the optional JNI library requires API 26. The manifest override preserves the app's API 23 minimum, while `PlaybackRenderers.kt` prevents the optional renderer from loading below API 26.

The APK pins `io.put:media3-ffmpeg-decoder:1.11.1+2` and aligns its Media3 libraries to 1.11.1. The artifact includes armeabi-v7a, arm64-v8a, x86 and x86_64 binaries. Normal builds download the pinned artifact from Maven Central without requiring the NDK. The bundled FFmpeg n7.1.5 configuration and unmodified notices are in [the FFmpeg licence directory](../public/licenses/ffmpeg/).

Release builds also fetch the exact corresponding source archive and package it as `OpenIPTV-android-ffmpeg-source.tar.xz` beside the APK. Keep that archive and its checksum available wherever the APK is distributed. The release metadata records the original Maven filename and source checksum. [The matching source on Maven Central](https://repo.maven.apache.org/maven2/io/put/media3-ffmpeg-decoder/1.11.1+2/media3-ffmpeg-decoder-1.11.1+2-ffmpeg-source.tar.xz) is also available directly.

To replace or modify the LGPL library, extract the source archive and follow its `BUILD.txt` to rebuild `libffmpegJNI.so` for the required ABI. The archive includes the exact FFmpeg tree, publisher patch, JNI wrapper and build scripts. Replace the matching `jni/<abi>/libffmpegJNI.so` in a local copy of the decoder AAR, use that local AAR in the Android dependency configuration, then build and sign your own APK using this guide. Native ABI and JNI interfaces must remain compatible. A different signing certificate requires a separate application ID or installation, so preserve existing application data before replacing a signed app.

After final verification approval, the `AudioDecodingTest` instrumented test checks the installed ABI, EAC3 5.1 support and native renderer preference. With the debug app already installed, run these commands from `android/`. They target only `emulator-5554`, which must run API 26 or newer. Check the device serial before using a different target.

```bash
./gradlew :app:assembleDebugAndroidTest
adb -s emulator-5554 install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s emulator-5554 shell am instrument -w -e class dev.openiptv.tv.AudioDecodingTest apk.shayanline.openiptv.test/androidx.test.runner.AndroidJUnitRunner
```

## Playback and artwork

Live channels expose seeking only when Media3 reports a usable seekable window. Movies, Series and seekable Live channels keep their controls available while buffering. Holding a direction changes the preview, while releasing it commits the final position after the settle period. A replacement Media3 seek can retarget playback before the previous position has finished loading.

Poster details reuse cached grid artwork while loading a larger image. Native networking preserves Retry-After for provider rate limits. Screen fit follows the [shared framing policy](design.md#picture-fit).

When the Activity leaves the foreground, the host releases its decoder and media session. Returning recreates the player. Finite videos resume at the captured position, live channels rejoin their current stream and a viewer pause stays paused. Local storage uses a fixed application origin so APK updates retain the existing data. Clearing application data or uninstalling the APK removes it.

The following features are not supported:

- Samsung's AVPlay compatibility repair and its Tizen socket workers are unused. The compatibility setting is hidden on Android.
- Recording, background playback and DRM account integration are not supported. Preparing a Play bundle does not publish a listing.

An emulator's decoders do not establish what a physical Android TV supports. A stream with HEVC, AC-3 or another device dependent format may behave differently on the television. Use the sample film to establish basic playback before diagnosing provider streams.

## Final verification

Follow the approval gate in [AGENTS.md](../AGENTS.md) before running verification. The [check selection table](testing.md#choosing-local-checks) remains authoritative for shared TypeScript, CSS and packaging changes.

CI builds the debug host and runs `:app:lintDebug` with `:app:testDebugUnitTest`. Release automation builds the signed direct APK, runs `:app:lintRelease` and the same parser tests, then builds the separate Play bundle. The parser does not depend on a build variant, so it uses the available debug unit tests. Both workflows reuse Gradle's web build. Neither runs an emulator or certifies physical playback.

For Android host changes, build the debug APK and run Android lint:

```bash
cd android
./gradlew :app:assembleDebug :app:lintDebug :app:testDebugUnitTest
```

Set `JAVA_HOME` and `ANDROID_HOME` first if your shell needs them. The Gradle web build is the same `npm run build` used by the other platforms, so reuse that successful build for the selected Samsung compatibility gates rather than rebuilding it separately.

In the running emulator, check the following:

1. Open the app from the TV launcher, enter the sample playlist and see a moving picture with sound.
2. Open the channel panel and settings over the picture, which must remain visible beneath the interface.
3. Navigate with D-pad and Back, hold a direction, then verify text entry still works.
4. Play a finite video from an authorised Xtream source, seek it, pause it and resume it.
5. Press Home, return to the app and check both playing and paused video states. Close and reopen the app to check persisted playlists and preferences.
6. Try an HTTP playlist and an invalid stream address, then confirm that errors offer a usable way back.
7. Press Back until the exit confirmation appears, select Exit app with the D-pad and confirm with Enter. The app should close and return to the TV launcher.
8. Pair a browser through the forwarded dashboard. Confirm that an unauthorised state request fails, then check authorised settings and playlist management. Press Home and confirm that the listener closes, return and confirm that the paired browser can authenticate again.
9. Move focus onto an ordinary text field and confirm that the keyboard stays closed until OK or Enter activates it. Open Search and confirm that its keyboard appears immediately. Type a query and confirm that results change only after Done or Enter. Repeat with Back and confirm that dismissal leaves the previous results unchanged.
10. Play a fixture with alternate audio and subtitle tracks. Switch its audio language, enable subtitles and turn them off. Confirm that replacing the stream removes its old choices and cues.
11. Select Auto and play narrower Live content, then a widescreen finite video. Confirm that Live fills the screen without cropping, while the entire finite frame remains visible. Repeat with explicit Fit, Fill and Stretch overrides.
12. With playback controls hidden, hold Left or Right and confirm that only the preview moves until release. Seek again while buffering, including on a Live fixture with a DVR window, and confirm that the latest position wins.
13. Resume a Movie or Series from a saved position and request Pause while loading. Confirm that the picture and playback clock stop after loading, then commit a seek and confirm that playback resumes unless Pause is pressed again.
14. Open details for a poster already visible in the grid. Confirm that the cached image remains visible while its larger version loads, and that a provider rate limit does not trigger a rapid series of image retries.

The debug APK enables WebView inspection through [Chrome remote debugging](https://developer.chrome.com/docs/devtools/remote-debugging/webviews). Playlist addresses and provider credentials can appear in network requests, so redact them before sharing screenshots or logs.

## Implementation

`android/app/` contains the Kotlin host, native playback adapter and resource client. Its Gradle tasks build the existing Vite application and copy the result into generated Android assets. The Android packaging step removes the fixed initial zoom from the HTML viewport so WebView can fit the existing 1920 pixel layout to the emulator's density. The React entry point and UI remain shared. The launcher icon is copied from `public/icon.png`.

`src/services/android.ts` owns host detection, remote events and native resource addresses. `src/services/androidPlayer.ts` translates playback commands and pushed native state for the existing player service. A session number prevents callbacks from a previous channel from affecting the current tune.

`src/services/remoteTransport.ts` selects the native management transport without duplicating pairing or dashboard commands. `AndroidRemoteServer.kt` owns the Android listener and its clients. It forwards API requests to `remoteServer.ts`, limits concurrent work and closes outstanding requests when the app backgrounds or exits. `ManagementHttp.kt` validates private Host values and same origin requests, rejects ambiguous framing, bounds headers and bodies, and allows only dashboard assets. Its unit tests use the JVM without an Android emulator.

The native bridge is exposed only to the bundled application origin and accepts messages only from its main frame. The WebView blocks navigation to provider pages, disables file and content access, and keeps mixed content blocked. Its native resource route accepts HTTP and HTTPS GET requests only. Media requests go directly through Media3. Native dependencies are confined to the Android build and do not enter the Samsung or browser JavaScript bundle.

The [Android third party notices](../public/THIRD-PARTY-NOTICES.md#additional-android-libraries) and licence texts are copied into the APK with the shared assets.
