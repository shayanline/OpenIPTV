# Third party notices

OpenIPTV itself is MIT licensed, and its terms are in [LICENSE](../LICENSE). The software below is other people's work. Its notices travel with every application bundle or TV package that includes it.

This file lives in `public/` because Vite copies it and the licence texts into `dist/`. Samsung's widget and the other TV candidates retain these notices. Each candidate also includes the project licence at its root.

## Shipped inside the application

**Subtitle preview image** is a cropped still from [Big Buck Bunny](https://peach.blender.org/), copyright 2008 Blender Foundation, licensed under [Creative Commons Attribution 3.0](https://creativecommons.org/licenses/by/3.0/). The bundled image is used only to preview subtitle appearance. No demo channel or stream is included.

**Language names** come from the IANA Language Subtag Registry under the Creative Commons CC0 1.0 dedication, with ISO 639-2 aliases from the Library of Congress. The complete lookup ships with the shared application so every TV can display the same English reference names without contacting a registry. Its sources and terms are in [licenses/language-registry.md](licenses/language-registry.md), with the dedication in [licenses/CC0-1.0.txt](licenses/CC0-1.0.txt).

**hls.js**, version 1.7.4, Apache License 2.0, Copyright 2017 Dailymotion. The shared build ships its separate UMD script and loads it on demand when HTML video needs MSE or compatibility repair. Samsung AVPlay and preferred native HLS avoid loading it. Parts derive from videojs-contrib-hls, Copyright 2013 to 2015 Brightcove, under the same licence. Both notices are in [licenses/hls.js.txt](licenses/hls.js.txt) exactly as published, with the full licence in [licenses/Apache-2.0.txt](licenses/Apache-2.0.txt).

**Shaka Player**, version 5.3.9, Apache License 2.0, Copyright 2016 Google LLC. The shared build includes its classic script, which loads on demand for configured DASH and HLS playback outside Android. The published licence and bundled component notices are in [licenses/shaka-player.txt](licenses/shaka-player.txt).

**js-md5**, version 0.8.3, MIT License, Copyright 2014-2023 Chen, Yi-Cyuan. It formats the challenge identifier required by some Kodi license URLs. It does not authenticate data or protect stored information. The licence is in [licenses/js-md5.txt](licenses/js-md5.txt).

**Lucide Icons**, SVG icon geometry from the Lucide project, ISC License, Copyright 2026 Lucide Icons and Contributors. Some icons derive from Feather Icons under the MIT License, Copyright 2013-present Cole Bemis. The application embeds the selected SVG paths directly without the Lucide runtime package. The licence texts and attribution are in [licenses/lucide.txt](licenses/lucide.txt).

**flag-icons**, version 7.3.2, MIT, Copyright (c) 2013 Panayiotis Lipiridis. Only the selected 4x3 SVGs from the [flag-icons v7.3.2 source](https://github.com/lipis/flag-icons/tree/v7.3.2) ship with the application. No JavaScript or CSS runtime package is included. The licence text is in [licenses/flag-icons.txt](licenses/flag-icons.txt).

**React** and **React DOM**, version 19.3.1, MIT, Copyright Meta Platforms, Inc. and affiliates.
Text in [licenses/react.txt](licenses/react.txt), which covers both packages.

**zustand**, version 5.1.0, MIT, Copyright 2019 Paul Henschel. Text in
[licenses/zustand.txt](licenses/zustand.txt).

**uqr**, version 0.1.3, MIT, Copyright Project Nayuki and Anthony Fu. It generates pairing QR codes locally so no setup information leaves the television. Text in [licenses/uqr.txt](licenses/uqr.txt).

**saxes** 6.0.0 (ISC), **xmlchars** 2.2.0 (MIT), and the decoder from **xz-decompress** 0.2.3 (MIT) are bundled only in the XMLTV guide worker. The decoder includes public domain XZ Embedded, MIT-licensed xzwasm and walloc code, and Apache-2.0 Binaryen runtime helpers from its conversion to JavaScript. See [the XMLTV notices](licenses/xmltv.txt), the [Apache licence](licenses/Apache-2.0.txt) and the [decoder build recipe](../docs/testing.md#rebuilding-the-xmltv-xz-decoder).

**pako**, version 3.0.3, MIT and zlib licences, Copyright 2014 to 2017 Vitaly Puzrin and Andrei Tuputcyn. Its zlib port credits Jean-loup Gailly, Mark Adler, Vitaly Puzrin and Andrey Tupitsin. It provides streaming gzip decoding and integrity checks inside the XMLTV worker. The [pako and zlib licence texts](licenses/pako.txt) ship with every application bundle.

**Google Sans**, Regular and SemiBold script subsets, SIL Open Font License 1.1, Copyright 2025 The Google Sans Project Authors. The fonts provide the Latin, Cyrillic, Bengali and Devanagari interfaces in `public/fonts/fonts.css`. The licence text is in [licenses/OFL-Google-Sans.txt](licenses/OFL-Google-Sans.txt).

**Vazirmatn**, Regular and SemiBold fonts, SIL Open Font License 1.1, Copyright 2015 The Vazirmatn Project Authors. The fonts provide the Arabic and Persian interfaces in `public/fonts/fonts.css`. The licence text is in [licenses/OFL.txt](licenses/OFL.txt).

**Noto Sans CJK**, complete Google Fonts web sets for Simplified Chinese, Japanese and Korean, SIL Open Font License 1.1, Copyright 2014 to 2021 Adobe, with Reserved Font Name Source. The licence text is in [licenses/OFL-Noto-Sans-CJK.txt](licenses/OFL-Noto-Sans-CJK.txt).

**Emscripten**, MIT and University of Illinois NCSA, Copyright the Emscripten authors. The file `wasm/manifest-socket.js` is generated glue, and rather than being compiled output in the way a binary is, most of it is copied from Emscripten's own JavaScript libraries, so its licence follows it here. It was produced by Samsung's fork of Emscripten, whose Tizen extensions carry the same two licences. The management module is compiled by current Emscripten and uses a small project owned loader. Both build recipes are in [the testing documentation](../docs/testing.md).

**musl libc**, MIT, Copyright 2005 to 2020 Rich Felker and contributors. Linked into both WebAssembly modules by Emscripten, which uses musl for its C library.

## Additional Android libraries

The Android APK additionally contains AndroidX Activity, WebKit, Media3 and their AndroidX support libraries, Kotlin and kotlinx.coroutines, Guava support libraries, OkHttp and Okio. These libraries use the Apache License 2.0, which is included in [licenses/Apache-2.0.txt](licenses/Apache-2.0.txt). Attribution is in [licenses/android.txt](licenses/android.txt). The Media3 HTTP data source uses OkHttp and Okio for scoped playback requests and a private session cookie store. Their direct versions are pinned in `android/app/build.gradle.kts` and `android/build.gradle.kts`. They are Android dependencies and are not added to the Samsung widget or browser JavaScript bundle.

**Media3 FFmpeg decoder**, version 1.11.1+2, published by put.io as `io.put:media3-ffmpeg-decoder`, supplies an optional Android audio renderer. Its Media3 Java and JNI code uses Apache License 2.0. Its FFmpeg n7.1.5 libraries, copyright 2000 to 2026 the FFmpeg developers, use LGPL 2.1 or later. OpenIPTV uses them under LGPL 2.1. The decoder remains a separate `libffmpegJNI.so` library and is loaded only on Android 8 or newer. Native decoders remain preferred. The library is not added to the Samsung widget or browser JavaScript bundle.

The unchanged publisher [notice and component attributions](licenses/ffmpeg/NOTICE), [LGPL text](licenses/ffmpeg/COPYING.LGPLv2.1), [FFmpeg licensing details](licenses/ffmpeg/FFMPEG-LICENSE.md) and [exact build configuration](licenses/ffmpeg/ffmpeg-build.txt) ship with the application. The source contains the publisher's LGPL assembly changes, which are described in its notice. This software is based in part on the work of the Independent JPEG Group.

Android releases include `OpenIPTV-android-ffmpeg-source.tar.xz` beside the APK, with a checksum. The same [corresponding FFmpeg source archive on Maven Central](https://repo.maven.apache.org/maven2/io/put/media3-ffmpeg-decoder/1.11.1+2/media3-ffmpeg-decoder-1.11.1+2-ffmpeg-source.tar.xz) includes the source, patch, JNI wrapper and build instructions for the exact binary. Users may modify the LGPL components and replace the shared library in a rebuilt, signed APK. [Android source and replacement instructions](../docs/android-development.md#software-audio-decoding) explain this process. OpenIPTV's MIT licence does not restrict reverse engineering needed to debug those modifications.

## Development only, not shipped

TypeScript, Vite, Vitest, Biome, React Testing Library and their dependencies are build tools. None
of them is part of the widget, so none of them is listed here. `package.json` and
`package-lock.json` record them exactly.

The Android build also uses Gradle, the Android Gradle plugin and its Kotlin support under the Apache License 2.0. The checked in Gradle wrapper bootstrap binary is from Gradle 8.13 and downloads the distribution pinned in `android/gradle/wrapper/gradle-wrapper.properties`. Its SHA-256 is `81a82aaea5abcc8ff68b3dfcb58b3c3c429378efd98e7433460610fecd7ae45f`, as published on [Gradle's release checksums page](https://gradle.org/release-checksums/). Build tools are not included in the APK.

## Keeping this honest

Nothing generates this file, so a new runtime dependency has to be added by hand, as required by [AGENTS.md](../AGENTS.md). Runtime dependencies are a deliberate decision, so this file is maintained alongside their build configuration.
