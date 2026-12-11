# Reporting a security problem

Please use [GitHub's private vulnerability reporting](https://github.com/shayanline/OpenIPTV/security/advisories/new). Do not disclose vulnerabilities in public issues. There is no bounty or guaranteed response time.

## What is worth reporting

Report ways for provider content to execute code, expose credentials, write outside application data or bypass authorisation. This includes M3U playlists, Xtream responses, programme information and artwork.

Samsung's compatibility service in `src/services/repair.ts` and `wasm/manifest-socket.c` opens a loopback socket only when the opt in repair path needs it. A way to reach that socket from another device or exceed its bounded request handling is worth reporting. The new TV candidates omit the Samsung socket modules.

The remote access server in `src/services/remoteServer.ts` is a separate private network service. `src/services/remoteTransport.ts` connects it to Samsung's socket worker or the Android host's management listener. Its pairing and device credentials are managed through `src/services/deviceAccess.ts`. Report authentication bypasses, unauthorised pairing, credential disclosure or requests that allow one device to exceed its granted access. The dashboard uses HTTP and must be used only on a trusted local network. Do not forward its port to the internet.

Hosted app delivery adds the app's hosting origin as a trust boundary. The host controls the code that can read the app's browser storage. Each hosted TV target should have a dedicated origin, and provider credentials must not appear in launch URLs, hosting configuration or public logs. Report a way for playlist or provider content to replace the application code or escape its intended origin boundary.

The Android TV host restricts navigation and its native message bridge to the packaged application origin. Provider and artwork requests use a native resource route because providers may not allow browser CORS requests. That route is not a local network listener and does not grant remote access to the app. It supports HTTP providers by design while retaining HTTPS certificate validation. Report an origin bypass, unintended native command access or credential disclosure privately.

Android's separate management listener accepts private IPv4 and loopback clients. Host values must use a private IPv4 address, `127.0.0.1` or `localhost`, while foreign Origins are rejected. It bounds request sizes, concurrent clients and connection lifetimes. API requests use the shared pairing and authorisation boundary, while only dashboard assets are served directly. The listener and its clients close when the app backgrounds or exits. Report a way to escape those limits, read other packaged app resources or act without the required device credentials.

Vega distribution requires an official SDK project with its own privilege, dependency and update review. The integration kit does not establish package security or device compatibility.

## What is not a vulnerability here

Direct Android releases use the project's permanent signing identity. The separate Google Play package uses an upload key and Play App Signing. Keep private keys and passwords out of source control, public logs and build artifacts. A signature mismatch when replacing an older debug or personally signed build is not itself a vulnerability.

A playlist containing content that the viewer has no right to access is not itself a vulnerability in the player. OpenIPTV ships no channels and sends no analytics. Expected network requests include application assets from the hosting origin, the configured playlist or provider API, programme information, streams and artwork. Native remote access can also serve an authorised device on the local network. Report unexpected destinations or disclosure of private data through any of those paths.

Provider CORS restrictions, mixed content blocking and unsupported codecs are compatibility issues unless the app exposes data or bypasses a security boundary. Do not work around them by disabling TLS certificate checks, exposing the TV's management service to the internet or entering provider credentials into an untrusted proxy.

## Which versions

The latest published release and `master` receive fixes. Older releases are not maintained. Experimental downloads remain subject to the [device acceptance requirements](docs/tv-platforms.md#required-device-acceptance-evidence).

Include the app version, platform, installation route and artifact checksum when available. Remove provider credentials, pairing codes, device keys, serial numbers and private addresses from the initial report. Share sensitive evidence only through the private reporting channel when needed.
