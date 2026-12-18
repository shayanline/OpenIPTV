import { useEffect, useRef, useState } from "react";
import { KEY, remoteKeyCode } from "../hooks/useRemote";
import { useLocale } from "../hooks/useLocale";
import { Icon } from "./Icon";
import { TextInput } from "./TextInput";

/**
 * The query, in the channel column's header, where that column's heading otherwise goes.
 *
 * Entering Search requests the TV keyboard once. Later focus changes leave editing
 * under the viewer's control.
 *
 * It takes the place of the heading rather than sitting above it, so the results start on the
 * same line as the categories beside them. A field that pushed the rows down would leave the two
 * columns out of step, which is the ragged layout the checklist's grid rule exists to prevent.
 */
export function SearchField({
  value,
  focused,
  keyboardOpen,
  placeholder,
  ariaLabel,
  onChange,
  onClear,
  onFocus,
  onSubmit,
  onExitUp,
  onExitDown,
  onExitStart,
  onExitEnd,
  onDismissKeyboard,
  onKeyboardChange,
}: {
  value: string;
  /** Whether the cursor is on the field, as opposed to down among the results. */
  focused: boolean;
  keyboardOpen?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  onChange: (value: string) => void;
  onClear?: () => void;
  onFocus?: () => void;
  onSubmit?: (value: string) => void;
  onExitUp?: () => void;
  onExitDown?: () => void;
  onExitStart?: () => void;
  onExitEnd?: () => void;
  onDismissKeyboard?: () => void;
  onKeyboardChange?: (open: boolean) => void;
}) {
  const { t } = useLocale();
  const field = useRef<HTMLInputElement>(null);
  const [ownKeyboardOpen, setOwnKeyboardOpen] = useState(true);
  const requestKeyboard = keyboardOpen ?? ownKeyboardOpen;

  /*
   * Focus follows the cursor, in both directions.
   *
   * TV inputs keep focus after the keyboard closes so the next arrow can leave the field.
   * Moving the cursor into the results blurs the field and ends any active editing.
   */
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    if (focused) el.focus();
    else if (document.activeElement === el) el.blur();
  }, [focused]);

  return (
    <div className={`search ${focused ? "focused" : ""}`}>
      <span className="search-icon">
        <Icon name="search" />
      </span>
      <TextInput
        ref={field}
        variant="embedded"
        className="search-field"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onClear={() => {
          if (onClear) onClear();
          else {
            onChange("");
            onSubmit?.("");
          }
        }}
        onFocus={onFocus}
        onEditingChange={(open) => {
          if (keyboardOpen === undefined) setOwnKeyboardOpen(open);
          onKeyboardChange?.(open);
        }}
        editingRequested={focused && requestKeyboard}
        onEditingComplete={(value) => {
          onChange(value);
          onSubmit?.(value);
        }}
        onExitStart={onExitStart}
        onExitEnd={onExitEnd}
        onExitUp={onExitUp}
        onExitDown={onExitDown}
        onKeyDown={(event) => {
          if (event.defaultPrevented) return;
          const code = remoteKeyCode(event);
          if (code === KEY.ENTER) {
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            onSubmit?.(event.currentTarget.value);
            return;
          }
          if ((code === KEY.BACK || code === KEY.ESC) && requestKeyboard && onDismissKeyboard) {
            event.preventDefault();
            event.stopPropagation();
            onDismissKeyboard();
            return;
          }
        }}
        placeholder={placeholder ?? t("common.search")}
        aria-label={ariaLabel ?? t("search.ariaLabel")}
        spellCheck={false}
        autoComplete="off"
        /* A text field avoids a built in clear control that cannot be reached with a remote. */
        type="text"
      />
    </div>
  );
}
