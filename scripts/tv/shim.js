/**
 * A Tizen TV, as far as the app can tell, injected before any of it runs.
 *
 * Without this the app takes its desktop branch on a laptop: it renders a <video>, keeps
 * an opaque background, registers no remote keys and never touches AVPlay. So the code
 * that actually ships to the set is the code least exercised during development, which is
 * how the TV ended up playing sound into a hole nobody could see through.
 *
 * Every Tizen path runs, and the parts that are easy to get wrong are enforced rather than
 * imitated: AVPlay's state machine rejects calls made in the wrong state exactly as the
 * real one does, so an ordering mistake fails here instead of silently on the TV.
 *
 * Interactive playback is real. AVPlay itself is Samsung firmware and cannot exist here, but nothing
 * says the imitation has to be hollow, so each call is carried out by hls.js against a
 * video element hidden behind the page, in the place the hardware plane would occupy. The
 * app cannot tell the difference: it calls open, prepareAsync and play, and a picture
 * appears where setDisplayRect said it should.
 *
 * What that does not reproduce is the hardware: a TV decodes in silicon on a plane below
 * the browser, and here a software decoder paints into the page. Timing and cost differ,
 * and the real AVPlay error names cannot be produced at all.
 * Measurements use an explicit clock and state mode so browser demuxing does not contaminate
 * the application's CPU timings. Fault journeys can hold preparation until completed manually.
 */
(() => {
  const log = (...a) => console.log("[tv]", ...a);

  /**
   * Hide the hole punch surface.
   *
   * The app creates an <object type="application/avplayer"> because the set binds its video
   * plane to one. A desktop browser has no such plugin, so it draws the grey "this plug-in
   * is not supported" placeholder instead, full screen, and the transparent page the TV
   * requires means it shows through the whole interface.
   *
   * Standing in for the platform is this file's job, so the placeholder goes and the plane
   * below takes its place. Injected as a style rule rather than set on the element, because
   * the surface is created lazily on the first channel and may not exist yet.
   */
  const hidePlugin = () => {
    if (document.getElementById("tv-hide-avplayer") || !document.head) return;
    const style = document.createElement("style");
    style.id = "tv-hide-avplayer";
    style.textContent = 'object[type="application/avplayer"]{display:none!important}';
    document.head.appendChild(style);
  };

  /**
   * The video plane: a dim backing with a real video element on it.
   *
   * Sits behind the page, which is the arrangement the set uses and the reason the app has
   * to keep its background transparent. If the page ever stops being transparent this goes
   * dark, which is exactly the failure it is here to catch.
   */
  const video = () => {
    const host = plane();
    if (!host) return null;
    let v = document.getElementById("tv-video-el");
    if (v) return v;
    v = document.createElement("video");
    v.id = "tv-video-el";
    v.muted = false;
    v.playsInline = true;
    /*
     * top and left, which look redundant and are not.
     *
     * The plane is a flex container that bottom aligns its caption and keeps 24px of space
     * under it. An absolutely positioned child is not a flex item, but with no offsets of
     * its own it is still placed at the static position the container's alignment gives it,
     * so the picture was pinned to the bottom of the content box: 24px of it pushed off the
     * top of the screen, and a 24px black strip along the bottom that looked like the player
     * failing to fill the height.
     */
    v.setAttribute(
      "style",
      "position:absolute;top:0;left:0;width:100%;height:100%;object-fit:contain;background:#000;",
    );
    host.appendChild(v);
    return v;
  };

  const plane = () => {
    let el = document.getElementById("tv-video-plane");
    if (el || !document.body) return el;
    el = document.createElement("div");
    el.id = "tv-video-plane";
    // Nearly black, because that is what most of an evening's television looks like and a
    // test pattern competes with the interface being judged. Faintly labelled so an empty
    // plane can still be told apart from a plane that is simply dark.
    //
    // Note it flatters overlay contrast. The readability checks were done against worst
    // case white content, which is the harder direction and not what this is for.
    //
    // Shown from the moment it exists, not from the first channel. A set's video plane is
    // under the browser from boot and is dark until something plays, while this waited for
    // prepareAsync, so the simulator opened onto the browser's own white paper through the
    // transparent page: a screen the television cannot produce, and the wrong thing to have
    // been judging the interface against.
    el.setAttribute(
      "style",
      "position:fixed;top:0;right:0;bottom:0;left:0;z-index:-1;pointer-events:none;" +
        "display:flex;background:#08080a;" +
        "font:500 18px system-ui;color:rgba(255,255,255,.09);letter-spacing:.24em;" +
        "text-transform:uppercase;align-items:flex-end;justify-content:center;" +
        "padding-bottom:24px;box-sizing:border-box;",
    );
    el.textContent = "video plane";
    document.body.insertBefore(el, document.body.firstChild);
    return el;
  };

  // The real states, and which calls each one accepts. Kept here rather than in the app so
  // the app cannot quietly disagree with the platform about what is legal.
  const ALLOWED = {
    open: ["NONE", "IDLE"],
    prepareAsync: ["IDLE", "READY"],
    play: ["READY", "PLAYING", "PAUSED"],
    pause: ["PLAYING", "PAUSED"],
    stop: ["NONE", "IDLE", "READY", "PLAYING", "PAUSED"],
    close: ["NONE", "IDLE", "READY", "PLAYING", "PAUSED"],
    setDisplayRect: ["IDLE", "READY", "PLAYING", "PAUSED"],
    setDisplayMethod: ["IDLE", "READY", "PLAYING", "PAUSED"],
    setStreamingProperty: ["IDLE"],
    suspend: ["READY", "PLAYING", "PAUSED"],
    restore: ["PLAYING", "PAUSED"],
  };

  let state = "NONE";
  let audioMuted = false;
  let listener = {};
  let source = "";
  let hls = null;
  let frameSample = null;
  const originalHidden = Object.getOwnPropertyDescriptor(document, "hidden");
  const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  const nativeTiming = window.__openiptvNativeTiming === true;
  let controlled = nativeTiming;
  let autoPrepare = nativeTiming;
  let prepareTimer = 0;
  let connections = 0;
  let seeks = [];
  let buffering = false;
  let frozen = false;
  let liveWindow = null;
  let lastFault = "";
  let hidden = false;
  let controlledTime = 0;
  let controlledAt = performance.now();
  let pendingPrepare = null;
  let seekOutcome = "complete";

  const controlledFixtureSource = (value) => {
    try {
      const url = new URL(value, window.location.href);
      const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
      return (
        /^\/fixture\/playback\/(finite|movie-|episode-)/.test(url.pathname) ||
        (local && /^\/(movie|series|timeshift)\//.test(url.pathname))
      );
    } catch {
      return false;
    }
  };

  const updateControlledTime = () => {
    const now = performance.now();
    if (controlled && state === "PLAYING" && !frozen) controlledTime += now - controlledAt;
    controlledAt = now;
    return Math.round(controlledTime);
  };

  const setDocumentHidden = (value) => {
    hidden = value;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (hidden ? "hidden" : "visible"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  window.__openiptvTvFaults = {
    reset() {
      const cancelledPrepare = pendingPrepare;
      pendingPrepare = null;
      if (cancelledPrepare) cancelledPrepare.fail?.("PLAYER_ERROR_OPERATION_ABORTED");
      listener = {};
      controlled = nativeTiming;
      autoPrepare = nativeTiming;
      connections = 0;
      seeks = [];
      buffering = false;
      frozen = false;
      liveWindow = null;
      lastFault = "";
      hidden = false;
      controlledTime = 0;
      controlledAt = performance.now();
      seekOutcome = "complete";
      state = "NONE";
      source = "";
      release();
      if (originalHidden) Object.defineProperty(document, "hidden", originalHidden);
      else delete document.hidden;
      if (originalVisibility)
        Object.defineProperty(document, "visibilityState", originalVisibility);
      else delete document.visibilityState;
    },
    useControlledPlayback() {
      controlled = true;
      autoPrepare = false;
      controlledTime = 0;
      controlledAt = performance.now();
    },
    completePrepare() {
      if (!pendingPrepare) return;
      const complete = pendingPrepare;
      pendingPrepare = null;
      state = "READY";
      buffering = false;
      listener.onbufferingcomplete?.();
      complete.ok?.();
    },
    startBuffering() {
      buffering = true;
      listener.onbufferingstart?.();
    },
    endBuffering() {
      buffering = false;
      listener.onbufferingcomplete?.();
    },
    freezePlayhead() {
      updateControlledTime();
      frozen = true;
    },
    resumePlayhead() {
      frozen = false;
      controlledAt = performance.now();
    },
    nextSeek(outcome) {
      if (outcome === "complete" || outcome === "omit-callback" || outcome === "reject") {
        seekOutcome = outcome;
      }
    },
    emitNetworkFault() {
      lastFault = "PLAYER_ERROR_CONNECTION_FAILED";
      listener.onerror?.(lastFault);
    },
    emitMediaFault() {
      lastFault = "PLAYER_ERROR_NOT_SUPPORTED_FILE";
      listener.onerror?.(lastFault);
    },
    setLiveWindow(startMilliseconds, endMilliseconds) {
      liveWindow = [startMilliseconds, endMilliseconds];
    },
    setHidden(value) {
      setDocumentHidden(Boolean(value));
    },
    snapshot() {
      return {
        controlled,
        connections,
        seeks: seeks.slice(),
        buffering,
        frozen,
        liveWindow: liveWindow ? liveWindow.slice() : null,
        lastFault,
        hidden,
      };
    },
  };

  const isHlsSource = (address) => {
    try {
      const request = new URL(address, window.location.href);
      const relayed =
        request.pathname === "/__openiptv_http_relay__" ? request.searchParams.get("url") : "";
      return new URL(relayed || request.toString()).pathname.toLowerCase().endsWith(".m3u8");
    } catch {
      return false;
    }
  };

  /** Give back the decoder, whichever engine happens to be driving it. */
  const release = () => {
    window.clearTimeout(prepareTimer);
    prepareTimer = 0;
    const cancelledPrepare = pendingPrepare;
    pendingPrepare = null;
    cancelledPrepare?.fail?.("PLAYER_ERROR_OPERATION_ABORTED");
    frameSample = null;
    if (hls) {
      try {
        hls.destroy();
      } catch {
        /* already gone */
      }
      hls = null;
    }
    const v = document.getElementById("tv-video-el");
    if (v) {
      v.pause();
      v.removeAttribute("src");
      v.load();
    }
  };

  const guard = (name) => {
    if (ALLOWED[name] && !ALLOWED[name].includes(state)) {
      const e = new Error(`${name}() is not allowed in ${state}`);
      e.name = "InvalidStateError";
      console.error("[tv] InvalidStateError:", e.message);
      throw e;
    }
  };

  window.webapis = {
    avplay: {
      getState: () => state,
      open(url) {
        guard("open");
        release();
        source = url;
        if (controlledFixtureSource(url)) {
          controlled = true;
          controlledTime = 0;
          controlledAt = performance.now();
        }
        if (controlled) connections += 1;
        state = "IDLE";
        hidePlugin(); // the surface is created just before this, on the first channel
        log("open", controlled ? "controlled target" : "media target");
      },
      close() {
        guard("close");
        release();
        state = "NONE";
        log("close");
      },
      stop() {
        guard("stop");
        release();
        state = "IDLE";
        log("stop");
      },
      setDisplayRect(x, y, w, h) {
        guard("setDisplayRect");
        /*
         * The rect is always in a 1920x1080 space on a real set whatever the panel is, which is
         * why the application passes those numbers as constants, and normally the simulator's
         * viewport is that space so they go straight through.
         *
         * Under --fit it is not that space: the viewport is whatever window the page is in,
         * and a plane placed at 1920x1080 inside a window 1512 wide hangs off the right and the
         * bottom of it. So the rect is scaled into the viewport it is actually being drawn in,
         * which keeps the picture where the picture would be as a proportion of the screen. That
         * ratio is 1 in every other mode, so this is arithmetic that changes nothing unless asked.
         */
        const sx = window.innerWidth / 1920;
        const sy = window.innerHeight / 1080;
        const el = plane();
        if (el) {
          Object.assign(el.style, {
            left: `${x * sx}px`,
            top: `${y * sy}px`,
            width: `${w * sx}px`,
            height: `${h * sy}px`,
          });
        }
        log("setDisplayRect", x, y, w, h);
      },
      setDisplayMethod(m) {
        guard("setDisplayMethod");
        log("setDisplayMethod", m);
      },
      setStreamingProperty(k, v) {
        guard("setStreamingProperty");
        log("setStreamingProperty", k, v);
      },
      setListener(l) {
        listener = l || {};
        log("setListener");
      },
      suspend() {
        guard("suspend");
        log("suspend");
      },
      restore() {
        guard("restore");
        log("restore");
      },
      /**
       * Measurement timing excludes media loading and decoding. Interactive playback waits
       * for real metadata, while a controlled fault journey owns preparation completion.
       */
      prepareAsync(ok, fail) {
        guard("prepareAsync");
        if (controlled) {
          buffering = true;
          pendingPrepare = { ok, fail };
          listener.onbufferingstart?.();
          if (autoPrepare) {
            prepareTimer = window.setTimeout(() => {
              prepareTimer = 0;
              window.__openiptvTvFaults.completePrepare();
            }, 100);
          }
          return;
        }
        const v = video();
        if (!v) {
          fail?.("PLAYER_ERROR_INVALID_STATE");
          return;
        }

        listener.onbufferingstart?.();
        let settled = false;
        const ready = () => {
          if (settled) return;
          settled = true;
          state = "READY";
          listener.onbufferingcomplete?.();
          try {
            ok?.();
          } catch (e) {
            console.error(e);
          }
        };
        const failed = (why) => {
          if (settled) return;
          settled = true;
          log("prepare failed", why);
          listener.onerror?.(why);
          try {
            fail?.(why);
          } catch {
            /* the app reports it */
          }
        };

        const hlsSupported = window.Hls ? window.Hls.isSupported() : false;
        if (isHlsSource(source) && hlsSupported) {
          hls = new window.Hls({ backBufferLength: 0, maxMaxBufferLength: 30 });
          hls.on(window.Hls.Events.MANIFEST_PARSED, ready);
          hls.on(window.Hls.Events.LEVEL_SWITCHED, (_event, data) => {
            const level = hls.levels[data.level];
            listener.onevent?.(
              "PLAYER_MSG_BITRATE_CHANGE",
              String(level?.bitrate ?? data.level),
            );
          });
          hls.on(window.Hls.Events.ERROR, (_e, d) => {
            // Only a fatal error is a failure. Live playlists produce plenty that are not.
            if (d.fatal) failed(String(d.details));
          });
          hls.loadSource(source);
          hls.attachMedia(v);
        } else {
          v.src = source;
          v.addEventListener("loadedmetadata", ready, { once: true });
          v.addEventListener("error", () => failed("PLAYER_ERROR_NOT_SUPPORTED_FILE"), {
            once: true,
          });
        }
        v.addEventListener("waiting", () => listener.onbufferingstart?.());
        v.addEventListener("playing", () => {
          listener.onbufferingcomplete?.();
          listener.oncurrentplaytime?.(Math.round(v.currentTime * 1000));
        });
        v.addEventListener("ended", () => listener.onstreamcompleted?.());
      },
      play() {
        guard("play");
        state = "PLAYING";
        controlledAt = performance.now();
        if (!controlled) {
          void video()
            ?.play()
            .catch((e) => log("play refused", e?.name));
        } else listener.oncurrentplaytime?.(updateControlledTime());
        log("play");
      },
      pause() {
        guard("pause");
        if (controlled) updateControlledTime();
        else video()?.pause();
        state = "PAUSED";
        log("pause");
      },
      getCurrentTime() {
        return controlled
          ? updateControlledTime()
          : Math.round((video()?.currentTime ?? 0) * 1000);
      },
      getDuration() {
        return controlled ? 300000 : Math.round((video()?.duration ?? 0) * 1000);
      },
      getTotalTrackInfo() {
        if (!controlled) return this.getCurrentStreamInfo();
        return [
          {
            index: 0,
            type: "VIDEO",
            extra_info: JSON.stringify({ Width: 1920, Height: 1080, FourCC: "H264" }),
          },
          {
            index: 1,
            type: "AUDIO",
            extra_info: JSON.stringify({ language: "en", track_lang: "English" }),
          },
          {
            index: 2,
            type: "AUDIO",
            extra_info: JSON.stringify({ language: "fa", track_lang: "فارسی" }),
          },
          {
            index: 3,
            type: "TEXT",
            extra_info: JSON.stringify({ language: "en", track_lang: "English" }),
          },
        ];
      },
      setSelectTrack() {},
      setSilentSubtitle() {},
      getCurrentStreamInfo() {
        if (controlled) return this.getTotalTrackInfo();
        const v = video();
        const levelIndex = hls ? Math.max(0, hls.currentLevel, hls.loadLevel) : -1;
        const level = levelIndex >= 0 ? hls?.levels[levelIndex] : null;
        const codecs = String(level?.attrs?.CODECS ?? "")
          .split(",")
          .map((codec) => codec.trim());
        const videoCodec =
          level?.videoCodec ??
          codecs.find((codec) => /^(avc|hvc|hev|vp0|av01)/i.test(codec)) ??
          "";
        const audioCodec =
          level?.audioCodec ??
          codecs.find((codec) => /^(mp4a|ac-3|ec-3|opus)/i.test(codec)) ??
          "";
        const tracks = [];
        if (v?.videoWidth || level?.width) {
          tracks.push({
            index: 0,
            type: "VIDEO",
            extra_info: JSON.stringify({
              Width: v?.videoWidth || level?.width,
              Height: v?.videoHeight || level?.height,
              FourCC: videoCodec,
              Bit_rate: level?.bitrate,
              Frame_rate: level?.frameRate,
            }),
          });
        }
        if (audioCodec) {
          tracks.push({
            index: 1,
            type: "AUDIO",
            extra_info: JSON.stringify({ FourCC: audioCodec }),
          });
        }
        return tracks;
      },
      getVideoSeamlessInfo() {
        return { scan_type: 1, rotation_degree: 0 };
      },
      seekTo(ms, success, failure) {
        if (controlled) {
          seeks.push(ms);
          const outcome = seekOutcome;
          seekOutcome = "complete";
          if (outcome === "omit-callback") return;
          if (outcome === "reject") {
            failure?.("PLAYER_ERROR_INVALID_OPERATION");
            return;
          }
          controlledTime = ms;
          controlledAt = performance.now();
          success?.();
          return;
        }
        const v = video();
        if (v) v.currentTime = ms / 1000;
        success?.();
      },
      jumpForward(ms) {
        if (controlled) controlledTime += ms;
        else {
          const v = video();
          if (v) v.currentTime += ms / 1000;
        }
      },
      jumpBackward(ms) {
        if (controlled) controlledTime = Math.max(0, controlledTime - ms);
        else {
          const v = video();
          if (v) v.currentTime -= ms / 1000;
        }
      },
      setTimeoutForBuffering(s) {
        log("setTimeoutForBuffering", s);
      },
      /** Enough of the read only properties for the app's live timeline to work. */
      getStreamingProperty(key) {
        const v = video();
        const seekable = v?.seekable.length ? v.seekable : null;
        if (key === "IS_LIVE")
          return controlled
            ? liveWindow
              ? "1"
              : "0"
            : seekable && !Number.isFinite(v.duration)
              ? "1"
              : "0";
        if (key === "GET_LIVE_DURATION") {
          if (controlled) return liveWindow ? `${liveWindow[0]}|${liveWindow[1]}` : "";
          if (!seekable) return "";
          return `${Math.round(seekable.start(0) * 1000)}|${Math.round(seekable.end(seekable.length - 1) * 1000)}`;
        }
        if (key === "CURRENT_BANDWIDTH") return String(hls?.bandwidthEstimate ?? 0);
        if (key === "AVAILABLE_BITRATE")
          return (hls?.levels ?? [])
            .map((level) => level.bitrate)
            .filter(Boolean)
            .join("|");
        if (key === "CURRENT_LEVEL")
          return hls?.currentLevel >= 0 ? String(hls.currentLevel + 1) : "";
        if (key === "BUFFER_AHEAD") {
          if (!v) return "";
          for (let index = 0; index < v.buffered.length; index += 1) {
            if (
              v.buffered.start(index) <= v.currentTime &&
              v.buffered.end(index) >= v.currentTime
            )
              return String(Math.max(0, v.buffered.end(index) - v.currentTime));
          }
          return "";
        }
        if (key === "FRAME_RATE") {
          const quality = v?.getVideoPlaybackQuality?.();
          const total = quality?.totalVideoFrames ?? v?.webkitDecodedFrameCount;
          const now = performance.now();
          const rate =
            frameSample && total >= frameSample.total && now > frameSample.at
              ? ((total - frameSample.total) * 1000) / (now - frameSample.at)
              : 0;
          if (Number.isFinite(total)) frameSample = { total, at: now };
          return rate > 0 ? rate.toFixed(1) : "";
        }
        if (key === "TOTAL_FRAMES" || key === "DROPPED_FRAMES") {
          const quality = v?.getVideoPlaybackQuality?.();
          if (key === "TOTAL_FRAMES")
            return String(quality?.totalVideoFrames ?? v?.webkitDecodedFrameCount ?? "");
          return String(quality?.droppedVideoFrames ?? v?.webkitDroppedFrameCount ?? "");
        }
        return "";
      },
    },
  };

  const registered = new Set();
  window.tizen = {
    tvaudiocontrol: {
      setMute: (mute) => {
        audioMuted = mute;
        const v = video();
        if (v) v.muted = mute;
        log("setMute", mute);
      },
      isMute: () => audioMuted,
    },
    tvinputdevice: {
      registerKey: (name) => {
        registered.add(name);
      },
      getKey: (name) => ({ name }),
    },
    application: {
      getCurrentApplication: () => ({ exit: () => log("exit()") }),
    },
  };

  window.addEventListener("load", () => {
    hidePlugin();
    plane();
    // After the app has mounted and asked for its keys, not before.
    setTimeout(
      () => log(`ready. ${registered.size} remote keys:`, [...registered].join(", ")),
      1500,
    );
  });
})();
