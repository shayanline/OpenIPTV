import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { TextInput } from "../src/components/TextInput";
import { SearchField } from "../src/components/SearchField";
import { KEY, useRemote } from "../src/hooks/useRemote";
import { isEditingTextInput } from "../src/services/inputEditing";
import { TV_TARGETS } from "../src/services/tvTargets";

afterEach(() => {
  cleanup();
  document.documentElement.dir = "";
  document.querySelectorAll("meta[data-input-test-platform]").forEach((meta) => {
    meta.remove();
  });
  vi.unstubAllGlobals();
});

function selectTV(target: string) {
  vi.stubGlobal("webapis", undefined);
  if (target === "tizen") {
    vi.stubGlobal("webapis", { avplay: {} });
    return;
  }
  if (target === "android") {
    vi.stubGlobal("OpenIPTVAndroid", { postMessage: vi.fn() });
    return;
  }
  const meta = document.createElement("meta");
  meta.name = "openiptv-platform";
  meta.content = target;
  meta.dataset.inputTestPlatform = "";
  document.head.appendChild(meta);
}

const otherTVs = ["android", ...Object.keys(TV_TARGETS)];

function SearchHarness({
  onSubmit,
  autoEdit = false,
}: {
  onSubmit: (value: string) => void;
  autoEdit?: boolean;
}) {
  const [value, setValue] = useState("News");
  const [keyboardOpen, setKeyboardOpen] = useState(autoEdit);
  return (
    <SearchField
      value={value}
      onChange={setValue}
      onSubmit={onSubmit}
      focused
      keyboardOpen={keyboardOpen}
      onKeyboardChange={setKeyboardOpen}
    />
  );
}

test.each(["tizen", "android"])(
  "%s opens the native keyboard on Search entry and commits only when Done is pressed",
  (target) => {
    selectTV(target);
    const onSubmit = vi.fn();
    render(<SearchHarness onSubmit={onSubmit} autoEdit />);
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(document.activeElement === input).toBe(true);
    expect(input.readOnly).toBe(false);
    expect(isEditingTextInput(input)).toBe(true);
    fireEvent.change(input, { target: { value: "Local search" } });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { keyCode: KEY.IME_DONE });
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("Local search");
    expect(input.readOnly).toBe(true);
    expect(isEditingTextInput(input)).toBe(false);
    expect(document.activeElement === input).toBe(true);
    act(() => {
      input.blur();
      input.focus();
    });
    expect(isEditingTextInput(input)).toBe(false);
    expect(input.readOnly).toBe(true);
    fireEvent.keyDown(window, { keyCode: KEY.ENTER });
    expect(isEditingTextInput(input)).toBe(true);
    expect(onSubmit).toHaveBeenCalledOnce();
  },
);

test.each([
  ["tizen", "ltr"],
  ["tizen", "rtl"],
  ["android", "ltr"],
  ["android", "rtl"],
])(
  "%s password visibility is remote accessible in %s without replacing native editing",
  (target, direction) => {
    selectTV(target);
    document.documentElement.dir = direction;
    const ref = createRef<HTMLInputElement>();
    render(
      <>
        <TextInput
          ref={ref}
          aria-label="Password"
          type="password"
          defaultValue="fixture-value"
        />
        <button type="button">Next field</button>
      </>,
    );
    const input = screen.getByLabelText("Password") as HTMLInputElement;
    const inlineEnd = direction === "rtl" ? KEY.LEFT : KEY.RIGHT;
    const inlineStart = direction === "rtl" ? KEY.RIGHT : KEY.LEFT;
    act(() => input.focus());
    expect(input.type).toBe("password");
    expect(ref.current).toBe(input);
    fireEvent.keyDown(window, { keyCode: inlineEnd });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show password" }));
    fireEvent.keyDown(window, { keyCode: KEY.ENTER });
    expect(input.type).toBe("text");
    expect(input.value).toBe("fixture-value");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Hide password" }));
    fireEvent.keyDown(window, { keyCode: KEY.ENTER, repeat: true });
    expect(input.type).toBe("text");
    fireEvent.keyDown(window, { keyCode: inlineStart });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(window, { keyCode: KEY.ENTER });
    expect(isEditingTextInput(input)).toBe(true);
    fireEvent.keyDown(window, { keyCode: KEY.IME_DONE });
    expect(isEditingTextInput(input)).toBe(false);
    act(() => screen.getByRole("button", { name: "Next field" }).focus());
    expect(input.type).toBe("password");
  },
);

test.each([
  ["tizen", "ltr"],
  ["tizen", "rtl"],
  ["android", "ltr"],
  ["android", "rtl"],
])("%s search clearing commits an empty query and returns focus in %s", (target, direction) => {
  selectTV(target);
  document.documentElement.dir = direction;
  const onSubmit = vi.fn();
  render(<SearchHarness onSubmit={onSubmit} />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  expect(document.querySelector(".search .count")).toBeNull();
  fireEvent.keyDown(window, { keyCode: direction === "rtl" ? KEY.LEFT : KEY.RIGHT });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Clear" }));
  expect(document.activeElement?.getAttribute("aria-controls")).toBe(input.id);
  fireEvent.keyDown(window, { keyCode: KEY.ENTER });
  expect(input.value).toBe("");
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("");
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  expect(document.activeElement).toBe(input);
});

test.each(otherTVs)(
  "%s separates field focus from editing and retains the confirmation key",
  (target) => {
    selectTV(target);
    const onScreenKey = vi.fn();
    const onEditingChange = vi.fn();
    render(<Screen shown onScreenKey={onScreenKey} onEditingChange={onEditingChange} />);
    const input = screen.getByRole("textbox") as HTMLInputElement;
    act(() => input.focus());
    expect(isEditingTextInput(input)).toBe(false);
    fireEvent.keyDown(window, { keyCode: KEY.ENTER });
    expect(isEditingTextInput(input)).toBe(true);
    fireEvent.keyDown(window, { keyCode: KEY.BACK });
    expect(isEditingTextInput(input)).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(onScreenKey).not.toHaveBeenCalled();
  },
);

test.each(otherTVs)("%s Search opens its editor automatically and confirms once", (target) => {
  selectTV(target);
  const onSubmit = vi.fn();
  const props = { value: "Draft", onChange: vi.fn(), onSubmit };
  const view = render(<SearchField {...props} focused />);
  const input = screen.getByRole("textbox") as HTMLInputElement;
  expect(document.activeElement).toBe(input);
  expect(isEditingTextInput(input)).toBe(true);
  fireEvent.change(input, { target: { value: "New query" } });
  expect(onSubmit).not.toHaveBeenCalled();
  view.rerender(<SearchField {...props} value="New query" focused />);
  fireEvent.keyDown(window, { keyCode: KEY.IME_DONE, isComposing: true });
  expect(onSubmit).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { keyCode: KEY.IME_DONE });
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("New query");
  expect(isEditingTextInput(input)).toBe(false);
  fireEvent.keyDown(window, { keyCode: KEY.IME_DONE });
  expect(onSubmit).toHaveBeenCalledOnce();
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

test.each([KEY.ENTER, KEY.IME_DONE])(
  "Samsung search opens editing on entry and submits once with key %s",
  (keyCode) => {
    vi.stubGlobal("webapis", { avplay: {} });
    const onSubmit = vi.fn();
    const onChange = vi.fn();
    render(
      <SearchField
        value="New query"
        focused
        onChange={onChange}
        onSubmit={onSubmit}
      />,
    );
    const input = screen.getByRole("textbox") as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(isEditingTextInput(input)).toBe(true);
    fireEvent.keyDown(window, { keyCode, isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { keyCode });
    expect(onChange).toHaveBeenCalledWith("New query");
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith("New query");
    expect(input.readOnly).toBe(true);
    fireEvent.keyDown(window, { keyCode: KEY.IME_DONE });
    expect(onSubmit).toHaveBeenCalledOnce();
  },
);

test.each([KEY.BACK, KEY.IME_CANCEL])(
  "Samsung search keeps the keyboard closed when refocused after key %s",
  (keyCode) => {
    vi.stubGlobal("webapis", { avplay: {} });
    const props = {
      value: "Query",
      onChange: vi.fn(),
      onSubmit: vi.fn(),
    };
    const view = render(<SearchField {...props} focused />);
    const input = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.keyDown(window, { keyCode });
    expect(input.readOnly).toBe(true);
    expect(props.onSubmit).not.toHaveBeenCalled();
    view.rerender(<SearchField {...props} focused={false} />);
    view.rerender(<SearchField {...props} focused />);
    expect(document.activeElement).toBe(input);
    expect(input.readOnly).toBe(true);
    expect(isEditingTextInput(input)).toBe(false);
    fireEvent.keyDown(window, { keyCode: KEY.ENTER });
    expect(isEditingTextInput(input)).toBe(true);
  },
);
