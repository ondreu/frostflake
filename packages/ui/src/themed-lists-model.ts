/** Where a dropdown's list goes and which option a key leads to; pure, so it is tested without a page. */
export type ListOption = { label: string; disabled: boolean };

const GAP = 4, MARGIN = 8, TALLEST = 340;

/** Below the control, or above it where there is more room; never outside the window. */
export function listPlace(control: { left: number; top: number; bottom: number }, list: { width: number; height: number },
  view: { width: number; height: number }): { left: number; top: number; maxHeight: number } {
  const below = view.height - control.bottom - GAP - MARGIN, above = control.top - GAP - MARGIN;
  const wanted = Math.min(list.height, TALLEST);
  const under = wanted <= below || below >= above;
  const maxHeight = Math.max(40, Math.min(wanted, under ? below : above));
  return {
    left: Math.max(MARGIN, Math.min(control.left, view.width - list.width - MARGIN)),
    top: under ? control.bottom + GAP : control.top - GAP - maxHeight,
    maxHeight,
  };
}

/** The option a key moves to, past disabled ones; the same one at an end. */
export function nextOption(options: readonly ListOption[], from: number, key: string): number {
  const step = key === "ArrowUp" || key === "PageUp" || key === "End" ? -1 : 1;
  let at = key === "Home" ? 0 : key === "End" ? options.length - 1
    : key === "PageDown" ? Math.min(options.length - 1, from + 8) : key === "PageUp" ? Math.max(0, from - 8) : from + step;
  while (options[at]?.disabled) at += step;
  return options[at] ? at : from;
}

/** The option typed letters lead to; one letter again and again goes through those that start with it. */
export function typedOption(options: readonly ListOption[], typed: string, from: number): number {
  const words = typed.toLowerCase();
  const same = [...words].every((letter) => letter === words[0]);
  const find = same ? words[0] : words;
  for (let step = same ? 1 : 0; step <= options.length; step++) {
    const at = (Math.max(from, 0) + step) % options.length;
    if (!options[at].disabled && options[at].label.trim().toLowerCase().startsWith(find)) return at;
  }
  return -1;
}
