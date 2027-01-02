# Design notes

This guide explains the architecture and interaction contracts behind OpenIPTV. Installation belongs in the [platform guides](tv-platforms.md), while check selection belongs in [testing and measurement](testing.md).

The interface follows Samsung's [Smart TV design guidelines](https://developer.samsung.com/smarttv/design/design-principles.html) and [One UI](https://developer.samsung.com/one-ui/index.html).

Shared control layouts center labels and icons. SVG icons use one scale aware optical alignment token for the bundled font. Button labels inherit the control's line height, so their baseline stays consistent with inputs and across font sizes. The same rule applies to list labels, settings fields and option pickers.

## TV platform identity

Samsung, Android TV, the browser and experimental targets share one application. Platform integration has the following owners.

| Boundary | Owner |
|:--|:--|
| Web target identity, delivery format and HLS preference | `src/services/tvTargets.ts`. |
| Runtime identity and exit | `src/services/tvPlatform.ts`. |
| Remote key translation | `src/hooks/useRemote.ts`. |
| Android networking and player adapters | `src/services/android.ts` and `src/services/androidPlayer.ts`. |
| Native management transport | `src/services/remoteTransport.ts`. |
| Pairing, authorisation and dashboard routing | `src/services/remoteServer.ts`. |

Web packaging adds an explicit target marker, retains the shared classic script and hls.js asset, and removes Samsung bootstrap and socket assets. User agent strings never enable device APIs.

The remote adapter normalises platform keys for the shared handler, capture listeners, held keys and playback drawers. Samsung's AVPlay retains priority when available. Other TV profiles prefer native HLS when it is reported as available, while compatibility repair uses hls.js. The current player's generation guards, native startup recovery and saved positions remain shared.

Android is selected by the native host's `OpenIPTVAndroid` bridge. Its WebView hosts only the packaged application origin and forwards remote keys into the shared handlers. Confirmations explicitly activate their focused button for synthetic Enter events, since those events have no browser default click. Exit sends the native activity command on Android, uses the vendor exit route on a TV and attempts `window.close()` in a browser. When the browser leaves its tab open, the dialog explains manual closure.

The Android player adapter translates Media3 state into the current player event and clock contracts. Session identities reject callbacks from a superseded tune. Native lifecycle messages enter the same visibility and recovery coordinator as DOM visibility changes, so duplicate notifications do not suspend or restore twice. Android does not create an HTML video element over its native video surface. Its network route serves provider and artwork resources through the local app origin, keeps HTTP provider addresses unchanged and retains normal HTTPS certificate checks.

Samsung socket repair remains a Samsung feature. Candidate web packages exclude those assets and never attempt Vite's development relay on a static host. Use the [TV platform guide](tv-platforms.md) for installation and [platform acceptance checks](testing.md#platform-acceptance-evidence) before claiming support.

Direct management uses a shared protocol over a native transport. `remoteTransport.ts` selects Samsung's socket worker or Android's host bridge. `remoteServer.ts` owns pairing, authorisation and routing for both. Responses remain bound to the transport that accepted their request, so a delayed response cannot enter a replacement connection. Android also gives each transport a generation identifier and keeps request IDs unique across foreground sessions.

Android's listener serves only the dashboard and its required assets. It forwards API requests into the WebView rather than implementing another authentication or application state layer. Private IPv4 and loopback peers are accepted, while Host values must use a private IPv4 address, `127.0.0.1` or `localhost`. Foreign Origins and ambiguous HTTP framing are rejected. Client counts, request sizes and connection lifetimes are bounded. The listener closes when the Activity backgrounds, then resumes if still requested. Paired device records remain in the shared app's storage.

Hosted TV applications have no standard incoming socket API. Their platform identity alone cannot enable a management server.

## Native management support

Pairing and dashboard commands use the shared protocol. A platform requires a supported native listener before direct access can be enabled.

| Target | Native route | Limit |
|:--|:--|:--|
| Samsung Tizen | Samsung Network API and the socket worker. | Requires a private IPv4 address and working socket bindings. |
| Android TV | The host listener on port 8976. | Requires the app in the foreground and a private IPv4 network. Validate the transport on the target device. |
| LG webOS | No supported listener. | [LG's developer guidance](https://forum.webostv.developer.lge.com/t/open-http-server/9585) prohibits using the TV as a server. A JavaScript service does not bypass that restriction. |
| Titan OS, VIDAA and VIZIO | No listener in the hosted candidates. | Browser JavaScript cannot accept incoming HTTP connections. A permitted vendor integration is required. |
| Amazon Vega | No listener in the SDK kit. | The SDK integration must provide a permitted native transport. |
| Desktop browser | No production listener. | The development bridge is not bundled as a production relay. |

New management transports require documented vendor APIs and device evidence. Android emulator access uses the [port forwarding instructions](android-development.md#pair-a-browser-with-the-android-app).

## The screen is a stack

| Level | Slot | Current surface |
|:--|:--|:--|
| 1 | Picture | The Live player, always present |
| 2 | Primary | The Live panel or the playback deck |
| 3 | Drawer | Guide, Audio, Subtitles or Details |
| 4 | Modal | Settings, first run or exit |
| 5 | Popup | A confirmation above its modal |

`App.tsx` owns this stack, the tuner and the application mode. It resolves the highest open focus owning surface before rendering the screen. `LiveScreen.tsx` owns the Live picture, Guide and current panel, and it delegates each key to exactly one of those surfaces. Settings, first run, exit and confirmation own their keys in their components. The playback banner and picture state belong to the picture presentation, so neither creates another focus surface.

Choosing a channel closes the panel, the banner appears with the name and holds while the channel tunes, and five seconds after the picture arrives it goes too. A higher surface keeps ownership until it closes, including Guide during its closing transition.

An ordinary channel press commits after two animation frames, which let feedback paint before AVPlay's synchronous calls. Held repeats coalesce until release, with a 450ms fallback for missing release events. A newer selection cancels an older queued commit. Compatibility mode starts its playlist check while stopping the old stream without releasing the decoder. Opening the checked stream still waits for the provider's response because AVPlay must not receive a manifest known to trigger its sequence overflow defect.

Playback controls use the banner's opacity and vertical translation entrance through one shared animation rule, including its duration and easing. Live, Movies and Series use that same rule whether or not the banner was visible. Opening controls never measures or scales individual banner parts.

The navigation menu's painted background and border move through a fixed width pseudo element using the channel panel's transform duration and easing during ordinary channel browsing. Section changes between Live, Movies and Series fade only the content area beside the application menu. The fade boundary follows the menu's collapsed or expanded width and mirrors in RTL. Full screen pages such as Settings, Change Playlist and VOD details fade the whole screen, including the menu. Rail geometry changes without animation during page navigation. Search belongs to each section's browsing header.

Playback information and the banner share opacity and vertical translation animations for their entrance and exit. Dismissal releases accessibility immediately while the report finishes its exit. Information reserves its diagnostic rows before its first native read and samples after the entrance has painted, so synchronous AVPlay queries do not interrupt that animation. It never waits behind a full screen transition mask. Programme Guide uses the same right drawer as audio and subtitles, and opening it from the Live browser leaves that browser stationary underneath. Track selection records the viewer's intent before entering the player, updates accepted native selection flags in the cached track list and prevents synchronous track events from recursively selecting again.

Adaptive startup remains owned by the playback engine. hls.js starts from its automatic estimate without a separate bandwidth probe, then adapts from normal media downloads. The latest measured main stream estimate can seed another tune to the same origin for up to two minutes. Unmeasured, expired and cross origin estimates are ignored, while late events from a previous playback attempt cannot replace the current measurement. This cache holds one estimate in memory and never writes it to disk. Settings presets and remembered renditions use the engine specific selection path. A stream with one rendition cannot offer another resolution.

Adaptive quality changes keep the existing one second information sampling interval. Valid AVPlay resolution event dimensions remain available until current stream metadata catches up, while unsupported payloads fall back to that metadata. Auto framing reapplies after Play, buffer completion and resolution changes, so a first 4:3 Live picture fills the screen before an adaptive upgrade. These operations remain deferred while a native seek owns AVPlay. Resolution, bitrate and sparse track events also queue a fresh track read without reopening the stream. Subtitle names receive bounded discovery retries when they arrive after audio, while current stream selection takes precedence over stale total track flags. Browser codec reporting follows the parsed hls.js buffer formats, and Android publishes its current format metadata after audio, video and track changes. An unsupported optional Samsung metric does not suppress the remaining measurements.

Dynamic range uses the active video track's explicit format or transfer characteristics from Samsung's documented [AVPlay stream information methods](https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/avplay-api.html). Total track information may refine that value only for the active video track index with compatible dimensions and transfer characteristics. Missing metadata is never replaced with the previous sample, a colour primaries value or an undocumented streaming property.

When AVPlay omits a format, playback information can inspect the original HLS multivariant manifest once per playback attempt without delaying playback. The request starts only when diagnostics are sampled, has a five second timeout and is aborted when playback changes. Parsing is limited to 524,288 characters. The original rendition declarations are retained so each sample can match the current dimensions and reported transfer function. Every remaining candidate must declare the same format, including candidates whose metadata is missing. Bandwidth proximity never selects a format. Failed requests and ambiguous or absent declarations leave the engine value or "not reported" visible.

HLS values use a separate "Dynamic range (manifest)" label because declarations do not establish the TV's output mode or prove that it processes an optional enhancement. This also applies to the selected hls.js level in a browser. Following [Apple's HLS authoring specification](https://developer.apple.com/streaming/hls-authoring-specification-for-apple-devices.html), `VIDEO-RANGE` identifies SDR, PQ or HLG, Dolby Vision codec declarations identify that format, and the `cdm4` compatibility brand in `SUPPLEMENTAL-CODECS` advertises HDR10+ metadata. PQ alone does not prove HDR10, and an HEVC Main 10 codec string does not prove HDR10+. Native browser playback without exposed metadata remains "not reported". Genuine HDR fixtures must already contain correctly mastered HDR pixels and metadata because assigning HDR colour tags to SDR pixels cannot create them.

Loading preserves the initial decision to resume a picture or show the browser. It does not reveal navigation or change the Live panel's motion owner while the remembered channel's playlist arrives.

Settings sections and their nested content tabs switch immediately when the surrounding page remains in place. Entering or leaving a full screen Settings detail uses the shared page fade, while Back restores the control and scroll position that opened that detail.

The playlist switcher pauses the current picture and silences its output while it owns the screen. Closing it resumes the same item only if it was playing before the switcher opened. A playlist change stops the old player and defers tuning until Live is entered with the new lineup ready. Each playlist resumes its own saved Live channel, with its first channel as the fallback when no valid remembered channel remains.

Movie and Series details activate buttons through OK or a pointer click. Horizontal arrows retain focus navigation without activating the focused action, including when the episode panel is open.

The management dashboard follows the app language's text direction. Its Smart Remote is an explicit exception because physical key positions, including volume, channel, transport and number buttons, stay fixed in LTR order.

## Live key laws

Only the highest open surface receives input. The table separates channel navigation from the playback actions described in [Samsung's media player guidance](https://developer.samsung.com/smarttv/design/media-player.html). Finite picture arrows preview a seek in ten second steps and open its controls, while poster grids retain spatial arrow movement.

| Surface | Up, Down | Left | Right | OK | Return |
|:--|:--|:--|:--|:--|:--|
| Live picture | Channel | Channel list | Playback deck | Channel list | Clear, then close the app |
| Live picture, failed channel | Channel | Channel list | Playback deck | Retry | Close the app |
| Finite picture | Nothing | Quick seek back | Quick seek forward | Playback deck | Back to the content's own screen |
| Finite picture, failed playback | Nothing | Nothing | Nothing | Playback deck | Back to the content's own screen |
| Playback deck | Seek bar | Move focus | Move focus | Activate | Close the deck |
| Panel channel list | The highlight | Categories | Watch | Watch | Back to the picture |

Failed Live playback retains channel navigation. Return closes the active surface back to its origin and offers app exit only when no surface remains. Physical Play, Pause, Stop, Rewind, Fast Forward, Previous and Next retain their playback meaning on every surface.

`tests/keyLaws.test.tsx` holds the Live and finite picture contracts, while the surface ownership tests pin the delegation boundary.

## Seeking where it can be honest

Expose seeking only when the engine reports a usable range. Some providers advertise unreliable Live windows, so the interface must not infer a timeline from playlist metadata alone.

**Remote directions preview a seek without moving playback.** Movies, Series episodes and seekable Live TV confirm the selected target with OK, then share one controller queue with at most one move active and one latest confirmed replacement waiting. Opening finite controls with Left or Right previews the first target. Moving focus retains the preview, while closing the controls discards an unconfirmed target. A confirmed target remains visible until it lands and survives closing or reopening the controls. Return closes the controls on its first press without changing playback intent. OK on the seek bar toggles Play and Pause only at the current position when no seek is pending. Physical Play and Pause remain available during loading.

Each accepted seek requests playback, including when the viewer was previously paused. A later Pause takes priority through debouncing, preparation and any queued replacement. Readiness events cannot override that choice. Loading keeps the controls available and lets the viewer close and reopen them without cancelling the target.

Touch and mouse scrubbing retain a local draft until pointer release submits it through the same settle period. Pointer cancellation discards only that draft. During a drag, metadata and transport controls dim using the existing opacity motion tokens. The seek track is eight pixels high, growing to fourteen pixels while focused or hovered. A muted accent tail, the destination pointer and its time label retain an accepted target even after focus leaves the timeline. An outlined marker stays at the confirmed loading target while the viewer previews another position, then disappears when that request finishes or the preview returns to it. A solid grey marker follows the actual playhead. Their linear movement transitions work in either reading direction and stop under reduced motion.

Held seeking accepts at most one movement every 100ms and accelerates by elapsed time. A continuous curve keeps ten second steps for 1350ms, then approaches a 190 second step with a 1450ms exponential time constant. Release or reversal restores the smallest step. AVPlay configures a saved finite position in IDLE before asynchronous preparation, then waits for the native clock before restoring tracks or applying Pause. Finite seek targets stay below the exclusive duration boundary.

The curve fits YouTube TV preview measurements taken in the existing Microsoft Edge tab on 16 December 2026, using a video lasting 3 hours, 50 minutes and 58 seconds. Two input streams with repeats every 20ms and 30ms produced 134 captured movements, with median movement intervals of 102.9ms and 103.4ms respectively. Both stayed at ten seconds before their first accelerated movement of 22 seconds near 1450ms. Later samples reached 80 seconds near 2067ms, 136 seconds near 3097ms and 188 seconds near 8279ms. The fitted curve differs from those displayed whole second movements by at most one second. These parameters describe that video and viewport.

At a slower 120ms input cadence, YouTube TV delayed its first 22 second movement until 1931ms. OpenIPTV retains elapsed time acceleration for slower remotes. YouTube TV also retained acceleration across a brief release and new press roughly 260ms apart, while a 363ms input gap reset the step to ten seconds. OpenIPTV retains its immediate reset on release or reversal. No measured preview was confirmed. The video was restored to its original paused position before temporary instrumentation was removed.

Audio and Subtitles always keep their places in playback controls and become disabled when no tracks are available. Accepted choices, including subtitle Off and Automatic, belong to the playlist and playback item and are restored by normalized track identity. The bounded choice cache writes during idle time and flushes when playback stops or the page hides. Removing a playlist or resetting personal data clears its choices. With Bottom placement, open controls own the subtitle layer and CSS anchors its bottom above the complete panel, including its hints, without a fixed height estimate or animation frame measurements. Closing controls restores the normal safe area position. Top placement stays near the upper safe edge regardless of the controls. Compact recovery feedback beside the clock contains only a spinner with an accessible label.

Subtitle appearance is a global preference, separate from item specific track choices. Its closed set of sizes, colours, backgrounds and positions is shared by TV Settings, remote validation and the phone option metadata. The normal subtitle layer renders both actual text cues and the illustrative samples. Captions can occupy up to 80% of the TV viewport width, while the inline Settings sample uses the same proportion of its own image. Provider line breaks stay intact, and long words wrap within the available width. Subtitle lines use a 1.05 line height. Both positions use the shared TV safe area tokens, which provide a 48px screen inset at the selected top or bottom edge and a minimum 48px inset at the left and right edges. Open controls continue lifting Bottom subtitles above the deck. Dark preserves the previous background, Translucent reduces its opacity, and None uses a thin translucent outline without a box. Defaults and Reset appearance use Large white text with no background at the Bottom position. Medium retains the previous subtitle text size. Bitmap subtitles and captions already included in the video retain their original appearance.

TV subtitle Settings include an inline scene card and a full screen image preview. The entire inline card is one focusable control with an integrated Preview action at the lower trailing corner. Its frame is 8px thick with 10px corners. Padding around the Preview label matches the frame thickness. The frame and attached action share the page's tonal button fill and focus colours. The card retains its original height. Its sample overrides the safe area tokens with a 24px inset on every edge, so Top and Bottom retain equal margins. Both previews use the same bundled still and subtitle preferences. Preview belongs to the modal surface stack, preserves Settings and its focused card, and never calls the playback controller or creates a video element. Opening or closing it cannot request a tune, stop, seek or restore. The Subtitles drawer offers Appearance even when Off is selected, while Back returns to the shortcut without changing the track. Phone management exposes the same appearance controls and reset action without either preview.

Clock stores `always`, `menus` or `off`. Existing On migrates to With menus, while existing Off remains Off. Always includes the quiet Live and finite playback picture, and full screen Settings still cover the clock. The clock and compact recovery feedback share a group that slides beside playback drawers using their width and transition tokens. The group starts moving when the drawer starts opening or closing, using the same duration and easing. The drawer retains input ownership until it has fully exited. In RTL, the group already sits on the opposite edge. Older phone clients can continue sending the Boolean clock command, where true selects With menus and false selects Off.

Playback drawers use their list inset once, without adding a second gap beneath the header divider. The quality drawer shows a queued choice hint only while a selection is waiting for playback to resume.

Track restoration waits until playback begins because AVPlay may reject a choice in READY or reset it on Play. Each engine opening forces the saved choices once after that boundary, including when metadata claims they are already selected. Later track reports restore choices that become available after startup. Subtitle Off explicitly silences output because Samsung may omit selection flags from its track metadata.

On Samsung, changing tracks after Pause can restart decoding while AVPlay continues reporting PAUSED. The shared controller therefore queues manual and saved choices while paused, buffering, hidden or seeking. Only the latest choice in each group survives, and matching uses the current track list when playback resumes. A queued row displays a Play icon without changing the decoder's actual selection.

Known audio, subtitle and quality options remain available while a finite Samsung seek reopens its decoder. Empty preparation snapshots retain the current item's metadata, and selections can apply against the new engine data only after the final seek settles. A new item or Stop clears that metadata, while completed discovery may replace it with an empty list.

Activating the selected track row leaves the cue and decoder unchanged while keeping the row focusable. Automatic and its matching explicit language remain separate choices even when they use the same engine track. Off can still override Automatic when its language is unavailable.

Metadata updates cannot apply saved choices against a Pause request. The player also blocks track commands and automatic audio fallback while the controller disallows changes. Disabling changes cancels native track switches still waiting behind a seek. Explicit Pause reaches AVPlay even when its reported state already says PAUSED.

Returning to an already paused session leaves its decoder suspended until Play. Recovery actions also wait rather than reopening paused playback. Play requested during buffering remains pending until the engine can resume, while a later Pause cancels that request. A committed seek still requests playback as described in the seeking policy.

Track drawers share complete offline IANA language names with ISO 639-2 bibliographic and terminology aliases. The lookup covers the current ISO 639-3 languages and includes registered regional, script and legacy tags. English reference names and an explicit comparison order keep presentation consistent across TV runtimes without relying on Intl.DisplayNames. Native indices and saved identities are unchanged, while provider qualifiers such as Forced, SDH and Original remain visible. The development command `node scripts/language-registry.mjs` regenerates the lookup from the sources recorded in its licence notice.

Audio and subtitle selection remain independent, with one selected row per drawer. Automatic and its corresponding manual subtitle row cannot both be checked. Otherwise identical labels receive numeric suffixes, while saved choices include the existing unique track id when a metadata identity repeats. Restoration does not guess when a legacy duplicate choice is ambiguous or the saved duplicate is absent. Applying another subtitle clears the previous cue and its expiry timer before the replacement cue arrives.

Some Samsung Matroska streams expose text tracks without either language or name. For those finite `.mkv` and `.webm` sources, the player requests at most the first 256 KiB with a five second deadline, cancelling the reader even if the server ignores Range. Complete Matroska subtitle entries supplement missing display metadata when their count and subtitle ordinals match the native list. Samsung's global selection indices are independent of Matroska track numbers, so `TEXT.track_num` matches the subtitle order while the selection indices remain unchanged. A single subtitle is unambiguous without an ordinal. The last successful header remains cached across seeks of the same source, while changing playback aborts pending work. CORS failures, inaccessible headers, ambiguous matches and metadata outside the bounded header leave the existing fallback labels intact. This lookup never selects a track or reopens playback.

Some Samsung firmware lists an MP4 timed text track (`tx3g`), accepts its selection and then reports no cues: a UA85CU8000 on Tizen 9.0 sent one cue as the file opened and none afterwards. For finite `.mp4`, `.m4v` and `.mov` sources the app therefore attempts to read the selected track from the file. It walks the top level boxes by ranged reads to find `moov`, reads that header whole up to 24 MiB, and takes each line's time, offset and size from the sample tables, including leading edit list delays. Sample table expansion shares a budget of 100,000 samples across the file's text tracks, and each sample read is capped at 512 KiB. Unsupported text formats retain their container ordinals, so the feed never guesses a different track when the selected one is unavailable. Lines are fetched four at a time, nearest first, sharing a ranged read when they sit within 32 KiB of each other. The feed follows AVPlay's clock every 250 ms and explicitly clears its cues when that clock leaves a sample, so pause and buffering cannot expire a cue early. The header is requested as soon as AVPlay reports a text track, since AVPlay opens a file with its first text track already selected and the viewer may never choose it. Native cue reports remain available until the feed displays its first decoded cue and become available again if it stops. The first response must support Range, and a server that ignores it receives no further requests. Rejected responses are cancelled. Three failed reads in a row stop the feed and clear its last cue.

**Live television seeks only inside the deck.** The deck opens on Right whether or not the channel has a DVR range, so the key never changes meaning because of a range the viewer cannot see. When a real window exists the deck carries a timeline with the oldest available programme time on the left, and while playback is behind, a focusable Go live action sits in the controls row. Left and Right clamp at the timeline boundaries without changing focus. Down enters the controls row, where Go live remains available through ordinary navigation. Ordinary Live has no timeline: pausing it shows the persistent paused state, and Play retunes to the current edge rather than resuming from a position the broadcast has left behind. On a DVR window pause holds position and Play resumes in place.

**Pause that does not exist is not faked.** When an engine exposes no legal pause, the deck omits the action and a physical Pause request answers with a compact Pause unavailable notice, rather than tearing down the decoder to simulate one.

Pause requested during loading remains the viewer's intent when readiness arrives before the engine permits the command. The existing clock sampling retries that pending Pause once the engine can accept it. A new item or a later Play action cancels the deferred request.

The player detects a stalled playhead while playback is expected to advance and reports it through the automatic retry path. Intentional pauses do not trigger recovery.

Choosing the channel that is already playing dismisses the list without restarting the stream.

## The picture reports on the picture, the banner reports on the channel

The central overlay reports connecting, slow connection, paused or failed playback in words. The bottom banner identifies the channel and its list position, with key hints below it.

All picture states update one mounted surface so automatic retries do not flash between separate cards. Faults must persist for half a second before appearing.

Error banners keep the reason and content name, while their key guides own action instructions such as Retry and Return.

### M3U programme guides

The Live Guide reads up to four HTTP(S) XMLTV addresses declared by `url-tvg` or `x-tvg-url`. Channel attributes override the playlist header, while relative guide addresses resolve against the saved playlist address. Matching prefers the original `tvg-id` across feeds, then the guide's display names against `tvg-name` and the channel's displayed name. Name matching accepts case differences and space or underscore variants without changing any displayed text. The first feed with an equally ranked match takes precedence. Header and channel `tvg-shift` values specify hours and accept fractional values. XMLTV entries are not catchup targets.

The app starts a worker when playback or Guide needs schedule data. The header hint `m3uautoload="1"` also preloads up to four guide sources while Live is active. The worker detects plain UTF-8 XMLTV, gzip and XZ by content. It streams XML without building a DOM and limits downloaded and decoded data to 64 MiB each per feed. Time shifts apply before the worker selects up to 20 current and upcoming entries per matching channel within two days.

Each index retains up to 1,024 schedules and prioritises the requested channel. Selecting a channel omitted by that bound rebuilds the index with its schedule prioritised. Up to four source indices are shared across channel changes for five minutes, then refreshed when needed. Switching playlists discards them. Feed failures preserve available schedules while unresolved channels remain retryable.

## Update notices and changelogs

Ignore update dismisses the current notification and persists that release version without removing the Settings dot. Launch checks and cached announcements suppress that version only, while a later release can notify normally. Later closes the current message without changing future launch notifications.

Updates shows one View Changelog action for an available release and a compact information action beside the installed version. Both open the same bounded reading dialog, which owns remote scrolling and restores focus to its opener when closed. The installed release notes are extracted from CHANGELOG.md during the build with the existing update manifest parser, so they remain available offline without bundling release history or adding a network request.

## Nothing has to be waited out, and nothing waits for you

One Return press clears the picture's transient overlays. Timers apply only when the viewer does not dismiss them.

| | Waits | Why |
|:--|:--|:--|
| The banner announcing a channel | 8s | Read, not operated, by somebody who may read slowly |
| The banner's buttons | 5s | What the media player guidance fixes for controls |
| A message | 4s | The popup guidance says three, and this is a sentence |
| A dialled number | 2s | Long enough to find three digits on a remote. OK ends it, RETURN abandons it |
| The channel list | 15s | A menu that closes while somebody is deciding reads as an interruption |
| Channel up and down before tuning | 0.45s | So holding the key changes channel once, not thirty times |
| The rail before the channel column follows it | 0.15s | So walking past a category never builds it |
| A failed channel before trying again | 4s, 8s, 15s | Then it stops, rather than retrying all night |
| A frozen picture before it counts as broken | 12s | A bad connection can stall for ten and recover |

A broken channel stays inside the Live picture presentation. It takes no focus and blocks no keys, so pressing down to try the next one works exactly as it does when the picture is fine.

## Startup playlists

Content & playlists exposes one persisted startup preference. It restores the last active playlist by default, can ask when at least two playlists exist, or can select a specific saved playlist. Choosing a startup preference does not activate a playlist in the current session. Removing its selected playlist resets a specific preference to the default in the same settings update. Settings hydration and playlist replacement also discard a specific preference whose playlist no longer exists.

The launch decision is session state in `stores/startup`, separate from the persisted preference. `App` resolves it before mounting the application and its Live, VOD or playback hooks, so the chooser does not contact a provider or warm a hidden catalogue. Choosing a playlist seeds the normal application launch, which retains remembered section and channel resume behavior. An explicit activation from a paired phone resolves the same gate and records that activation has already started, so mounting the application cannot load the provider twice. Remote access remains owned above the gate so a phone activation cannot close the socket carrying its response.

Startup and ordinary switching share `PlaylistShortcut`, including search, pagination, bounded row rendering and directional focus. Rows are open actions with a playlist avatar, name, metadata and directional chevron. They have no radio controls or status badges. The current or last active playlist is identified once beneath the introduction, while the ordinary switcher's current row also exposes `aria-current` to assistive technology. Selecting a playlist dismisses either page. Selecting the already active playlist in the ordinary switcher closes it without loading again. The ordinary switcher keeps its Back button and a header action that opens Saved playlists directly. Startup omits both actions and their reserved space. Return at startup opens the exit confirmation without selecting or loading a playlist. No saved playlists opens onboarding, while Always ask launches a single saved playlist directly. Returning from standby does not create a new launch decision.

Both playlist pages reuse the Settings fade through `usePageTransition` and the shared transition shade, including its reduced motion behavior and completion fallback. The ordinary switcher defers dismissal and activation until the outgoing fade finishes. Startup holds its chooser until the exit animation finishes, even when a paired phone resolves the launch decision. It then mounts the application, so a local choice cannot start loading or playback behind the animation.

An intentional playlist switch keeps the outgoing transition owner through the handoff to the selected playlist. Unexpected owner changes still cancel stale transitions. The transition reveals the destination as soon as its shell is mounted, without waiting for provider requests. A slow provider shows the existing loading message and spinner instead of an opaque transition shade. Side navigation stays static while loading and remembered channel positioning finish, then regains its normal motion after the restored layout has painted. Failed loads retain the existing recovery screen.

## The panel

The Live picture is the home of the current screen, and the panel is the primary surface opened from it. `LiveScreen.tsx` owns both surfaces and gives the panel every focus key while it is active. The panel contains a category rail and a channel list, with the key guide beneath them.

- A Search control matching the category column's usable width sits above the list headings. The application menu holds the available content sections, the optional playlist shortcut and Settings.
- **The rail**: Favourites first while there is something in it, then the playlist's own
  categories, under a subheader saying how many there are. The row appears with the first
  favourite and goes with the last, and the green key corrects the highlight as it does, so
  adding a favourite never moves the viewer out of the category they are reading. Rows are two
  lines tall, because a group title in two scripts cannot be truncated: an ellipsis removes the
  logical end of the string, which is the visual beginning of the right to left half, and what
  survives is the middle of a word.
- **The channels** in the category the rail is showing, headed by that category's name and its
  count, with a hairline divider between the two columns. Channel numbers are left aligned in a
  column as wide as the playlist's largest number, so the names line up whether there are nine
  channels or twelve thousand.

Up from the first row of either Live list reaches Search, while Down returns to that list. The Search button matches the category rows. Opening Search expands the input across both result columns while preserving the control height and space before the headings. Left and Right retain the existing movement between categories and channels. Search results use a separate category cursor, so moving through matching categories never changes the content matches beside them.

Long lists use thin overlay scroll indicators in the existing edge space without changing row widths, grid columns or padding. Thumb position and size update together without an independent transform animation that can overshoot the correct position.
Fresh Live category presses update the channel column on keydown without waiting for release. Holding Up or Down gradually increases the movement through category, content, search result and episode lists. Holding the same direction for five seconds jumps once to the current section's boundary, with Up selecting its first item and Down selecting its last. Readable summaries and option lists share that rule. Fresh presses still move one item or grid row, while releasing a key, changing direction or changing lists resets acceleration. Repeats are rate limited, and held movement stops at list boundaries rather than opening adjacent controls or the keyboard. The Live channel column refreshes at most once every 150ms, measured from its last applied category. Category and channel cursor changes commit together, and category browsing never tunes a channel.

The content browsers share remote colour key shortcuts. A short Red press hides or shows the focused provider category or Live channel. Its guide label is simply Hide or Show. Holding Red reveals or conceals hidden entries as an unadvertised shortcut, while newly hidden rows remain available until then so their visibility can be restored immediately. Green adds or removes the focused channel, Movie or Series from Favourites. Blue opens or focuses Search in content browsers, while Yellow retains Settings. Movie and Series information pages omit the Search action and its footer hint. Synthetic category filters cannot be hidden. Footer guides use monochrome key badges in one compact row. Ordinary OK actions are labelled Select. Guides omit routine focus movement and retain directional hints when arrows perform a specific action, including seeking or reordering. Concise labels retain the app's text scale, while unusually narrow layouts truncate labels with their full text retained in the document. Plain text labels also retain their full text in pointer tooltips.

Focus and selection are drawn differently, because the guidelines treat them as different
states: the row the cursor is on inverts to a solid light fill only in the pane that holds the
remote, and the category being shown is marked with a bar instead.

## Searching

Live Search places one query field above two result columns. Matching categories occupy the category column, while matching channels occupy the content column. Each column has its own heading, count and empty response, so rows do not need repeated type labels. Result counts appear only in the column headings. Category matching uses the visible effective lineup without widening a channel name match to every channel in its group. Selecting a category closes search and opens that category without starting playback. Search inputs use the shared Search label as their placeholder in the selected app language. Opening Search requests the TV keyboard. Once it closes, restoring field focus keeps it closed until OK or a pointer activation starts editing.

TV ports separate remote focus from text editing through `TextInput`. An ordinary field remains read only until OK, Enter or a pointer activation starts editing. The platform keyboard then owns caret movement and typed characters. Done or Enter ends editing, while Back cancels it. The shared capture handler consumes those keys before a surrounding form or screen can act on them. Password visibility keeps a circular button. Search clear actions reuse the playlist switcher's compact text button, whose neutral background appears when the button itself is focused.

Search is the exception because entering its query field requests editing immediately. TV queries remain drafts until Done or Enter submits them, while keyboard dismissal leaves the applied query unchanged. Desktop Live search still waits 150ms after the last keystroke. Each result column retains at most 300 matches, with prefix matches before substring matches. Horizontal arrows move between the result columns, and Up from their first result returns to the query field. Column order follows the app language's direction.

Android reports native text ownership only for an editable field. Its host explicitly opens or hides the IME when ownership changes and maps editor confirmation actions into the shared Done key. IME visibility changes cancel editing when the viewer dismisses the keyboard without confirming. Backgrounding the Activity also ends editing without submitting Search.

Choosing a result takes the rail to that channel's category, exactly as dialling a number does.
Otherwise channel up and down would walk a category the playing channel is not in, and leaving
the search would land the viewer somewhere unrelated to what they are watching.

## Launching

The initial render uses persisted state to restore the remembered channel without showing the navigation panel. If that channel is absent from the loaded playlist, the channel list opens so the viewer can select another.

Launch uses the cached playlist without an unconditional network fetch. Expired cache entries refresh in idle time behind the picture. An unchanged response avoids parsing and storage writes. Settings provides an explicit Refresh action.

## Phone setup on the local network

Typing a playlist address with a television remote is the hardest part of first use, so the TV welcome screen offers the same task on a phone without removing the original path. A vertical divider keeps the manual form on the left and gives the QR code and pairing instructions the right side. The manual form remains complete and usable when local networking is unavailable. Desktop browsers show only the centred manual form because a browser cannot listen for connections from another device.

The television serves the remote interface itself on its private address through a native transport. Samsung uses a dedicated WebAssembly socket, while Android owns a native HTTP listener. `services/deviceAccess` creates expiring pairing sessions and stores one credential verifier per authorised device. The remote device sends typed commands through `services/remoteProtocol`, and the existing stores remain the only source of playlist and settings state.

The entry page loads Samsung's product API library before the application script. Samsung resolves `$WEBAPIS` to its system library, while desktop browsers receive an empty local fallback at that address. The production bundle is a deferred classic IIFE because the widget filesystem can omit the JavaScript MIME type required by module scripts. Application imports, including VOD, are bundled together. The separate hls.js UMD asset loads only on the browser playback path, with one shared request, a bounded wait and retry after failure. Development keeps native module imports. A missing or throwing Network API becomes an unavailable server state with an error notification. The device action stays mounted during restart, so focus remains on it until the viewer moves elsewhere. Restart completion never moves focus back.

This is local HTTP on a trusted home network. There is no account, hosted relay, analytics request or cloud copy of playlist addresses. OpenIPTV must be running and both devices must be able to reach each other. Browser storage belongs to the television address, so a changed address requires pairing again.

Ordinary snapshots redact credential parameters from M3U addresses. Opening a saved M3U editor requests its complete address through an authenticated query bound to the playlist source version. The response and draft remain local to that paired editing session, while closing the editor or losing authorisation discards them. Address editing waits for that response, but a name change can still preserve the saved source without resubmitting its redacted address. Both replacement and preservation commands retain the original source version so another device's newer source cannot be overwritten.

The management socket and compatibility socket have separate owners. Samsung's management worker binds only to the reported private address and serves fixed phone assets plus versioned API routes. Android accepts private IPv4 and loopback clients through its own listener, while it forwards API routes to the same shared authorisation code. The compatibility worker remains loopback only and cannot serve management data.

### Paired phone lineup management

An ordinary remote snapshot contains only the active lineup identifier, readiness and lineup revision. It never contains a category or channel catalogue. The phone requests one page with 50 items by default, while the protocol rejects a limit above 100 and the interface retains at most 100 rows after explicit page loading.

Every page cursor binds its playlist, lineup revision, scope, category, search text and hidden inclusion. A television edit or authoritative refresh makes an older cursor conflict before any rows return. The server returns the current lineup revision with a fresh bounded snapshot, then the phone discards its held rows and loads page one without replaying a mutation.

Phone mutations carry a request identifier and the current lineup revision. `services/lineupProtocol` validates exact shapes, Unicode length, playlist identifier ownership and placement anchors, then resolves opaque channel identifiers to complete `ChannelRef` values. Every accepted television and phone mutation ends at the owning playlist controller's `applyLineupMutation`, so protocol, server and static web code contain no sibling overlay implementation.

The protocol remembers 64 completed mutation results and shares an active promise for simultaneous retries. A repeated request identifier receives its first result without another write or revision increment. Ordinary remote snapshot revision remains independent because it owns settings and playlist commands, while lineup revision owns catalogue and personalisation consistency.

The phone exposes provider categories, unavailable records, provider, alphabetical, number and custom order, visibility, retry and paged anchor search. Custom categories and membership editing remain hidden until channel membership management is complete. Provider text is escaped and inherits the app language's direction. Lineup responses omit source fingerprints, provider credentials and playback addresses.

Playlists no longer need to be the active one before the phone manages them. `stores/lineup` keeps one controller per playlist and source version behind three role leases for playback, television settings and the paired phone. A management lease shares the playback engine when the playlist is active and prepares its own when it is not, so an inactive playlist edits against its own catalogue, personalisation and revision while the active lineup stays untouched. `services/lineupManagement` acquires and releases those leases, fences every bound operation by playlist id and source version, and shares one cold provider read between concurrent views. The remote protocol resolves each query and mutation against the requesting playlist inside a serial queue, deduplicates finished request identifiers before queueing, and reports only the active playlist summary in ordinary snapshots. The phone keeps a separate owner, source version and query signature for its content view, so an unrelated snapshot cannot move its revision, editor or page state, and its first revision conflict performs the existing single reload.

## Xtream VOD experience

### Provider accounts

An Xtream source stores the server, username, password, and preferred live output as typed fields. `services/xtream` is the only boundary that constructs Player API and media addresses. Credentials remain in local settings because the protocol requires them for every request, while cache keys, item identities, diagnostics, errors, remote state snapshots, and fixture responses exclude them. A valid provider `direct_source` is used before a generated media address.

Generated playback addresses preserve the configured server path. An advertised server is retained only as a fallback, while malformed advertisements cannot reject an authenticated account. Cached Live addresses are repaired in memory before catalogue adoption without a network request. The recovery coordinator tries one alternate upstream for an eligible connection failure, then diagnoses, applies HTTP fallback and retries against that upstream without changing the target identity. Terminal refusals follow the selected recovery policy, while missing movie or episode extensions remain absent.

Movie and episode playback addresses use an existing session when available, otherwise the saved provider address and credentials. Address construction does not wait for authentication or a background catalogue refresh, so cached detail actions enter ordinary playback and failure recovery even when the API cannot respond.

### Browsing and search

Movies and Series are opaque full screen modes beside Live. Entering either mode stops playback and releases the decoder, while returning to Live retunes the remembered channel through the ordinary playback controller. App owns the mode and screen stack, `VodScreen` owns the VOD surface, and `useVodNavigation` owns independent Movie and Series positions.

The category rail begins with a full width Search control aligned with the content toolbar. The rows begin with Continue watching when it has resolved progress, Favourites when it has saved parent items and All. A text only Categories heading with a subdued provider category count and a rule above it sits immediately before the provider categories. The smaller caption typography and outdented label distinguish the heading from interactive rows. Live and Search column headings share this treatment. The heading occupies one virtual row without becoming a focus target, while category buttons use that same measured row height. Search entries and inputs share their height, icon size and label typography. The Sort action uses the shared tonal pill button styling, while its dropdown entries retain their menu row shape. Focus selects a category immediately, catalogue replacement settles after 150 milliseconds, and poster requests begin 120 milliseconds later. The poster window owns wheel scrolling, including partially visible rows, while remote input moves the selected item. Focusing a poster never adds native scrolling to the window transform. Sorted catalogue snapshots change with provider data, personal overlays, locale or the selected sort rather than rebuilding during cursor movement.

The grid error screen hides Sort and closes an open sort popup. Cached grids keep Sort while background refreshes fail because their available results remain usable.

Down preserves the current grid column when that cell exists in the target row. A shorter final row clamps to its last title. Down on that final row does not move sideways. Returning from a search result's details retains both the search cursor and the category return location, so the following Back leaves Search.

Category badges count provider titles in their exact normalized category rather than episodes, without applying hidden or personal view filters. A successful category frame is preferred, followed by a valid provider total and then an explicitly loaded complete index. Counts are reused only within the same playlist and source version. An initial empty index does not qualify as loaded, so unknown counts remain blank. Badge rendering does not start catalogue requests, read additional disk data or persist count records because those operations would delay navigation solely to populate badges.

Movie and Series search submits when Search is activated or Enter is pressed in its input. Typing edits the draft without applying it or starting a search request. Previous results remain tied to their submitted query until the next submission, with a notice when the draft differs. The field and button share one height within a bounded toolbar centered in the available page area. Search has distinct prompt, loading, empty and error responses, while result counts stay hidden until a completed search. Down reaches Retry from either search control, and Up returns to the control that led there. Retrying preserves the query and focuses Search without reopening the keyboard. Ranked names that begin with the query precede names that contain it, and the grid retains at most 300 matches. Back restores the exact category or search result origin, including the submitted query and any unsent draft.

Submitted Movie and Series searches show matching provider categories beside the content grid, with one shared search bar above both columns. Category names and titles are matched independently, and each result type retains at most 300 matches. Column headings identify categories and Movies or Series without adding type badges to every result. Category matches remain available while title search loads or fails. Selecting a category opens its normal catalogue without opening details or starting playback. Left from the first content column reaches matching categories, Right returns to the content grid, and Up from the first category returns to the query field.

Live, Movie and Series Search use the same centered status layout before a query and when neither result column has matches. Empty column headings and counts are absent in those states. A completed query with no matches names the query and offers another search without inferring that the provider catalogue is empty. When just one column has results, the empty column uses a compact message aligned below its heading. The current category uses the same accent marker across all section browsers, while the white focus highlight identifies the row receiving input. The virtual remote preserves remote navigation mode while keeping the mouse pointer visible over its controls.

Complete Live, Movie and Series indexes normalize each provider record as the response arrives, rather than retaining the whole raw payload. The raw response is limited to 128 MiB. Retained Movie and Series records share a 12 MiB budget, while Live channels have a separate 32 MiB budget because each normalized channel keeps its complete playback and fallback addresses. A single record is also bounded. Parsing yields between short work slices, and complete index requests have a bounded two minute timeout. A valid Live response other than an array still means the account has no Live channels. Category and detail request limits remain unchanged. An index that exceeds these limits fails without publishing partial results.

Movie and Series category sorting uses the durable personal lineup order shared by the grid, television Content settings and paired management. Alphabetical, rating and release year comparisons therefore use one ordering implementation, while custom placements retain their saved identity order. Grid changes call the same revision bound mutation API as Content settings. Continue watching always uses the newest watch timestamp first, independently of provider category preferences.

Held navigation keeps idle category and artwork preparation deferred even when a key repeat gap crosses the normal settling deadline. Key release, direction changes and reaching the five second boundary jump end that held activity. A missing release expires after 900 milliseconds without input, so background preparation cannot remain blocked indefinitely.

### Native browser playback

Samsung movies and episodes start on AVPlay. If its playhead has not moved within five seconds, AVPlay reports a failure other than an HTTP refusal before the first picture, or two refills interrupt playback within a minute, recovery releases AVPlay and opens the same address and position in a native video element. The playhead is the evidence because AVPlay can reopen a file repeatedly without reporting a fault. An unencrypted MP4 that still carries `pssh` boxes does this on a 2024 S95D. Pauses, seeks and refills around them do not count, and an alternate provider address still takes priority after a reported connection failure. A title that played in the video element starts there next time, with episodes sharing the choice of their series, until the video element fails to start it. An unsuccessful video start returns delayed retries to AVPlay. The video element uses ordinary media loading without a CORS probe, so some embedded tracks may be unavailable. Live TV and catch-up never switch.

#### Loopback delivery for Samsung films

Samsung MP4, MOV and MKV titles reach both players through `services/streamBooster`, which hands the file to a worker with its own loopback socket. This is separate from compatibility mode, which remains opt in and serves only live playlists. The worker keeps one request open to the provider, asks again from the byte it reached when the pace falls well below the best that request managed, and holds at most about 48 MB ahead. Any failure before playback gives the player the original address.

Measured on a 2024 S95D, the browser starts no new request while AVPlay or the video element seeks, including requests from workers and to unrelated hosts. Each waited about 30 seconds, until the player gave up. Streams and sockets already open continued. Connecting a new socket was held up too, and blocked the worker that asked. The worker therefore fetches plain HTTP over connections made ahead of time by a second worker. HTTPS, or a name that cannot be resolved, falls back to `fetch` and keeps that limitation.

When the index at the front of an MP4 contains `pssh` boxes but no encrypted track, those boxes are renamed to `free` as they pass, so AVPlay accepts the file. Files with an encrypted track are passed through unchanged, and an index at the end of the file is not inspected.

Browser native playback requests anonymous CORS access because cross origin media otherwise hides embedded text tracks. A startup access failure retries once without CORS so providers that permit ordinary video playback can still play. Native track discovery refreshes at metadata, data readiness, canplay and playing events, rebinding listeners if the browser replaces its track lists. Browsers may still omit embedded tracks for unsupported containers or codecs. Playback information identifies native file playback separately from native HLS.

### Stream quality

Stream Quality provides Adaptive, Highest and Lowest defaults in television and remote Settings. The playback drawer contains Use Settings above a divider, followed only by the renditions offered by the current stream. Choosing a rendition remembers it for that channel, movie or episode, while Use Settings clears the override. These choices share the bounded playback preference store with audio and subtitle identities. Stored entries contain opaque item keys and quality descriptors without media addresses or credentials.

Browser HLS and Android Media3 use 5 Mbps as an initial network throughput estimate. Browser playback first reuses a recent measured estimate from the same source origin, and normal media downloads provide later measurements without a separate startup probe. Samsung AVPlay instead accepts an initial stream bitrate, which is set to 2.5 Mbps. Adaptive playback can subsequently move in either direction.

hls.js applies the initial quality policy before starting media downloads and disables automatic level selection for fixed choices. Media3 uses its supported bitrate flags or a concrete video track override. AVPlay locks a fixed choice through an exact bitrate range before preparation, which can require another preparation after the engine exposes its renditions. Choices made during startup update the current opening attempt as soon as its decoder can accept them. Audio, subtitle and quality menus depend on available metadata rather than the first picture.

A quality change during playback prepares one replacement while the current player continues. Returning from a fixed rendition to Adaptive follows the same path, so previously buffered low quality does not have to drain first. The replacement aligns to the finite position or Live DVR distance before handover, using programme timestamps when both browser players expose them. A newer selection, pause or source change cancels the pending replacement. Failed preparation or its 15 second deadline releases the candidate without stopping the current stream.

Browser handovers prepare a muted video element, while Media3 prepares a muted ExoPlayer. Samsung uses [AVPlayStore parallel prebuffering](https://developer.samsung.com/smarttv/develop/api-references/samsung-product-api-references/avplaystore-api.html) and PREBUFFER_MODE when available. The native replacement pool retains at most two instances. Firmware without AVPlayStore retains the serial preparation fallback, which can interrupt playback. The short overlap consumes additional bandwidth and decoder memory, so actual handover smoothness requires device evidence. Native operations wait for an active confirmed seek to finish, while callbacks retain their preparation attempt ownership.

Quality discovery runs independently of opening the drawer. The Quality button remains disabled until a usable rendition is known. Engine metadata takes priority, with a bounded HLS metadata read when needed. Distinct resolutions omit bitrate labels, while duplicate resolutions and offers without dimensions show Mbps when available. A missing saved resolution falls back to the Settings policy. Native browser HLS reads available variants without loading hls.js, which is only needed when a concrete choice requires the MediaSource path.

When the compact Live EPG card is visible, a sliders button replaces the separate Quality, Audio and Subtitles buttons. Its side menu retains their icons and availability. Back from a picker restores that menu entry before returning to the deck. Without the card, the three actions remain directly accessible. The Live trailing control area reserves the card height while programme data is absent. Both programme rows show their available time windows, and the current programme has brighter text in both the card and Guide list.

### App language modules

Language catalogues, supported locale metadata and cached formatting helpers live under `src/locales/`. English and Persian have their own catalogues alongside the other languages. The catalogue index retains the shared fallback aliases, while `src/services/locale.ts` exposes the existing translation API without embedding language content or locale codes.

### Playback ownership and recovery

A finite target owns the decoder clock only after its own first picture. Before that, the displayed position comes from its requested start and any retained timeline belongs to that same target. Polling, recovery reopens and stop callbacks use that ownership boundary, so a failed resume cannot copy another movie's position into a new playback or watch record. A failed first connection does not create a progress record.

With Continuous reconnect disabled, OK on a failed Live picture retries the channel, while OK on a failed finite picture opens playback controls. Play retries a terminal failure. Faults do not close existing controls or reading surfaces, and Return keeps its navigation meaning. Enabling Continuous reconnect keeps Live, Movie and Series failures inside automatic recovery without an error banner. Recovery reopens stay at least one second apart, including manual retries and corrective fallback opens. A reported HTTP 429 skips warm recovery, diagnosis and fallback requests, then waits 30 seconds before retrying. Further rate limited opens double that wait up to five minutes. Duplicate callbacks for the same open retain its existing deadline, while changing selection or stopping cancels deferred work.

During a pointer seek draft, the metadata and other playback controls fade to ten percent opacity while the seekbar stays fully visible. Keyboard seeks keep those controls visible during loading. The actual playback position uses a solid grey marker with the same size as the destination pointer's central circle.

### Details and artwork

Movie and Series details use the cinematic layout with a bounded synopsis, compact genre lines and aligned director and cast rows. Resume labels use the playback timestamp format, which preserves seconds and displays hours when needed. Series continuation shows the episode reference and resume position. Information opens the same full metadata surface as playback controls, where the complete description, credits, poster and backdrop remain available. This surface owns the details drawer level in the application stack and restores the originating action on dismissal. Loading skeletons share the preview and action geometry and retain the poster radius. Favourites remain the final action. Series details keep the same hero geometry while Episodes replaces the poster region with the episode list.

The synthetic Continue watching category uses a clock icon, while Favourites uses a star in Live, Movies and Series. Icons follow the current focus colour and reading direction. Provider categories retain their original labels without inheriting icons from names that happen to match a synthetic category.

Loading action placeholders use the same action lists as the loaded detail page, based on the available progress and metadata. Large detail posters request a 360 by 540 pixel base rather than stretching the grid thumbnail. Detail posters, episode previews and information artwork account for up to two device pixels per CSS pixel, with a ceiling of 2,073,600 pixels per display request. Size remains part of the cache key, so a large view cannot reuse a smaller derivative. Grid thumbnail sizes and the existing cache and concurrency limits remain unchanged. Artwork can still be limited by the resolution supplied by the provider.

TMDB width thumbnail URLs select a larger supported source when their advertised width is smaller than the requested bitmap. The resolved source also forms the cache key, so an old thumbnail derivative is not reused for the sharper request. An already adequate image and an arbitrary provider URL are preserved. Response, decode, cache and concurrency limits still apply.

Artwork decoding and resizing use the shared artwork worker so native image work does not occupy the interaction thread. Cancellation retains its load and decode slots until the worker acknowledges completion. Worker creation, message or delivery failures release pending jobs and disable the worker for the session, while decoding falls back to the existing local processor. The virtual poster rows own bounded compositor layers, which isolate recycled canvases during scrolling. Only the focused poster keeps a blurred shadow.

Playlist activation publishes the cached destination and completes without waiting for its idle network refresh. The outgoing Live panel stays hidden while the destination catalogue is loading. Xtream activation also shares the categories it has already fetched with Movies and Series, including a successfully loaded empty list. VOD loading feedback remains until category preparation finishes, and a prepared poster window uses the visible download queue rather than the single initial speculative prefetch slot.

On Samsung televisions, text fields receive remote focus without raising the native keyboard. OK or a pointer selection starts editing. Done and Return finish editing while keeping the field focused for navigation. Moving to another control ends editing, and desktop fields retain ordinary typing behavior. The shared Welcome header covers both setup methods, while each form keeps its submit action after the final field.

Welcome owns automatic pairing renewal until its setup panel closes. Each expired session is replaced with a fresh code and QR together, while manual device sessions keep their existing expiry behavior. A renewal failure leaves a persistent recovery action that can be reached from the form, and successful recovery restores focus to the field the viewer left.

Live channel previews hold a pending first picture as soon as the viewer requests another channel. The next committed tune clears the hold, including when the preview returns to the original channel. Compatibility preparation returns cached healthy and ineligible targets synchronously. A new selection cancels abandoned manifest and variant requests, while background revalidation updates duration metadata without restarting healthy playback. A newly discovered repair requirement can retune only the selection that owns its reply.

Reselecting a failed Live channel creates a fresh playback and recovery session. A terminal error clears when the same owned session produces advancing playback time again, while a replacement session must produce its own first picture. Error panels keep the playback owner that settled their message, so a cleared fault or a new selection hides the old panel immediately. AVPlay audio metadata is checked after playback begins and after refills, with increasing delays while a slow source has not exposed its audio. Checks stop once an active audio track is represented in the available tracks, or when the playback session ends. An available audio track is selected only when AVPlay reports no active audio. Transient selection failures can retry, while an accepted selection or an unsupported codec is not selected repeatedly.

Remote snapshots include the server instance epoch as well as the command revision. The browser can adopt a lower revision after a confirmed server instance change, while replies from an older instance cannot replace the adopted state. A setting command rejected before application can be retried once with a new command identifier when the chosen setting still matches its original value. A setting already at the requested value needs no write. Conflicting values and destructive commands retain the review path.

Native Movie and Series seeks retain the AVPlay instance, stop the previous attempt and open the same URI again. AVPlay acknowledges the requested position in IDLE before asynchronous preparation begins. Playback starts after preparation, while completion and the latest Pause wait for the native clock. A positioning failure prevents preparation and cannot be overwritten by a later success callback. Recovery retains the latest requested target or the last confirmed position instead of reading a failed decoder's zero clock. Hiding the app during native preparation cancels that attempt and retains the latest target and transport intent for restoration. Live and staging seeks retain their native API fence until the callback arrives, including after a UI timeout.

Detail actions use one primary button with episode and resume information on a separate line. Secondary actions share compact rows with short visible labels and descriptive accessible names. Restart episode resets only the continuation target, while the Movie action is labelled Restart. Four actions fit one row of three secondary buttons, while five actions use two rows of two. Directional focus follows this geometry in both reading directions. Buttons and loading placeholders share the category radius token, columns and primary size.

Submitted searches reuse an available complete index or stream the provider response while retaining no more than 300 entries in each ranking group. Only the final 300 results enter the interface. Unrelated records are discarded immediately, so search does not inherit the full catalogue retention or response byte limit. Record size, retained result bytes, work slices and the request deadline remain bounded. Identity tracking has both a character budget and a count ceiling, after which the total becomes a lower bound. Six recent query results are cached in memory and participate in metadata lookup. Owner changes and cache resets cancel outstanding queries.

Notifications use a minimum bottom inset of 2.5 times the vertical safe margin. Playback overlays can increase this clearance. Dialog and page fades share the navigation duration, including the transition fallback, while reduced motion still disables them.

Opening hidden playback controls reads the controller's accepted target, so a repeat cannot restart from the old position. Finite picture and deck directions preview the target until OK confirms it. Physical and synthetic remote adapters supply key release events that reset acceleration. Known finite timelines remain available during decoder preparation and buffering, including a Samsung reopen at a new position. Changing playback ownership clears the previous timeline. Live seeking stays available while its player reports a usable window, without inventing a range for a stream that has none. Android publishes Media3's current seekable window and HLS segment duration. The shared controller serializes backend moves and retains the newest confirmed replacement while a previous move is loading.

Poster cache variants share an asset identity when their source, crop policy and aspect ratio match. A detail poster can therefore display its cached grid variant while a larger version loads. Active claims protect these fallback bitmaps, while cache notifications update every subscribed variant. TMDB size paths share the same asset identity without changing the requested network address. HTTP 429 responses and HTTP 503 responses with Retry-After postpone artwork requests for that origin. Waiting jobs release their load slots and remain cancellable, so another image host can continue. Android forwards Retry-After from its native networking adapter.

### Picture fit

Playback aspect choices are Auto, Fit, Fill and Stretch. Auto is the default for new, reset or missing preferences, while an existing saved choice remains unchanged. The shared framing policy uses decoded dimensions, pixel aspect metadata and the display shape. Auto stretches narrower Live video to fill the display without cropping. This deliberately expands genuine 4:3 Live pictures as well as mislabelled widescreen streams. Finite video always preserves its proportions, including IMAX and wider cinematic ratios. Unknown dimensions retain Fit until metadata arrives. Encoded black bars remain because Auto never removes picture pixels.

Browser framing refreshes on metadata, intrinsic video resize and viewport changes. Samsung applies the policy when its player is ready, when stream events arrive and during existing late metadata discovery. Android reports video dimensions and pixel aspect changes through its state bridge, while the same shared policy resolves them to Media3's Fit or Stretch mode. Manual options retain their existing platform behavior.

### Track discovery and loading failures

Android track discovery uses Media3's supported track groups. Snapshots normalize into the same identities as AVPlay and browser tracks. Selection commands carry the playback session and track snapshot revision, so an index from an older list cannot select a different current track. Media3 confirms selection through its next snapshot. Text cues use the shared subtitle layer, while bitmap cues use the native subtitle view. Releasing playback clears track choices and captions.

Playlist loading failures retain the selected content section and keep the application menu available. Selecting Live, Movies, Series or Search retries loading for that context. The recovery page shows the playlist and context above its error, offers Retry and Manage playlists, and places the key guide at the bottom safe edge. The leading arrow moves from Manage playlists to Retry, then from Retry into the menu. Up and Down provide the same action order without wrapping. Exit leaves the underlying menu visibility unchanged while its modal owns input.

### Provider country metadata

Movie, Series and finite Details country flags use only structured provider country metadata. A private table matches normalized ISO2 codes, ISO3 codes, canonical English names and reviewed aliases exactly. The whole field is matched before splitting on `;`, `/`, `|`, `&` or `+`. Each resulting chunk is matched as a whole name before splitting on commas or the word `and` surrounded by whitespace. Unsupported or ambiguous segments are omitted, while recognized list entries retain provider order after deduplication. At most 6 flags appear, and inputs longer than 512 characters are rejected. No country is inferred from a title, group or language, and provider data is never rewritten.

Flags use bundled SVGs from [flag-icons](https://github.com/lipis/flag-icons). The [third party notices](../public/THIRD-PARTY-NOTICES.md) record the dependency details and attribution. Extend the country table and its bundled assets together.

### Progress and detail drawers

Progress remains synchronous because the playback controller needs it at pause, Stop, hiding, completion, and target changes. Continue watching includes resolved movies and one parent card for the latest resumable Series episode. Completion removes progress, while a restart keeps the previous record until the new session advances for 15 seconds.

Guide remains the Live drawer owned by `LiveScreen.tsx`. It reads short programme data for the focused or playing Live channel, and missing or invalid archive data remains readable without exposing an unsupported action.

Finite playback Details shares that drawer context surface. It keeps playback running underneath, keeps Close and the key guidance outside the directional reading viewport, and fills the copy from provider artwork and metadata fenced to the playlist that owns the target, falling back to the target's own identity while details load. Closing it restores the deck action that opened it.

## Storage and cache partitions

| Service | Holds | Reason |
|:--|:--|:--|
| `services/store` | Settings, favourites, the last channel, and finite progress | These short values must be available synchronously before the first paint or playback restore. |
| `services/disk` | Playlists, catalogue data, poster derivatives, and logo derivatives | These payloads are larger, refetchable, and suitable for idle IndexedDB work. |
| `services/personalDisk` | Sparse channel and category overlays, placements, personal categories, and unavailable references | These viewer records cannot be refetched, so `openiptv-personal` has no eviction and cache clearing never opens it. |

Provider catalogues remain immutable. `stores/lineup` validates personal records, reconciles stable provider identities, applies sparse overlays, and materialises the effective channels, categories, browse view, search view and number index that every Live consumer reads. M3U records persist only hexadecimal fingerprints, so stream addresses and embedded credentials never enter the personal database.

### Channel numbering

M3U channel numbers use `tvg-chno` when its trimmed value contains only decimal digits and represents a positive safe integer. Missing or invalid values continue from the previous emitted channel number, starting at 1. An increment beyond the safe integer range falls back to the channel's playlist position. Entries without a playable URL do not advance numbering. Provider numbers do not change source order, channel IDs or fingerprints, so number changes preserve saved personal records. Cached M3U text follows the same parsing path without a storage migration.

Xtream Live accepts `num` as a positive safe integer supplied as a JSON number or decimal string. Missing or invalid values retain the existing fallback to the emitted channel's playlist position. Duplicate stream identifiers and entries without identifiers do not consume positions, while duplicate provider numbers remain unchanged. This validation applies when the provider catalogue is fetched. Existing Xtream cache entries retain their saved numbers until the catalogue refreshes.

Numeric tuning gives visible channels with explicit personal number overrides priority over provider numbers. Duplicate provider numbers remain unchanged, with the first visible channel in source order owning the shortcut regardless of sorting. Other duplicates remain available through browsing. Resetting a personal number restores the current provider number. The keypad accepts up to the safe integer range and ignores digits that would exceed it without discarding the number's existing prefix.

### Mutation and ordering

Launch starts the personal record read beside the catalogue cache read and publishes only after both are ready, which prevents provider order or names from appearing before personal values. Direction input reads the materialised arrays and maps without opening IndexedDB. A committed mutation updates memory immediately, then one idle transaction advances the durable revision. A failed transaction restores the latest durable revision and preserves unavailable records. Television visibility and ordering writes roll back silently without blocking navigation. Rename and number forms report save failures, while the paired phone retains its Retry surface.

Reorder starts from the materialised category sequence. Picking up and releasing a row without movement leaves its order mode and revision unchanged. Placements that reproduce the provider sequence compact to no stored placements while the explicit Custom mode is retained, so Edit custom order stays available until another mode is chosen. VOD placement commits carry the provider item sequence because the lineup store does not own those catalogue rows. Live channel and category management share one row foundation on the television Settings and the paired phone. Playlist and category rows split into a primary open control and a separate menu control, while device, channel and unavailable rows are a single button that opens their actions. Playlist adds, renames and edits open as short overlays over the mounted list. Normal list headers keep only Search, while a scoped Playlist settings group holds the saved order and visibility preferences for the current playlist. The order setting opens a dialog whose options save on selection, Edit custom order appears only while Custom is the saved mode, and dedicated views such as Custom Order and visibility keep their own workflow, bulk category actions and Done control.

Provider detail editors and ordering views offer a tonal Reset button. In a detail editor Reset restores the draft fields to provider values until Save applies them, so Cancel keeps the persisted values. The read only channel context groups the original provider number badge with the provider name. Category context shows the original provider name.

Ordering Reset clears only the current section's or category's saved placements and returns that list to provider order through the optimistic queue. Choosing Custom again starts from provider order. Other names, numbers, visibility, memberships and sections remain unchanged.

## Layout and navigation

All TV and laptop app pages share a 48px safe margin on every display edge, including the application menu, playback overlays, forms and dropdowns. Backgrounds can fill the display. The inner Return button has 48px between its outer edge and the display, with another 48px between the button and its divider. Internal content gutters remain separate from these screen margins. A Settings page reserves its safe margin outside the scrolling body so its contents cannot scroll through the protected display edges.

Movies and Series details share a two column layout with equal outer margins. Each side adds a 5% inset within the 48px TV safe area, matching the text's leading edge to the poster's trailing edge. Text occupies the leading column, while poster artwork aligns to the far edge of the trailing column. Loading artwork follows the same grid and uses the same corner radius as loaded artwork. Both detail pages keep a remote key guide below the content with matching horizontal insets, and poster sizes adjust for shorter viewports. Settings details, search pages and dialogs also show the shared navigation guide.

Each saved playlist remembers its own Live, Movies or Series section. Activating another playlist reads that destination's saved section without replacing it with the outgoing playlist's section. If the remembered section is unavailable, the app uses the first supported section. Switching playlists into Live restores the destination's remembered channel with the browser open and focused on that channel. Returning from Movies or Series to Live also keeps the browser open and focuses the remembered channel, including after its playback starts.

Movie and Series details use the shared page fade for entry and exit. Their layout changes under the fade without moving or collapsing the application menu. Metadata loads into the committed detail page without adding another navigation delay.

Movie and Series backdrops cover the full page behind the content, remote key guide and display safe margins. The programme guide action in playback controls highlights its whole information wrapper rather than the icon button inside it.

Browser fullscreen requests Escape locking where supported and permitted. A short Escape press follows the ordinary Back action, while holding Escape exits fullscreen without also navigating through pages. Browser shortcuts such as Cmd+R and Ctrl+R remain available, including in the remote key tester.

The development Smart Remote isolates its double clicks from the app's fullscreen gesture. Pointer interaction within the remote does not switch the app to pointer input. Held keys release when pointer capture is lost, the window loses focus or the remote closes, so repeats cannot continue after an interrupted press.

Modal key guides share the action footer with their buttons and show Select and Back without the full page movement badges. Movies and episodes start with playback controls open on Play/Pause. Their dismissal timer uses the same interval as the Live banner and restarts for each playback target.

Secondary playback controls share the Previous and Next geometry, while Play/Pause remains larger. The Live and loading indicators use the same visible circle size as secondary controls. Disabled controls use dimmed, hollow circles with a dashed edge and never acquire the active hover fill. Seek repeats accept a new step every 100ms, while the preview commits after 375ms without another step.

The hidden application menu retains its last visible expansion while a full screen inner page is open. Entering and returning from those pages updates menu and content geometry without a collapse, slide or label transition. Main section changes retain the menu's normal collapse animation, while the content fade boundary follows its moving edge and the Live rail stays stationary.

Native browser audio and subtitle lists are observed after metadata loading as well as when tracks are added, removed or changed. Tracks that arrive later update the playback controls without reopening the stream. The available choices still depend on the formats and track APIs that the browser exposes.

Settings and Change Playlist use the shared page fade for entry and exit, without a separate wait for the application menu to collapse. Their full screen inner pages use the same transition. Content and the controls on Saved Playlists, Movie details and Series details stay inside the shared TV safe margins, while backgrounds can fill the display. Every nested Settings detail carries one narrow Back rail beside the content. Directional input stays inside the page and restores the remembered body control when leaving Back. While a managed playlist's catalogue is being read, a centered spinner has an accessible label naming that playlist. Back remains reachable before the content arrives.

Settings dialogs and row action menus keep dismissal controls in a footer separated by a divider. Forms retain Cancel and Save, while the order dialog places Reset beside Close. The read only provider identity wrapper has a 64px minimum height matching the adjacent Reset control.

Appearance owns which content sections the television offers and when an empty category disappears. Show Live, Show Movies and Show Series gate the rail, remembered mode and search scope, and Hide empty categories removes a category only once its content is known to be empty, so an uncounted category stays and no per category request is added. The store enforces one supported section at all times: the last enabled switch refuses to turn off, a playlist change that would leave nothing available turns Live on in the stored settings rather than contradicting the switches, and every other saved value is preserved. Playlist management and the paired phone keep the unfiltered lists either way.

Successful Movie and Series content loads remember empty categories in one small catalogue cache record per playlist and source version. This record hydrates before category preparation completes, so a restart does not display previously discovered empty rows first. Disabling Hide empty categories reveals those rows without deleting the observations, while enabling it reapplies them. Background playlist refresh and reselection preserve the record. An explicit playlist refresh clears it and fences older requests and cached content, so those results cannot immediately restore an outdated empty verdict. Inspecting an empty category in TV or phone content management reads the provider again, updates shared active content and removes the empty observation if titles have returned. Manual category visibility remains separate.

## Durable writes and migration

Durable state changes only after a personal record read or a completed write transaction. Category refreshes reconcile against the current live overlay, so they cannot replay the launch record over later edits. Playlist changes, removal and reset cancel queued work, drain mutation promises, wait for an active write, then perform destructive cleanup. A stale completion cannot publish under a newer playlist owner or recreate a deleted record.

Migration ownership remains with each final state reader. Settings converts legacy playlist addresses, records old alphabetical intent and retains hidden category fields until the matching personal lineup record commits. Compact personal state validates favourites, last playback and bounded progress, while durable lineup parsing keeps known version 1 fields and retained unavailable references. A failed or interrupted write leaves legacy input available for the next launch. A repeated completed launch makes no durable change.

Live channel selection updates memory immediately and keeps its short launch key synchronous. Serializing the full personal record waits for idle time, with later selections coalesced into one save. Any other personal save includes the latest selection and cancels the queued save, while reset cancels it before removing stored data. Paired device presence is also a memory snapshot between device mutations, so React's subscription reads do not repeatedly parse storage during channel feedback.

M3U overlay references use hexadecimal fingerprint identities rather than provider ids that may contain stream addresses. Reconciliation checks a complete fingerprint before considering a unique base fingerprint, while occurrence suffixes never fall back to another occurrence. Ambiguous overrides and memberships remain unavailable for explicit viewer action.

## Cache budgets and artwork workload

The IndexedDB cache has a fixed 24 MiB budget split into 12 MiB for playlists and catalogue data, 8 MiB for JPEG poster derivatives, and 4 MiB for PNG logo derivatives. Each class evicts its own least recently used entries, so poster browsing cannot evict the catalogue needed at launch. Diagnostics reports total usage and each class.

Small metadata payloads remain in a separate memory cache bounded to 4 MiB and 64 entries. Reads refresh their eviction order, while explicit cache removal invalidates pending memory fills. Unpersisted warm data remains usable when IndexedDB is unavailable without contributing to reported disk usage. Category and search arrays use UTF-8 JSON blobs on disk so a normalized index does not double its storage cost as a UTF-16 string. M3U playlist text is also cached as a UTF-8 blob. The Xtream Live launch copy stores only each channel's provider facts, one JSON array per line after a format header, and rebuilds identities and playback addresses from the saved source. It therefore holds no credentials and keeps about 88,000 typical channels within the catalogue class, against about 11,700 for complete channel records stored as a string. Readers also accept legacy string entries. Live cache writes are versioned per key, so a slower older refresh cannot replace newer data, and clearing a playlist cache discards writes still being encoded.

Large catalogues must not hold input. Cached Live decoding, M3U parsing on launch, playlist switching, refresh and validation, and Live cache encoding all yield between short work slices. A superseded load stops at its next slice without publishing partial results, so switching playlists responds while a large catalogue is still being prepared. Lineup materialisation remains a single pass after parsing.

Playlist switching cancels obsolete artwork requests and warming without discarding finished bitmaps. Cache reads refresh bitmap eviction priority, while explicit artwork clearing still releases every bitmap. This preserves warm returns within the existing poster and logo limits without increasing download or decode concurrency.

`services/artwork` owns visible reference counts, queue cancellation, compressed byte limits, idle disk writes and independent bitmap limits. Its existing hard ceilings remain 18 load slots and 2 decode slots. A load slot remains held while decoding, which also bounds completed response buffers. Active jobs keep their slots when capacity shrinks until their native work actually finishes. Visible requests bypass the background quota, promote existing queued jobs and preempt unrelated unclaimed warming. Idle logo warming fills the available prefetch slots instead of processing every device through one serial chain.

`services/workload` selects the current load, decode and prefetch limits. A reported memory capacity of at most 1 GB caps them at 6, 1 and 1. A report above 1 GB and at most 2 GB caps them at 12, 2 and 2. Larger or unavailable memory hints retain the ceilings of 18, 2 and 4. Downloads start at 4 slots, or 8 when the browser reports at least 8 cores, subject to the memory cap. Decoding and prefetch start at 1 slot. Core count seeds the initial workload without being treated as a measurement of processor speed.

The policy learns from normal image work without a startup calibration loop, model year rules, additional requests or telemetry. Eight frame samples of at most 24ms provide responsiveness evidence. Successful image completion windows measure delivered throughput, while decode samples of at most 40ms permit additional decode and prefetch capacity. Growth decisions are separated by one second. A frame gap above 50ms immediately halves load capacity to a minimum of 2 and restores one decode and one prefetch slot. Growth then waits for three seconds of recovery. A throughput decrease reduces download demand without reducing the learned decode capacity solely because a provider responds slowly. The shared frame sampler exists only while owned image attempts are active, resets its clock across visibility changes and stops after the last attempt. Cache, bitmap and compressed byte ceilings remain unchanged.

Network, HTTP, timeout and decode failures receive up to 5 retries after the initial attempt, delayed 1, 2, 3, 4 and 5 seconds. Retrying jobs release their slots while waiting. Last claim release, abort and owner reset cancel queued retries and their timers. Up to 18 nearby posters enter bounded preparation when their committed grid window becomes available, while the 120ms gate remains for normal grid requests. The current prefetch limit controls how many preparation jobs can run together. Hidden and superseded grids release their preparation claims. `Artwork` observes actual intersection with the viewport, so clipped overscan rows and hidden screens do not retain foreground requests. Losing the last owner aborts obsolete network work and removes queued work immediately. A returning owner can create a fresh request in the same turn because completion only removes the job it owns. Native decodes already in progress finish before their discarded results close. Posters decode to their published card size, while the active details backdrop decodes to at most 1280 by 720 pixels and lives only for that details selection.

- Cached playlists use their address in the key because editing an address must never serve the previous playlist.
- A launch sweep removes catalogue entries for playlists that are no longer configured.
- Artwork derivatives are saved at display size, and every evicted bitmap is closed.

## Compatibility mode, and why it is off

Compatibility mode handles AVPlay firmware that stores `EXT-X-MEDIA-SEQUENCE` in a signed 32 bit integer. Sequences outside that range can make playback stop after one segment. Repair changes the sequence only when that defect is detected.

AVPlay fetches through its native HTTP client and cannot consume a repaired playlist through page `blob:`, `data:` or `file:` addresses. `services/repair` serves the corrected manifest over a private loopback socket so AVPlay retains ownership of native playback. The socket uses Samsung's WebAssembly API and closes when repair is unnecessary.

In a desktop browser, the same functions in `services/manifest` run through hls.js's playlist
loader instead. The loader keeps hls.js responsible for network requests and live refreshes, then
passes only damaged media playlists through the existing window and sequence logic. This path
needs the source to allow CORS, and it applies to browsers where hls.js has a media source. A
browser using native HLS still receives the original playlist because it has no equivalent loader
hook.

Two details in the rewrite only showed themselves on hardware, and both are in
`services/manifest.ts`. The sequence is produced by **counting segments** across refreshes rather
than by any arithmetic on the upstream's field, because that field is a microsecond clock advancing
about two million per segment, so a subtraction or a modulus still jumps by millions between one
refresh and the next: the set answered that by resetting to the live edge every few seconds. And
the declared target duration is **inflated to 20 seconds** rather than the true 2, because a player
starts about three target durations from the end of a live window. Declaring the truth started
AVPlay 6 seconds from the live edge, where it sat for twelve seconds with its buffer at 97% waiting
for data that only arrives at real time, long enough for the app's own watchdog to call the picture
frozen before it had begun. Declared at 20, it starts 90 seconds into the window and plays at once.

**And it is off by default**, which is the important half. Everything above is a workaround for one
defect, and the majority of channels never meet it. When enabled, the selected playlist is checked
before tuning so a channel that needs repair does not show one frame and stall:

- a working channel uses its original address after the check, while a damaged channel uses the
  repaired address before AVPlay starts
- the check measures the longest segment, including a master playlist's variants, so AVPlay gets
  one second beyond that duration before starting
- a healthy verdict is remembered per playlist address in a bounded cache, so later launches do not
  block on the same preflight fetch. The cache is revalidated with HTTP validators when available,
  or with a fresh manifest comparison, and a changed diagnosis starts the normal repair path again
- the test answers yes for that one defect only, so a channel that is off the air or sending an
  undecodable codec is played directly and reported honestly
- the verdict is remembered per host, across launches, so the failure is paid once rather than
  every evening
- the socket is closed the moment a channel that does not need it starts, and the refetching stops
  while the application is hidden

Diagnostics reports the state, because "the toggle appears to have done nothing" is otherwise
unanswerable: it distinguishes a television without the socket bindings from one that has simply
never needed them.

## Frosted glass, and why this app cannot have it over a picture

Samsung's [visual depth guidance](https://developer.samsung.com/one-ui/structure/visual-depth.html) pairs blur with dimming for readability. Native TV video is composited beneath the browser, so `backdrop-filter` cannot sample its pixels. Desktop video inside a `<video>` element can participate in the browser's backdrop.

The channel list and banner use a feature query to select their translucent surface and optional blur. Engines without the property retain a heavier readable surface. Only one of these overlays is visible at a time.

Use a clear edge and internal dividers to keep controls readable over the picture. Measure compositing costs on the target TV before making performance claims.

## Shared application

A packaged web app keeps the interface and development tools shared across platforms. Samsung playback uses the native `webapis.avplay` pipeline, while the desktop browser uses hls.js and `<video>`. Native playback handles TV codecs and stream behaviours that desktop testing cannot establish.

## One artifact, built for the floor

The supported engines are defined only in [the platform matrix](../scripts/tv/platforms.json), while [Vite's configuration](../vite.config.ts) owns the shared build target. CSS must work on the oldest supported engine. The engine gate tests the range endpoints. Additional engine specific behaviour requires corresponding matrix coverage.

Flex gap has a runtime probe and a separate layout gate. Adaptive artwork limits use the same scheduler across model years, with optional hardware hints and observed responsiveness. See [testing and measurement](testing.md) for gate scope and hardware evidence.

Marquee geometry reads share one animation frame and complete before overflow state writes, so a column replacement does not interleave each label's measurement with another label's style update. Fitted and vertical text avoid computed direction reads. Number formatters are reused per locale, and the language option array is already in its tested English name order when the module loads.

Diagnostics reports the device identity, flex gap result and raw remote key codes for problems that require evidence from a real TV.
