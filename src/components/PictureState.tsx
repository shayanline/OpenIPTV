import { useEffect, useState } from "react";
import { useLocale } from "../hooks/useLocale";
import { Icon } from "./Icon";
import { Text } from "./Text";
import { KeyGuide } from "./KeyGuide";
import { explain } from "../services/errors";

/**
 * What is happening to the picture, in the middle of the picture.
 *
 * One rule divides this from the banner along the bottom, and it is worth stating because the
 * two used to overlap: this reports on the picture, the banner reports on the channel.
 * Connecting, waiting and failed are all things happening to the picture, so they are
 * said here, once, where the picture is missing.
 *
 * One surface for all four, and that is the point rather than a tidy-up.
 *
 * One surface whose words change, not several that take turns. A channel that fails
 * is retried automatically, so the two swapped places every few seconds: a card would unmount, a
 * different card would mount somewhere else on the screen, and the whole thing flashed on every
 * cycle. A fault that cleared within a frame or two flashed a card nobody could read. Since they
 * are the same statement at different moments, they are now the same box, and only the words
 * inside it change.
 *
 * Words, not only a spinner. A slow connection and a channel that is off the air look exactly
 * alike for the first half minute, and the viewer is the one deciding whether to keep waiting.
 */

/** How long a channel may take before the wait is worth remarking on. */
const SLOW_AFTER_S = 8;

/**
 * How long a fault must last before it is worth telling anybody about.
 *
 * Recoverable faults come and go in milliseconds: a segment that fails and is refetched, a
 * decoder that resets itself. Announcing those is worse than useless, because a message that
 * appears and vanishes before it can be read is only a flash of light. Anything still wrong
 * half a second later is real.
 */
const FAULT_SETTLE_MS = 500;

export function PictureState({
  channel,
  busy,
  filling,
  waited,
  fault,
  finite,
  paused = false,
  owner,
}: {
  /** The channel this is about, named only when something has gone wrong with it. */
  channel: string;
  busy: boolean;
  /** How full the buffer is, where the engine says, and null where it does not. */
  filling: number | null;
  /** Seconds spent waiting for this channel to start. */
  waited: number;
  /** The engine's name for the fault, or empty when there is none. Only terminal faults reach here. */
  fault: string;
  finite: boolean;
  paused?: boolean;
  owner?: object;
}) {
  const { t, number } = useLocale();
  /*
   * A fault is shown once it has lasted, and dropped the moment it clears.
   *
   * Slow to appear and quick to go, which is the right way round: nobody minds a card arriving
   * half a second late, and everybody minds one that is still apologising after the picture has
   * come back.
   */
  const identity = owner ?? channel;
  const [settled, setSettled] = useState({ fault: "", owner: identity });
  useEffect(() => {
    if (!fault) {
      setSettled({ fault: "", owner: identity });
      return;
    }
    const t = window.setTimeout(() => setSettled({ fault, owner: identity }), FAULT_SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [fault, identity]);

  if (fault && settled.fault === fault && settled.owner === identity) {
    const reason = explain(settled.fault);
    return (
      <div className="plate picture-state failed" role="alert">
        <section
          className="picture-state-content"
          aria-label={t(reason.whyKey)}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: A scrollable reading region needs keyboard focus.
          tabIndex={0}
        >
          <div className="picture-state-heading">
            <span className="picture-state-mark error">
              <Icon name="warn" />
            </span>
            <div className="picture-state-heading-copy">
              <h2 className="picture-state-word">{t(reason.whyKey)}</h2>
              <p className="picture-state-channel">{channel || t("channel.unnamed")}</p>
              <p className="picture-state-note">{t("picture.retry")}</p>
            </div>
          </div>
        </section>

        {/* The banner is hidden while this is up, so this is the only guide on screen and it
            has to be complete, including the way out. */}
        <KeyGuide
          className="picture-state-keys ruled"
          items={
            [
              ...(finite ? [] : [
                { keys: ["\u2191", "\u2193"], label: t("common.anotherChannel") },
              ]),
              { keys: ["OK"], label: t("library.retry") },
              { keys: ["Return"], label: t(finite ? "common.back" : "common.closeApp") },
            ]
          }
        />
      </div>
    );
  }

  if (paused && !busy && !fault) {
    return (
      <div
        className="plate picture-state paused"
        role="status"
        aria-label={t("common.playPause")}
      >
        <span className="picture-state-mark">
          <Icon name="pause" />
        </span>
        <Text value={channel} className="picture-state-channel" />
        <p className="picture-state-word">{t("common.play")}</p>
      </div>
    );
  }

  if (busy) {
    return (
      <div className="plate picture-state" role="status">
        <span className="spinner" aria-hidden="true" />
        {/*
         * The television reports how full its buffer is, so say so rather than turning a
         * ring at somebody. It is the difference between a channel that is arriving slowly
         * and one that is not arriving, which is the question a viewer is actually asking,
         * and it is the one thing on this screen that a spinner cannot answer.
         *
         * Only the set sends it. In a browser this is null and the word is what it was.
         */}
        <p className="picture-state-word">
          {filling === null
            ? t("picture.connecting")
            : t("picture.connectingPercent", { percent: number(filling) })}
        </p>
        {waited >= SLOW_AFTER_S && <p className="picture-state-note">{t("picture.slow")}</p>}
      </div>
    );
  }

  return null;
}
