// One click, one action; a page that may change the vault makes the changes of
// one gesture (a click, a drop, a key, a sent form) together. The host gives a click a pass; the first call that
// needs it uses it up. The sandbox says which click a call came from: its
// handler, also after a short await in it, but never a timer.
import { changesVault } from "./artifact-vault-names.ts";
import type { ArtifactDomElementNode, ArtifactDomNode } from "./artifact-vm-types";

export const CLICK_LIFETIME_MS = 1500;

/** Why a call has no click: none at all, one that was too long ago, or one another call used. */
export type ClickRefusal = { why: "none" } | { why: "late" } | { why: "many" } | { why: "used"; by: string };

/** Calls that use up the click. Of these only network.get may also go without one, once its host is allowed. */
const USES_CLICK = /^(?:action\.|state\.(?:append|replace)$|network\.)/;
export const usesClick = (method: string) => USES_CLICK.test(method) || changesVault(method);
/** Vault changes that one gesture makes at most. */
export const MOST_CHANGES = 200;
/** However many calls a handler chains, its gesture is over after this; time the user is asked in is not counted. */
export const GESTURE_MOST_MS = 60_000;

/** "action.open-note" as the artifact writes it. */
export function callName(method: string): string {
  return `frostflake.${method.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())}()`;
}

export function createClickPass(now: () => number = () => performance.now(), afterPress: (run: () => void) => void = (run) => { setTimeout(run, 0); }) {
  let pass: { id: string; expires: number; typed: boolean; by?: string } | null = null;
  let pressed = false;
  let questions = 0, asked = 0;
  /** What the user did lately, for vault changes: a second press does not cut off the changes of the first. */
  const lately = new Map<string, { expires: number; most: number; typed: boolean; since: number[]; changes: number }>();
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
      for (const [old, entry] of lately) if (!entry.since.length && entry.expires < now()) lately.delete(old);
      lately.set(id, { expires: now() + CLICK_LIFETIME_MS, most: now() + GESTURE_MOST_MS, typed, since: [], changes: 0 });
      if (pressed) afterPress(() => { pressed = false; });
      return id;
    },
    clear() { pass = null; lately.clear(); },
    /** The user is asked something, or has answered: that time is nobody's delay. */
    asking(open: boolean) {
      if (open) { if (!questions++) asked = now(); return; }
      if (!questions || --questions) return;
      const took = Math.min(now() - asked, 600_000);
      for (const entry of lately.values()) { entry.most += took; entry.expires += took; }
    },
    /** A vault call of this handler was answered: while they take their time, or the user is asked, its gesture goes on. */
    answered(method: string, eventId: string | null) {
      const entry = eventId && method.startsWith("vault.") ? lately.get(eventId) : undefined;
      if (!entry?.since.length) return;
      entry.since.shift();
      entry.expires = now() + CLICK_LIFETIME_MS;
      if (pass?.id === eventId) pass.expires = Math.max(pass.expires, entry.expires);
    },
    /** Whether this call has the user's click, using it up if the call is one that does. */
    take(method: string, eventId: string | null): { gesture: true } | { gesture: false; refusal: ClickRefusal } {
      if (method.startsWith("vault.")) {
        const entry = eventId ? lately.get(eventId) : undefined;
        if (!eventId || entry?.typed) return { gesture: false, refusal: { why: "none" } };
        if (!entry || !entry.since.length && now() > entry.expires || !questions && now() > entry.most) return { gesture: false, refusal: { why: "late" } };
        if (changesVault(method) && ++entry.changes > MOST_CHANGES) return { gesture: false, refusal: { why: "many" } };
        entry.since.push(now());
        return { gesture: true };
      }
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
  if (refusal.why === "many") return `${call} was refused: one gesture makes at most ${MOST_CHANGES} changes.`;
  if (changesVault(method)) return `${call} was refused: ${refusal.why === "late" ? "it came too long after what the user did" : "a page changes the vault only when the user does something, and this ran without it (on load, from a timer, or while text is typed)"}. Call it in the handler of a click, drop, keydown, submit or change of a tick box or list, and await the calls one after another; several are fine.`;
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
