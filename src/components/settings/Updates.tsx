import { useMemo } from "react";
import { useLocale } from "../../hooks/useLocale";
import { APP_VERSION } from "../../meta";
import { androidCommand } from "../../services/android";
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
  const mode = useSettings((state) => state.updateMode);
  const setSetting = useSettings((state) => state.set);
  const status = useUpdates((state) => state.status);
  const latest = useUpdates((state) => state.latest);
  const notes = useUpdates((state) => state.notes);
  const checkedAt = useUpdates((state) => state.checkedAt);
  const check = useUpdates((state) => state.check);
  const channel = currentUpdateChannel();
  const guide = channel && channel !== "play" ? UPDATE_GUIDES[channel] : "";
  const qr = useMemo(() => (guide ? qrPath(guide) : null), [guide]);

  const statusText =
    status === "checking"
      ? t("updates.checking")
      : status === "failed"
        ? t("updates.failed")
        : latest
          ? t("updates.available", { version: latest })
          : status === "current"
            ? t("updates.upToDate")
            : t("updates.notChecked");
  const checkedText =
    checkedAt && status !== "checking"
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
          data-ok-guide={t("updates.checkNow")}
          aria-label={t("updates.check")}
          aria-busy={status === "checking" || undefined}
          onClick={() => void check("manual")}
        >
          {status === "checking" ? <span className="spinner small" /> : <Icon name="refresh" />}
          <span>{t("updates.checkNow")}</span>
        </button>
      </Row>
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
      {channel === "play" && (
        <section className="settings-section updates-section">
          <h4>{t("updates.howTo")}</h4>
          <Row label={t("updates.googlePlay")} hint={t("updates.googlePlayHint")}>
            <button
              type="button"
              className="btn tonal settings-about-action"
              data-settings-focus="updates-play"
              data-ok-guide={t("common.open")}
              aria-label={t("updates.openGooglePlay")}
              onClick={() => androidCommand({ action: "store" })}
            >
              <Icon name="update" />
              <span>{t("updates.openGooglePlay")}</span>
            </button>
          </Row>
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
