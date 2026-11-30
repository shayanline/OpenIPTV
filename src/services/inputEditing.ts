type InputKeyHandler = (event: KeyboardEvent) => boolean;

const inputs = new WeakMap<HTMLInputElement, InputKeyHandler>();
let registrations = 0;
const textTypes = new Set(["text", "password", "url", "email", "search", "tel", "number"]);

export function isEditingTextInput(element: Element | null): element is HTMLInputElement {
  return (
    element instanceof HTMLInputElement &&
    textTypes.has(element.type) &&
    !element.readOnly &&
    !element.disabled
  );
}

export function handleTextInputRemote(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return false;
  const active = document.activeElement;
  return active instanceof HTMLInputElement ? (inputs.get(active)?.(event) ?? false) : false;
}

export function registerTextInput(input: HTMLInputElement, handler: InputKeyHandler) {
  inputs.set(input, handler);
  if (registrations++ === 0) {
    window.addEventListener("keydown", handleTextInputRemote, true);
  }
  return () => {
    inputs.delete(input);
    if (--registrations === 0) {
      window.removeEventListener("keydown", handleTextInputRemote, true);
    }
  };
}
