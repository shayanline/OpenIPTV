import { useMemo } from "react";
import { useLocale } from "../../hooks/useLocale";
import { APP_VERSION } from "../../meta";
import { qrPath } from "../../services/qr";
import { currentUpdateChannel, UPDATE_GUIDES } from "../../services/updates";
import { type UpdateMode, useSettings } from "../../stores/settings";
import { useUpdates } from "../../stores/updates";
import { Icon } from "../Icon";
import { OptionPicker } from "../OptionPicker";
import { PageHeader, Row } from "./Field";

/**
 * The installed and latest versions, a manual check and where this installation is updated.
 *
 * The app never installs anything. Samsung and the direct APK link to the guide through a QR code,
 * because a television rarely has a browser worth sending anyone to, and Google Play opens its
 * own listing.
 */
export function Updates() {
  const { t, dateTime } = useLocale();
  const channel = currentUpdateChannel();
  const play = channel === "play";
  const mode = useSettings((state) => state.updateMode);
  const setSetting = useSettings((state) => state.set);
  const status = useUpdates((state) => state.status);
  const latest = useUpdates((state) => (play ? null : state.latest));
  const notes = useUpdates((state) => state.notes);
  const checkedAt = useUpdates((state) => state.checkedAt);
  const check = useUpdates((state) => state.check);
  const guide = channel && channel !== "play" ? UPDATE_GUIDES[channel] : "";
  const qr = useMemo(() => (guide ? qrPath(guide) : null), [guide]);

  const statusText =
    status === "failed"
      ? t("updates.failed")
      : play
        ? t("updates.googlePlayHint")
        : status === "checking"
          ? t("updates.checking")
          : latest
            ? t("updates.available", { version: latest })
            : status === "current"
              ? t("updates.upToDate")
              : t("updates.notChecked");
  const checkedText =
    !play && checkedAt && status !== "checking"
      ? ` ${t("updates.lastChecked", { time: dateTime(new Date(checkedAt)) })}`
      : "";
  const modes: { value: UpdateMode; label: string; hint: string }[] = [
    { value: "notify", label: t("updates.modeNotify"), hint: t("updates.modeNotifyHint") },
    { value: "badge", label: t("updates.modeBadge"), hint: t("updates.modeBadgeHint") },
    { value: "off", label: t("updates.modeOff"), hint: t("updates.modeOffHint") },
  ];

  return (
    <>
      <PageHeader title={t("updates.title")} />
      <div className="updates-summary">
        <img className="about-app-icon" src="./icon.svg" alt="" />
        <dl className="updates-versions">
          <div>
            <dt>{t("updates.installed")}</dt>
            <dd>{APP_VERSION}</dd>
          </div>
          {latest && (
            <div>
              <dt>{t("updates.latest")}</dt>
              <dd>{latest}</dd>
            </div>
          )}
        </dl>
      </div>
      <Row label={t("updates.check")} hint={`${statusText}${checkedText}`}>
        <button
          type="button"
          className="btn tonal settings-about-action"
          data-settings-focus="updates-check"
          data-ok-guide={t(play ? "updates.openGooglePlay" : "updates.checkNow")}
          aria-label={t(play ? "updates.openGooglePlay" : "updates.check")}
          aria-busy={(!play && status === "checking") || undefined}
          onClick={() => void check("manual")}
        >
          {!play && status === "checking" ? (
            <span className="spinner small" />
          ) : (
            <Icon name={play ? "update" : "refresh"} />
          )}
          <span>{t(play ? "updates.openGooglePlay" : "updates.checkNow")}</span>
        </button>
      </Row>
      {!play && (
        <Row
          label={t("updates.automatic")}
          hint={modes.find((option) => option.value === mode)?.hint}
        >
          <OptionPicker
            id="updates-mode"
            label={t("updates.automatic")}
            value={mode}
            options={modes.map(({ value, label }) => ({ value, label }))}
            onChange={(value) => setSetting("updateMode", value)}
          />
        </Row>
      )}
      {latest && notes.length > 0 && (
        <section className="settings-section updates-section">
          <h4>{t("updates.notes")}</h4>
          <ul className="updates-notes">
            {notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      )}
      {qr && (
        <section className="settings-section updates-section updates-guide">
          <div className="updates-guide-copy">
            <h4>{t("updates.howTo")}</h4>
            <p>{t(channel === "samsung" ? "updates.samsungSteps" : "updates.directSteps")}</p>
            <p>{t("updates.keepData")}</p>
            <span className="updates-guide-url" dir="ltr">
              {guide}
            </span>
          </div>
          <div className="updates-qr" role="img" aria-label={t("about.qrAlt", { url: guide })}>
            <svg viewBox={`0 0 ${qr.size} ${qr.size}`} aria-hidden="true" focusable="false">
              <path d={qr.path} />
            </svg>
          </div>
        </section>
      )}
    </>
  );
}
