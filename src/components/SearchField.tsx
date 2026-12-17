import { useEffect, useRef } from "react";
import { KEY, remoteKeyCode } from "../hooks/useRemote";
import { useLocale } from "../hooks/useLocale";
import { isTV } from "../services/tvPlatform";
import { Icon } from "./Icon";
import { TextInput } from "./TextInput";

/**
 * The query, in the channel column's header, where that column's heading otherwise goes.
 *
 * Search requests the TV keyboard as soon as its query field receives focus.
 * Other text fields keep remote focus separate from editing.
 *
 * It takes the place of the heading rather than sitting above it, so the results start on the
 * same line as the categories beside them. A field that pushed the rows down would leave the two
 * columns out of step, which is the ragged layout the checklist's grid rule exists to prevent.
 */
export function SearchField({
  value,
  focused,
  keyboardOpen = true,
  shown,
  total,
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
  showCount = true,
}: {
  value: string;
  /** Whether the cursor is on the field, as opposed to down among the results. */
  focused: boolean;
  keyboardOpen?: boolean;
  /** How many results the column is holding. */
  shown: number;
  /** How many matched altogether, which is the larger number when the list has been capped. */
  total: number;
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
  showCount?: boolean;
}) {
  const { t, number } = useLocale();
  const field = useRef<HTMLInputElement>(null);
  const nativeKeyboard = isTV();

  /*
   * Focus follows the cursor, in both directions.
   *
   * TV inputs keep focus after the keyboard closes so the next arrow can leave the field.
   * Moving the cursor into the results blurs the field and ends any active editing.
   */
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    if (focused && (nativeKeyboard || keyboardOpen)) el.focus();
    else if (document.activeElement === el) el.blur();
  }, [focused, keyboardOpen, nativeKeyboard]);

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
        onEditingChange={onKeyboardChange}
        editingRequested={focused && keyboardOpen}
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
          if ((code === KEY.BACK || code === KEY.ESC) && onDismissKeyboard) {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.blur();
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
      {/*
       * How many, in the same chip the rail uses for a category's count.
       *
       * Silent until something has been typed, because "0" against an empty field reads as a
       * search that failed rather than one that has not happened yet.
       *
       * "300+" rather than the true total when the list has been capped. The exact number is
       * known and printing it would be worse: a chip reading 4,211 above a list holding three
       * hundred invites somebody to scroll to the end looking for the rest.
       */}
      {showCount && !!value.trim() && (
        <span className="count">{total > shown ? `${number(shown)}+` : number(total)}</span>
      )}
    </div>
  );
}
