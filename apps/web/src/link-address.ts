// The secret of a link (docs/links.md) stands behind the `#` of its address. A
// browser sends that part to no server. entry.ts takes it out of the address
// before anything else runs: from then on it is only in this tab's memory.

/** In the address after the secret is out of it: a tab that is loaded again knows that there was one. */
const MARK = "link";

export type LinkInAddress = {
  /** What was behind the `#`; empty when the tab was loaded again. */
  address: string;
};

/** Null on any address but a link's. */
export function takeLink(location: Location, history: History): LinkInAddress | null {
  const url = new URL(location.href);
  if (url.searchParams.get("mode") !== "private") return null;
  const address = url.hash.slice(1);
  if (!address) return url.searchParams.has(MARK) ? { address } : null;
  url.hash = "";
  url.searchParams.set(MARK, "1");
  history.replaceState(null, "", url.pathname + url.search);
  return { address };
}

/** Opens the same link once more: a new guest. */
export function openAgain(address: string, location: Location, history: History) {
  // Loaded anew and not only scrolled to, as another `#` alone would be.
  history.replaceState(null, "", `${location.pathname}?mode=private#${address}`);
  location.reload();
}

/** What entry.ts took out of the address. */
export const taken: { link: LinkInAddress | null } = { link: null };
