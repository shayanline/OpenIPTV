import { useLocale } from "../hooks/useLocale";
import { Confirm } from "./Confirm";

/**
 * Shown at launch while a newer version is available and the viewer chose to be told. It opens
 * over whatever is on screen, except Settings and the exit question.
 *
 * Update info takes focus because opening Settings changes nothing. Close, RETURN and the
 * popup timeout close this prompt. Ignore update also silences future prompts for this version.
 */
export function UpdateDialog({
  version,
  onInfo,
  onLater,
  onIgnore,
}: {
  version: string;
  onInfo: () => void;
  onLater: () => void;
  onIgnore: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="update-notification">
      <Confirm
        title={t("updates.dialogTitle")}
        body={t("updates.available", { version })}
        confirmLabel={t("updates.info")}
        cancelLabel={t("common.close")}
        confirmIcon="update"
        cancelIcon={null}
        focusConfirm
        captureInput
        extraAction={{ label: t("updates.ignore"), onClick: onIgnore }}
        onConfirm={onInfo}
        onCancel={onLater}
      />
    </div>
  );
}
