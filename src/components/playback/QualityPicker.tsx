import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useListAcceleration } from "../../hooks/useListAcceleration";
import { useLocale } from "../../hooks/useLocale";
import { pointerInputActive, pointerOnly } from "../../hooks/usePointerAwake";
import { KEY, remoteKeyCode } from "../../hooks/useRemote";
import { formatNumber } from "../../services/locale";
import {
  fixedStreamQuality,
  renditionForQuality,
  type PlaybackQualityState,
  type StreamQualityChoice,
  type StreamQualityMode,
} from "../../services/playbackQuality";
import type { PlaybackTarget } from "../../types";
import { Icon } from "../Icon";

interface QualityOption {
  id: string;
  label: string;
  detail?: string;
  choice: StreamQualityChoice | null;
  selected: boolean;
}

export interface QualityPickerProps {
  state: PlaybackQualityState;
  defaultQuality: StreamQualityMode;
  kind: PlaybackTarget["kind"];
  inputEnabled?: boolean;
  onSelect(choice: StreamQualityChoice | null): boolean;
}

export function QualityPicker({
  state,
  defaultQuality,
  kind,
  inputEnabled = true,
  onSelect,
}: QualityPickerProps) {
  const { t, locale } = useLocale();
  const list = useRef<HTMLDivElement>(null);
  const prepared = useRef(false);
  const moved = useRef(false);
  const listStep = useListAcceleration(inputEnabled);
  const options = useMemo<QualityOption[]>(() => {
    const bitrate = (value: number) =>
      `${formatNumber(locale, Math.round(value / 10_000) / 100)} Mbps`;
    const selected = renditionForQuality(state.renditions, state.choice)?.id;
    const resolutionCounts = new Map<number, number>();
    for (const rendition of state.renditions) {
      if (rendition.height > 0)
        resolutionCounts.set(
          rendition.height,
          (resolutionCounts.get(rendition.height) ?? 0) + 1,
        );
    }
    return [
      {
        id: "settings",
        label: t("quality.useSettings"),
        detail: t(`quality.${defaultQuality}`),
        choice: null,
        selected: !state.remembered,
      },
      ...state.renditions
        .filter(
          (rendition) => rendition.bitrate > 0 || (rendition.width > 0 && rendition.height > 0),
        )
        .sort((first, second) => second.height - first.height || second.bitrate - first.bitrate)
        .map((rendition) => ({
          id: `rendition-${rendition.id}`,
          label:
            rendition.height > 0
              ? `${rendition.height}p`
              : rendition.bitrate > 0
                ? bitrate(rendition.bitrate)
                : t("quality.original"),
          detail:
            rendition.height > 0 &&
            rendition.bitrate > 0 &&
            (resolutionCounts.get(rendition.height) ?? 0) > 1
              ? bitrate(rendition.bitrate)
              : undefined,
          choice: fixedStreamQuality(rendition),
          selected: state.remembered && selected === rendition.id,
        })),
    ];
  }, [state.choice, state.remembered, state.renditions, defaultQuality, locale, t]);
  const [focus, setFocus] = useState(() =>
    Math.max(
      0,
      options.findIndex((option) => option.selected),
    ),
  );
  const previous = useRef(options);

  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = options;
    if (
      before.length === options.length &&
      options.every((option, at) => option.id === before[at].id)
    )
      return;
    setFocus((at) => {
      if (moved.current) {
        const retained = options.findIndex((option) => option.id === before[at]?.id);
        return retained >= 0 ? retained : Math.min(at, options.length - 1);
      }
      return Math.max(
        0,
        options.findIndex((option) => option.selected),
      );
    });
  }, [options]);

  useLayoutEffect(() => {
    if (!inputEnabled) return;
    const root = list.current;
    const target = root?.querySelectorAll<HTMLButtonElement>('[role="option"]')[focus];
    if (!root || !target) return;
    target.focus({ preventScroll: true });
    const reveal = !prepared.current || !pointerInputActive();
    prepared.current = true;
    if (!reveal || !root.clientHeight) return;
    if (target.offsetTop < root.scrollTop) root.scrollTop = target.offsetTop;
    else if (target.offsetTop + target.offsetHeight > root.scrollTop + root.clientHeight) {
      root.scrollTop = target.offsetTop + target.offsetHeight - root.clientHeight;
    }
  }, [focus, options, inputEnabled]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !inputEnabled) return;
      const code = remoteKeyCode(event);
      if (code !== KEY.UP && code !== KEY.DOWN && code !== KEY.ENTER) return;
      event.preventDefault();
      if (code === KEY.ENTER) {
        const option = options[focus];
        if (option) onSelect(option.choice);
      } else {
        const amount = listStep(code, event.repeat, "quality");
        if (amount) {
          moved.current = true;
          setFocus((at) =>
            Math.max(
              0,
              Math.min(options.length - 1, at + (code === KEY.UP ? -amount : amount)),
            ),
          );
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focus, options, inputEnabled, listStep, onSelect]);

  const rememberKey =
    kind === "live"
      ? "quality.rememberLive"
      : kind === "movie"
        ? "quality.rememberMovie"
        : kind === "episode"
          ? "quality.rememberEpisode"
          : "quality.rememberCatchup";
  return (
    <div className="quality-picker">
      <p className="quality-note">{t(state.queued ? "quality.queued" : rememberKey)}</p>
      <div
        className="track-picker"
        role="listbox"
        ref={list}
        aria-label={t("quality.title")}
        aria-disabled={!inputEnabled || undefined}
      >
        {options.map((option, at) => (
          <Fragment key={option.id}>
            {at === 1 && <div className="quality-choice-divider" aria-hidden="true" />}
            <button
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={option.selected}
              data-selected={focus === at || undefined}
              className={option.selected ? "track-option selected" : "track-option"}
              onPointerEnter={() =>
                pointerOnly(() => {
                  if (!inputEnabled) return;
                  moved.current = true;
                  setFocus(at);
                })
              }
              onClick={() => {
                if (!inputEnabled) return;
                moved.current = true;
                setFocus(at);
                onSelect(option.choice);
              }}
            >
              <span className="track-option-label">{option.label}</span>
              {option.detail && <span className="quality-option-detail">{option.detail}</span>}
              <span className="track-option-check" aria-hidden="true">
                {option.selected && <Icon name={state.queued ? "play" : "check"} />}
              </span>
            </button>
          </Fragment>
        ))}
      </div>
      {state.loading ? (
        <p className="quality-note" role="status">
          {t("library.loading")}
        </p>
      ) : state.unavailable ? (
        <p className="quality-note">{t("quality.savedUnavailable")}</p>
      ) : (
        state.renditions.length <= 1 && (
          <p className="quality-note">
            {t(state.renditions.length ? "quality.single" : "quality.unavailable")}
          </p>
        )
      )}
    </div>
  );
}
