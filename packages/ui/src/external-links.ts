type Click = Pick<MouseEvent, "defaultPrevented" | "button" | "target" | "preventDefault">;

/** The web address of the link a click lands on, when no part of the app took the click. */
export function clickedAddress(event: Click): string | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  const link = (event.target as Element | null)?.closest?.("a[href]");
  const address = link?.getAttribute("href") ?? "";
  return /^https?:\/\//i.test(address) ? address : null;
}

/**
 * Sends web links to the system's browser, for an app whose webview opens no
 * window of its own: there, `target="_blank"` does nothing at all.
 */
export function openLinksWith(root: Pick<Document, "addEventListener">, open: (address: string) => Promise<unknown>): void {
  root.addEventListener("click", (event) => {
    const address = clickedAddress(event as MouseEvent);
    if (!address) return;
    event.preventDefault();
    void open(address).catch(() => {});
  });
}
