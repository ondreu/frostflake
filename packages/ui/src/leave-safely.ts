// Before the app restarts for a new version: saves what is typed everywhere
// and says what still stands in the way. An editor says how it saves with
// `savesOnLeave`; long work that must not be cut off says so with
// `holdsLeave`. Pure but for the events, so `node --test` runs it.
import { t } from "./i18n.ts";
import { mayLeave } from "./open-files.ts";

type Saver = () => unknown;
type Hold = () => string | null;

const savers = new Set<Saver>();
const holds = new Set<Hold>();

/** Saves what is open now; may return a promise. Call the result when the editor goes. */
export function savesOnLeave(saver: Saver): () => void {
  savers.add(saver);
  return () => { savers.delete(saver); };
}

/** Says why the app must not restart now, or null. */
export function holdsLeave(hold: Hold): () => void {
  holds.add(hold);
  return () => { holds.delete(hold); };
}

const held = (): string | null => {
  for (const hold of holds) {
    const reason = hold();
    if (reason) return reason;
  }
  return null;
};

/** Fields somebody typed into. Editors that save by themselves are none of them. */
const typed = new WeakSet<EventTarget>();
export function watchTyping(page: Document): void {
  page.addEventListener("input", (event) => { if (event.isTrusted && event.target) typed.add(event.target); }, { capture: true, passive: true });
}

/** Text in an open dialog or in the message box of the AI: nothing keeps it over a restart. */
export function typedAndOpen(page: Document): boolean {
  return [...page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    ":is(dialog[open], [role='dialog'], .ai-composer) :is(textarea, input:not([type='search'], [type='checkbox'], [type='radio']))",
  )].some((field) => typed.has(field) && field.value.trim() !== "" && !field.closest(".settings"));
}

const SAVE_PATIENCE = 15_000;
const STEP = 100;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Whether some editor would still ask before the page goes. The event also makes each of them save. */
function objects(window: EventTarget): boolean {
  return !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

const NOT_SAVED = () => t("leave.notSaved", "Something you wrote is not saved yet. Look at the open note, then restart.");

/**
 * Saves everything. Null when the app may restart; otherwise why not, "" when
 * the person chose to stay.
 */
export async function readyToLeave(page: Document = document, window: EventTarget = globalThis.window): Promise<string | null> {
  const reason = held();
  if (reason) return reason;
  if (typedAndOpen(page)) return t("leave.typed", "There is text you have not sent or saved yet. Finish it first, then restart.");
  if (!await mayLeave()) return "";
  // A title, a cell or a property is taken over when its field loses the focus.
  (page.activeElement as HTMLElement | null)?.blur?.();
  const saved = await Promise.race([
    Promise.all([...savers].map(async (save) => { await save(); })).then(() => true, () => false),
    pause(SAVE_PATIENCE).then(() => false),
  ]);
  if (!saved) return NOT_SAVED();
  // Twice in a row: a save may begin another one.
  for (let quiet = 0, waited = 0; quiet < 2; waited += STEP) {
    if (objects(window)) {
      if (waited >= SAVE_PATIENCE) return NOT_SAVED();
      quiet = 0;
    } else quiet += 1;
    await pause(STEP);
  }
  return held();
}
