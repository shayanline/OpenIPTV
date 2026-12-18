# Android development

This guide covers source builds, emulator access and the native Android host. For installing the released app, use the [Android TV guide](android.md). Maintainers should use the [Android release instructions](publishing.md#android-releases) for signing and Google Play submission.

## Prepare Android Studio

1. Install [Android Studio](https://developer.android.com/studio) and complete its setup.
2. Open SDK Manager and install the SDK platform and build tools required by the [Android project](../android/app/build.gradle.kts), along with Platform Tools and Android Emulator. Set `ANDROID_HOME` to the SDK location shown there if it differs from the default.
3. Open Device Manager and create an Android TV or Google TV virtual device. Choose a compatible system image whose architecture matches the host computer.
4. Start the virtual device and wait for its home screen. Update Android System WebView through the emulator's Play Store if the application asks for it.

Use the Node.js version in [`.nvmrc`](../.nvmrc) and Android Studio's bundled JDK. The npm commands find that JDK in its standard location unless `JAVA_HOME` is set. The Gradle wrapper downloads its pinned distribution and verifies its checksum on first use.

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

The debug APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`. Keep the local debug keystore for updates from the same development machine. A release signed with another certificate cannot replace that installation without removing its data.

You can also open the repository's `android/` directory in Android Studio and run the `app` configuration. Run `npm ci` from the repository root first. Gradle invokes `npm run build` automatically, so Node and npm must be on the IDE's Gradle process path. If macOS launches Android Studio without your shell's Node configuration, use the npm command from your terminal instead. Gradle also accepts `-PnpmExecutable=/absolute/path/to/npm` when you configure the corresponding Node directory on `PATH`.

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

## Software audio decoding

Native audio decoding remains preferred. The Media3 FFmpeg audio renderer can decode supported formats such as EAC3 when the platform has no suitable decoder. Video remains on the normal Media3 video path. [PlaybackRenderers.kt](../android/app/src/main/java/dev/openiptv/tv/PlaybackRenderers.kt) checks whether the optional renderer can load on the device.

The [Android build configuration](../android/app/build.gradle.kts) defines the decoder dependency and Media3 alignment. Normal builds download the pinned artifacts from Maven Central without requiring the NDK. Bundled configuration and notices are in [the FFmpeg licence directory](../public/licenses/ffmpeg/).

Release builds fetch the exact corresponding source archive and package it as `OpenIPTV-android-ffmpeg-source.tar.xz` beside the APK. Keep that archive and its checksum available wherever the APK is distributed. The release metadata records the original Maven filename and source checksum.

To replace or modify the LGPL library, extract the source archive and follow its `BUILD.txt` to rebuild `libffmpegJNI.so` for the required ABI. The archive includes the exact FFmpeg tree, publisher patch, JNI wrapper and build scripts. Replace the matching `jni/<abi>/libffmpegJNI.so` in a local copy of the decoder AAR, use that local AAR in the Android dependency configuration, then build your APK with the [signing instructions](publishing.md#android-releases). Native ABI and JNI interfaces must remain compatible. A different signing certificate requires a separate application ID or installation, so preserve existing application data before replacing a signed app.

After final verification approval, the `AudioDecodingTest` instrumented test checks the installed ABI, EAC3 5.1 support and native renderer preference. With the debug app already installed, run these commands from `android/` on an emulator that supports the optional renderer. They target only `emulator-5554`. Check the device serial before using a different target.

```bash
./gradlew :app:assembleDebugAndroidTest
adb -s emulator-5554 install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s emulator-5554 shell am instrument -w -e class dev.openiptv.tv.AudioDecodingTest apk.shayanline.openiptv.test/androidx.test.runner.AndroidJUnitRunner
```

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

### Text input and Fire TV

After final verification approval, run the native text input regression on an Android TV emulator. It uses temporary fields in the bundled page, preserving saved playlists and settings. It checks that navigation focus leaves the keyboard closed, editable URL, text, password and search fields connect to Android input and receive characters, and cancelling a pending request does not reopen the keyboard. The shared `tests/android.test.ts` and `tests/inputEditing.test.tsx` cover remote OK activation and Done or Back handling.

With the debug app installed, run these commands from `android/`. Replace the example emulator serial only after checking `adb devices`. Wake and unlock the emulator before running the tests, because a sleeping TV pauses WebView.

```bash
./gradlew :app:assembleDebugAndroidTest
adb -s emulator-5554 install -r app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s emulator-5554 shell input keyevent KEYCODE_WAKEUP
adb -s emulator-5554 shell wm dismiss-keyguard
adb -s emulator-5554 shell am instrument -w -e class dev.openiptv.tv.TextEditingTest apk.shayanline.openiptv.test/androidx.test.runner.AndroidJUnitRunner
```

An emulator result does not establish Fire TV compatibility. For [issue #94](https://github.com/shayanline/OpenIPTV/issues/94), repeat these checks on the reported Fire TV model with Amazon's keyboard after installing an APK signed with the same certificate as the existing installation. Use `adb install -r` to preserve app data. Do not uninstall the app to work around a signing mismatch.

1. In Xtream setup, focus Server address, Username and Password in turn. Confirm that focus alone leaves the keyboard closed, OK opens it, and entered characters reach the correct field. Check password masking and visibility.
2. Open Live Search with Blue or its visible Search action. Confirm that the keyboard opens, enter a draft and press Done to apply it. Change the draft, dismiss with Back and confirm that the previous results stay unchanged.
3. Reopen the keyboard after Done and Back. Dismiss it and use the D-pad to leave the field. Press Home while editing, return to the app and confirm that no delayed request reopens the keyboard. Verify that a new OK press can open it again.
4. Repeat text entry in Movie and Series search when an authorised catalogue is available. Confirm that the on screen Search action still submits the query.

Record the APK commit and checksum, device model, Fire OS version, WebView version, selected keyboard and each observed result. While a harmless test field is active, `adb -s <device-serial> shell dumpsys input_method` can help confirm that Android has a served editor and an active show request. Field highlighting or a successful show request alone does not prove that the keyboard is visible or can enter text. Do not share unredacted provider addresses, usernames or passwords.

## Implementation

`android/app/` contains the Kotlin host, native playback adapter and resource client. Its Gradle tasks build the existing Vite application and copy the result into generated Android assets. The Android packaging step removes the fixed initial zoom from the HTML viewport so WebView can fit the existing 1920 pixel layout to the emulator's density. The React entry point and UI remain shared. The launcher icon is copied from `public/icon.png`.

`src/services/android.ts` owns host detection, remote events and native resource addresses. `src/services/androidPlayer.ts` translates playback commands and pushed native state for the existing player service. A session number prevents callbacks from a previous channel from affecting the current tune.

`src/services/remoteTransport.ts` selects the native management transport without duplicating pairing or dashboard commands. `AndroidRemoteServer.kt` owns the Android listener and its clients. It forwards API requests to `remoteServer.ts`, limits concurrent work and closes outstanding requests when the app backgrounds or exits. `ManagementHttp.kt` validates private Host values and same origin requests, rejects ambiguous framing, bounds headers and bodies, and allows only dashboard assets. Its unit tests use the JVM without an Android emulator.

The native bridge is exposed only to the bundled application origin and accepts messages only from its main frame. The WebView blocks navigation to provider pages, disables file and content access, and keeps mixed content blocked. Its native resource route accepts HTTP and HTTPS GET requests only. Media requests go directly through Media3. Native dependencies are confined to the Android build and do not enter the Samsung or browser JavaScript bundle.

The [Android third party notices](../public/THIRD-PARTY-NOTICES.md#additional-android-libraries) and licence texts are copied into the APK with the shared assets.
