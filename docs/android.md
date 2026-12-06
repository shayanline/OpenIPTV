# Android TV installation and emulator setup

OpenIPTV for Android TV shares the Samsung app's interface, playlists and viewing features. It targets Android 6.0 and newer. Physical TV compatibility still needs device acceptance testing, and the app is not distributed through Google Play.

The [release APK](https://github.com/shayanline/OpenIPTV/releases/latest/download/OpenIPTV-android-unsigned.apk) is unsigned, so Android cannot install the downloaded file directly. Follow [release APKs and signing](#release-apks-and-signing) if you already have a signing identity. To build a debug APK for evaluation, start with [Android Studio setup](#prepare-android-studio).

After installation, this guide covers [adding a playlist](#add-a-playlist), [controls](#controls), [phone pairing](#pair-a-browser-with-the-android-app) and [updates](#updates-and-rollback). The later implementation and verification sections are for contributors.

## Prepare Android Studio

1. Install [Android Studio](https://developer.android.com/studio) and complete its setup.
2. Open SDK Manager and install Android SDK Platform 36, Android SDK Build Tools 36.0.0, Android SDK Platform Tools and Android Emulator. Set `ANDROID_HOME` to the SDK location shown there if it differs from the default.
3. Open Device Manager and create an Android TV or Google TV virtual device. A 1080p Google TV image on API 36 is a suitable starting point. Choose `arm64-v8a` on Apple Silicon or `x86_64` on an Intel host.
4. Start the virtual device and wait for its home screen. Update Android System WebView through the emulator's Play Store if the application asks for it.

Use the Node.js version pinned in [`.nvmrc`](../.nvmrc). The build accepts JDK 17 through 25. The npm commands use Android Studio's bundled JDK when it is in the standard installation location and `JAVA_HOME` is unset. An explicitly configured `JAVA_HOME` takes precedence. The pinned Gradle distribution supports the JDK 25 included with current Android Studio installations. The Gradle wrapper downloads that distribution and checks its published checksum on first use.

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

The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. The application ID is `dev.openiptv.tv`. Installing an update with the provided command preserves its playlists, preferences and favourites.

That update requires the same signing certificate and an accepted version code. Keep Android Studio's local debug keystore when you want to update an existing debug installation. A different computer may have a different debug key.

You can also open the repository's `android/` directory in Android Studio and run the `app` configuration. Run `npm ci` from the repository root first. Gradle invokes `npm run build` automatically, so Node and npm must be on the IDE's Gradle process path. If macOS launches Android Studio without your shell's Node configuration, use the npm command from your terminal instead. Gradle also accepts `-PnpmExecutable=/absolute/path/to/npm` when you configure the corresponding Node directory on `PATH`.

## Release APKs and signing

The release workflow attaches `OpenIPTV-android-unsigned.apk`, its `.sha256` file and `OpenIPTV-android.json` to GitHub releases. A manual release rehearsal uploads these files inside the `OpenIPTV-Android` Actions artifact. Extract that outer archive before checking the APK checksum:

```bash
shasum -a 256 -c OpenIPTV-android-unsigned.apk.sha256
```

The release APK has debugging disabled but is unsigned, so Android will refuse to install it until it is signed. For the quickest emulator evaluation, use `npm run android:run` instead. Neither route publishes the application to Google Play.

To build the unsigned release files locally, choose an Android version code greater than the last build distributed under your signing identity. This example uses version code 42:

```bash
OPENIPTV_ANDROID_VERSION_CODE=42 npm run android:release
```

The files are written to `build/android/`. The displayed version comes from `package.json`, while the version code is a separate positive integer. GitHub releases use the release workflow run number as that code. Local builds default to 1 unless the environment variable is set. Gradle users can provide the same value through `-PandroidVersionCode=42`.

Keep a stable signing key with its backup outside the repository. Use Android Studio's signing tools or the official [APK signing instructions](https://developer.android.com/studio/publish/app-signing) to manage that identity. Never put the key or its password into a pull request, an Actions artifact or a shell command.

With `ANDROID_HOME` set and a signing keystore already available, align and sign a downloaded release APK. The signing tool prompts for the keystore password:

```bash
"$ANDROID_HOME/build-tools/36.0.0/zipalign" -P 16 -f 4 OpenIPTV-android-unsigned.apk OpenIPTV-android-aligned.apk
"$ANDROID_HOME/build-tools/36.0.0/apksigner" sign --ks /absolute/path/to/openiptv-release.jks --out OpenIPTV-android.apk OpenIPTV-android-aligned.apk
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose OpenIPTV-android.apk
adb -s emulator-5554 install -r OpenIPTV-android.apk
```

The example assumes that `emulator-5554` is the intended Android TV emulator. Check `adb devices` before choosing a serial. The checksum and metadata supplied by this repository describe the unsigned input, so record a separate checksum for your signed output.

## Updates and rollback

An update must retain the application ID and signing certificate, while its version code must satisfy Android's update rules. A locally signed release APK usually cannot replace a debug installation because their certificates differ. Test that release APK in a separate emulator if the existing emulator holds data you need.

Do not uninstall the existing app or clear its storage to bypass a signature or downgrade error without accepting the loss of its saved data. Keep the previous APK, its checksum and its signing identity for recovery. Android can refuse an older version code, so retaining an APK does not guarantee that an in place downgrade is possible.

Physical Android TV support requires the [device acceptance evidence](tv-platforms.md#required-device-acceptance-evidence) for the exact signed artifact and intended device range. Google Play distribution, an Android App Bundle and store listing approval remain outside this port.

## Pair a browser with the Android app

Open Remote access during first use or from Settings. On a physical Android TV, connect the phone or computer to the same trusted private IPv4 network, then scan the displayed QR code or enter the displayed address and pairing code. The TV serves the existing management dashboard on port 8976. The shared pairing and device authentication code authorises access, and no relay or project operated service is used.

Keep the app in the foreground while managing it. Home or another app closes the management listener and cancels an unfinished pairing session. Returning starts a new listener if remote access is still enabled, while previously authorised devices retain their credentials. Reopen the app after changing the TV's network so that it advertises its current address.

The emulator's address, often `10.0.2.15`, belongs to its virtual network. A phone on the host computer's Wi-Fi cannot normally reach it. To try pairing in a browser on the computer, forward a local port to the selected TV emulator:

```bash
adb -s emulator-5554 forward tcp:18976 tcp:8976
```

With Remote access open on the emulator, visit the [forwarded management dashboard](http://127.0.0.1:18976) and enter the pairing code displayed on the TV. Use that address rather than the emulator's QR code. The forward does not make the emulator reachable from a separate phone.

After testing, remove only that forward:

```bash
adb -s emulator-5554 forward --remove tcp:18976
```

Do not expose port 8976 or an adb forward to the internet. If the server cannot start, confirm that the app has a private IPv4 connection and that another process is not using its port. These instructions do not establish physical device compatibility.

## Add a playlist

Enter an M3U address or your Xtream credentials through the same setup screen used by the Samsung app. No channels are bundled.

For a first playback test, enter the address of the [public demo playlist](https://shayanline.github.io/OpenIPTV/demo/nasa.m3u). It contains Blender Foundation's Tears of Steel under CC BY 3.0.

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

## Controls

| Emulator control | Application behaviour |
|:--|:--|
| D-pad arrows | Navigate the existing interface. At the picture, Up and Down change channels. |
| D-pad centre or Enter | Activate the focused control or use the existing OK action. |
| Back | Close the keyboard or return through the application stack, then show the exit confirmation. |
| Play, Pause and Play/Pause | Use the shared playback controls. |
| Rewind and Fast Forward | Seek finite videos using the existing controls. |
| System volume buttons | Change Android's media volume. |

Use the emulator's keyboard controls or your computer keyboard to enter addresses. Moving focus onto a field leaves the software keyboard closed. Press D-pad centre or Enter to edit it, then use Done or Enter to finish. Back dismisses editing without confirming it. The host gives WebView caret movement only while the field is editable, while other remote controls continue through the shared key handlers.

Search opens its keyboard automatically when its query field is entered. Live, Movies and Series apply the query when Done or Enter is pressed. Typing updates the draft without searching, and dismissing the keyboard does not submit it.

## What is included

The port shares M3U and Xtream setup, browsing, search, favourites, settings, translations and finite video resume with the other platforms. Its native management listener also exposes the shared dashboard and pairing protocol. Media3 supplies HLS, DASH and progressive playback, position and duration reporting, pause, seeking, picture fit and playback information. Android media controller play, pause and stop requests pass through the shared app controls.

Media3 reports supported audio and subtitle tracks to the shared playback controls after discovery and whenever selection changes. The controls retain the app's saved language choices and subtitle Off setting. Text cues use the shared caption layer, while bitmap subtitles retain Media3's native renderer. Android 8 and newer also include the software audio fallback described below.

Track drawers use the shared offline language registry to show full English reference names and sort by language and track label. ISO 639 aliases such as `en` and `eng` identify the same language, while regional tags retain their qualifiers. Provider names such as Forced and SDH remain visible. Presentation does not change native selection indices or saved track identities.

Playback information reads the current formats as adaptive quality or audio selection changes. Media3 reports SDR, PQ, HDR10, HLG or Dolby Vision when the current format provides the corresponding transfer, static HDR data or codec information. Missing metadata remains unreported instead of retaining an earlier format's value. These values describe the video format and do not establish whether the connected display is outputting HDR.

## Software audio decoding

Native audio decoding remains preferred. On Android 8 or newer, the Media3 FFmpeg audio renderer can decode supported formats such as EAC3 when the platform has no suitable decoder. Video remains on the normal Media3 video path. Android 6 and 7 keep their native audio path because the optional JNI library requires API 26. The manifest override preserves the app's API 23 minimum, while `PlaybackRenderers.kt` prevents the optional renderer from loading below API 26.

The APK pins `io.put:media3-ffmpeg-decoder:1.11.1+2` and aligns its Media3 libraries to 1.11.1. The artifact includes armeabi-v7a, arm64-v8a, x86 and x86_64 binaries. Normal builds download the pinned artifact from Maven Central without requiring the NDK. The bundled FFmpeg n7.1.5 configuration and unmodified notices are in [the FFmpeg licence directory](../public/licenses/ffmpeg/).

Release builds also fetch the exact corresponding source archive and package it as `OpenIPTV-android-ffmpeg-source.tar.xz` beside the APK. Keep that archive and its checksum available wherever the APK is distributed. The release metadata records the original Maven filename and source checksum. [The matching source on Maven Central](https://repo.maven.apache.org/maven2/io/put/media3-ffmpeg-decoder/1.11.1+2/media3-ffmpeg-decoder-1.11.1+2-ffmpeg-source.tar.xz) is also available directly.

To replace or modify the LGPL library, extract the source archive and follow its `BUILD.txt` to rebuild `libffmpegJNI.so` for the required ABI. The archive includes the exact FFmpeg tree, publisher patch, JNI wrapper and build scripts. Replace the matching `jni/<abi>/libffmpegJNI.so` in a local copy of the decoder AAR, use that local AAR in the Android dependency configuration, then build and sign your own APK using this guide. Native ABI and JNI interfaces must remain compatible. A different signing certificate requires a separate application ID or installation, so preserve existing application data before replacing a signed app.

After final verification approval, the `AudioDecodingTest` instrumented test checks the installed ABI, EAC3 5.1 support and native renderer preference. With the debug app already installed, run these commands from `android/`. They target only `emulator-5554`, which must run API 26 or newer. Check the device serial before using a different target.

```bash
./gradlew :app:assembleDebugAndroidTest
adb -s emulator-5554 install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s emulator-5554 shell am instrument -w -e class dev.openiptv.tv.AudioDecodingTest dev.openiptv.tv.test/androidx.test.runner.AndroidJUnitRunner
```

## Playback and artwork

Live channels expose seeking only when Media3 reports a usable seekable window. Movies, Series and seekable Live channels keep their controls available while buffering. Holding a direction changes the preview, while releasing it commits the final position after the settle period. A replacement Media3 seek can retarget playback before the previous position has finished loading.

Poster details can reuse a cached grid image while requesting a larger version. The native networking adapter preserves the server's Retry-After header so image requests can wait when a provider returns a rate limit response. This cannot supply images that the provider has removed or refused.

Screen fit offers Auto, Fit, Fill and Stretch in that order. Auto is the default for new or unset preferences. It expands narrower Live pictures to fill the screen without discarding pixels, which can stretch genuine 4:3 content. Movies, Series and other finite videos keep their original proportions. Existing saved screen fit choices remain unchanged.

When the Activity leaves the foreground, the host releases its decoder and media session. Returning recreates the player. Finite videos resume at the captured position, live channels rejoin their current stream and a viewer pause stays paused. Local storage uses a fixed application origin so APK updates retain the existing data. Clearing application data or uninstalling the APK removes it.

The following features are outside this first port:

- Samsung's AVPlay compatibility repair and its Tizen socket workers are unused. The compatibility setting is hidden on Android.
- Recording, background playback, DRM account integration and Play Store publication are not added.

An emulator's decoders do not establish what a physical Android TV supports. A stream with HEVC, AC-3 or another device dependent format may behave differently on the television. Use the sample film to establish basic playback before diagnosing provider streams.

## Final verification

Follow the approval gate in [AGENTS.md](../AGENTS.md) before running verification. The [check selection table](testing.md#choosing-local-checks) remains authoritative for shared TypeScript, CSS and packaging changes.

CI builds the debug host, runs `:app:lintDebug` and exercises the native HTTP parser through `:app:testDebugUnitTest`. Release automation builds the unsigned release host, then runs `:app:lintRelease` with the same parser tests through `:app:testDebugUnitTest`. The parser does not depend on a build variant, and the current Gradle configuration creates only debug unit tests. Both workflows reuse Gradle's web build for the other TV gates. Neither workflow runs an Android emulator or certifies physical playback.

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
