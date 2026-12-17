import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { pointerOnly } from "../../hooks/usePointerAwake";
import { KEY, remoteKeyCode } from "../../hooks/useRemote";
import type { MessageKey } from "../../services/locale";
import { Icon } from "../Icon";

export type PlaybackOption = "quality" | "audio" | "subtitles";
const OPTIONS: readonly { id: PlaybackOption; label: MessageKey }[] = [
  { id: "quality", label: "quality.title" },
  { id: "audio", label: "deck.audio" },
  { id: "subtitles", label: "deck.subtitles" },
];

export function PlaybackOptions({
  available,
  initialFocus,
  inputEnabled,
  onSelect,
}: {
  available: Record<PlaybackOption, boolean>;
  initialFocus: PlaybackOption;
  inputEnabled: boolean;
  onSelect(option: PlaybackOption): void;
}) {
  const { t } = useLocale();
  const [focus, setFocus] = useState(initialFocus);
  const root = useRef<HTMLDivElement>(null);
  const enabled = OPTIONS.filter((option) => available[option.id]);
  useLayoutEffect(() => {
    if (!available[focus] && enabled[0]) {
      setFocus(enabled[0].id);
      return;
    }
    if (inputEnabled)
      root.current?.querySelector<HTMLButtonElement>(`[data-option="${focus}"]`)?.focus();
  }, [available, enabled, focus, inputEnabled]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!inputEnabled || event.defaultPrevented) return;
      const key = remoteKeyCode(event);
      if (key !== KEY.UP && key !== KEY.DOWN && key !== KEY.ENTER) return;
      event.preventDefault();
      if (key === KEY.ENTER) {
        if (available[focus]) onSelect(focus);
        return;
      }
      const at = Math.max(
        0,
        enabled.findIndex((option) => option.id === focus),
      );
      const next =
        enabled[Math.max(0, Math.min(enabled.length - 1, at + (key === KEY.UP ? -1 : 1)))];
      if (next) setFocus(next.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [available, enabled, focus, inputEnabled, onSelect]);

  return (
    <div
      className="track-picker playback-options"
      role="menu"
      aria-label={t("settings.playback")}
      ref={root}
    >
      {OPTIONS.map((option) => (
        <button
          key={option.id}
          type="button"
          role="menuitem"
          aria-haspopup="dialog"
          tabIndex={-1}
          disabled={!available[option.id]}
          className="track-option"
          data-option={option.id}
          data-selected={(inputEnabled && focus === option.id) || undefined}
          onPointerEnter={() =>
            pointerOnly(() => {
              if (inputEnabled && available[option.id]) setFocus(option.id);
            })
          }
          onClick={() => {
            if (inputEnabled && available[option.id]) onSelect(option.id);
          }}
        >
          <span className="quality-option-detail" aria-hidden="true">
            <Icon name={option.id} />
          </span>
          <span className="track-option-label">{t(option.label)}</span>
        </button>
      ))}
    </div>
  );
}
