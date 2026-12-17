import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { APP_CHANGELOG, APP_CHANGELOG_HISTORY, APP_VERSION } from "../../meta";
import { qrPath } from "../../services/qr";
import { currentUpdateChannel, UPDATE_GUIDES } from "../../services/updates";
import { type UpdateMode, useSettings } from "../../stores/settings";
import { useUpdates } from "../../stores/updates";
import { Icon } from "../Icon";
import { OptionPicker } from "../OptionPicker";
import { PageHeader, Row } from "./Field";
import { SettingsDialog } from "./SettingsDialog";

/**
 * The installed and latest versions, a manual check and where this installation is updated.
 *
 * The app never installs anything. Samsung and the direct APK link to the guide through a QR code,
 * because a television rarely has a browser worth sending anyone to, and Google Play opens its
 * own listing.
 */
export function Updates({
  onAsking,
  inputEnabled = true,
}: {
  onAsking?: (asking: boolean) => void;
  inputEnabled?: boolean;
}) {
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
  const [changelog, setChangelog] = useState<string | null>(null);
  const changelogTrigger = useRef<HTMLButtonElement | null>(null);
  const notesList = useRef<HTMLUListElement>(null);
  const availableNotes = !!latest && notes.length > 0;
  const releases = useMemo(() => {
    if (!latest || notes.length === 0) return APP_CHANGELOG_HISTORY;
    return [
      { version: latest, notes },
      ...APP_CHANGELOG_HISTORY.filter((release) => release.version !== latest),
    ];
  }, [latest, notes]);
  const selectedRelease = releases.find((release) => release.version === changelog) ?? {
    version: APP_VERSION,
    notes: APP_CHANGELOG,
  };
  const changelogVersion = selectedRelease.version;
  const changelogNotes = selectedRelease.notes;

  useEffect(() => () => onAsking?.(false), [onAsking]);
  useLayoutEffect(() => {
    if (notesList.current?.parentElement) notesList.current.parentElement.scrollTop = 0;
  }, [changelogVersion]);

  const openChangelog = (trigger: HTMLButtonElement) => {
    if (!inputEnabled) return;
    changelogTrigger.current = trigger;
    trigger.focus({ preventScroll: true });
    onAsking?.(true);
    setChangelog(availableNotes ? latest : APP_VERSION);
  };
  const closeChangelog = () => {
    setChangelog(null);
    onAsking?.(false);
    changelogTrigger.current?.focus({ preventScroll: true });
  };

  const statusText =
    status === "failed"
      ? t("updates.failed")
      : play
        ? t("updates.googlePlayHint")
        : status === "checking"
          ? t("updates.checking")
          : status === "current"
            ? t("updates.upToDate")
            : t("updates.notChecked");
  const checkedText =
    !play && checkedAt
      ? t("updates.lastChecked", { time: dateTime(new Date(checkedAt)) })
      : "";
  const modes: { value: UpdateMode; label: string; hint: string }[] = [
    { value: "notify", label: t("updates.modeNotify"), hint: t("updates.modeNotifyHint") },
    { value: "badge", label: t("updates.modeBadge"), hint: t("updates.modeBadgeHint") },
    { value: "off", label: t("updates.modeOff"), hint: t("updates.modeOffHint") },
  ];

  return (
    <>
      <div className="updates-page-heading">
        <PageHeader title={t("updates.title")} />
        <div className="updates-page-actions">
          <button
            type="button"
            className="btn tonal settings-about-action"
            data-settings-focus="updates-check"
            data-ok-guide={t(play ? "updates.openGooglePlay" : "updates.checkNow")}
            aria-label={t(play ? "updates.openGooglePlay" : "updates.check")}
            aria-busy={(!play && status === "checking") || undefined}
            disabled={!inputEnabled || (!play && status === "checking")}
            onClick={() => void check("manual")}
          >
            {!play && status === "checking" ? (
              <span className="spinner small" />
            ) : (
              <Icon name={play ? "update" : "refresh"} />
            )}
            <span>
              {t(play ? "updates.openGooglePlay" : status === "checking" ? "updates.checking" : "updates.checkNow")}
            </span>
          </button>
          {checkedText && <p className="updates-last-checked">{checkedText}</p>}
        </div>
      </div>

      <section className={`updates-summary${latest ? " available" : ""}`}>
        <img className="about-app-icon" src="./icon.svg" alt="" />
        <div className="updates-release">
          <p className="updates-release-label">
            {t(latest ? "updates.dialogTitle" : "updates.installed")}
          </p>
          <h4 className="updates-release-version">{latest ?? APP_VERSION}</h4>
          <p className="updates-release-detail">
            {latest ? (
              <>
                {t("updates.installed")}: <span>{APP_VERSION}</span>
              </>
            ) : (
              statusText
            )}
          </p>
        </div>
        <button
          type="button"
          className="btn tonal settings-about-action updates-changelog-action"
          data-settings-focus="updates-changelog"
          data-ok-guide={t("updates.viewChangelog")}
          onClick={(event) => openChangelog(event.currentTarget)}
        >
          <Icon name="about" />
          <span>{t("updates.viewChangelog")}</span>
        </button>
      </section>
      {latest && status === "failed" && (
        <p className="updates-feedback" role="alert">{t("updates.failed")}</p>
      )}
      {latest && qr && (
        <section className="updates-guide">
          <div className="updates-guide-copy">
            <h4>{t("updates.howTo")}</h4>
            <p>{t(channel === "samsung" ? "updates.samsungSteps" : "updates.directSteps")}</p>
            <p>{t("updates.keepData")}</p>
          </div>
          <div className="updates-qr" role="img" aria-label={t("about.qrAlt", { url: guide })}>
            <svg viewBox={`0 0 ${qr.size} ${qr.size}`} aria-hidden="true" focusable="false">
              <path d={qr.path} />
            </svg>
          </div>
        </section>
      )}
      {!play && (
        <section className="updates-preferences">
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
        </section>
      )}
      {changelog && (
        <SettingsDialog
          title={t("updates.notes")}
          className="updates-changelog-dialog"
          inputEnabled={inputEnabled}
          onClose={closeChangelog}
          reading
          headerContent={
            <OptionPicker
              label={t("updates.changelogVersion", { version: changelogVersion })}
              value={changelogVersion}
              options={releases.map((release) => ({
                value: release.version,
                label:
                  release.version === APP_VERSION
                    ? `${release.version} (${t("updates.installed")})`
                    : release.version === latest
                      ? `${release.version} (${t("updates.latest")})`
                      : release.version,
              }))}
              onChange={setChangelog}
            />
          }
        >
          <ul className="updates-notes" ref={notesList}>
            {changelogNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </SettingsDialog>
      )}
    </>
  );
}
