import {
  forwardRef,
  useCallback,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
} from "react";
import { KEY, remoteKeyCode } from "../hooks/useRemote";
import { handleTextInputRemote, registerTextInput } from "../services/inputEditing";
import { isTV } from "../services/tvPlatform";

export type TextInputExit = "start" | "end" | "up" | "down";

export function textInputExit(
  input: HTMLInputElement,
  code: number,
  rtl = document.documentElement.dir === "rtl",
): TextInputExit | null {
  if (code === KEY.UP) return "up";
  if (code === KEY.DOWN) return "down";
  const start = rtl ? KEY.RIGHT : KEY.LEFT;
  const end = rtl ? KEY.LEFT : KEY.RIGHT;
  if (
    code === start &&
    (input.readOnly || (input.selectionStart === 0 && input.selectionEnd === 0))
  )
    return "start";
  if (
    code === end &&
    (input.readOnly ||
      (input.selectionStart === input.value.length &&
        input.selectionEnd === input.value.length))
  )
    return "end";
  return null;
}

export interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
  problem?: string;
  variant?: "default" | "compact" | "embedded";
  onExitStart?: () => void;
  onExitEnd?: () => void;
  onExitUp?: () => void;
  onExitDown?: () => void;
  onEditingChange?: (editing: boolean) => void;
  editingRequested?: boolean;
  onEditingComplete?: (value: string) => void;
}

export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  {
    className = "",
    invalid = false,
    problem,
    variant = "default",
    onExitStart,
    onExitEnd,
    onExitUp,
    onExitDown,
    onEditingChange,
    editingRequested = false,
    onEditingComplete,
    onKeyDown,
    onFocus,
    onBlur,
    onClick,
    disabled,
    readOnly = false,
    ...props
  },
  ref,
) {
  const field = useRef<HTMLInputElement>(null);
  const nativeKeyboard = isTV();
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const switchingFocus = useRef(false);
  const latest = useRef({ disabled, readOnly, onEditingChange, onEditingComplete });
  latest.current = { disabled, readOnly, onEditingChange, onEditingComplete };
  useImperativeHandle(ref, () => field.current!, []);

  const changeEditing = useCallback((next: boolean, refocus = true) => {
    const input = field.current;
    if (
      !input ||
      editingRef.current === next ||
      (next && (latest.current.disabled || latest.current.readOnly))
    )
      return;
    editingRef.current = next;
    input.readOnly = latest.current.readOnly || !next;
    setEditing(next);
    if (refocus && document.activeElement === input) {
      // TV runtimes open their keyboard on an editable focus transition.
      switchingFocus.current = true;
      try {
        input.blur();
        input.focus({ preventScroll: true });
      } finally {
        switchingFocus.current = false;
      }
    }
    latest.current.onEditingChange?.(next);
  }, []);

  useLayoutEffect(() => {
    const input = field.current;
    if (!nativeKeyboard || !input) return;
    return registerTextInput(input, (event) => {
      const code = remoteKeyCode(event);
      const confirm = code === KEY.ENTER || code === KEY.IME_DONE;
      const cancel =
        code === KEY.BACK || code === KEY.ESC || code === KEY.IME_CANCEL;
      if (
        event.isComposing ||
        latest.current.disabled ||
        latest.current.readOnly ||
        (!confirm && !(cancel && editingRef.current))
      )
        return false;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) {
        const completed = confirm && editingRef.current;
        changeEditing(confirm && code === KEY.ENTER && !editingRef.current);
        if (completed) latest.current.onEditingComplete?.(input.value);
      }
      return true;
    });
  }, [changeEditing, nativeKeyboard]);

  useLayoutEffect(() => {
    if (nativeKeyboard && editingRequested) changeEditing(true);
  }, [changeEditing, editingRequested, nativeKeyboard]);

  useLayoutEffect(() => {
    if (!nativeKeyboard || (!disabled && !readOnly)) return;
    changeEditing(false, false);
    field.current?.blur();
  }, [changeEditing, disabled, nativeKeyboard, readOnly]);

  const generatedId = useId();
  const problemId = `${props.id ?? `input-${generatedId}`}-problem`;
  const description =
    [props["aria-describedby"], problem ? problemId : undefined].filter(Boolean).join(" ") ||
    undefined;
  return (
    <>
      <input
        {...props}
        ref={field}
        disabled={disabled}
        readOnly={readOnly || (nativeKeyboard && !editing)}
        enterKeyHint={props.enterKeyHint ?? (nativeKeyboard ? "done" : undefined)}
        data-tv-text-input={nativeKeyboard || undefined}
        aria-invalid={invalid || !!problem || undefined}
        aria-describedby={description}
        className={`text-input ${variant === "default" ? "" : variant} ${className}`.trim()}
        onKeyDown={(event) => {
          if (handleTextInputRemote(event.nativeEvent)) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          onKeyDown?.(event);
          if (event.defaultPrevented) return;
          const code = remoteKeyCode(event);
          const exit = textInputExit(event.currentTarget, code);
          const leave =
            exit === "start"
              ? onExitStart
              : exit === "end"
                ? onExitEnd
                : exit === "up"
                  ? onExitUp
                  : exit === "down"
                    ? onExitDown
                    : undefined;
          if (leave) {
            event.preventDefault();
            event.stopPropagation();
            leave();
          } else if (!exit && (code === KEY.LEFT || code === KEY.RIGHT)) {
            event.stopPropagation();
          }
        }}
        onFocus={(event) => {
          if (switchingFocus.current) {
            event.stopPropagation();
            return;
          }
          onFocus?.(event);
          if (nativeKeyboard) latest.current.onEditingChange?.(editingRef.current);
        }}
        onBlur={(event) => {
          if (switchingFocus.current) {
            event.stopPropagation();
            return;
          }
          if (nativeKeyboard) changeEditing(false, false);
          onBlur?.(event);
        }}
        onClick={(event) => {
          onClick?.(event);
          if (nativeKeyboard && !event.defaultPrevented) changeEditing(true);
        }}
      />
      {problem && (
        <p className="field-problem" id={problemId} role="alert">
          {problem}
        </p>
      )}
    </>
  );
});
