// One click, one action. The host gives a click a pass; the first call that
// needs it uses it up. The sandbox says which click a call came from: its
// handler, also after a short await in it, but never a timer.
import type { ArtifactDomElementNode, ArtifactDomNode } from "./artifact-vm-types";

export const CLICK_LIFETIME_MS = 1500;

/** Why a call has no click: none at all, one that was too long ago, or one another call used. */
export type ClickRefusal = { why: "none" } | { why: "late" } | { why: "used"; by: string };

/** Calls that use up the click. Of these only network.get may also go without one, once its host is allowed. */
const USES_CLICK = /^(?:action\.|state\.(?:append|replace)$|network\.)/;
export const usesClick = (method: string) => USES_CLICK.test(method);

/** "action.open-note" as the artifact writes it. */
export function callName(method: string): string {
  return `frostflake.${method.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())}()`;
}

export function createClickPass(now: () => number = () => performance.now(), afterPress: (run: () => void) => void = (run) => { setTimeout(run, 0); }) {
  let pass: { id: string; expires: number; typed: boolean; by?: string } | null = null;
  let pressed = false;
  return {
    /**
     * A press by the user, and the id its event goes by. One press on a tick box
     * is a click and a change: they share one pass. Text being `typed` lets the
     * page save its own data and nothing else.
     */
    begin(id: string, typed = false): string {
      if (!typed && pressed && pass) return pass.id;
      pass = { id, expires: now() + CLICK_LIFETIME_MS, typed };
      pressed = !typed;
      if (pressed) afterPress(() => { pressed = false; });
      return id;
    },
    clear() { pass = null; },
    /** Whether this call has the user's click, using it up if the call is one that does. */
    take(method: string, eventId: string | null): { gesture: true } | { gesture: false; refusal: ClickRefusal } {
      if (!eventId || !pass) return { gesture: false, refusal: { why: "none" } };
      if (pass.id !== eventId) return { gesture: false, refusal: { why: "late" } };
      if (pass.typed && usesClick(method) && !method.startsWith("state.")) return { gesture: false, refusal: { why: "none" } };
      if (pass.by) return { gesture: false, refusal: { why: "used", by: pass.by } };
      if (now() > pass.expires) return { gesture: false, refusal: { why: "late" } };
      if (usesClick(method)) pass.by = method;
      return { gesture: true };
    },
  };
}

/** What the artifact is told instead of the result: the call, the reason, and the pattern that works. */
export function clickRefusal(method: string, refusal: ClickRefusal = { why: "none" }): string {
  const call = callName(method);
  if (refusal.why === "used") return `${call} was refused: one click allows one action, and ${callName(refusal.by)} already used this one. Give the second action its own button.`;
  const bare = call.slice(0, -2);
  const pattern = `Load the data first, then call it directly in the click handler: button.addEventListener("click", () => ${bare}(…)).${
    method === "action.open-note" ? " Or without a script: put data-open-note=\"the note's token\" on the element." : ""}`;
  return refusal.why === "late"
    ? `${call} was refused: it came more than ${CLICK_LIFETIME_MS / 1000} seconds after the click. ${pattern}`
    : `${call} was refused: it needs the user's click, and it ran without one (on load, from a timer, or later). ${pattern}`;
}

/** Elements that have a use of their own: a press on one inside a row is not a press on the row. */
export const CONTROLS = new Set(["button", "input", "select", "textarea", "summary"]);

/** The token of the note a press on this element opens: its own `data-open-note`, or that of the row it is in. */
export function noteToOpen(tree: ArtifactDomNode | null, targetId: string): string | null {
  const way = (node: ArtifactDomNode): ArtifactDomElementNode[] | null => {
    if (node.tag === "#text") return null;
    const element = node as ArtifactDomElementNode;
    if (element.id === targetId) return [element];
    for (const child of element.children) { const found = way(child); if (found) return [...found, element]; }
    return null;
  };
  for (const element of (tree && way(tree)) ?? []) {
    const token = element.attrs["data-open-note"];
    if (token) return element.attrs.disabled === undefined ? token : null;
    if (CONTROLS.has(element.tag)) return null;
  }
  return null;
}
