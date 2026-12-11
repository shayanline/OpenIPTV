# Android TV

OpenIPTV runs on Android TV and Google TV with Android 6.0 or newer. Installation does not require Android Studio or developer tools.

## Install on a TV

1. Download `OpenIPTV-android.apk` from a [release](https://github.com/shayanline/OpenIPTV/releases) containing the signed APK.
2. Transfer the file to your TV using USB or an installer you trust, then open it.
3. Allow installation from that installer if Android asks, then install OpenIPTV Direct.

Use the signed APK. Older downloads named `OpenIPTV-android-unsigned.apk` cannot be installed directly.

## Compatibility

Supported video, audio and subtitle formats depend on your TV and its firmware. Android 8 and newer include additional software audio decoding for some formats that the TV cannot decode itself. Video playback still depends on the device.

Update Android System WebView if the app asks you to.

Recording, background playback and DRM account integration are not supported.

## Updates and rollback

Install updates over the existing app from the same download source to keep your saved data. Android may reject an update from another source or refuse an older version.

Do not uninstall the app to bypass an installation error unless you accept losing its playlists, favourites and settings. Keep your provider details before removing it.

## Help

[Report an installation or playback problem](https://github.com/shayanline/OpenIPTV/issues/new?template=bug_report.yml) with the app version, TV model, Android version and error message. Remove provider passwords and playlist addresses containing credentials.

Source builds and emulator setup belong in the [Android development guide](android-development.md). Licence information is in the [third party notices](../public/THIRD-PARTY-NOTICES.md#additional-android-libraries).
