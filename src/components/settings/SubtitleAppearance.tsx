import { useLocale } from "../../hooks/useLocale";
import {
  DEFAULT_SUBTITLE_APPEARANCE,
  SUBTITLE_OPTIONS,
} from "../../services/playbackPreferences";
import { useSettings } from "../../stores/settings";
import { Icon } from "../Icon";
import { SubtitleLayer } from "../playback/SubtitleLayer";
import { Choice, PageHeader, Row, SettingsBreadcrumbs } from "./Field";

export function SubtitleAppearance({ onPreview }: { onPreview: () => void }) {
  const { t } = useLocale();
  const appearance = useSettings((state) => state.subtitleAppearance);
  const set = useSettings((state) => state.set);
  return (
    <>
      <SettingsBreadcrumbs
        items={[
          { label: t("settings.playback") },
          { label: t("subtitles.appearance") },
        ]}
      />
      <div className="subtitle-settings-header">
        <PageHeader
          title={t("subtitles.appearance")}
          description={t("subtitles.appearanceHint")}
        />
        <div className="subtitle-settings-actions">
          <button
            type="button"
            className="btn tonal"
            onClick={() => set("subtitleAppearance", { ...DEFAULT_SUBTITLE_APPEARANCE })}
          >
            <span>{t("subtitles.reset")}</span>
          </button>
        </div>
      </div>
      <section className="subtitle-style-sample" aria-label={t("subtitles.previewTitle")}>
        <div className="subtitle-sample-scene" aria-hidden="true">
          <SubtitleLayer cue={t("subtitles.sample")} hidden={false} />
        </div>
        <button
          type="button"
          className="subtitle-sample-action"
          data-settings-focus="subtitle-preview"
          data-settings-detail-first
          data-ok-guide={t("common.open")}
          aria-haspopup="dialog"
          onClick={onPreview}
        >
          <span className="subtitle-sample-cta">
            <Icon name="expand" />
            <span>{t("subtitles.preview")}</span>
          </span>
        </button>
      </section>
      <Row label={t("subtitles.textSize")} hint={t("subtitles.textSizeHint")}>
        <Choice
          label={t("subtitles.textSize")}
          options={SUBTITLE_OPTIONS.size.map((option) => ({ id: option.id, label: t(option.label) }))}
          value={appearance.size}
          onChange={(size) => set("subtitleAppearance", { ...appearance, size })}
        />
      </Row>
      <Row label={t("subtitles.textColour")} hint={t(`subtitles.${appearance.colour}Hint`)}>
        <Choice
          label={t("subtitles.textColour")}
          options={SUBTITLE_OPTIONS.colour.map((option) => ({ id: option.id, label: t(option.label) }))}
          value={appearance.colour}
          onChange={(colour) => set("subtitleAppearance", { ...appearance, colour })}
        />
      </Row>
      <Row label={t("subtitles.background")} hint={t(`subtitles.${appearance.background}Hint`)}>
        <Choice
          label={t("subtitles.background")}
          options={SUBTITLE_OPTIONS.background.map((option) => ({ id: option.id, label: t(option.label) }))}
          value={appearance.background}
          onChange={(background) => set("subtitleAppearance", { ...appearance, background })}
        />
      </Row>
      <Row label={t("subtitles.position")} hint={t(`subtitles.${appearance.position}Hint`)}>
        <Choice
          label={t("subtitles.position")}
          options={SUBTITLE_OPTIONS.position.map((option) => ({ id: option.id, label: t(option.label) }))}
          value={appearance.position}
          onChange={(position) => set("subtitleAppearance", { ...appearance, position })}
        />
      </Row>
    </>
  );
}
