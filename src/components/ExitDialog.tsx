import { useState } from "react";
import { useLocale } from "../hooks/useLocale";
import { closeTVApp, isTV } from "../services/tvPlatform";
import { Confirm } from "./Confirm";

/**
 * Samsung's input guide says RETURN on the application's home screen closes the
 * application, and recommends confirming first. Without this the app is a place a viewer
 * can enter and not leave with the button that everywhere else means "leave".
 */
export const exitApp = closeTVApp;

export function ExitDialog({
  onConfirm,
  onCancel,
}: {
  /** Runs before the application exits, so playback is released first. */
  onConfirm?: () => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const [blocked, setBlocked] = useState(false);
  return (
    <Confirm
      title={t("exit.question")}
      body={t(blocked ? "exit.browserBlocked" : isTV() ? "exit.body" : "exit.browserBody")}
      confirmLabel={t("exit.confirm")}
      cancelLabel={t("exit.stay")}
      destructive
      confirmIcon="power"
      cancelIcon={null}
      onConfirm={() => {
        onConfirm?.();
        exitApp();
        if (!isTV() && !window.closed) setBlocked(true);
      }}
      onCancel={onCancel}
    />
  );
}
