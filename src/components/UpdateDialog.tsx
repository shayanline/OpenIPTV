import { useLocale } from "../hooks/useLocale";
import { Confirm } from "./Confirm";

/**
 * Shown at launch while a newer version is available and the viewer chose to be told. It opens
 * over whatever is on screen, except Settings and the exit question.
 *
 * Opening Settings changes nothing, so it takes the focus. Later, RETURN and the popup timeout
 * all close it, and the dot on Settings stays while the update is available.
 */
export function UpdateDialog({
  version,
  onInfo,
  onLater,
}: {
  version: string;
  onInfo: () => void;
  onLater: () => void;
}) {
  const { t } = useLocale();
  return (
    <Confirm
      title={t("updates.dialogTitle")}
      body={t("updates.dialogBody", { version })}
      confirmLabel={t("updates.info")}
      cancelLabel={t("updates.later")}
      confirmIcon="update"
      cancelIcon={null}
      focusConfirm
      captureInput
      onConfirm={onInfo}
      onCancel={onLater}
    />
  );
}
