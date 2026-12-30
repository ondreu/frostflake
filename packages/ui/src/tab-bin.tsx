import { useRef, useState } from "react";
import { t } from "./i18n";
import { stillness } from "./motion";

/** The bin stands before the tabs once more notes than this are open. */
export const TIDY = 3;
const EASE = "cubic-bezier(.45,0,.75,.4)";
const FLIGHT = 260, STAGGER = 26, ALL_LEFT = 260;

/** The tabs that fall: their strip, what each of them is, and what their pictures fly over. */
type Falling = { strip: HTMLElement; each: string; over: HTMLElement };

/**
 * Lets pictures of the tabs fall into the bin. The tabs' own strip scrolls and
 * would cut them off at its edge, so copies fly while the tabs are unseen.
 */
async function swallow({ strip, each, over }: Falling, bin: HTMLElement): Promise<void> {
  const seen = strip.getBoundingClientRect(), to = bin.getBoundingClientRect();
  const layer = over.appendChild(document.createElement("div"));
  layer.className = "tab-flight";
  layer.setAttribute("aria-hidden", "true");
  layer.inert = true;
  const from = layer.getBoundingClientRect();
  const tabs = [...strip.querySelectorAll<HTMLElement>(each)].map((tab) => ({ tab, box: tab.getBoundingClientRect() }))
    .filter(({ box }) => box.right > seen.left && box.left < seen.right && box.bottom > seen.top && box.top < seen.bottom);
  const step = Math.min(STAGGER, ALL_LEFT / Math.max(1, tabs.length));
  const flights = tabs.map(({ tab, box }, index) => {
    const copy = tab.cloneNode(true) as HTMLElement;
    for (const name of ["id", "role", "data-workspace-tab"]) for (const part of [copy, ...copy.querySelectorAll(`[${name}]`)]) part.removeAttribute(name);
    Object.assign(copy.style, { position: "absolute", left: `${box.left - from.left}px`, top: `${box.top - from.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    layer.append(copy);
    const x = to.left + to.width / 2 - (box.left + box.width / 2), y = to.top + to.height / 2 - (box.top + box.height / 2);
    // Up over the rim, then down and in.
    return copy.animate([
      { transform: "none", opacity: 1 },
      { transform: `translate(${x * .8}px, ${y - 12}px) scale(.5)`, opacity: 1, offset: .75 },
      { transform: `translate(${x}px, ${y}px) scale(.08)`, opacity: 0 },
    ], { duration: FLIGHT, delay: 120 + index * step, easing: EASE, fill: "both" }).finished;
  });
  strip.style.visibility = "hidden";
  try { await Promise.all(flights); } finally { strip.style.visibility = ""; layer.remove(); }
}

/** Closes every tab at once. `onClear` asks what has to be asked and answers with the act itself, or null when all stay. */
export function TabBin({ tabs, count, onClear }: { tabs: () => Falling | null; count: number; onClear: () => Promise<(() => void) | null> }) {
  const button = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<"open" | "shut" | null>(null);
  if (count <= TIDY && !state) return null;
  const label = t("workspace.closeAllTabs", "Close all tabs");
  async function clear() {
    if (state) return;
    const act = await onClear();
    if (!act) return;
    const falling = tabs();
    if (stillness() || !falling || !button.current) { act(); return; }
    setState("open");
    try { await swallow(falling, button.current); } catch { /* The tabs close without it. */ }
    act();
    // The lid falls shut, then the bin is gone.
    setState("shut");
    window.setTimeout(() => setState(null), 320);
  }
  return <button type="button" className="icobtn tab-bin" ref={button} data-bin={state ?? undefined} title={label} aria-label={label} onClick={() => void clear()}>
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6 7l1 13h10l1-13 M10 11v6 M14 11v6" />
      <path className="tab-bin-lid" d="M4 7h16 M9 7V4h6v3" />
    </svg>
  </button>;
}
