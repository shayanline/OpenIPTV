export function verticalFormTargets(
  controls: HTMLElement[],
  active: Element | null,
): HTMLElement[] {
  const groups = new Map<Element, HTMLElement[]>();
  for (const control of controls) {
    const group = control.closest(".form-field-pair");
    if (!group) continue;
    const fields = groups.get(group) ?? [];
    fields.push(control);
    groups.set(group, fields);
  }
  const chosen = new Map<Element, HTMLElement>();
  for (const [group, fields] of groups) {
    if (fields.length !== 2) continue;
    const first = fields[0].getBoundingClientRect();
    const second = fields[1].getBoundingClientRect();
    if (
      first.width > 0 &&
      second.width > 0 &&
      first.left !== second.left &&
      Math.min(first.bottom, second.bottom) > Math.max(first.top, second.top)
    ) {
      chosen.set(group, fields.find((field) => field === active) ?? fields[0]);
    }
  }
  return controls.filter((control) => {
    const group = control.closest(".form-field-pair");
    return !group || !chosen.has(group) || chosen.get(group) === control;
  });
}
