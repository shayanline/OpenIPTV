import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useLocale } from "../hooks/useLocale";
import { useSettings } from "../stores/settings";
import { useSetup } from "../stores/setup";
import { KEY, remoteKeyCode, useRemote } from "../hooks/useRemote";
import { isEditingTextInput } from "../services/inputEditing";
import { verticalFormTargets } from "../services/formNavigation";
import { useSpatialNav } from "../hooks/useSpatialNav";
import {
  nameFromUrl,
  parseXtreamTemplateUrl,
  type PlaylistSource,
  type PlaylistSourceField,
  type PlaylistSourceProblems,
  sourceDisplay,
  validatePlaylistSource,
  xtreamFromServerField,
} from "../services/playlistUrl";
import { PlaylistEntryFeedbackError } from "../services/playlistEntry";
import { Icon } from "./Icon";
import { LanguagePicker } from "./LanguagePicker";
import { OptionPicker } from "./OptionPicker";
import { KeyGuide } from "./KeyGuide";
import { RemoteSetup } from "./RemoteSetup";
import { TextInput, textInputExit } from "./TextInput";
import type { PairingSessionView } from "../services/deviceAccess";
import type { RemoteAccessState } from "../services/remoteServer";

/**
 * First run.
 *
 * The app ships with no playlist. There is no neutral one to bundle, since any choice
 * would be the app deciding what somebody should watch, so it asks instead. One screen,
 * one field, one button: the guidance asks for unnecessary levels to be removed and for
 * an app to need no manual.
 */
const NO_REMOTE_ACCESS: RemoteAccessState = {
  status: "unavailable",
  address: "",
  port: 0,
  remotePath: "",
  pairing: null,
  pairingError: false,
  connectedDevice: "",
  error: "",
};

export function Onboarding({
  onAdd,
  onError,
  onClearFeedback,
  onExit,
  remoteAccess = NO_REMOTE_ACCESS,
  onOpenPairing,
  onCancelPairing,
  onRetryRemoteAccess,
  showRemoteSetup = false,
}: {
  onAdd: (
    name: string,
    source: PlaylistSource,
    onState?: (state: "saving") => void,
    signal?: AbortSignal,
  ) => void | Promise<void>;
  onError: (message: string) => void;
  onClearFeedback?: () => void;
  /** RETURN here closes the application, because this screen is the application's home. */
  onExit: () => void;
  remoteAccess?: RemoteAccessState;
  onOpenPairing?: (renewOnExpiry?: boolean) => PairingSessionView | null;
  onCancelPairing?: () => void;
  onRetryRemoteAccess?: () => void;
  showRemoteSetup?: boolean;
}) {
  const { t, direction } = useLocale();
  const settings = useSettings();
  const box = useRef<HTMLDivElement>(null);
  const manual = useRef<HTMLElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const m3uButton = useRef<HTMLButtonElement>(null);
  const xtreamButton = useRef<HTMLButtonElement>(null);
  const lastManualFocus = useRef<HTMLElement | null>(null);
  const remoteFocused = useRef(false);
  const { move } = useSpatialNav(box, true);
  const showPairing =
    showRemoteSetup && (remoteAccess.status !== "unavailable" || !!onRetryRemoteAccess);
  const { name, source, set: setSetup } = useSetup();
  const [problems, setProblems] = useState<PlaylistSourceProblems>({});
  const [operation, setOperation] = useState<"idle" | "validating" | "saving">("idle");
  const submitting = operation === "validating" || operation === "saving";
  const submission = useRef({ token: 0, busy: false });
  const submissionRun = useRef<AbortController | null>(null);
  const [dismissedXtreamUrl, setDismissedXtreamUrl] = useState("");
  const url = source.kind === "m3u" ? source.url : "";
  const suggestedXtream =
    source.kind === "m3u" && source.url !== dismissedXtreamUrl
      ? parseXtreamTemplateUrl(source.url, "m3u8")
      : null;
  const server = source.kind === "xtream" ? source.server : "";
  const username = source.kind === "xtream" ? source.username : "";
  const password = source.kind === "xtream" ? source.password : "";
  const output = source.kind === "xtream" ? source.output : "m3u8";
  const focusManual = useCallback(() => {
    const held = lastManualFocus.current;
    const target =
      held?.isConnected && manual.current?.contains(held) && !held.matches(":disabled")
        ? held
        : (manual.current?.querySelector<HTMLElement>(
            "input:not(:disabled), button:not(:disabled)",
          ) ?? box.current?.querySelector<HTMLElement>(".onboard-head button"));
    target?.focus();
  }, []);

  useLayoutEffect(() => {
    if (remoteFocused.current && !box.current?.contains(document.activeElement)) {
      remoteFocused.current = false;
      focusManual();
    }
  });

  const clearProblems = (field?: PlaylistSourceField) => {
    setProblems((current) => {
      if (!field) return {};
      const next = { ...current };
      delete next[field];
      return next;
    });
    onClearFeedback?.();
  };

  useLayoutEffect(() => {
    first.current?.focus();
    return () => {
      submission.current.token += 1;
      submission.current.busy = false;
      submissionRun.current?.abort();
      submissionRun.current = null;
    };
  }, []);

  useEffect(() => {
    submission.current.token += 1;
    submission.current.busy = false;
    submissionRun.current?.abort();
    submissionRun.current = null;
    setOperation("idle");
  }, [source]);

  const moveWelcomeVertical = (code: number) => {
    const container = manual.current;
    if (!container) return false;
    const sources = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".playlist-source-options button"),
    );
    const selectedSource =
      sources.find((button) => button.getAttribute("aria-pressed") === "true") ?? sources[0];
    const active = document.activeElement as HTMLElement | null;
    const sourceFocus = sources.includes(active as HTMLButtonElement) ? active : selectedSource;
    const ordered = verticalFormTargets(
      Array.from(
        box.current?.querySelectorAll<HTMLElement>(
          "button:not([hidden]):not([disabled]):not([tabindex='-1']), input:not([hidden]):not([disabled]):not([tabindex='-1'])",
        ) ?? [],
      ).filter(
        (element) =>
          (container.contains(element) || element.closest(".onboard-head")) &&
          (!sources.includes(element as HTMLButtonElement) || element === sourceFocus),
      ),
      active,
    );
    if (!ordered.length) return false;
    const current = Math.max(0, ordered.indexOf(active as HTMLElement));
    const delta = code === KEY.DOWN ? 1 : -1;
    ordered[Math.max(0, Math.min(ordered.length - 1, current + delta))].focus();
    return true;
  };

  const captureWelcomeVertical = (event: ReactKeyboardEvent<HTMLElement>) => {
    const code = remoteKeyCode(event);
    if (code !== KEY.UP && code !== KEY.DOWN) return;
    event.preventDefault();
    event.stopPropagation();
    moveWelcomeVertical(code);
  };

  const moveFromSource = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const code = remoteKeyCode(event);
    const inlineStart = direction === "rtl" ? KEY.RIGHT : KEY.LEFT;
    const inlineEnd = direction === "rtl" ? KEY.LEFT : KEY.RIGHT;
    if (code === inlineStart || code === inlineEnd) {
      event.preventDefault();
      event.stopPropagation();
      if (code === inlineStart) m3uButton.current?.focus();
      else xtreamButton.current?.focus();
      return;
    }
    if (code === KEY.DOWN) {
      event.preventDefault();
      event.stopPropagation();
      moveWelcomeVertical(KEY.DOWN);
    }
  };

  const applyXtream = (next: NonNullable<typeof suggestedXtream>) => {
    setSetup({ name, source: next });
    clearProblems();
    xtreamButton.current?.focus();
  };

  const submit = async () => {
    if (submission.current.busy) return;
    onClearFeedback?.();
    const validation = validatePlaylistSource(source);
    setProblems(validation.problems);
    const valid = validation.source;
    if (!valid) return;
    const token = submission.current.token + 1;
    submission.current = { token, busy: true };
    const submittedSource = source;
    submissionRun.current?.abort();
    const controller = new AbortController();
    submissionRun.current = controller;
    setOperation("validating");
    try {
      await onAdd(
        name.trim() || nameFromUrl(sourceDisplay(valid)),
        valid,
        () => {
          if (submission.current.token === token) setOperation("saving");
        },
        controller.signal,
      );
      if (submission.current.token === token) {
        useSetup.getState().clear();
        setOperation("idle");
      }
    } catch (error) {
      if (submission.current.token === token) {
        const aborted = error instanceof DOMException && error.name === "AbortError";
        if (!aborted && useSetup.getState().source === submittedSource) {
          const key =
            error instanceof PlaylistEntryFeedbackError
              ? error.messageKey
              : "playlist.entryNetwork";
          const message = t(key);
          onError(message);
        }
        setOperation("idle");
      }
    } finally {
      if (submission.current.token === token) submission.current.busy = false;
    }
  };

  useRemote((code, event) => {
    /*
     * This is the application's home screen until a playlist exists, so RETURN closes the
     * application, which is what the input guide says RETURN means here. Swallowing the key
     * instead would leave the viewer with no way out of the first screen, using the button
     * that means "leave" everywhere else on the television.
     */
    if (code === KEY.BACK || code === KEY.ESC) {
      event.preventDefault();
      const typing = isEditingTextInput(document.activeElement);
      // While the on-screen keyboard is up, RETURN belongs to the keyboard.
      if (typing) (document.activeElement as HTMLInputElement).blur();
      else if (operation === "validating") {
        submissionRun.current?.abort();
        submission.current.token += 1;
        submission.current.busy = false;
        setOperation("idle");
      } else {
        submissionRun.current?.abort();
        submission.current.token += 1;
        submission.current.busy = false;
        setOperation("idle");
        onExit();
      }
      return;
    }
    const active = document.activeElement;
    const typing = isEditingTextInput(active);
    if (!typing && code === KEY.ENTER && active instanceof HTMLButtonElement) {
      event.preventDefault();
      active.click();
      return;
    }
    // Enter in the address field is the same as pressing the button, so the viewer never
    // has to work out that there is one further down.
    if (typing && code === KEY.ENTER) {
      if (event.isComposing) return;
      event.preventDefault();
      submit();
      return;
    }
    if (typing && !textInputExit(active as HTMLInputElement, code)) return;
    if (
      active instanceof HTMLElement &&
      active.closest(".onboard-head") &&
      code === (direction === "rtl" ? KEY.RIGHT : KEY.LEFT)
    ) {
      event.preventDefault();
      moveWelcomeVertical(KEY.DOWN);
      return;
    }
    if (
      (code === KEY.UP || code === KEY.DOWN) &&
      active instanceof HTMLElement &&
      (manual.current?.contains(active) || active.closest(".onboard-head"))
    ) {
      event.preventDefault();
      moveWelcomeVertical(code);
      return;
    }
    const retry = box.current?.querySelector<HTMLButtonElement>(
      ".remote-setup button:not(:disabled)",
    );
    if (retry && active instanceof HTMLElement) {
      const inlineStart = direction === "rtl" ? KEY.RIGHT : KEY.LEFT;
      const inlineEnd = direction === "rtl" ? KEY.LEFT : KEY.RIGHT;
      if (active === retry) {
        if (code === inlineStart) {
          event.preventDefault();
          focusManual();
          return;
        }
        if (code === KEY.UP) {
          event.preventDefault();
          box.current?.querySelector<HTMLElement>(".onboard-head button")?.focus();
          return;
        }
        if (code === KEY.DOWN || code === inlineEnd) {
          event.preventDefault();
          return;
        }
      } else if (manual.current?.contains(active) && code === inlineEnd) {
        event.preventDefault();
        if (!move(code)) retry.focus();
        return;
      }
    }
    if ([KEY.UP, KEY.DOWN, KEY.LEFT, KEY.RIGHT].includes(code as never)) {
      event.preventDefault();
      move(code);
    }
  });

  return (
    <div
      className="onboard"
      onFocusCapture={(event) => {
        if (
          !(event.target instanceof HTMLElement) ||
          !event.currentTarget.contains(event.target)
        )
          return;
        if (manual.current?.contains(event.target)) lastManualFocus.current = event.target;
        remoteFocused.current = !!event.target.closest(".remote-setup");
        event.target.scrollIntoView?.({
          block: "nearest",
          behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth",
        });
      }}
    >
      <div className={`onboard-box${showPairing ? "" : " onboard-box-single"}`} ref={box}>
        <header className="onboard-head">
          <h1 lang="en">
            <img className="onboard-brand-icon" src="./icon.svg" alt="" />
            <span>OpenIPTV</span>
          </h1>
          <div className="onboard-language">
            <span className="onboard-language-label">
              <Icon name="language" />
              {t("settings.language")}
            </span>
            <LanguagePicker
              value={settings.locale}
              onChange={(id) => settings.set("locale", id)}
            />
          </div>
        </header>
        <div className={showPairing ? "onboard-split" : "onboard-single"}>
          <section
            className="onboard-manual"
            ref={manual}
            onKeyDownCapture={captureWelcomeVertical}
          >
            <form
              className="form onboard-form"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <div className="playlist-source-options">
                <button
                  ref={m3uButton}
                  type="button"
                  className="btn tonal"
                  aria-pressed={source.kind === "m3u"}
                  disabled={submitting}
                  onKeyDown={moveFromSource}
                  onClick={() => {
                    setSetup({ name, source: { kind: "m3u", url: "" } });
                    clearProblems();
                  }}
                >
                  <span>{t("onboarding.m3uPlaylist")}</span>
                </button>
                <button
                  ref={xtreamButton}
                  type="button"
                  className="btn tonal"
                  aria-pressed={source.kind === "xtream"}
                  disabled={submitting}
                  onKeyDown={moveFromSource}
                  onClick={() => {
                    setSetup({
                      name,
                      source: {
                        kind: "xtream",
                        server: "",
                        username: "",
                        password: "",
                        output: "m3u8",
                      },
                    });
                    clearProblems();
                  }}
                >
                  <span>{t("onboarding.xtreamLogin")}</span>
                </button>
              </div>
              {source.kind === "m3u" ? (
                <div className="form-field">
                  <label htmlFor="ob-url">{t("onboarding.playlistAddress")}</label>
                  <TextInput
                    id="ob-url"
                    ref={first}
                    value={url}
                    spellCheck={false}
                    dir="ltr"
                    problem={problems.url ? t(problems.url) : undefined}
                    disabled={submitting}
                    placeholder={t("onboarding.urlPlaceholder")}
                    onChange={(e) => {
                      setSetup({ name, source: { kind: "m3u", url: e.target.value } });
                      clearProblems("url");
                    }}
                  />
                  {suggestedXtream && (
                    <div className="xtream-suggestion">
                      <span>{t("onboarding.xtreamDetected")}</span>
                      <div>
                        <button
                          type="button"
                          className="btn tonal"
                          disabled={submitting}
                          onClick={() => setDismissedXtreamUrl(source.url)}
                        >
                          <span>{t("onboarding.keepM3u")}</span>
                        </button>
                        <button
                          type="button"
                          className="btn tonal"
                          disabled={submitting}
                          onClick={() => applyXtream(suggestedXtream)}
                        >
                          <span>{t("onboarding.useXtream")}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="xtream-fields">
                  <div className="form-field">
                    <label htmlFor="ob-server">{t("onboarding.serverAddress")}</label>
                    <TextInput
                      id="ob-server"
                      placeholder="https://example.com:8080"
                      value={server}
                      spellCheck={false}
                      dir="ltr"
                      disabled={submitting}
                      problem={problems.server ? t(problems.server) : undefined}
                      onChange={(event) => {
                        setSetup({
                          name,
                          source: xtreamFromServerField(source, event.target.value),
                        });
                        clearProblems();
                      }}
                    />
                  </div>
                  <div className="form-field-pair">
                    <div className="form-field">
                      <label htmlFor="ob-username">{t("onboarding.username")}</label>
                      <TextInput
                        id="ob-username"
                        value={username}
                        spellCheck={false}
                        dir="ltr"
                        disabled={submitting}
                        problem={problems.username ? t(problems.username) : undefined}
                        onChange={(event) => {
                          setSetup({
                            name,
                            source: { ...source, username: event.target.value },
                          });
                          clearProblems("username");
                        }}
                      />
                    </div>
                    <div className="form-field">
                      <label htmlFor="ob-password">{t("onboarding.password")}</label>
                      <TextInput
                        id="ob-password"
                        type="password"
                        value={password}
                        dir="ltr"
                        disabled={submitting}
                        problem={problems.password ? t(problems.password) : undefined}
                        onChange={(event) => {
                          setSetup({
                            name,
                            source: { ...source, password: event.target.value },
                          });
                          clearProblems("password");
                        }}
                      />
                    </div>
                  </div>
                  <div className="form-field">
                    <label htmlFor="ob-output">{t("onboarding.streamFormat")}</label>
                    <OptionPicker
                      id="ob-output"
                      label={t("onboarding.streamFormat")}
                      value={output}
                      disabled={submitting}
                      options={[
                        { value: "m3u8", label: t("onboarding.hls") },
                        { value: "ts", label: t("onboarding.mpegTs") },
                      ]}
                      onChange={(value) => {
                        setSetup({ name, source: { ...source, output: value } });
                        onClearFeedback?.();
                      }}
                    />
                  </div>
                </div>
              )}
              <div className="form-field">
                <label htmlFor="ob-name">{t("onboarding.nameOptional")}</label>
                <TextInput
                  id="ob-name"
                  value={name}
                  disabled={submitting}
                  placeholder={t("onboarding.takenFromAddress")}
                  onChange={(e) => {
                    setSetup({ name: e.target.value, source });
                    onClearFeedback?.();
                  }}
                />
              </div>
              <button
                type="submit"
                className="btn filled wide"
                aria-busy={submitting || undefined}
                aria-label={
                  submitting
                    ? t(operation === "validating" ? "playlist.validating" : "playlist.saving")
                    : undefined
                }
                disabled={submitting}
              >
                {submitting ? (
                  <span className="spinner small" aria-hidden="true" />
                ) : (
                  <Icon name="plus" />
                )}
                {t("common.addPlaylist")}
              </button>
            </form>
          </section>
          {showPairing && (
            <>
              <div className="onboard-divider" aria-hidden="true" />
              <RemoteSetup
                remoteAccess={remoteAccess}
                onOpenPairing={onOpenPairing}
                onCancelPairing={onCancelPairing}
                onRetry={onRetryRemoteAccess}
                manualFallback
              />
            </>
          )}
        </div>
        <KeyGuide
          className="onboard-foot ruled"
          items={[
            { keys: ["OK"], label: t("common.select") },
            { keys: ["Return"], label: t("common.closeApp") },
          ]}
        />
      </div>
    </div>
  );
}
