import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { pointerInputActive, pointerOnly } from "../../hooks/usePointerAwake";
import { useLocale } from "../../hooks/useLocale";
import { KEY, remoteKeyCode } from "../../hooks/useRemote";
import { useListAcceleration } from "../../hooks/useListAcceleration";
import { automaticTrack, trackForSelection } from "../../services/playbackTracks";
import type { TrackSelection } from "../../services/playbackTrackChoices";
import { sortedTracks, trackLabel } from "../../services/trackPresentation";
import type { MediaTrack } from "../../types";
import { Icon } from "../Icon";

export interface TrackPickerOption {
  id: string;
  label: string;
  selected: boolean;
  engineIndex: number | null;
  automatic?: boolean;
}

export interface TrackPickerProps {
  kind: "audio" | "subtitle";
  tracks: readonly MediaTrack[];
  /** The normalized identity of the selected track, or null when nothing is on. */
  selectedIdentity: string | null;
  selectedTrackId?: string;
  automaticSelected?: boolean;
  queuedSelection?: TrackSelection | null;
  deviceLanguage: string;
  inputEnabled?: boolean;
  initialAppearanceFocus?: boolean;
  onAppearance?: () => void;
  /**
   * Accept a choice for immediate application or for the next resume. `automatic` marks the
   * device language row so the choice can follow the language rather than pinning a track.
   */
  onSelect(engineIndex: number | null, identity: string | null, automatic?: boolean): boolean;
}

/**
 * The option list inside an Audio or Subtitles drawer. It owns its own directional focus,
 * clamped at both ends like every focus list. Queued choices show a Play icon until the
 * viewer resumes. The controller owns both actual and queued selection, so a refused
 * choice leaves the previously selected row marked.
 */
export function TrackPicker({
  kind,
  tracks,
  selectedIdentity,
  selectedTrackId,
  automaticSelected = false,
  queuedSelection,
  deviceLanguage,
  inputEnabled = true,
  initialAppearanceFocus = false,
  onAppearance,
  onSelect,
}: TrackPickerProps) {
  const { t } = useLocale();
  const listStep = useListAcceleration(inputEnabled);
  const list = useRef<HTMLDivElement>(null);
  const prepared = useRef(false);
  const appearanceButton = useRef<HTMLButtonElement>(null);
  const hasAppearance = kind === "subtitle" && !!onAppearance;

  const options = useMemo<TrackPickerOption[]>(() => {
    const rows: TrackPickerOption[] = [];
    const matches = tracks.filter((track) => track.identity === selectedIdentity);
    const current = matches.find((track) => track.selected && track.id === selectedTrackId) ??
      matches.find((track) => track.selected) ??
      (matches.length === 1 ? matches[0] : undefined);
    const queuedTrack = queuedSelection
      ? trackForSelection(tracks, queuedSelection, deviceLanguage)
      : null;
    const queuedOff = !!queuedSelection &&
      queuedSelection.identity === null && !queuedSelection.automatic;
    const active = queuedOff ? null : queuedTrack ?? current;
    const automatic = kind === "subtitle" ? automaticTrack(tracks, deviceLanguage) : null;
    const automaticActive = (queuedSelection ? queuedSelection.automatic === true : automaticSelected) &&
      !!automatic && automatic.id === active?.id;
    if (kind === "subtitle") {
      rows.push({
        id: "off",
        label: t("deck.off"),
        selected: queuedSelection ? queuedOff : selectedIdentity === null,
        engineIndex: null,
      });
      /*
       * Automatic exists only when exactly one track speaks the device language: two
       * matches are a guess and zero is a lie.
       */
      if (automatic) {
        rows.push({
          id: "automatic",
          label: t("deck.automatic"),
          selected: automaticActive,
          engineIndex: automatic.engineIndex,
          automatic: true,
        });
      }
    }
    const presented = sortedTracks(tracks).map((track) => ({ track, label: trackLabel(track) }));
    const counts = new Map<string, number>();
    const occurrences = new Map<string, number>();
    for (const { label } of presented) counts.set(label, (counts.get(label) ?? 0) + 1);
    for (const { track, label } of presented) {
      const occurrence = (occurrences.get(label) ?? 0) + 1;
      occurrences.set(label, occurrence);
      rows.push({
        id: track.id,
        label: (counts.get(label) ?? 0) > 1 ? `${label} (${occurrence})` : label,
        selected: !automaticActive && track.id === active?.id,
        engineIndex: track.engineIndex,
      });
    }
    return rows;
  }, [kind, tracks, selectedIdentity, selectedTrackId, automaticSelected, queuedSelection, deviceLanguage, t]);

  const [focus, setFocus] = useState(() => {
    if (hasAppearance && initialAppearanceFocus) return options.length;
    const at = options.findIndex((option) => option.selected);
    return at === -1 ? 0 : at;
  });
  const previousOptions = useRef(options);

  useLayoutEffect(() => {
    const previous = previousOptions.current;
    previousOptions.current = options;
    if (
      previous.length === options.length &&
      options.every((option, index) => option.id === previous[index].id)
    )
      return;
    setFocus((current) => {
      if (hasAppearance && current === previous.length) return options.length;
      const at = options.findIndex((option) => option.selected);
      return at === -1 ? 0 : at;
    });
  }, [hasAppearance, options]);

  useLayoutEffect(() => {
    if (!inputEnabled) return;
    if (hasAppearance && focus === options.length) {
      appearanceButton.current?.focus({ preventScroll: true });
      return;
    }
    const root = list.current;
    const target = root?.querySelectorAll<HTMLButtonElement>('[role="option"]')[focus];
    if (!root || !target) return;
    target.focus({ preventScroll: true });
    const reveal = !prepared.current || !pointerInputActive();
    prepared.current = true;
    if (!reveal || !root.clientHeight) return;
    const top = target.offsetTop;
    const bottom = top + target.offsetHeight;
    if (top < root.scrollTop) root.scrollTop = top;
    else if (bottom > root.scrollTop + root.clientHeight)
      root.scrollTop = bottom - root.clientHeight;
  }, [focus, hasAppearance, inputEnabled, options]);

  const choose = useCallback(
    (option: TrackPickerOption) => {
      // Off can replace a dormant Automatic choice that has no matching track.
      const unchanged = option.selected &&
        (option.id !== "off" || !automaticSelected || !!queuedSelection);
      if (!inputEnabled || unchanged) return;
      onSelect(
        option.engineIndex,
        option.automatic
          ? option.id
          : option.id === "off"
            ? null
            : trackIdentityOf(option, tracks),
        option.automatic,
      );
    },
    [inputEnabled, automaticSelected, queuedSelection, onSelect, tracks],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !inputEnabled) return;
      const code = remoteKeyCode(event);
      if (![KEY.UP, KEY.DOWN, KEY.ENTER].includes(code as never)) return;
      event.preventDefault();
      if (code === KEY.UP) {
        const amount = listStep(code, event.repeat, `tracks:${kind}`);
        if (amount) setFocus((at) => Math.max(0, at - amount));
      } else if (code === KEY.DOWN) {
        const amount = listStep(code, event.repeat, `tracks:${kind}`);
        if (amount) setFocus((at) => Math.min(options.length - 1 + Number(hasAppearance), at + amount));
      } else if (code === KEY.ENTER) {
        if (hasAppearance && focus === options.length) {
          onAppearance?.();
          return;
        }
        const option = options[focus];
        if (option) choose(option);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [options, focus, choose, hasAppearance, onAppearance, inputEnabled, listStep, kind]);

  return (
    <div className="track-picker-content">
      <div
        className="track-picker"
        ref={list}
        role="listbox"
        aria-disabled={!inputEnabled || undefined}
        aria-label={t(kind === "audio" ? "deck.audio" : "deck.subtitles")}
      >
        {options.map((option, at) => (
          <button
            key={option.id}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={option.selected}
            data-selected={focus === at || undefined}
            className={option.selected ? "track-option selected" : "track-option"}
            onPointerEnter={() => pointerOnly(() => setFocus(at))}
            onClick={() => {
              if (!inputEnabled) return;
              setFocus(at);
              choose(option);
            }}
          >
            <span className="track-option-label">{option.label}</span>
            <span className="track-option-check" aria-hidden="true">
              {option.selected && <Icon name={queuedSelection ? "play" : "check"} />}
            </span>
          </button>
        ))}
      </div>
      {hasAppearance && (
        <button
          type="button"
          className="subtitle-appearance-shortcut"
          ref={appearanceButton}
          tabIndex={-1}
          data-selected={focus === options.length || undefined}
          aria-label={t("subtitles.appearance")}
          onPointerEnter={() => pointerOnly(() => {
            if (inputEnabled) setFocus(options.length);
          })}
          onClick={() => {
            if (!inputEnabled) return;
            setFocus(options.length);
            onAppearance?.();
          }}
        >
          <Icon name="sliders" />
          <span>
            {t("subtitles.shortcut")}
            <small>{t("subtitles.shortcutHint")}</small>
          </span>
          <Icon name="chevronRight" />
        </button>
      )}
    </div>
  );
}

function trackIdentityOf(
  option: TrackPickerOption,
  tracks: readonly MediaTrack[],
): string | null {
  const track = tracks.find((item) => item.id === option.id);
  return track ? track.identity : null;
}
