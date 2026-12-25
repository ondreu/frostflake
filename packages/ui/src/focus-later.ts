/**
 * Focuses an element in the next frame, when what was just changed is on the
 * page. A frame can come late: whatever the user opened or went to meanwhile
 * keeps the focus, or a menu that closes on blur would close by itself.
 */
export function focusLater(find: () => HTMLElement | null | undefined, options?: FocusOptions): void {
  const before = document.activeElement;
  requestAnimationFrame(() => {
    const now = document.activeElement;
    if (!now || now === before || now === document.body) find()?.focus(options);
  });
}
