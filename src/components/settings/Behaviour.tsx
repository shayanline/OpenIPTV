import { ASPECTS, useSettings } from "../../stores/settings";
import { useLocale } from "../../hooks/useLocale";
import { Choice, PageHeader, Row, Toggle } from "./Field";
import { stopRepair } from "../../services/repair";
import { onAndroid } from "../../services/android";

export function Playback() {
  const s = useSettings();
  const { t } = useLocale();
  const aspects = ASPECTS.map((aspect) => ({
    ...aspect,
    label: t(
      aspect.id === "auto"
        ? "settings.auto"
        : aspect.id === "fill"
        ? "settings.fill"
        : aspect.id === "fit"
          ? "settings.fit"
          : "settings.stretch",
    ),
    note: t(
      aspect.id === "auto"
        ? "settings.autoHint"
        : aspect.id === "fill"
        ? "settings.fillHint"
        : aspect.id === "fit"
          ? "settings.fitHint"
          : "settings.stretchHint",
    ),
  }));

  return (
    <>
      <PageHeader title={t("settings.playback")} />
      <Row
        label={t("settings.screenFit")}
        hint={aspects.find((a) => a.id === s.aspectId)?.note}
      >
        <Choice
          label={t("settings.screenFit")}
          options={aspects}
          value={s.aspectId}
          onChange={(id) => s.set("aspectId", id)}
        />
      </Row>
      <Row label={t("settings.resumeLast")} hint={t("settings.resumeLastHint")}>
        <Toggle
          label={t("settings.resumeLast")}
          value={s.resumeLast}
          onChange={(value) => s.set("resumeLast", value)}
        />
      </Row>
      {!onAndroid() && (
        <Row label={t("settings.compatibility")} hint={t("settings.compatibilityHint")}>
          <Toggle
            label={t("settings.compatibility")}
            value={s.compatibility}
            onChange={(v) => {
              s.set("compatibility", v);
              // Turning it off must release the socket and its refresh loop immediately.
              if (!v) stopRepair();
            }}
          />
        </Row>
      )}
      <Row label={t("settings.playbackInfo")} hint={t("settings.playbackInfoHint")}>
        <Toggle
          label={t("settings.playbackInfo")}
          value={s.showPlaybackStats}
          onChange={(value) => s.set("showPlaybackStats", value)}
        />
      </Row>
      <Row
        label={t("settings.continuousReconnect")}
        hint={t("settings.continuousReconnectHint")}
      >
        <Toggle
          label={t("settings.continuousReconnect")}
          value={s.continuousReconnect}
          onChange={(value) => s.set("continuousReconnect", value)}
        />
      </Row>
    </>
  );
}
