import { useCallback, useLayoutEffect, useRef } from "react";
import { useLocale } from "../../hooks/useLocale";
import { KEY, useRemote } from "../../hooks/useRemote";
import { Icon } from "../Icon";
import { SubtitleLayer } from "./SubtitleLayer";

export function SubtitlePreview({ onClose }: { onClose: () => void }) {
  const { t } = useLocale();
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  useRemote(
    useCallback((code, event) => {
      if (event.defaultPrevented) return;
      if (code === KEY.BACK || code === KEY.ESC || code === KEY.ENTER) {
        event.preventDefault();
        onClose();
      } else if ([KEY.UP, KEY.DOWN, KEY.LEFT, KEY.RIGHT].includes(code as never)) {
        event.preventDefault();
        back.current?.focus({ preventScroll: true });
      }
    }, [onClose]),
  );
  return (
    <section
      className="subtitle-full-preview"
      role="dialog"
      aria-modal="true"
      aria-label={t("subtitles.previewTitle")}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        event.preventDefault();
        back.current?.focus({ preventScroll: true });
      }}
    >
      <SubtitleLayer cue={t("subtitles.sample")} hidden={false} />
      <header className="subtitle-preview-header">
        <button type="button" className="btn tonal" ref={back} onClick={onClose}>
          <Icon name="back" />
          <span>{t("common.back")}</span>
        </button>
        <span>{t("subtitles.previewTitle")}</span>
      </header>
    </section>
  );
}
