# Publishing

GitHub releases and TV store submissions are separate processes.

- A version tag runs `.github/workflows/release.yml`, which builds the unsigned Samsung widget, signed Android APK, Play upload bundle and experimental TV packages. It attaches direct downloads and checksums, then deploys the browser demo. Android needs permanent signing secrets, while Samsung packaging needs no Tizen SDK.
- Samsung store submission is manual through TV Seller Office. Build and sign the submission locally, then use `npm run store:assets` to prepare its images.

This guide is for release maintainers. App installation belongs in the [README](../README.md), [Android guide](android.md) and [experimental TV guide](tv-platforms.md).

## Samsung seller account

Membership is free with a Samsung account. Individuals can register without a company, while Company accounts require a business registration number. The listing publishes a representative name, support email, telephone number and postal address.

A Public Seller can launch only in the United States. Other countries require Partner Seller status, an offline contract with Samsung and content manager approval. Confirm eligibility before preparing a submission. Samsung gives no fixed review duration.

## Certificates

| Certificate | Purpose |
|:--|:--|
| Author | Identifies the application author through `author-signature.xml`. Updates require the same identity. Back up the certificate and password outside the repository because losing them prevents updates to the existing app. |
| Distributor | Authorises sideloading onto specific televisions. Samsung replaces this signature for store distribution, so its device identifiers do not limit store availability. |

Create certificates through Tizen Studio with Samsung Certificate Extension 2.0.73 or newer. Choose the Samsung certificate type, sign in to your Samsung account locally and keep the TV connected in Developer mode while its identifier is read. Generic Tizen certificates are unsuitable for retail Samsung TVs.

## Workflow setup

Keep the `release` environment for release approval rules. Enable GitHub Pages with GitHub Actions as its source and use the `github-pages` environment for deployments. GitHub publishing uses the built in token. Configure the [Android signing secrets](#android-releases) before a release run.

Manual runs produce the following Actions artifacts after their builds and checks succeed. Extract the outer archive before choosing a platform file.

| Artifact | Contents |
|:--|:--|
| `OpenIPTV` | The unsigned Samsung widget and checksum. |
| `OpenIPTV-TV-ports-experimental` | The experimental web candidates and release index. |
| `OpenIPTV-Android` | The signed direct APK and corresponding source, checksums and metadata. |
| `OpenIPTV-Google-Play` | The separate Play upload bundle and corresponding source, checksums and metadata. |

The Android release uses `package.json` for its displayed version and the release workflow run number for its numeric version code. A rerun keeps that run's version code. If the workflow is replaced or releases are built elsewhere, choose a code greater than the last distributed Android build through `OPENIPTV_ANDROID_VERSION_CODE`. The value must be between 1 and 2100000000. Debug and local builds default to 1 when no value is provided.

The workflow signs Android artifacts with the permanent project key but never submits to Google Play. Do not substitute an ephemeral debug key or include private signing material in downloadable artifacts. Follow the [Play submission instructions](#google-play-submission) for store requirements.

Manual runs skip public deployment by default. Clear `dry-run` to redeploy the browser demo from the selected ref without creating a release. The workflow does not deploy hosted TV candidates to production URLs or submit anything to a vendor store. Use the [candidate release rehearsal](#experimental-tv-releases) and obtain approval before changing a launch URL or submitting a listing.

## Android releases

Create a permanent release identity once, before distributing the first signed APK.

```bash
npm run android:signing
```

The command creates `.signing/android-release.p12` and `.signing/android-release.json` without printing credentials or replacing existing keys. Both files are ignored by Git. Back them up securely outside the checkout because updates require the same signing identity.

Configure these repository or `release` environment secrets through [GitHub Actions settings](https://github.com/shayanline/OpenIPTV/settings/secrets/actions).

| Secret | Value |
|:--|:--|
| `ANDROID_RELEASE_KEYSTORE_BASE64` | The base64 encoded permanent PKCS12 keystore containing alias `openiptv`. |
| `ANDROID_RELEASE_KEYSTORE_PASSWORD` | Its password, also used by the private key. |

CI restores the key only for release packaging and removes its temporary copy afterwards. Missing credentials fail the release instead of publishing an unsigned APK. Never include private signing material in source, public logs or downloadable artifacts.

To build locally, choose a version code greater than the previous distributed build.

```bash
OPENIPTV_ANDROID_VERSION_CODE=42 npm run android:release
```

The APK, checksum, metadata and corresponding FFmpeg source are written to `build/android/`. Gradle also accepts `-PandroidVersionCode=42`. External signing systems can set `OPENIPTV_ANDROID_KEYSTORE`, `OPENIPTV_ANDROID_STORE_PASSWORD`, `OPENIPTV_ANDROID_KEY_ALIAS` and `OPENIPTV_ANDROID_KEY_PASSWORD` instead of using local JSON credentials.

### Google Play submission

Build the upload bundle with a version code greater than the previous Play upload.

```bash
OPENIPTV_ANDROID_VERSION_CODE=42 npm run android:play
```

Upload `build/android-play/OpenIPTV-google-play.aab` to the matching app in Play Console. Enable Play App Signing and let Google manage its distribution key. The [Gradle configuration](../android/app/build.gradle.kts) defines the separate application identities, which must remain stable after publication. CI provides the bundle and corresponding FFmpeg source in the `OpenIPTV-Google-Play` Actions artifact without submitting it automatically.

Complete developer account verification, the TV listing, privacy policy, Data safety, content rating and app access declarations before requesting review. Google may require testing before production access. Obtain approval of the exact listing and declarations before submission.

TV submissions require an AAB, 32 bit and 64 bit native support, and 16 KB page size compatibility under the current [TV quality requirements](https://developer.android.com/docs/quality-guidelines/tv-app-quality). The FFmpeg native binaries must meet these requirements. A successful build does not establish compliance or store approval.

## Signing a store submission

Check out the release tag in a clean checkout and configure the `OpenIPTV` signing profile using the [Samsung signing guide](../CONTRIBUTING.md#build-and-sign-a-samsung-tv-package), then run:

```bash
npm ci
npm run package
```

Submit the resulting `build/OpenIPTV.wgt` to Samsung. Keep this signed copy local because its distributor certificate contains television identifiers. [Repository readers can download Actions artifacts](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts), so those artifacts cannot serve as private storage for signed submissions.

## Experimental TV releases

Rehearse the release workflow with its default `dry-run` setting. Complete the [platform acceptance checks](testing.md#platform-acceptance-evidence) against the exact files or hosted bundle from that run. Builds and archive smoke checks do not establish hardware decoding, Vega SDK compatibility or store acceptance.

The hosted ZIP files are release artifacts. The workflow does not redeploy their production URLs. GitHub Pages is the browser demo and includes its own demo playlist, so do not submit that URL as a TV app.

Use a dedicated origin for each hosted target. Different paths on one origin share storage and can mix playlists, credentials and preferences. Upload each release to an immutable version directory and test that exact URL before changing the partner launch URL or hosting route. Keep the previous directory for recovery and confirm whether vendor recertification is required.

Hosting creates a request to the host when the app launches. Disclose that arrangement in the store privacy information.

Obtain approval of the app identity, listing text, screenshots and privacy statement before submission. Confirm that the vendor accepts a player where viewers supply their own content. Submit the platform package or URL through [LG Seller Lounge](https://seller.lgappstv.com/), [Titan publishing](https://docs.titanos.tv/publishing), the VIDAA or VIZIO partner team, or [Amazon's developer console](https://developer.amazon.com/). Store accounts, contracts and approval remain outside the automated workflow.

## Cutting a release

Write the release entry in [CHANGELOG.md](../CHANGELOG.md) before creating the version tag. Published tags must not be moved.

```bash
npm version patch          # or minor, which writes package.json and makes the commit
git push && git push --tags
```

Tags have no `v` prefix because `.npmrc` sets an empty `tag-version-prefix`. The workflow requires the tag to match `package.json` and Samsung's `major.minor.micro` format, bounded at 255, 255 and 65535. Each submission must exceed the previous version. Prerelease suffixes such as `-beta.1` are invalid. Use Samsung's testing channels for prereleases.

## Samsung submission

1. **Applications, then Create.** Choose Tizen Web Application, and enter a management name.

2. **App Package.** Upload the locally signed `build/OpenIPTV.wgt` described in [Signing a store submission](#signing-a-store-submission). The unsigned GitHub release download is unsuitable for store submission. Samsung runs an automated check before registering the package. The manifest must declare the screen size, its `<name>` must exactly match the default language App Title, and its version must be higher than any already uploaded.

3. **App information.** Provide a title, description of up to 4000 characters, at least three tags, category, age rating, service countries and support email. State that OpenIPTV supplies no content or analytics. Confirm the privacy requirements for the delivery route, including any hosting origin.

4. **Images.** Run `npm run store:assets` to generate `build/store/`. It contains four 1920 by 1080 JPEG screenshots under 500 KB each and two PNG icon layers of the same dimensions under 300 KB each. Keep the icon mark within the central 512 by 423 area. AVPlay video is absent from browser captures, so the script uses interface screens with fictional content. Do not include unauthorised broadcaster names or artwork.

5. **UI description.** Complete the Seller Office PowerPoint template for every screen and remapped remote key, then resubmit it with each update. Document that Return goes back and offers an exit confirmation at the home screen, while Exit is never intercepted.

6. **Distribute.** Select model groups and provide working test content for every submitted feature. The [demo playlist](https://shayanline.github.io/OpenIPTV/demo/nasa.m3u) contains Blender Foundation's Tears of Steel under CC BY 3.0. It is hosted with the browser demo and is not bundled in the widget. Supply additional authorised sources where needed, and keep them available throughout review.

7. **Request New Release.** Submit the application and respond to review findings under Defect Resolve.

## Testing and rollout

Samsung's alpha test supports up to fifty named TVs for thirty days. Phased rollout supports 3 percent, 10 percent and full distribution, with stop and rollback options.

Before submission, use the [hardware checks](testing.md#on-the-set-itself) to confirm Return and Exit behaviour, AVPlay suspend and restore, remote input during buffering, relaunch stability and launch within ten seconds. Record results from the target TV rather than treating the implementation as proof of acceptance.

## Store availability

Technical compliance does not guarantee approval or continued listing. Describe OpenIPTV accurately as a player with no supplied content, avoid third party trademarks and keep the sideload installation route available.
