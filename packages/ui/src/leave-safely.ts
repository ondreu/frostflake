// Before the app restarts for a new version: saves what is typed everywhere
// and says what still stands in the way. An editor says how it saves with
// `savesOnLeave`; long work that must not be cut off says so with
// `holdsLeave`. Pure but for the events, so `node --test` runs it.
import { t } from "./i18n.ts";
import { mayLeave, unsavedFiles } from "./open-files.ts";

type Saver = () => unknown;
type Hold = () => string | null;

const savers = new Set<Saver>();
const holds = new Set<Hold>();

/** Saves what is open now; may return a promise. Call the result when the editor goes. */
export function savesOnLeave(saver: Saver): () => void {
  savers.add(saver);
  return () => { savers.delete(saver); };
}

/** Has each open editor save what is typed there. False when one could not. */
export async function saveEditors(page: Document = document): Promise<boolean> {
  // A title, a cell or a property is taken over when its field loses the focus.
  (page.activeElement as HTMLElement | null)?.blur?.();
  const all = () => Promise.all([...savers].map(async (save) => { await save(); }));
  // Twice: a card's editor hands its text to the canvas, which then writes it.
  return all().then(all).then(() => true, () => false);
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

/** Fields somebody typed into. */
const typed = new WeakSet<EventTarget>();
/** When such a field last lost the focus. */
let left = -Infinity;
export function watchTyping(page: Document): void {
  page.addEventListener("focusout", (event) => { if (event.target && typed.has(event.target)) left = Date.now(); }, { capture: true, passive: true });
  page.addEventListener("input", (event) => { if (event.isTrusted && event.target) typed.add(event.target); }, { capture: true, passive: true });
}

/**
 * Fields that need no question: what is typed there is saved when the field
 * loses the focus or by its editor's own saver, or it only looks for something.
 * Any other field is asked about, so a new one is safe before anybody thinks of it.
 */
const LOOKS = ["[type='search']", "[role='searchbox']", "[role='search'] *", "[role='combobox']", "[enterkeyhint='search']", ".ai-history-search *", ".bv-find *", ".annotate-at *"].join(", ");
const KEPT = [
  LOOKS,
  // Saved when it loses the focus.
  ".document-title-edit *", "[data-explorer-inline]", ".prop-input", ".chip-input", ".note-tag-input", ".canvas-label-field", ".canvas-group-name", ".task-title", "textarea.task-panel-extra",
  // Its editor saves it, or says that it could not.
  ".ProseMirror *", ".source-input", ".block-source *", ".grid-cell-input", ".cell-bar *", ".grid-popout *", "[data-mermaid-source]", "[data-mermaid-quick]", ".annotate-text", ".annotate-card *",
].join(", ");

/** Marks the field or the value whose last save was refused, as long as it shows what was typed. */
export const UNSAVED = "data-unsaved";

/** Text that nothing keeps over a restart: a comment, a new task, a message to the AI, a form, a value the file refused. */
export function typedAndOpen(page: Document): boolean {
  return !!page.querySelector(`[${UNSAVED}]`) || [...page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    "textarea, input:not([type='checkbox'], [type='radio'], [type='range'], [type='color'], [type='file'])",
  )].some((field) => typed.has(field) && field.value.trim() !== ""
    // A field that could not be saved says so.
    && (!field.matches(KEPT) || field.getAttribute("aria-invalid") === "true"));
}

/** A field empties itself when its text was taken over. */
const EMPTIED = ".chip-input, .note-tag-input";
const JUST_LEFT = 1000;

/**
 * Whether a title, a property or a cell holds words that no editor has yet:
 * its field takes them over when it loses the focus, and then a moment later.
 */
export function typedNotTaken(page: Document = document): boolean {
  if (Date.now() - left < JUST_LEFT || typedAndOpen(page)) return true;
  const field = page.activeElement as HTMLInputElement | null;
  return !!field && typed.has(field) && field.matches("input, textarea") && !field.matches(LOOKS)
    && (field.value.trim() !== "" || !field.matches(EMPTIED));
}

/**
 * Has everything typed handed over, and waits until `written` (a name for what
 * is written so far) stays the same. False when something was not taken over.
 */
export async function handOver(written: () => string, page: Document = document): Promise<boolean> {
  const taken = await saveEditors(page);
  let quiet = 0, before = written();
  for (let waited = 0; waited < HAND_PATIENCE && quiet < 3; waited += STEP) {
    await pause(STEP);
    const now = written();
    // A title says that it is on its way by taking no more letters.
    quiet = now === before && !page.querySelector(".document-title-edit input[readonly]") ? quiet + 1 : 0;
    before = now;
  }
  return taken && quiet === 3 && !typedAndOpen(page);
}
const HAND_PATIENCE = 4000;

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
  // The page takes no answer any more: the marks were made during the first save.
  if (page.documentElement.inert && unsavedFiles().length) return NOT_SAVED();
  if (!await mayLeave()) return "";
  const saved = await Promise.race([
    saveEditors(page),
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
  // What the save refused, or was typed while it ran.
  if (typedAndOpen(page)) return NOT_SAVED();
  return held();
}
