import { useLayoutEffect, useRef, useState } from "react";
import { ASPECTS, useSettings } from "../../stores/settings";
import { useLocale } from "../../hooks/useLocale";
import { Choice, PageHeader, Row, Toggle } from "./Field";
import { stopRepair } from "../../services/repair";
import { onAndroid } from "../../services/android";
import { STREAM_QUALITY_MODES } from "../../services/playbackQuality";
import type { SettingsDetailNavigation } from "../Settings";
import { SubtitleAppearance } from "./SubtitleAppearance";
import { Icon } from "../Icon";

export function Playback({
  navigation,
  initialSubtitleAppearance = false,
  onPreviewSubtitles,
}: {
  navigation: SettingsDetailNavigation;
  initialSubtitleAppearance?: boolean;
  onPreviewSubtitles: () => void;
}) {
  const s = useSettings();
  const { t } = useLocale();
  const [showSubtitles, setShowSubtitles] = useState(initialSubtitleAppearance);
  const initialSubtitles = useRef(initialSubtitleAppearance);
  useLayoutEffect(() => {
    if (!initialSubtitles.current) return;
    initialSubtitles.current = false;
    navigation.open(
      "subtitle-appearance",
      t("subtitles.appearance"),
      "subtitle-appearance",
      () => setShowSubtitles(false),
    );
  }, [navigation.open, t]);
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

  if (showSubtitles) return <SubtitleAppearance onPreview={onPreviewSubtitles} />;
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
      <Row label={t("quality.title")} hint={t(`quality.${s.streamQuality}Hint`)}>
        <Choice
          label={t("quality.title")}
          options={STREAM_QUALITY_MODES.map((id) => ({ id, label: t(`quality.${id}`) }))}
          value={s.streamQuality}
          onChange={(id) => s.set("streamQuality", id)}
        />
      </Row>
      <Row label={t("subtitles.appearance")} hint={t("subtitles.appearanceHint")}>
        <button
          type="button"
          className="btn tonal"
          data-settings-focus="subtitle-appearance"
          data-ok-guide={t("common.open")}
          aria-label={`${t("common.open")}, ${t("subtitles.appearance")}`}
          onClick={() => navigation.transition(() => {
            setShowSubtitles(true);
            navigation.open(
              "subtitle-appearance",
              t("subtitles.appearance"),
              "subtitle-appearance",
              () => setShowSubtitles(false),
            );
          })}
        >
          <Icon name="sliders" />
          <span>{t("common.open")}</span>
        </button>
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
