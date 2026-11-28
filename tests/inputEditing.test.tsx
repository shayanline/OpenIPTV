import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TextInput } from "../src/components/TextInput";
import { KEY, useRemote } from "../src/hooks/useRemote";
import { isEditingTextInput } from "../src/services/inputEditing";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Screen({
  shown,
  onScreenKey,
  onEditingChange,
}: {
  shown: boolean;
  onScreenKey: Parameters<typeof useRemote>[0];
  onEditingChange: (editing: boolean) => void;
}) {
  useRemote(onScreenKey, true);
  return shown ? <TextInput aria-label="Server" onEditingChange={onEditingChange} /> : null;
}

test("Samsung selection and dismissal own the key even after a capture handler mounts", () => {
  vi.stubGlobal("webapis", { avplay: {} });
  const onScreenKey = vi.fn();
  const onEditingChange = vi.fn();
  const callbacks = { onScreenKey, onEditingChange };
  const view = render(<Screen shown={false} {...callbacks} />);
  view.rerender(<Screen shown {...callbacks} />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  act(() => input.focus());
  expect(document.activeElement).toBe(input);
  expect(input.readOnly).toBe(true);
  expect(isEditingTextInput(input)).toBe(false);

  fireEvent.keyDown(window, { keyCode: KEY.ENTER });
  expect(input.readOnly).toBe(false);
  expect(isEditingTextInput(input)).toBe(true);
  expect(onEditingChange).toHaveBeenLastCalledWith(true);
  fireEvent.keyDown(window, { keyCode: KEY.ENTER, repeat: true });
  expect(input.readOnly).toBe(false);
  fireEvent.keyDown(window, { keyCode: KEY.BACK });
  expect(input.readOnly).toBe(true);
  expect(document.activeElement).toBe(input);
  expect(onEditingChange).toHaveBeenLastCalledWith(false);
  expect(onScreenKey).not.toHaveBeenCalled();
});

test("Samsung navigation ignores the caret until the field is selected", () => {
  vi.stubGlobal("webapis", { avplay: {} });
  const onExitStart = vi.fn();
  render(<TextInput defaultValue="alpha" onExitStart={onExitStart} />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  act(() => input.focus());
  input.setSelectionRange(2, 2);
  fireEvent.keyDown(input, { keyCode: KEY.LEFT });
  expect(onExitStart).toHaveBeenCalledOnce();
  fireEvent.keyDown(input, { keyCode: KEY.ENTER });
  input.setSelectionRange(2, 2);
  fireEvent.keyDown(input, { keyCode: KEY.LEFT });
  expect(onExitStart).toHaveBeenCalledOnce();
  fireEvent.keyDown(window, { keyCode: KEY.IME_DONE });
  expect(input.readOnly).toBe(true);
  expect(document.activeElement).toBe(input);
});

test("moving between Samsung fields ends editing and pointer selection starts it", () => {
  vi.stubGlobal("webapis", { avplay: {} });
  const view = render(
    <>
      <TextInput aria-label="First" />
      <TextInput aria-label="Second" />
    </>,
  );
  const first = screen.getByLabelText("First") as HTMLInputElement;
  const second = screen.getByLabelText("Second") as HTMLInputElement;
  act(() => first.focus());
  fireEvent.keyDown(window, { keyCode: KEY.ENTER });
  expect(first.readOnly).toBe(false);
  act(() => second.focus());
  expect(first.readOnly).toBe(true);
  expect(second.readOnly).toBe(true);
  fireEvent.click(second);
  expect(second.readOnly).toBe(false);
  view.rerender(
    <>
      <TextInput aria-label="First" />
      <TextInput aria-label="Second" disabled />
    </>,
  );
  expect(second.readOnly).toBe(true);
  expect(isEditingTextInput(second)).toBe(false);
});

test("desktop fields retain normal typing and Enter handlers", () => {
  vi.stubGlobal("webapis", undefined);
  const onKeyDown = vi.fn();
  render(<TextInput onKeyDown={onKeyDown} />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  act(() => input.focus());
  expect(input.readOnly).toBe(false);
  fireEvent.keyDown(input, { keyCode: KEY.ENTER });
  expect(onKeyDown).toHaveBeenCalledOnce();
  expect(input.readOnly).toBe(false);
});
