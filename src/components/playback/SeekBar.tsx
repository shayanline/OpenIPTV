import { useRef } from "react";
import { pointerOnly } from "../../hooks/usePointerAwake";
import { useLocale } from "../../hooks/useLocale";
import { clampSeekTarget } from "../../services/playbackRange";
import type { SeekRange } from "../../types";
import { clock } from "../PlaybackBanner";
import { Text } from "../Text";

export interface SeekBarProps {
  range: SeekRange;
  position: number;
  target: number;
  requestedTarget?: number;
  focused: boolean;
  pending?: boolean;
  disabled?: boolean;
  live: boolean;
  showGoLive: boolean;
  goLiveFocused: boolean;
  onTarget(target: number): void;
  onCommit(target: number): void;
  onCancel(): void;
  onGoLive(): void;
  onFocus(focus: "seek" | "go-live"): void;
}

/**
 * The timeline inside the deck. Blue is what has played and white marks the selected
 * destination until it loads. An outlined point retains a loading request while the
 * viewer previews another target. Focus thickens the track and grows the thumb. The track
 * carries no border, since a seek bar inside a box reads as decoration rather than position.
 *
 * Live adds two things finite never has: the oldest available time on the left names the
 * start of the DVR window, and the right end is either a Live badge at the edge or a Go live
 * action while the playhead is behind it.
 */
export function SeekBar({
  range,
  position,
  target,
  requestedTarget,
  focused,
  pending = false,
  disabled = false,
  live,
  showGoLive,
  goLiveFocused,
  onTarget,
  onCommit,
  onCancel,
  onGoLive,
  onFocus,
}: SeekBarProps) {
  const { t, direction, time } = useLocale();
  const span = Math.max(range.endSeconds - range.startSeconds, 1);
  const percent = (value: number) =>
    Math.min(100, Math.max(0, ((value - range.startSeconds) / span) * 100));
  const pointStyle = (value: number): React.CSSProperties =>
    direction === "rtl" ? { right: `${percent(value)}%` } : { left: `${percent(value)}%` };
  /*
   * A live window starts at a wall clock moment, not at a stream position: the oldest
   * programme still in the window began at now minus the measured span.
   */
  const startLabel = live ? time(new Date(Date.now() - span * 1000)) : clock(position);
  const previewing = pending || (focused && Math.abs(target - position) >= 0.5);
  const showTarget = focused || pending;

  const pointerId = useRef<number | null>(null);
  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (event.clientX - rect.left) / rect.width;
    const clampedRatio = Math.min(1, Math.max(0, direction === "rtl" ? 1 - ratio : ratio));
    const next = clampSeekTarget(range.startSeconds + clampedRatio * span, range);
    onTarget(next);
    return next;
  };

  return (
    <div className={`seekbar${focused ? " focused" : ""}${disabled ? " disabled" : ""}${previewing ? " previewing" : ""}`}>
      <span className="seekbar-time seekbar-start">{startLabel}</span>
      <div
        className="seekbar-track"
        role="slider"
        tabIndex={-1}
        data-control="seek"
        data-selected={focused || undefined}
        aria-label={t("deck.seek")}
        aria-disabled={disabled || undefined}
        aria-valuemin={Math.floor(range.startSeconds)}
        aria-valuemax={Math.floor(range.endSeconds)}
        aria-valuenow={Math.floor(target)}
        aria-valuetext={clock(target)}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0 || event.isPrimary === false) return;
          onFocus("seek");
          pointerId.current = event.pointerId;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          point(event);
        }}
        onPointerMove={(event) => {
          if (pointerId.current === event.pointerId) point(event);
        }}
        onPointerUp={(event) => {
          if (pointerId.current !== event.pointerId) return;
          const next = point(event);
          pointerId.current = null;
          event.currentTarget.releasePointerCapture?.(event.pointerId);
          if (next !== undefined) onCommit(next);
        }}
        onPointerCancel={(event) => {
          if (pointerId.current !== event.pointerId) return;
          pointerId.current = null;
          event.currentTarget.releasePointerCapture?.(event.pointerId);
          onCancel();
        }}
        onLostPointerCapture={(event) => {
          if (pointerId.current !== event.pointerId) return;
          pointerId.current = null;
          onCancel();
        }}
      >
        <div className="seekbar-played" style={{ width: `${percent(position)}%` }} />
        <div
          className="seekbar-preview-fill"
          style={{ width: `${percent(showTarget ? target : position)}%` }}
          aria-hidden="true"
        />
        <div className="seekbar-current" style={pointStyle(position)} aria-hidden="true" />
        {requestedTarget !== undefined && Math.abs(requestedTarget - target) >= 0.5 && (
          <div
            className="seekbar-requested"
            style={pointStyle(requestedTarget)}
            aria-hidden="true"
          />
        )}
        <div className="seekbar-thumb" style={pointStyle(showTarget ? target : position)} />
        <div
          className={`seekbar-target ${showTarget ? "visible" : ""}`}
          style={pointStyle(target)}
          aria-hidden={!showTarget}
        >
          {clock(target)}
        </div>
      </div>
      {live ? (
        showGoLive ? (
          <button
            type="button"
            className="btn tonal seekbar-golive"
            data-control="go-live"
            data-selected={goLiveFocused || undefined}
            disabled={disabled}
            onPointerEnter={() => pointerOnly(() => onFocus("go-live"))}
            onClick={() => {
              onFocus("go-live");
              onGoLive();
            }}
          >
            <Text value={t("deck.goLive")} />
          </button>
        ) : (
          <span className="seekbar-time seekbar-end">
            {range.liveEdge ? "--:--" : `−${clock(Math.max(0, range.endSeconds - position))}`}
          </span>
        )
      ) : (
        <span className="seekbar-time seekbar-end">{clock(range.endSeconds)}</span>
      )}
    </div>
  );
}
