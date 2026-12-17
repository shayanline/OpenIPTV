# Publishing

GitHub releases and TV store submissions are separate processes.

- A version tag runs `.github/workflows/release.yml`, which builds the unsigned Samsung widget, signed Android APK, Play upload bundle and experimental TV packages. It attaches the public downloads described below, then deploys the browser demo. Android needs permanent signing secrets, while Samsung packaging needs no Tizen SDK.
- Samsung store submission is manual through TV Seller Office. Build and sign the submission locally, then use `npm run store:assets` to prepare its images.

This guide is for release maintainers. App installation belongs in the [README](../README.md), [Android guide](android.md) and [experimental TV guide](tv-platforms.md).

## Samsung seller account

Register through [TV Seller Office](https://seller.samsungapps.com/tv) and follow [Samsung's seller guidance](https://developer.samsung.com/tv-seller-office/guides/overview.html) for account and distribution requirements. Review which contact details will be public before completing the profile.

## Certificates

| Certificate | Purpose |
|:--|:--|
| Author | Identifies the application author through `author-signature.xml`. Updates require the same identity. Back up the certificate and password outside the repository because losing them prevents updates to the existing app. |
| Distributor | Authorises sideloading onto specific televisions. Samsung replaces this signature for store distribution, so its device identifiers do not limit store availability. |

Create certificates through Tizen Studio with Samsung Certificate Extension. Choose the Samsung certificate type, sign in to your Samsung account locally and keep the TV connected in Developer mode while its identifier is read. Generic Tizen certificates are unsuitable for retail Samsung TVs.

## Workflow setup

Keep the `release` environment for release approval rules. Enable GitHub Pages with GitHub Actions as its source and use the `github-pages` environment for deployments. GitHub publishing uses the built in token. Configure the [Android signing secrets](#android-releases) before a release run.

Releases publish the widget, APK and each experimental TV candidate as individual downloads. Existing filenames and their matching `.sha256` checksum files are preserved. GitHub also supplies its own repository source archives.

| Download | Purpose |
|:--|:--|
| `OpenIPTV.wgt` | The unsigned Samsung widget for Apps2Samsung and TizenBrew Installer. |
| `OpenIPTV-android.apk` | The signed direct Android installer. |
| Each experimental ZIP or IPK | The individual candidate listed in the [platform download guide](tv-platforms.md). |
| `OpenIPTV-android-ffmpeg-source.tar.xz` | The Android decoder's exact corresponding source and build instructions. |
| Each download's `.sha256` file | A checksum that detects a changed or corrupted download. |

The release workflow explicitly selects the existing packages and their checksums without repackaging them. The build indexes `OpenIPTV-ports.json` and `OpenIPTV-android.json` stay out of the attached file list, while the Actions artifacts and Play submission metadata remain available to their existing consumers. The widget remains a direct release asset because TizenBrew Installer discovers `.wgt` downloads there. Apps2Samsung can continue to install that same file.

The decoder archive contains the matching FFmpeg tree, publisher changes, JNI wrapper and rebuild scripts described in its [upstream notice](../public/licenses/ffmpeg/NOTICE). OpenIPTV's repository source archives do not include those downloaded dependency sources. Keeping the corresponding source beside the APK implements the existing source distribution approach under [LGPL 2.1](../public/licenses/ffmpeg/COPYING.LGPLv2.1). The licence does not prescribe a GitHub asset name or require this particular archive layout.

Manual runs produce the following Actions artifacts after their builds and checks succeed. Extract the outer archive before choosing a platform file.

| Artifact | Contents |
|:--|:--|
| `OpenIPTV` | The unsigned Samsung widget and checksum. |
| `OpenIPTV-TV-ports-experimental` | The experimental web candidates and release index. |
| `OpenIPTV-Android` | The signed direct APK and corresponding source, checksums and metadata. |
| `OpenIPTV-Google-Play` | The separate Play upload bundle and corresponding source, checksums and metadata. |

The [release workflow](../.github/workflows/release.yml) supplies Android version codes, while [package.json](../package.json) owns the displayed version. Local builds must supply a code higher than the last distributed build for that edition.

The workflow signs Android artifacts with the permanent project key and submits Play bundles to the configured testing track. Production uses manual promotion. Do not substitute an ephemeral debug key or include private signing material in downloadable artifacts. Follow the [Play submission instructions](#google-play-submission) for store requirements.

Manual runs skip Play submission and browser deployment by default. Select `play-track` to submit a testing bundle, or clear `dry-run` to redeploy the browser demo from the selected ref without creating a release. Hosted TV candidates are not deployed to production URLs or submitted to their vendor stores by this workflow. Use the [candidate release rehearsal](#experimental-tv-releases) and obtain approval before changing a launch URL or submitting a listing.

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

To build locally, set `VERSION_CODE` higher than the last distributed build for this edition, then run:

```bash
OPENIPTV_ANDROID_VERSION_CODE="${VERSION_CODE:?}" npm run android:release
```

The APK, checksum, metadata and corresponding FFmpeg source are written to `build/android/`. Gradle also accepts the `androidVersionCode` project property. External signing systems can set `OPENIPTV_ANDROID_KEYSTORE`, `OPENIPTV_ANDROID_STORE_PASSWORD`, `OPENIPTV_ANDROID_KEY_ALIAS` and `OPENIPTV_ANDROID_KEY_PASSWORD` instead of using local JSON credentials.

### Google Play submission

Set `VERSION_CODE` higher than the last Play upload, then build the bundle:

```bash
OPENIPTV_ANDROID_VERSION_CODE="${VERSION_CODE:?}" npm run android:play
```

The local command creates `build/android-play/OpenIPTV-google-play.aab` without submitting it. You can upload it to the matching app in Play Console or use the workflows below. Enable Play App Signing and let Google manage its distribution key. The [Gradle configuration](../android/app/build.gradle.kts) defines the separate application identities, which must remain stable after publication. CI keeps the bundle, metadata, checksums and corresponding FFmpeg source in the `OpenIPTV-Google-Play` Actions artifact.

Complete developer account verification, the TV listing, privacy policy, Data safety, content rating and app access declarations before requesting review. Google may require testing before production access. Obtain approval of the exact listing and declarations before submission.

Check the AAB and its native libraries against Google's [TV quality requirements](https://developer.android.com/docs/quality-guidelines/tv-app-quality), including ABI and memory page compatibility. A successful build does not establish compliance or store approval.

#### Configure publishing once

1. Follow Google's [API access setup](https://developers.google.com/android-publisher/getting_started) to enable the Google Play Android Developer API and create a service account. Enable the IAM Service Account Credentials API in the same Cloud project. Grant the service account `roles/iam.serviceAccountTokenCreator` on itself, as required by the [authentication action](https://github.com/google-github-actions/auth/blob/v3/docs/EXAMPLES.md#generating-an-oauth-20-access-token).
2. Invite the service account's email address in Play Console's Users and permissions page. Limit access to `googleplay.shayanline.openiptv`, with permission to view the app, release to testing tracks and release to production. It does not need financial access or permission to manage testers.
3. Store the service account key JSON directly in the `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` secret in GitHub's existing `release` environment. Do not commit the key or paste it into chat. The workflow uses a temporary access token and does not write a credentials file.
4. Configure the track variables in the same `release` environment if the defaults do not match the app. Use the [API track IDs](https://developers.google.com/android-publisher/tracks), which can differ from their display names. A missing track fails with a list of available IDs instead of creating another track.

| Variable | Default | Purpose |
|:--|:--|:--|
| `GOOGLE_PLAY_TESTING_TRACK` | `closed` | Tagged releases submit to `closed` or `open`. Set `none` to disable automatic Play submissions. Production is not accepted here. |
| `GOOGLE_PLAY_CLOSED_TRACK` | `alpha` | The existing closed testing track ID. Set its actual custom ID if the app uses one. |
| `GOOGLE_PLAY_OPEN_TRACK` | `beta` | The open testing track ID. |
| `GOOGLE_PLAY_PRODUCTION_TRACK` | `production` | The production track ID used only by manual promotion. |

For dedicated Android TV tracks, use IDs such as `tv:alpha`, `tv:beta` and `tv:production`. Keep an existing closed test on its current track so that its testers remain enrolled. The shared tracks remain valid for apps that do not use dedicated TV tracks.

Open testing and production remain subject to the account's production access requirements. API credentials do not bypass testing requirements, store review, app declarations or managed publishing.

#### Submit releases to testing

Pushing a release tag runs the existing build and release checks, then submits the signed bundle to the configured testing track. Closed testing is the default. Set `GOOGLE_PLAY_TESTING_TRACK` to `open` when new tagged releases should go directly to open testing.

The Release workflow's manual Run workflow button also has a `play-track` choice. Select `closed` or `open` to build and submit the current app version without creating a tag. The default `none` keeps manual builds local to GitHub Actions. The existing `dry-run` input controls the browser demo only.

CI uses the Release workflow run number as the Play version code. It must exceed the last uploaded version code. If a Play job fails after the bundle was uploaded, rerun that failed job to reuse its artifact. A retry reuses an identical existing bundle, while a checksum conflict fails.

#### Promote a tested version

1. Open Actions, choose Promote Google Play and click Run workflow.
2. Choose the source testing track and destination. Closed testing can promote to open testing or production. Open testing can promote to production.
3. Enter the numeric version code from Play Console or `OpenIPTV-google-play.json` in the Actions artifact, then run the workflow.

Promotion assigns the existing Play version to the destination without rebuilding or uploading another bundle. It preserves that version's release name, localized release notes and update priority. The source track remains unchanged. Production has no automatic trigger and is promoted only through this manual workflow.

Uploads and promotions request a completed release, which means a full rollout after Google's review and any managed publishing hold. An existing review causes the commit to fail rather than cancelling that review. The workflows share a publishing lock and reject an older version when the destination already contains a newer version.

## Signing a store submission

Check out the release tag in a clean checkout and configure the `OpenIPTV` signing profile using the [Samsung signing guide](../CONTRIBUTING.md#build-and-sign-a-samsung-tv-package), then run:

```bash
npm ci
npm run package
```

Submit the resulting `build/OpenIPTV.wgt` to Samsung. Keep this signed copy local because its distributor certificate contains television identifiers. [Repository readers can download Actions artifacts](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts), so those artifacts cannot serve as private storage for signed submissions.

## Experimental TV releases

Rehearse the release workflow with its default `dry-run` setting. Complete the [platform acceptance checks](testing.md#platform-acceptance-evidence) against the exact files or hosted bundle from that run. Builds and archive smoke checks do not establish hardware decoding, Vega SDK compatibility or store acceptance.

The hosted ZIP files are individual release downloads. The workflow does not redeploy their production URLs. GitHub Pages is the browser demo and includes its own demo playlist, so do not submit that URL as a TV app.

Use a dedicated origin for each hosted target. Different paths on one origin share storage and can mix playlists, credentials and preferences. Upload each release to an immutable version directory and test that exact URL before changing the partner launch URL or hosting route. Keep the previous directory for recovery and confirm whether vendor recertification is required.

Hosting creates a request to the host when the app launches. Disclose that arrangement in the store privacy information.

Obtain approval of the app identity, listing text, screenshots and privacy statement before submission. Confirm that the vendor accepts a player where viewers supply their own content. Submit the platform package or URL through [LG Seller Lounge](https://seller.lgappstv.com/), [Titan publishing](https://docs.titanos.tv/publishing), the VIDAA or VIZIO partner team, or [Amazon's developer console](https://developer.amazon.com/). Store accounts, contracts and approval remain outside the automated workflow.

## Cutting a release

Write the release entry in [CHANGELOG.md](../CHANGELOG.md) before creating the version tag. Published tags must not be moved.

```bash
npm version patch          # or minor, which writes package.json and makes the commit
git push && git push --tags
```

The tag must match `package.json` and pass the [release workflow's version validation](../.github/workflows/release.yml). Each store submission must exceed the previous version. Use the store's testing channels for prereleases.

## Update notifications

The Pages deployment publishes `update.json`, which Samsung installations and direct Android installations read once a day to tell viewers about a newer version. [scripts/update-manifest.mjs](../scripts/update-manifest.mjs) writes it from the latest published GitHub release and that release's CHANGELOG entry, so a release without a changelog entry fails the Pages job. The Samsung widget and the direct APK are told about every GitHub release.

This hosted manifest is independent of the release attachments. Keep its existing address and schema when changing the public download list.

Google Play editions open their own Play Store listing when the viewer checks for updates. The store decides availability for the viewer's account, device and testing track. [Google's in app update API](https://developer.android.com/guide/playcore/in-app-updates) does not support Android TV, so these editions do not use the GitHub feed or show the app's automatic check settings. Google Play manages background updates.

The manifest retains its `googlePlay` field for older installations. Its optional value comes from [scripts/google-play.json](../scripts/google-play.json), but it does not drive checks in current Google Play builds.

A Samsung store build would currently show the sideloading guide in Settings > Updates. Give store builds their own update channel before submitting one.

## Samsung submission

1. **Applications, then Create.** Choose Tizen Web Application, and enter a management name.

2. **App Package.** Upload the locally signed `build/OpenIPTV.wgt` described in [Signing a store submission](#signing-a-store-submission). The unsigned GitHub release download is unsuitable for store submission. Samsung runs an automated check before registering the package. The manifest must declare the screen size, its `<name>` must exactly match the default language App Title, and its version must be higher than any already uploaded.

3. **App information.** Complete the required listing and contact fields in Seller Office. State that OpenIPTV supplies no content or analytics. Confirm the privacy requirements for the delivery route, including any hosting origin.

4. **Images.** Run `npm run store:assets` to generate `build/store/`, then review the files against Seller Office's asset requirements. AVPlay video is absent from browser captures, so the script uses interface screens with fictional content. Do not include unauthorised broadcaster names or artwork.

5. **UI description.** Complete the Seller Office PowerPoint template for every screen and remapped remote key, then resubmit it with each update. Document that Return goes back and offers an exit confirmation at the home screen, while Exit is never intercepted.

6. **Distribute.** Select model groups and provide working test content for every submitted feature. The [demo playlist](https://shayanline.github.io/OpenIPTV/demo/nasa.m3u) contains Blender Foundation's Tears of Steel under CC BY 3.0. It is hosted with the browser demo and is not bundled in the widget. Supply additional authorised sources where needed, and keep them available throughout review.

7. **Request New Release.** Submit the application and respond to review findings under Defect Resolve.

## Testing and rollout

Use the testing and rollout options available in Seller Office. Confirm eligibility and recovery options before starting distribution.

Before submission, use the [hardware checks](testing.md#on-the-set-itself) to confirm Return and Exit behaviour, AVPlay suspend and restore, remote input during buffering, relaunch stability and startup. Compare the target TV's recorded results with Samsung's acceptance requirements.

## Store availability

Technical compliance does not guarantee approval or continued listing. Describe OpenIPTV accurately as a player with no supplied content, avoid third party trademarks and keep the sideload installation route available.
