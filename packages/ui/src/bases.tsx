import { useReorder } from "./reorder.ts";
import { typeColor } from "./type-color.ts";
import { lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import "./bases.css";
import {
  cellOf, cellText, columnProperty, countFilters, fileColumn, filterLabel, freeName, isBlank, LAYOUTS, markdownHead, markdownRow, newNoteLabel, planNewNote,
  propertyChoices, sameColumn, todayIso, type PropertyChoice, type ValueKind,
} from "./base-model.ts";
import {
  BoardLayout, CalendarLayout, canEdit, CardsLayout, ListLayout, rowTitle, TableLayout, TimelineLayout, type LayoutProps, type Row,
} from "./base-layouts";
import { NewBaseDialog } from "./base-new";
import { baseViews, pathsNow, sameQuestion, stillThere } from "./base-rows.ts";
import { GROUPS, PRINTED, useBaseRows } from "./use-base-rows.ts";
import { ColumnPanel, FilterChips, FilterPanel, GroupPanel, layoutEdit, LayoutPanel, LayoutPicker, PropertiesPanel, SortPanel, SummarySelect, type Change } from "./base-panels";
import { noteEdits, type CellEdit } from "./base-cells.ts";
import { addAct, actsOf, dropDrafts, type Act, type Reverted } from "./base-undo.ts";
import { boxOf, MenuItem, Popover } from "./base-popover";
import { ValueEditor } from "./base-values";
import { ValuePopover } from "./value-popover";
import { companionOwner, hasProperties } from "./companion.ts";
import { applyPatch, composeBase, createRow, definitionEdit, notePaths, named, undoNotice, partlyDone, notConfirmed, undoSteps, forMany, writeProperties, writeProperty, writeView, type UndoStep } from "./base-write.ts";
import { errorMessage, type BaseLayout, type BaseResult, type BaseViewEdit, type Json, type NoteHost, type ObjectType, type PropertyEdit } from "./host";
import { opensHere } from "./display-copy.ts";
import { movesAsNote } from "./context-menu-model.ts";
import { folderBlockMessage } from "./explorer-model.ts";
import { csvText, downloadGrid } from "./grid-controls";
import { t } from "./i18n";
import { showInStrip } from "./keep-scroll.ts";
import { PrintContext } from "./print-context";
import { Icon, iconFor } from "./icons";
import type { Box } from "./menu-anchor.ts";
import { rowMenus } from "./menu-targets";
import type { PopItem } from "./pop-menu";
import { useIsMobile } from "./mobile";
import { firstTimeHere, firstViewEdit } from "./first-views.ts";
import { fileBaseName, fileBaseSource } from "./file-bases.ts";
import { tagBaseName, tagBaseSource } from "./tag-bases.ts";
import { useNotebook } from "./notebook-kind";
import { operationProblem, type FileKind } from "./object-shell-model.ts";
import { countOf, templatesOf, objectName, pluralWord, typedChoices, objectListName, typePlural, typeWord } from "./object-props.ts";
import { newBaseFolder } from "./new-base.ts";
import { selectCreatedTitle } from "./objects-model.ts";
import { useSettings } from "./settings";

export { columnProperty, writeProperty };

const SplitType = lazy(() => import("./bulk-change").then((module) => ({ default: module.SplitType })));
const MergeObjects = lazy(() => import("./bulk-change").then((module) => ({ default: module.MergeObjects })));
const RenameProperty = lazy(() => import("./bulk-change").then((module) => ({ default: module.RenameProperty })));
const RenameHere = lazy(() => import("./bulk-change").then((module) => ({ default: module.RenameHere })));
const ChangeKind = lazy(() => import("./bulk-change").then((module) => ({ default: module.ChangeKind })));
const ChangeTypeDialog = lazy(() => import("./type-change").then((module) => ({ default: module.ChangeTypeDialog })));

// Bases: notes by their properties, evaluated by the shared core (the same
// evaluator as MCP's query_base). Opening one writes nothing. A click in the
// view saves at once, as the smallest patch to one file, and can be undone.

/** Which base is open: a `.base` file, or the automatic base (null). */
export type BaseTarget = { base: string | null; view: number; /** The app's own list of one kind of file, until it is saved as a base. */ files?: FileKind; /** Every note with this tag, until it is saved as a base. */ tag?: string; /** The text of a base that is written in a note. */ fence?: string };

type Setting = "filter" | "sort" | "group" | "properties" | "layout";
type Panel = { at?: Box } & (
  | { kind: Setting; back?: boolean } | { kind: "settings" | "more" | "view" | "add" | "find" | "bulk" | "save" | "newBase" | "changeType" | "splitType" | "mergeObjects" }
  | { kind: "column"; id: string; back?: boolean } | { kind: "summary"; id: string }
  | { kind: "newFile" } | { kind: "new"; preset: Record<string, Json> } | { kind: "rename" | "kind"; key: string; name: string }
  | { kind: "renameHere"; key: string; id: string; name: string; to: string }
  | { kind: "cell"; row: Row; id: string }
);
type Notice = { text: string; /** Many files are being written: this ends it after the one under way. */ stop?: () => void; /** What it says can be taken back, and what was done before it. */ undoes?: boolean; /** It tells that something was taken back: the step before that can follow. */ undone?: boolean; open?: string; problem?: boolean; /** Until it is closed: many notes changed at once. */ stays?: boolean };
/** Changes that are only on screen: the base cannot be saved, or has no file yet. */
type Draft = { base: string | null; view: number; source: string };

export type ObjectOverview = {
  /** Where the rest of it is: tasks written inside notes are not pages of the type. */
  elsewhere?: { label: string; open: () => void };
  type: ObjectType; types: ObjectType[];
  onEditType?: () => void; editing?: boolean;
  /** Objects moved to another type or to the trash: read everything again. */
  onChanged: () => void;
  /** Its objects are not made by a name: a File is picked on the device, with these properties; a Daily asks for its day. */
  upload?: (properties: Record<string, Json>) => void;
  /** Objects are at other paths now. */
  onMoved?: (moves: ReadonlyMap<string, string>) => void;
};

/** What one kind of file is called, for a list of them. */
export type FileOverview = { kind: FileKind; label: string; icon: string; /** Makes one: its button and what it does. */ create?: { label: string; run: () => void; /** The templates to choose from, when there are several. */ from?: { path: string; label: string; run: () => void }[] } };

/** Properties the app or the format gives a meaning of their own. */
const FIXED = /^(type|frostflake|tags|aliases|cssclasses)$/;

const isUndo = (event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; key: string }) =>
  (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z";

/** Rows a table on the clipboard has. */
const COPIED = 20_000;
/** From this many files on, a change says how far it is and can be stopped. */
const MANY = 25;

/** How the core begins what it says of a base it cannot read. */
const NOT_VALID = "The base file is not valid: ";

export function BaseView({ host, target, canWrite, refresh, onOpen, onTarget, applyProperty, onFence, embedded = false, documentTitle, thisPath, object, files, vault, onChanged }: {
  host: NoteHost;
  target: BaseTarget;
  canWrite: boolean;
  /** Changes when files changed elsewhere, to evaluate again. */
  refresh: number;
  onOpen: (path: string) => void;
  onTarget: (target: BaseTarget) => void;
  /** Writes through the note that embeds the base, which keeps its own undo. */
  applyProperty?: (path: string, edit: PropertyEdit) => Promise<UndoStep | null>;
  /** Writes the text of a base that stands in a note; false when it is not `was` any more. */
  onFence?: (source: string, was: string) => Promise<boolean>;
  embedded?: boolean;
  documentTitle?: ReactNode;
  /** The note the base is embedded in: `this` in its formulas. */
  thisPath?: string;
  /** The overview of one type of object: its own words, controls and way to edit the type. */
  object?: ObjectOverview;
  /** A list of files, not of notes. */
  files?: FileOverview;
  /** The vault's own key on this device. */
  vault?: string;
  /** Many notes changed at once: whoever shows them reads them again. */
  onChanged?: () => void;
}) {
  const objects = useNotebook() === "objects";
  const { settings } = useSettings();
  const mobile = useIsMobile();
  // A query result is kept together with the target it was requested for.
  // Rendering it for a different view would briefly show that view's columns
  // with the previous view's rows, which reads as a view that does not filter.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [query, setQuery] = useState("");
  const [finding, setFinding] = useState(false);
  const findButton = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [registry, setRegistry] = useState<{ types: Record<string, string>; revision: string | null }>({ types: {}, revision: null });
  const [autoTabs, setAutoTabs] = useState<BaseResult["views"]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const print = useContext(PrintContext) !== null;
  const flush = useRef<(() => void) | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  /** The template picked for the object being made. */
  const creating = useRef(false);

  /** What is open: a file, the app's own list of a kind of file or of a tag, or the automatic base (null). */
  const opened = target.fence !== undefined ? ":fence" : target.files ? `:${target.files}` : target.tag ? `#${target.tag}` : target.base;
  const own = target.fence !== undefined ? target.fence : target.files ? fileBaseSource(target.files) : target.tag ? tagBaseSource(target.tag, objects) : null;
  const activeDraft = draft && draft.base === opened && (draft.base !== null || draft.view === target.view) ? draft : null;
  // What was written is what the note says from then on.
  useEffect(() => { if (target.fence !== undefined) setDraft(null); }, [target.fence]);
  const canPlan = !!host.planBaseViewEdit;
  const search = query.trim();
  const source = activeDraft?.source ?? own;
  /** View changes go to the file. */
  const saves = canPlan && canWrite && target.base !== null && !host.cardOnly;

  const { loaded, error, again: refreshRows, withRows, question } = useBaseRows(host, { opened, base: target.base, view: target.view, at: activeDraft && opened === null ? 0 : target.view, search, source, thisPath, refresh, print });
  // A change in the open note is taken back through its editor, which is gone when the note is left.
  const ownActs = useRef<Act[]>([]);
  // A step is undone renders later, when the block stands elsewhere in its note.
  const fenceNow = useRef(onFence);
  fenceNow.current = onFence;
  const acts = applyProperty || onFence ? ownActs.current : actsOf(host, `${opened ?? ""}\n${thisPath ?? ""}`);
  // Steps of a draft mean nothing once it is gone.
  useEffect(() => { if (!draft) dropDrafts(acts); }, [draft, acts]);
  /** Says what was done, and keeps it for Undo. */
  function did({ undo, revert, back, ...said }: Notice & Act) {
    addAct(acts, { undo, revert, back });
    setNotice({ ...said, ...(undo?.length || revert ? { undoes: true } : {}) });
  }
  const asked = useRef({ question, withRows });
  asked.current = { question, withRows };
  /** The change of the view that is being made: until it is, nothing newer is asked. */
  const changing = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => { if (loaded?.automatic) setAutoTabs(loaded.result.views); }, [loaded]);
  // What was selected were the notes of this view, search and filter. Another one starts with none,
  // before it is drawn: a change must not reach notes that are not shown.
  const [filtered, setFiltered] = useState(0);
  const selectedIn = JSON.stringify([opened, target.view, search, source, filtered]);
  const [selectedFor, setSelectedFor] = useState(selectedIn);
  if (selectedFor !== selectedIn) { setSelectedFor(selectedIn); setSelected(new Set()); }
  useEffect(() => {
    // Files changed: those that left the view are not selected any more.
    if (!loaded || !selected.size) return;
    void withRows((rows) => rows.paths()).then((paths) => {
      if (sameQuestion(loaded.question, asked.current.question)) setSelected((now) => stillThere(now, paths));
    }, () => {});
  }, [loaded]);
  useEffect(() => { setQuery(""); setFinding(false); setNotice(null); setPanel(null); setDraft(null); }, [opened]);
  useEffect(() => {
    let live = true;
    host.listPropertyTypes?.().then((next) => { if (live) setRegistry(next); }, () => {});
    return () => { live = false; };
  }, [host, refresh, loaded]);
  useEffect(() => {
    if (!notice || notice.problem || notice.stays) return;
    const timer = setTimeout(() => setNotice(null), 12_000);
    return () => clearTimeout(timer);
  }, [notice]);

  const fresh = loaded && loaded.opened === opened && loaded.view === target.view ? loaded.result : null;
  /** The last value saved from a cell's editor, and what the cell had when it was opened. */
  const justSaved = useRef<{ cell: string; from: string; to: string } | null>(null);
  const choices = useMemo(() => {
    const plain = fresh ? propertyChoices(fresh, registry.types) : [];
    return object && fresh ? typedChoices(plain, object.type, object.types) : plain;
  }, [fresh, registry, object?.type, object?.types]);
  /** The views' tabs: on the phone the open one comes into sight when it is chosen, and only then. */
  const strip = useRef<HTMLDivElement>(null);
  const ready = fresh !== null;
  useEffect(() => {
    const tab = mobile && strip.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (tab) showInStrip(strip.current!, tab);
  }, [mobile, opened, target.view, ready]);
  const drawn = useMemo(() => fresh && (object
    ? { ...fresh, columns: fresh.columns.map((column) => ({ ...column, name: choices.find((choice) => sameColumn(choice.id, column.id))?.name ?? column.name })) } : fresh), [fresh, choices, object]);
  const filtering = panel?.kind === "filter";
  useEffect(() => {
    if (!filtering) return;
    let live = true;
    void withRows((rows) => rows.folders(), false).then((next) => { if (live) setFolders(next); }, () => {});
    return () => { live = false; };
  }, [filtering, loaded]);

  /** Writes run one after another, so two quick clicks both count. */
  function inOrder<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.current.then(work, work);
    queue.current = next.catch(() => undefined);
    return next;
  }

  const targetNow = useRef(target);
  targetNow.current = target;
  /** The open view stays the open one after a view went from one place to another. */
  const stayOn = (from: number, to: number) => {
    const view = targetNow.current.view;
    const next = view === from ? to : from < view && to >= view ? view - 1 : from > view && to <= view ? view + 1 : view;
    if (next !== view) onTarget({ ...targetNow.current, view: next });
  };
  const change: Change = (edit) => changeView({ view: target.view, ...edit });
  function changeView(edit: BaseViewEdit, after?: () => void, said?: string): Promise<string | null> {
    const change = makeChange(edit, after, said);
    changing.current = Promise.all([changing.current, change]);
    return change;
  }
  async function makeChange(edit: BaseViewEdit, after?: () => void, said = t("bases.viewSaved", "View changed.")): Promise<string | null> {
    // A view that was moved goes back without another one taking the place of the one that is open.
    const back = edit.op === "move" ? () => stayOn(edit.to!, edit.view) : undefined;
    try {
      let source: string | null = null;
      if (saves) {
        const step = await inOrder(() => writeView(host, target.base!, edit));
        if (step) did({ text: said, undo: [step], back });
      } else {
        const automatic = opened === null;
        const old = activeDraft?.source ?? own ?? (automatic ? await composeBase(host, definitionEdit(fresh!)) : await host.readText(target.base!));
        source = (await host.planBaseViewEdit!(old, automatic ? { ...edit, view: 0 } : edit)).reduce(applyPatch, old);
        // The evaluator must take it before it replaces what is shown.
        await baseViews(host, target.base, { source, ...(thisPath ? { thisPath } : {}) });
        if (onFence) {
          const next = source;
          const write = async (to: string, was: string) => {
            if (!await fenceNow.current!(to, was)) throw Object.assign(new Error(t("bases.fenceChanged", "This base was changed in the note meanwhile. Look at it again and repeat the change.")), { code: "changed" });
          };
          if (next !== old) {
            await inOrder(() => write(next, old));
            did({ text: said, revert: () => write(old, next), back });
          }
        } else {
          const before = activeDraft;
          addAct(acts, { draft: true, revert: async () => { setDraft(before); }, back });
        }
      }
      // At once, so whoever waited for this change asks by it.
      flushSync(() => {
        if (source !== null) setDraft({ base: opened, view: target.view, source });
        if (edit.op || "filters" in edit || "baseFilters" in edit) setFiltered((count) => count + 1);
        after?.();
        refreshRows([]);
      });
      return null;
    } catch (problem) {
      return errorMessage(problem);
    }
  }
  // A type of an older vault opens as one of a new vault does: once, said, and with a way back.
  useEffect(() => {
    if (!object || embedded || print || !saves || !fresh || !vault || target.base !== object.type.base) return;
    const edit = firstViewEdit(object.type, fresh.views);
    if (!firstTimeHere(vault, target.base) || !edit) return;
    const said = edit.op ? t("bases.galleryFirst", "{type} open as a gallery now.", { type: typePlural(object.type) }) : t("bases.tableFirst", "{type} opens as a table now.", { type: typePlural(object.type) });
    // Whoever came for another view than the first stays on it.
    void changeView(edit, () => { if (edit.op && target.view > 0) onTarget({ ...target, view: target.view === edit.view ? 0 : target.view < edit.view ? target.view + 1 : target.view }); }, said);
  }, [fresh]);
  /** A change with no panel open to show a refusal in. */
  async function changeOrSay(edit: BaseViewEdit, after?: () => void, said?: string) {
    const refused = await changeView(edit, after, said);
    if (refused) setNotice({ text: refused, problem: true });
  }

  /** False when a note did not take it. */
  async function setValues(paths: string[], id: string, value: Json): Promise<boolean> {
    const notes = notePaths(paths);
    const key = columnProperty(id);
    if (!key || !canWrite || !notes.length) return true;
    const edit: PropertyEdit = isBlank(value) ? { remove: [key] } : { set: { [key]: value } };
    return editNotes(notes.map((path) => ({ path, edit })), (steps) => notes.length > 1 ? t("bases.savedMany", "Changed {count} notes.", { count: steps })
      : t("bases.savedOne", "Saved in “{name}”.", { name: rowTitle({ path: notes[0], cells: [] }) }));
  }

  /** For work on many files: says how far it is and lets the user end it. The function it gives is true once they did. */
  function progress(all: number, text: (done: number, all: number) => string) {
    let stopped = false;
    let last = 0;
    return async (done: number): Promise<boolean> => {
      if (all >= MANY && Date.now() - last > 200) {
        last = Date.now();
        setNotice({ text: text(done, all), stop: () => { stopped = true; }, stays: true });
        // A click on Stop gets its turn between two files.
        await new Promise((next) => setTimeout(next));
      }
      return stopped;
    };
  }

  /** Writes each note once, says what was not saved, and gives everything that was one Undo. */
  async function editNotes(edits: { path: string; edit: PropertyEdit }[], said: (notes: number) => string, stays = false): Promise<boolean> {
    const steps: UndoStep[] = [];
    const failed: string[] = [];
    let left = 0;
    let doubt = "";
    await inOrder(async () => {
      const going = progress(edits.length, (done, all) => t("bases.saving", "Changing {done} of {all} notes…", { done, all }));
      const answers = await (applyProperty ? forMany(edits, ({ path, edit }) => applyProperty(path, edit), undefined, going) : writeProperties(host, edits, going));
      left = edits.length - answers.length;
      for (const [index, answer] of answers.entries()) {
        if ("problem" in answer) failed.push(`${rowTitle({ path: edits[index].path, cells: [] })}: ${errorMessage(answer.problem)}`);
        else if (answer.done) steps.push(answer.done);
      }
      doubt = notConfirmed(answers, steps.length);
    });
    const stopped = left ? t("bases.stoppedAt", "Stopped: {count} notes were not changed.", { count: left }) : "";
    if (failed.length || steps.length || left) did({ text: partlyDone(steps.length ? said(steps.length) : "", failed, stopped, doubt), problem: !!failed.length || !!doubt || undefined,
      undo: steps.length ? steps : undefined, stays: stays || !!left || !!doubt });
    refreshRows(edits.map((item) => item.path));
    return !failed.length;
  }

  /** A block of cells that was pasted, filled, cut or cleared; `left` says what of it could not be written. */
  async function setCells(cells: CellEdit[], left: string): Promise<boolean> {
    const edits = noteEdits(cells);
    if (!edits.length) { if (left) setNotice({ text: left, problem: true }); return !left; }
    return editNotes(edits, (notes) => [cells.length === 1 ? t("bases.savedOne", "Saved in “{name}”.", { name: rowTitle({ path: cells[0].path, cells: [] }) })
      : notes === 1 ? t("bases.cellsInOne", "Changed {count} cells in 1 note.", { count: cells.length })
      : t("bases.cellsChanged", "Changed {count} cells in {notes} notes.", { count: cells.length, notes }), left].filter(Boolean).join(" "), true);
  }

  /** Takes back the last change that is still there, however long ago it was made. */
  function undoLast() {
    const act = acts.pop();
    if (!act) return;
    void (act.revert ? revert(act.revert, act.back) : undo(act.undo!, act.back));
  }
  // After an undo the focus may be on nothing: the key still means this base, when it is the page.
  const undoKey = useRef(undoLast);
  undoKey.current = undoLast;
  useEffect(() => {
    if (embedded || print) return;
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.target !== document.body || event.defaultPrevented || !isUndo(event) || !acts.length) return;
      event.preventDefault();
      undoKey.current();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [embedded, print, acts]);
  function undo(steps: UndoStep[], back?: () => void) {
    const ofView = steps.some((step) => step.path === target.base);
    const work = undoNow(steps, ofView, back);
    if (ofView) changing.current = Promise.all([changing.current, work]);
    return work;
  }
  async function undoNow(steps: UndoStep[], ofView: boolean, back?: () => void) {
    let whole = false;
    setNotice(null);
    try {
      const outcome = await inOrder(() => {
        const going = progress(steps.length, (done, all) => t("bases.undoing", "Undoing {done} of {all}…", { done, all }));
        return undoSteps(host, steps, going);
      });
      whole = !outcome.refused.length && !outcome.again.length;
      did({ ...undoNotice(outcome, errorMessage), undone: true });
    } catch (problem) {
      setNotice({ text: errorMessage(problem), problem: true });
    }
    flushSync(() => {
      if (whole) back?.();
      if (ofView) setFiltered((count) => count + 1);
      refreshRows(steps.map((step) => companionOwner(step.path) ?? step.path));
    });
  }

  async function revert(work: () => Promise<Reverted | void>, back?: () => void) {
    setNotice(null);
    try {
      const { problem, doubt } = await inOrder(work) ?? {};
      const text = [problem ? operationProblem(problem, t) : t("bases.undone", "Undone."), doubt].filter(Boolean).join(" ");
      did({ text, undone: true, ...(problem || doubt ? { problem: true, stays: true } : {}), ...(problem ? { revert: work, back } : {}) });
      if (!problem) back?.();
    }
    catch (problem) { did({ text: operationProblem(problem, t), problem: true, revert: work, back }); }
    (object?.onChanged ?? onChanged)?.();
    refreshRows(null);
  }

  /** Whether the files of rows can go to the trash and come back. */
  const canTrash = canWrite && !host.cardOnly && !!host.deleteNote && !!host.restoreFromTrash;
  /** Puts the files of rows in the trash; one that is refused is named, and what went there can come back. */
  async function trash(paths: string[]) {
    let gone: string[] = [];
    /** Files no note's move reads, like pictures: each went as a folder of one file. */
    let whole: string[] = [];
    let left = 0;
    let doubt = "";
    const failed: string[] = [];
    await inOrder(async () => {
      const notes = paths.filter(movesAsNote);
      const others = paths.filter((path) => !movesAsNote(path));
      const going = progress(paths.length, (done, all) => t("objects.trashing", "Moving {done} of {all} to the trash…", { done, all }));
      const answers = await forMany(notes, async (path) => (await host.deleteNote!({ path, expectedRevision: (await host.readNote(path)).revision })).trashPath,
        host.trashMany && ((batch) => host.trashMany!(batch)), going);
      const moved = left || answers.length < notes.length ? [] : await forMany(others, async (path) => {
        if (!host.planFolder || !host.deleteFolder || !host.undoFolder) throw new Error(t("bases.trashNotHere", "Files of other apps cannot be moved to the trash here."));
        const plan = await host.planFolder({ kind: "delete", path });
        if (plan.problems.length || plan.collisions.length) throw new Error(folderBlockMessage(plan));
        return (await host.deleteFolder(plan)).id;
      }, undefined, (done) => going(notes.length + done));
      left = paths.length - answers.length - moved.length;
      for (const [index, answer] of answers.entries()) {
        if ("problem" in answer) failed.push(`${rowTitle({ path: notes[index], cells: [] })}: ${errorMessage(answer.problem)}`);
        else if (answer.done) gone.push(answer.done);
      }
      for (const [index, answer] of moved.entries()) {
        if ("problem" in answer) failed.push(`${others[index].split("/").pop()}: ${errorMessage(answer.problem)}`);
        else whole.push(answer.done);
      }
      doubt = notConfirmed(answers, gone.length);
    });
    setSelected(new Set());
    const all = gone.length + whole.length;
    const text = !all ? "" : t("objects.trashed", "Moved {count} to the trash.", { count: object ? countOf(all, object.type)
      : !whole.length && paths.every((path) => notePaths([path]).length) ? all === 1 ? t("bases.oneNote", "1 note") : t("bases.notes", "{count} notes", { count: all })
        : all === 1 ? t("bases.oneFile", "1 file") : t("bases.files", "{count} files", { count: all }) });
    /** What does not come back stays to be tried again. */
    const revert = async () => {
      const back = [...gone].reverse();
      const answers = await forMany<string, unknown>(back, (path) => host.restoreFromTrash!(path), host.restoreMany && ((batch) => host.restoreMany!(batch)));
      const problems = answers.flatMap((answer) => "problem" in answer ? [answer.problem] : []);
      gone = back.filter((_, index) => "problem" in answers[index]).reverse();
      const files = await forMany([...whole].reverse(), (id) => host.undoFolder!(id));
      whole = [...whole].reverse().filter((_, index) => "problem" in files[index]).reverse();
      problems.push(...files.flatMap((answer) => "problem" in answer ? [answer.problem] : []));
      return { problem: problems[0], doubt: notConfirmed(answers, answers.length) };
    };
    const stopped = left ? t("objects.trashStopped", "Stopped: {count} were not moved.", { count: left }) : "";
    did({ text: partlyDone(text, failed, stopped, doubt), problem: !!failed.length || !!doubt || undefined, stays: !!left || !!doubt,
      ...(all ? { revert } : {}) });
    (object?.onChanged ?? onChanged)?.();
    refreshRows(null);
  }

  /** Opens the file of a row: here when the app shows it, else in the system's app; a browser downloads it. */
  async function openRow(path: string) {
    try {
      if (!opensHere(path) && !["media", "image", "pdf"].includes((await host.fileKind(path)).kind)) {
        if (await host.openExternal(path) === "downloaded") setNotice({ text: t("bases.downloaded", "“{name}” was downloaded: this app cannot show it.", { name: path.split("/").pop()! }) });
      } else onOpen(path);
    } catch (problem) { setNotice({ text: errorMessage(problem), problem: true }); }
  }
  /** What can be done with the row under the pointer, or with all that are selected when it is one of them. */
  function rowItems(path: string): PopItem[] {
    // The note this stands in is not deleted from inside it.
    if (!canTrash || path === thisPath) return [];
    const paths = selected.has(path) ? [...selected] : [path];
    return [
      ...(mobile && !embedded && !selected.size ? [{ id: "row-select", icon: "tasks" as const, label: t("explorer.select", "Select"), run: () => setSelected(new Set([path])) }] : []),
      { id: "row-delete", icon: "trash", danger: true, run: () => void trash(paths),
        label: paths.length > 1 ? t("explorer.deletePicked", "Delete {count} (to Trash)", { count: paths.length }) : t("explorer.moveToTrash", "Delete (to Trash)") },
    ];
  }

  const moveTab = useRef<(from: number, to: number) => void>(() => {});
  const tabDrag = useReorder(fresh?.views.length ?? 0, (from, to) => moveTab.current(from, to), "across");
  if (!fresh || !drawn || !loaded) return <section className={`${error ? "base-view" : "base-view-loading"}${embedded ? " bv-embedded" : ""}`} aria-label={t("bases.base", "Base")}>
    {/* Where it stays once the rows are there: a name being typed goes on. */}
    {!embedded && documentTitle && <header className="bv-top">{documentTitle}</header>}
    {error ? <p className="notice" role="alert">{target.fence !== undefined && error.startsWith(NOT_VALID)
      ? t("bases.blockBroken", "This base has a mistake in its text ({why}). Edit source to correct it.", { why: error.slice(NOT_VALID.length) }) : error}</p> : <p className="instruction" role="status">{t("common.loading", "Loading…")}</p>}
  </section>;

  const views = opened === null && activeDraft ? autoTabs : fresh.views;
  const view = fresh.views[fresh.view] ?? { name: t("bases.table", "Table"), type: "table", layout: "table" as const };
  const { layout } = view;
  const { definition } = fresh;
  const compact = mobile || embedded;
  const canArrange = canPlan && !host.cardOnly;
  const canCreate = canWrite && !!host.createNote && !host.cardOnly && !applyProperty && !files;
  const newLabel = object ? t("bases.newOfType", "New {type}", { type: typeWord(object.type) }) : newNoteLabel(definition);
  const today = todayIso();
  const allNotes = !files && fresh.notesOnly;
  // What is searched for is counted as far as it is found.
  const total = loaded.search ? fresh.notes : fresh.total;
  // More notes than a view can have; a limit of its own is what the user asked for.
  const cut = !loaded.search && fresh.total > fresh.notes && fresh.notes !== definition.limit
    ? { most: fresh.notes.toLocaleString(), count: fresh.total.toLocaleString() } : null;
  const count = object ? object.elsewhere ? total === 1 ? t("objects.onePage", "1 page") : t("objects.pages", "{count} pages", { count: total }) : countOf(total, object.type) : allNotes ? (total === 1 ? t("bases.oneNote", "1 note") : t("bases.notes", "{count} notes", { count: total }))
    : (total === 1 ? t("bases.oneFile", "1 file") : t("bases.files", "{count} files", { count: total }));
  const close = () => { setPanel(null); flush.current = null; };
  /** A click outside an editor keeps what was typed. */
  const closeKeeping = () => { const save = flush.current; close(); save?.(); };
  const at = (event: { currentTarget: Element }) => boxOf(event.currentTarget);
  /** Makes the note at once, as everywhere, and opens it with its placeholder name chosen to be typed over. */
  async function create(preset: Record<string, Json>, template?: string) {
    if (creating.current) return;
    creating.current = true;
    close();
    try {
      const { path, title, named, problem } = await inOrder(() => createRow(host, planNewNote(definition, choices, today, preset), template));
      (object?.onChanged ?? onChanged)?.();
      if (problem) {
        const name = rowTitle({ path, cells: [] });
        setNotice({ problem: true, text: t("bases.createdBare", "Created “{name}”, but its properties were not saved: {problem}", { name, problem: errorMessage(problem) }), open: path });
        refreshRows([path]);
        return;
      }
      if (!named) selectCreatedTitle(title, document, window, (fn) => { requestAnimationFrame(fn); });
      onOpen(path);
    } catch (problem) { setNotice({ text: errorMessage(problem), problem: true }); }
    finally { creating.current = false; }
  }
  /** A new File is a file of the device, with what its place in the view says. */
  const addNew = (event: { currentTarget: Element }, preset: Record<string, Json> = {}) => {
    if (!object?.upload) {
      // Which template is the one thing asked, and only where there is a choice.
      if (object?.type.templates?.length) setPanel({ kind: "new", preset, at: at(event) });
      else void create(preset);
      return;
    }
    const { type: _own, ...properties } = planNewNote(definition, choices, today, preset).properties;
    object.upload(properties);
  };
  moveTab.current = (from, to) => void changeOrSay({ view: from, op: "move", to }, () => stayOn(from, to));
  const layoutProps: LayoutProps = {
    host, result: drawn, rows: loaded.rows, print, choices, canWrite, canArrange: canArrange && !embedded, mobile, relative: settings.relativeDates, loadRemote: settings.loadRemote,
    selected: canWrite && !embedded && (!mobile || selected.size > 0) ? selected : null,
    onSelect: (path, on) => setSelected((now) => { const next = new Set(now); if (on) next.add(path); else next.delete(path); return next; }),
    onOpen, onOpenRow: (path) => void openRow(path), rowItems, onEdit: (row, id, element) => setPanel({ kind: "cell", row, id, at: boxOf(element) }),
    onSet: (row, id, value) => void setValues([row.path], id, value),
    onCells: canWrite && !host.cardOnly ? setCells : undefined,
    onColumn: (id, event) => setPanel({ kind: "column", id, at: at(event) }),
    onResize: (id, width) => void changeOrSay({ view: target.view, columnSize: { [fileColumn(id)]: width } }),
    onColumns: (ids) => void changeOrSay({ view: target.view, order: ids.map(fileColumn) }),
    onGroups: (groupOrder) => void changeOrSay({ view: target.view, groupOrder }),
    onSummary: (id, event) => setPanel({ kind: "summary", id, at: at(event) }),
    onNew: canCreate ? (preset, event) => addNew(event, preset) : undefined,
    onSettings: (event) => setPanel({ kind: layout === "board" ? "group" : "layout", at: at(event) }),
  };
  const sortText = definition.sort.length ? choices.find((choice) => sameColumn(choice.id, definition.sort[0][0]))?.name ?? definition.sort[0][0] : t("bases.none", "None");
  const groupText = definition.groupBy ? choices.find((choice) => sameColumn(choice.id, definition.groupBy!))?.name ?? definition.groupBy : t("bases.none", "None");
  const layoutInfo = LAYOUTS.find((item) => item.layout === layout) ?? LAYOUTS[0];
  const filterCount = countFilters(definition.filters);
  const tools: { kind: Setting; icon: "filter" | "sort" | "list" | "columns"; label: string; count: number; detail: string }[] = [
    { kind: "filter", icon: "filter", label: t("bases.filter", "Filter"), count: filterCount, detail: String(filterCount + countFilters(definition.baseFilters) || t("bases.none", "None")) },
    { kind: "sort", icon: "sort", label: t("bases.sort", "Sort"), count: definition.sort.length, detail: sortText },
    { kind: "group", icon: "list", label: layout === "board" ? t("bases.columns", "Columns") : t("bases.group", "Group"), count: definition.groupBy && layout !== "board" ? 1 : 0, detail: groupText },
    { kind: "properties", icon: "columns", label: t("bases.properties", "Properties"), count: 0, detail: t("bases.shownCount", "{count} shown", { count: fresh.columns.length }) },
  ];

  /** Keeps the changed list of a kind of file as the base of its name, which the left panel opens from then on. */
  async function saveFiles() {
    try {
      const made = await host.createBaseFile!({ path: `${fileBaseName(target.files!)}.base`, source: activeDraft?.source ?? own! });
      setDraft(null);
      onChanged?.();
      onTarget({ base: made.path, view: target.view });
    } catch (problem) { setNotice({ text: errorMessage(problem), problem: true }); }
  }
  /** What can be done with a property in every note, where bulk changes work. */
  function forAll(id: string) {
    const key = columnProperty(id);
    const choice = choices.find((item) => sameColumn(item.id, id));
    if (!key || FIXED.test(key) || !objects || embedded || !canWrite || !host.previewBulkChange || object?.type.properties.find((item) => item.key === key)?.auto) return undefined;
    const name = choice?.name ?? key;
    return { rename: () => setPanel({ kind: "rename", key, name }), kind: () => setPanel({ kind: "kind", key, name }) };
  }

  /** The name of a property is the notes': it is renamed in every one this base lists. */
  function renameHere(id: string): ((to: string) => void) | undefined {
    const key = columnProperty(id);
    if (!key || FIXED.test(key) || !canWrite || !canPlan || host.cardOnly || !host.renameListed || !host.previewBulkChange || activeDraft
      || (target.fence !== undefined && !onFence) || object?.type.properties.find((item) => item.key === key)?.auto) return undefined;
    const name = choices.find((item) => sameColumn(item.id, id))?.name ?? key;
    return (to) => setPanel({ kind: "renameHere", key, id, name, to });
  }

  /** Saves what an editor gave, unless the value changed elsewhere while it was open. */
  async function saveCell(row: Row, id: string, name: string, next: Json): Promise<boolean> {
    const wanted = JSON.stringify(next);
    const opened = JSON.stringify(cellOf(fresh!, row, id) ?? null);
    const cell = `${row.path}\n${id}`;
    let now = "gone";
    try {
      const found = loaded!.rows.find(row.path) ?? await withRows((rows) => rows.fetch(row.path));
      if (found) now = JSON.stringify(cellOf(fresh!, found.row, id) ?? null);
    } catch (problem) { setNotice({ text: t("bases.notSaved", "Not saved – {failed}", { failed: errorMessage(problem) }), problem: true }); return false; }
    // Opened again before the table had the value just saved here: that change is not from elsewhere.
    const own = justSaved.current;
    if (now !== wanted && now !== opened && !(own?.cell === cell && own.from === opened && own.to === now)) {
      setNotice({ text: t("bases.changedElsewhere", "“{name}” of {note} changed elsewhere, so “{value}” was not saved.",
        { name, note: rowTitle(row), value: Array.isArray(next) ? next.join(", ") : String(next ?? "") }), problem: true });
      return true;
    }
    const before = justSaved.current;
    justSaved.current = { cell, from: opened, to: wanted };
    const saved = await setValues([row.path], id, next);
    if (!saved) justSaved.current = before;
    return saved;
  }

  /** Every note of the view, on the screen or not. */
  async function selectAll() {
    try {
      const paths = await pathsNow(() => asked.current, () => changing.current);
      // Null: another view, search or filter was asked for meanwhile, and they are not its notes.
      if (!paths) return;
      setSelected(new Set(paths));
      if (cut) setNotice({ text: t("bases.selectedFirst", "Selected the first {most} of {count}. A filter brings out the others.", cut) });
    } catch (problem) { setNotice({ text: errorMessage(problem), problem: true }); }
  }
  async function copyTable() {
    try {
      const { all, shown } = await withRows(async (rows) => {
        const read: Row[] = [];
        // A note in several groups is one line of the table.
        const seen = new Set<string>();
        const once = (all: Row[]) => all.filter(({ path }) => !seen.has(path) && seen.add(path));
        const here = rows.everyRow();
        if (!here) for await (const parts of rows.pages(COPIED)) for (const part of parts) read.push(...once(part.rows));
        return { all: here ? once(here) : read, shown: rows.result.notes };
      });
      await navigator.clipboard.writeText([markdownHead(fresh!.columns), ...all.map(markdownRow)].join("\n"));
      setNotice({ text: cut && all.length < shown ? t("bases.copiedSome", "Copied the first {most} of {count} rows.", { most: all.length.toLocaleString(), count: cut.count }) : all.length < shown ? t("bases.copiedFirst", "Copied the first {most} of {count} rows. Export as CSV to have them all.", { most: all.length, count: shown }) : t("bases.copied", "Copied as a table.") });
    } catch { setNotice({ text: t("bases.copyFailed", "The clipboard is not available."), problem: true }); }
  }
  async function exportCsv() {
    try {
      const parts = await withRows(async (rows) => {
        const read = [csvText([fresh!.columns.map((column) => column.name)])];
        let done = 0;
        const seen = new Set<string>();
        const once = (all: Row[]) => all.filter(({ path }) => !seen.has(path) && seen.add(path));
        for await (const page of rows.pages()) {
          read.push(csvText(page.flatMap((part) => once(part.rows).map((row) => row.cells.map(cellText)))));
          done += page.reduce((sum, part) => sum + part.rows.length, 0);
          if (done < fresh!.shown) setNotice({ text: t("bases.exporting", "Reading {done} of {all} rows…", { done, all: fresh!.shown }), stays: true });
        }
        return read;
      });
      setNotice(cut ? { text: t("bases.exportedFirst", "The file has the first {most} of {count} rows. A filter brings out the others.", cut) } : null);
      downloadGrid(`${view.name}.csv`, "text/csv;charset=utf-8", parts);
    } catch (problem) { setNotice({ text: errorMessage(problem), problem: true }); }
  }

  function pickTab(index: number) {
    if (index !== target.view) onTarget({ ...target, view: index });
  }

  const find = <button type="button" className="icobtn" ref={findButton} aria-label={t("bases.find", "Find in this view")} title={t("bases.find", "Find in this view")} aria-expanded={finding}
          onClick={() => { setFinding(!finding); setQuery(""); }}><Icon name="search" /></button>;
  return (
    <section className={`base-view${embedded ? " bv-embedded" : ""}`} aria-label={t("bases.base", "Base")} ref={(element) => { if (element) rowMenus.set(element, rowItems); }} onKeyDown={(event) => {
      if (isUndo(event) && acts.length && !(event.target as HTMLElement).closest("input:not([type=checkbox]), textarea, dialog")) { event.preventDefault(); event.stopPropagation(); undoLast(); }
    }}>
      {!embedded && <header className="bv-top">
        {object ? <><span className="bv-tile" data-type-color={typeColor(object.type)} aria-hidden="true"><Icon name={iconFor(object.type.icon)} /></span>
          <div className="bv-named"><h1 className="base-title">{objectListName(object.type, t)}</h1><span className="bv-faint bv-total"><span role="status">{count}</span>{object.elsewhere && <> · <button type="button" className="bv-elsewhere" data-elsewhere onClick={object.elsewhere.open}>{object.elsewhere.label}</button></>}</span></div></>
          : files ? <><span className="bv-tile" aria-hidden="true"><Icon name={iconFor(files.icon)} /></span>
            <div className="bv-named"><h1 className="base-title">{files.label}</h1><span className="bv-faint bv-total" role="status">{count}</span></div></>
          : documentTitle ?? <h1 className="base-title">{(target.tag ? `#${target.tag}` : undefined) ?? target.base?.split("/").pop()?.replace(/\.base$/i, "") ?? t("bases.allNotes", "All notes")}</h1>}
        {!object && !files && <span className="bv-faint bv-total" role="status">{count}</span>}
        <span className="grow" />
        {find}
        {mobile && canArrange && <button type="button" className="icobtn" data-active={filterCount > 0 || undefined} aria-label={t("bases.settings", "View settings")} onClick={(event) => setPanel({ kind: "settings", at: at(event) })}><Icon name="filter" /></button>}
        <button type="button" className="icobtn" aria-label={t("bases.options", "Base options")} title={t("bases.options", "Base options")} onClick={(event) => setPanel({ kind: "more", at: at(event) })}><Icon name="dots" /></button>
        {object?.onEditType && <button type="button" className={mobile ? "icobtn" : "ghost bv-edit-type"} data-edit-type aria-pressed={object.editing} aria-label={t("objects.editType", "Edit type")} onClick={object.onEditType}><Icon name="gear" />{!mobile && t("objects.editType", "Edit type")}</button>}
        {canCreate && !(object && mobile) && <button type="button" className="primary bv-new" onClick={(event) => addNew(event)}><Icon name="plus" />{newLabel}</button>}
        {files?.create && canWrite && !mobile && <button type="button" className="primary bv-new" data-new-file={files.kind} onClick={(event) => files.create!.from ? setPanel({ kind: "newFile", at: at(event) }) : files.create!.run()}><Icon name="plus" />{files.create.label}</button>}
      </header>}
      <div className="bv-tabs">
        <div className="bv-tablist" ref={strip} role="tablist" aria-label={t("bases.views", "Views")} onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]"));
          const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
            : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
          tabs[next]?.focus();
          pickTab(next);
        }}>
          {views.map((item, index) => {
            const active = index === target.view;
            const menu = active && canArrange && !embedded && opened !== null;
            return <button key={index} {...(canArrange && !embedded && !mobile && opened !== null && views.length > 1 ? tabDrag(index) : {})} type="button" role="tab" aria-selected={active} tabIndex={active ? 0 : -1} title={menu ? t("bases.viewOptions", "Click again for this view’s options") : undefined}
              aria-haspopup={menu ? "dialog" : undefined}
              onClick={(event) => menu ? setPanel({ kind: "view", at: at(event) }) : pickTab(index)}>
              <Icon name={LAYOUTS.find((entry) => entry.layout === item.layout)?.icon ?? "table"} /><span>{item.name}</span>
              {menu && <Icon name="chevron" className="bv-caret" />}</button>;
          })}
        </div>
        {object && saves && !embedded && <button type="button" className="icobtn" aria-haspopup="dialog" aria-label={t("bases.newView", "New view")} title={t("bases.newView", "New view")}
          onClick={(event) => setPanel({ kind: "add", at: at(event) })}><Icon name="plus" /></button>}
        {!object && canArrange && !embedded && opened !== null && <button type="button" className="icobtn" aria-label={t("bases.addView", "Add a view")} title={t("bases.addView", "Add a view")}
          onClick={(event) => setPanel({ kind: "add", at: at(event) })}><Icon name="plus" /></button>}
        {embedded && <><span className="grow" />{find}
          {canArrange && <button type="button" className="icobtn" aria-label={t("bases.settings", "View settings")} onClick={(event) => setPanel({ kind: "settings", at: at(event) })}><Icon name="filter" /></button>}</>}
      </div>
      {!compact && canArrange && <div className="bv-tools" role="toolbar" aria-label={t("bases.settings", "View settings")}>
        {tools.map((tool) => <button key={tool.kind} type="button" className="ghost" data-tool={tool.kind} aria-expanded={panel?.kind === tool.kind}
          onClick={(event) => setPanel({ kind: tool.kind, at: at(event) })}><Icon name={tool.icon} />{tool.label}{tool.count > 0 && <span className="bv-count">{tool.count}</span>}</button>)}
        <FilterChips result={fresh} choices={choices} plain={own !== null && !activeDraft} change={async (edit) => { await changeOrSay({ view: target.view, ...edit }); return null; }}
          onOpen={(event) => setPanel({ kind: "filter", at: at(event) })} />
      </div>}
      {finding && <div className="bv-find"><Icon name="search" /><input autoFocus data-autofocus aria-label={t("bases.find", "Find in this view")} placeholder={t("bases.findRow", "Find a note or a value…")}
        value={query} onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => { if (event.key === "Escape") { setFinding(false); setQuery(""); findButton.current?.focus(); } }} /></div>}
      {activeDraft && !onFence && <p className="bv-bar" role="status"><span>{target.base === null
        ? t("bases.draftAuto", "These changes are only on this screen.") : t("bases.draftReadOnly", "This base is read-only, so these changes last only until you leave it.")}</span>
        {target.files && canWrite && host.createBaseFile && <button type="button" className="secondary" data-save-files onClick={() => void saveFiles()}>{t("bases.keepChanges", "Keep them")}</button>}
        {(opened === null || target.tag) && canWrite && host.createBaseFile && <button type="button" className="secondary" onClick={(event) => setPanel({ kind: "save", at: at(event) })}>{t("bases.saveAsBase", "Save as a base")}</button>}
        <button type="button" className="ghost" onClick={() => setDraft(null)}>{t("bases.discard", "Discard")}</button></p>}
      {selected.size > 0 && <p className="bv-bar" role="status"><span>{t("bases.selectedCount", "{count} selected", { count: selected.size })}</span>
        <button type="button" className="secondary" onClick={(event) => setPanel({ kind: "bulk", at: at(event) })}>{t("bases.setPropertyOn", "Set a property…")}</button>
        {object && host.previewTypeChange && <button type="button" className="secondary" data-bulk-type onClick={() => setPanel({ kind: "changeType" })}>{t("objects.changeTypeCommand", "Change type…")}</button>}
        {object && host.previewBulkChange && <button type="button" className="secondary" data-bulk-split onClick={() => setPanel({ kind: "splitType" })}>{t("bulk.newTypeFrom", "New type from these…")}</button>}
        {object && host.previewBulkChange && selected.size === 2 && <button type="button" className="secondary" data-bulk-merge onClick={() => setPanel({ kind: "mergeObjects" })}>{t("bulk.mergeTwoCommand", "Merge the two…")}</button>}
        {canTrash && <button type="button" className="secondary" data-bulk-trash onClick={() => void trash([...selected])}>{t("objects.moveToTrash", "Move to trash")}</button>}
        <button type="button" className="ghost" onClick={() => setSelected(new Set())}>{t("common.clear", "Clear")}</button></p>}
      {fresh.unsupported.length > 0 && <details className="bv-unsupported"><summary>{t("bases.notShown", "Part of this base is not shown")}</summary>
        <p>{fresh.unsupported.join("; ")}</p><p>{t("bases.notShownKept", "It stays in the file as it is.")}</p></details>}

      {fresh.total === 0 && layout !== "board" && layout !== "calendar" ? <div className="bv-empty">
        {object && !filterCount && <><Icon name={iconFor(object.type.icon)} color={typeColor(object.type)} className="bv-empty-icon" /><p><strong>{t("objects.noneYet", "No {types} yet", { types: pluralWord(object.type) })}</strong></p></>}
        <p>{object && !filterCount ? t("objects.noneHint", "The first one shows up here, with its properties beside it.") : files && !filterCount ? t("objects.noneOfKind", "Nothing here yet.") : filterCount || definition.baseFilters ? t("bases.noMatch", "No notes match the filters.") : t("bases.noNotes", "No notes here yet.")}</p>
        {canCreate && !(object && mobile) && <button type="button" className="secondary" onClick={(event) => addNew(event)}><Icon name="plus" />{newLabel}</button>}</div>
        : total === 0 && loaded.search ? <div className="bv-empty"><p>{t("bases.nothingFound", "Nothing here matches “{query}”.", { query: loaded.search })}</p></div>
        : layout === "list" || (object && mobile && layout === "table") ? <ListLayout {...layoutProps} />
        : layout === "cards" || layout === "gallery" ? <CardsLayout {...layoutProps} gallery={layout === "gallery"} />
        : layout === "board" ? <BoardLayout {...layoutProps} />
        : layout === "calendar" ? <CalendarLayout {...layoutProps} />
        : layout === "timeline" ? <TimelineLayout {...layoutProps} /> : <TableLayout {...layoutProps} />}
      {layout !== "calendar" && layout !== "timeline" && loaded.rows.groups.length < fresh.groupCount && <button type="button" className="ghost bv-show-more" onClick={() => void loaded.rows.more(GROUPS).catch(() => refreshRows([]))}>{t("bases.showMoreGroups", "Show more groups")}</button>}
      {cut && <p className="bv-faint" data-most>{t("bases.most", "Showing the first {most} of {count}. A filter brings out the others.", cut)}</p>}
      {print && fresh.shown > PRINTED && <p className="bv-faint">{t("bases.printed", "The first {most} of {count} rows.", { most: PRINTED, count: fresh.shown })}</p>}
      {embedded && <footer className="bv-faint">{count}</footer>}

      {notice && <div className="bv-toast" role={notice.problem ? "alert" : "status"} data-problem={notice.problem || undefined}><span className={notice.stop && "bv-progress"}>{notice.text}</span>
        {notice.stop && <button type="button" className="ghost" data-stop onClick={notice.stop}>{t("common.stop", "Stop")}</button>}
        {notice.undoes && acts.length > 0 && <button type="button" className="ghost" data-undo onClick={undoLast}>{t("common.undo", "Undo")}</button>}
        {notice.undone && !notice.undoes && acts.length > 0 && <button type="button" className="ghost" data-undo-more onClick={undoLast}>{t("bases.undoMore", "Undo one more")}</button>}
        {notice.open && <button type="button" className="ghost" onClick={() => onOpen(notice.open!)}>{t("common.open", "Open")}</button>}
        <button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={() => setNotice(null)}><Icon name="x" /></button></div>}
      {panel && renderPanel(panel)}
    </section>
  );

  function renderPanel(open: Panel): ReactNode {
    if (open.kind === "changeType") return <Suspense fallback={null}><ChangeTypeDialog host={host} types={object!.types} paths={notePaths([...selected])} onClose={close}
      onChanged={({ text, undo: run }) => { close(); setSelected(new Set()); did({ text, revert: run }); object!.onChanged(); refreshRows(null); }} /></Suspense>;
    const bulkDone = ({ text, undo: run }: { text: string; undo?: () => Promise<Reverted | void> }) => { close(); setSelected(new Set()); did({ text, revert: run, stays: true }); (object?.onChanged ?? onChanged)?.(); refreshRows(null); };
    if (open.kind === "rename") return <Suspense fallback={null}><RenameProperty host={host} propertyKey={open.key} name={open.name} onClose={close} onDone={bulkDone} /></Suspense>;
    if (open.kind === "renameHere") return <Suspense fallback={null}><RenameHere host={host} objects={objects} propertyKey={open.key} name={open.name} to={open.to}
      base={{ base: target.base, ...(own !== null ? { source: own } : {}), ...(target.fence !== undefined ? { fence: target.fence } : {}), ...(thisPath ? { thisPath } : {}) }}
      onLabel={canArrange ? async (label) => { const refused = await change({ displayNames: { [fileColumn(open.id)]: label } }); if (!refused) close(); return refused; } : undefined} onClose={close} onDone={bulkDone} /></Suspense>;
    if (open.kind === "kind") return <Suspense fallback={null}><ChangeKind host={host} propertyKey={open.key} name={open.name} onClose={close} onDone={bulkDone} /></Suspense>;
    if (open.kind === "splitType") return <Suspense fallback={null}><SplitType host={host} type={object!.type} paths={notePaths([...selected])} onMoved={object!.onMoved} onClose={close} onDone={bulkDone} /></Suspense>;
    if (open.kind === "mergeObjects") return <Suspense fallback={null}><MergeObjects host={host} types={object!.types} paths={notePaths([...selected])} onClose={close}
      onDone={(said, { keep, other }) => { object!.onMoved?.(new Map([[other, keep]])); bulkDone(said); }} /></Suspense>;
    const shared = { result: fresh!, choices, change };
    const back = "back" in open && open.back ? () => setPanel({ kind: "settings", at: open.at }) : undefined;
    const pop = (label: string, children: ReactNode, more: { wide?: boolean; title?: string; asks?: boolean } = {}) =>
      <Popover key={open.kind + ("id" in open ? open.id : "")} label={label} anchor={open.at} sheet={mobile} onClose={closeKeeping} onDismiss={close} onBack={back} title={back ? label : undefined} {...more}>{children}</Popover>;
    switch (open.kind) {
      case "settings": return pop(view.name, <div className="bv-menu">
        <MenuItem icon={layoutInfo.icon} label={t("bases.layout", "Layout")} detail={layoutInfo.label} onClick={() => setPanel({ kind: "layout", back: true, at: open.at })} />
        {tools.map((tool) => <MenuItem key={tool.kind} icon={tool.icon} label={tool.label} detail={tool.detail} onClick={() => setPanel({ kind: tool.kind, back: true, at: open.at })} />)}
      </div>, { title: mobile ? view.name : undefined });
      case "filter": return pop(t("bases.filter", "Filter"), <FilterPanel {...shared} folders={folders} />, { wide: true });
      case "sort": return pop(t("bases.sort", "Sort"), <SortPanel {...shared} />);
      case "group": return pop(layout === "board" ? t("bases.columns", "Columns") : t("bases.group", "Group"), <GroupPanel {...shared} />);
      case "layout": return pop(t("bases.layout", "Layout"), <LayoutPanel {...shared} />);
      case "properties": return pop(t("bases.properties", "Properties"), <PropertiesPanel {...shared} onType={host.setPropertyType && canWrite && !host.cardOnly ? async (property, kind) => {
        try {
          const saved = await host.setPropertyType!({ property, kind, expected_revision: registry.revision });
          setRegistry((now) => ({ types: { ...now.types, [property]: kind }, revision: saved.revision ?? now.revision }));
          return null;
        } catch (problem) { return errorMessage(problem); }
      } : undefined} onColumn={(id) => setPanel({ kind: "column", id, at: open.at })} />);
      case "column": return pop(choices.find((choice) => sameColumn(choice.id, open.id))?.name ?? open.id, <ColumnPanel {...shared} id={open.id} onDone={close}
        onFilter={() => setPanel({ kind: "filter", at: open.at })} onAll={forAll(open.id)} onRename={renameHere(open.id)} />);
      case "summary": {
        const kind = choices.find((choice) => sameColumn(choice.id, open.id))?.kind ?? "text";
        return pop(t("bases.summary", "Summary"), <div className="bv-form"><SummarySelect kind={kind} custom={definition.customSummaries}
          value={fresh!.summaries.find((item) => sameColumn(item.column, open.id))?.name ?? ""}
          onChange={(name) => { close(); void changeOrSay({ view: target.view, summaries: { [fileColumn(open.id)]: name } }); }} /></div>, { title: t("bases.summary", "Summary") });
      }
      case "add": {
        const names = views.map((item) => item.name);
        const added = t("bases.viewAdded", "View added.");
        // Start with the visible columns. The core appends just this view.
        const addition = (next: BaseLayout, name: string): BaseViewEdit => ({
          view: target.view, op: "add", name, order: fresh!.columns.map((column) => fileColumn(column.id)),
          ...layoutEdit(next, { ...fresh!, definition: { ...definition, groupBy: null, dateField: null, coverImage: null } }, choices),
        });
        if (object) {
          const title = t("bases.newView", "New view");
          return pop(title, <NewViewForm onCancel={close} onCreate={async (next, name) => {
            if (freeName(name, names) !== name) return t("bases.viewExists", "A view with this name already exists.");
            const problem = await changeView(addition(next, name), close, added);
            if (problem) return problem;
            // Another app may have added a view while the form was open.
            const saved = await baseViews(host, target.base).catch(() => null);
            const index = saved?.views.map((item) => item.name).lastIndexOf(name) ?? -1;
            onTarget({ ...target, view: index < 0 ? views.length : index });
            return null;
          }} />, { title, asks: true });
        }
        return pop(t("bases.addView", "Add a view"), <LayoutPicker onPick={(next) => {
          const label = LAYOUTS.find((item) => item.layout === next)!.label;
          close();
          void changeOrSay(addition(next, freeName(t(`bases.layout.${next}`, label), names)), () => onTarget({ ...target, view: views.length }), added);
        }} />, { title: t("bases.addView", "Add a view") });
      }
      case "view": return pop(view.name, <ViewMenu name={view.name} onRename={(name) => { close(); void changeOrSay({ view: target.view, name }); }}>
        <MenuItem icon={layoutInfo.icon} label={t("bases.changeLayout", "Layout and its settings")} detail={layoutInfo.label} onClick={() => setPanel({ kind: "layout", at: open.at })} />
        <MenuItem icon="plus" label={t("bases.duplicate", "Duplicate")} onClick={() => { close(); void changeOrSay({ view: target.view, op: "duplicate", name: freeName(view.name, fresh!.views.map((item) => item.name)) },
          () => onTarget({ ...target, view: target.view + 1 }), t("bases.viewAdded", "View added.")); }} />
        {target.view > 0 && <MenuItem icon="panel" label={t("bases.moveLeft", "Move left")} onClick={() => { close(); void changeOrSay({ view: target.view, op: "move", to: target.view - 1 }, () => onTarget({ ...target, view: target.view - 1 })); }} />}
        {target.view < fresh!.views.length - 1 && <MenuItem icon="sidebar" label={t("bases.moveRight", "Move right")} onClick={() => { close(); void changeOrSay({ view: target.view, op: "move", to: target.view + 1 }, () => onTarget({ ...target, view: target.view + 1 })); }} />}
        {fresh!.views.length > 1 && <MenuItem icon="trash" danger label={t("bases.deleteView", "Delete view")} detail={t("bases.notesStay", "Notes stay")}
          onClick={() => { close(); void changeOrSay({ view: target.view, op: "delete" }, () => onTarget({ ...target, view: Math.max(0, target.view - 1) }), t("bases.viewDeleted", "View “{name}” deleted.", { name: view.name })); }} />}
      </ViewMenu>);
      case "more": return pop(t("bases.options", "Base options"), <div className="bv-menu">
        {acts.length > 0 && <div data-undo-last><MenuItem icon="undo" label={t("bases.undoLast", "Undo the last change")} onClick={() => { close(); undoLast(); }} /></div>}
        {(opened === null || target.tag) && canWrite && canPlan && host.createBaseFile && <MenuItem icon="file" label={t("bases.saveAsBase", "Save as a base")} onClick={() => setPanel({ kind: "save", at: open.at })} />}
        {host.createBaseFile && canPlan && canWrite && <div data-new-base><MenuItem icon="plus" label={t("bases.newBase", "New base")} onClick={() => setPanel({ kind: "newBase" })} /></div>}
        {canWrite && <div data-select-all><MenuItem icon="tasks" label={t("bases.selectAll", "Select every note here")} onClick={() => { close(); void selectAll(); }} /></div>}
        <MenuItem icon="table" label={t("bases.copyTable", "Copy as a table")} onClick={() => { close(); void copyTable(); }} />
        <MenuItem icon="arrowUp" label={t("bases.exportCsv", "Export as CSV")} onClick={() => { close(); void exportCsv(); }} />
      </div>);
      case "newBase": return <NewBaseDialog host={host} folder={newBaseFolder(target.base)} mobile={mobile} onClose={close} onCreated={(path) => { close(); onOpen(path); }} />;
      case "save": return pop(t("bases.saveAsBase", "Save as a base"), <NameForm label={t("bases.baseName", "Name of the base")} initial={target.tag ? tagBaseName(target.tag) : view.name} action={t("common.save", "Save")} onSubmit={async (name) => {
        try {
          const made = await host.createBaseFile!({ path: `${name}.base`, source: activeDraft?.source ?? own ?? await composeBase(host, definitionEdit(fresh!)) });
          close();
          setDraft(null);
          onTarget({ base: made.path, view: target.tag ? target.view : 0 });
          return null;
        } catch (problem) { return errorMessage(problem); }
      }} />, { title: t("bases.saveAsBase", "Save as a base") });
      case "newFile": return files?.create?.from ? pop(files.create.label, <div className="bv-menu" role="menu" aria-label={t("objects.templates", "Templates")}>
        {files.create.from.map((from, index) => <button key={from.path} type="button" role="menuitem" className="row" data-start-from={from.path} autoFocus={index === 0} data-autofocus={index === 0 || undefined} onClick={() => { close(); from.run(); }}>
          <Icon name={iconFor(files.icon)} /><span>{from.label}{index === 0 && <small> · {t("objects.defaultTemplate", "Default")}</small>}</span></button>)}
      </div>, { title: files.create.label }) : null;
      case "new": return object ? pop(newLabel, <div className="bv-menu" role="menu" aria-label={t("objects.templates", "Templates")}>
        {templatesOf(object.type).map((path, index) => <button key={path} type="button" role="menuitem" className="row" data-start-from={path} autoFocus={index === 0} data-autofocus={index === 0 || undefined} onClick={() => void create(open.preset, path)}>
          <Icon name={iconFor(object.type.icon)} color={typeColor(object.type)} /><span>{objectName(path)}{index === 0 && <small> · {t("objects.defaultTemplate", "Default")}</small>}</span></button>)}
      </div>, { title: newLabel }) : null;
      case "bulk": return pop(t("bases.setPropertyOn", "Set a property…"), <BulkPanel host={host} choices={choices} flush={flush}
        onSet={(id, value) => { const paths = [...selected].filter(hasProperties); close(); setSelected(new Set()); void setValues(paths, id, value); }} />, { title: t("bases.setOn", "Set on {count} notes", { count: selected.size }) });
      case "cell": {
        const choice = choices.find((item) => sameColumn(item.id, open.id)) ?? { id: open.id, name: columnProperty(open.id) ?? open.id, kind: "text" as ValueKind, values: [] };
        const value = cellOf(fresh!, open.row, open.id) ?? (definition.groupBy && sameColumn(definition.groupBy, open.id) ? loaded!.rows.groups[loaded!.rows.find(open.row.path)?.group ?? -1]?.key ?? null : null);
        if (!canEdit(open.row, open.id, value)) return null;
        return <ValuePopover key={`${open.row.path}\n${open.id}`} host={host} choice={choice} value={value} at={open.at} onSave={(next) => saveCell(open.row, open.id, choice.name, next)}
          onDone={() => setPanel((now) => now === open ? null : now)} />;
      }
      default: return null;
    }
  }
}

function ViewMenu({ name, onRename, children }: { name: string; onRename: (name: string) => void; children: ReactNode }) {
  const [text, setText] = useState(name);
  const save = () => { if (text.trim() && text.trim() !== name) onRename(text.trim()); };
  return <div className="bv-menu"><input aria-label={t("bases.viewName", "Name of the view")} value={text} onChange={(event) => setText(event.currentTarget.value)}
    onBlur={save} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} />{children}</div>;
}

function NewViewForm({ onCancel, onCreate }: { onCancel: () => void; onCreate: (layout: BaseLayout, name: string) => Promise<string | null> }) {
  const [layout, setLayout] = useState<BaseLayout>("table");
  return <NameForm onCancel={onCancel} label={t("bases.viewName", "Name of the view")} action={t("bases.create", "Create")} onSubmit={(name) => onCreate(layout, name)}>
    <LayoutPicker current={layout} onPick={setLayout} />
  </NameForm>;
}

function NameForm({ label, initial = "", action, onSubmit, onCancel, children }: { onCancel?: () => void; label: string; initial?: string; action: string; onSubmit: (name: string) => Promise<string | null>; children?: ReactNode }) {
  const [text, setText] = useState(initial);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  return <form className="bv-form" onSubmit={(event) => {
    event.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    void onSubmit(text.trim()).then((refused) => { if (refused) { setProblem(refused); setBusy(false); } });
  }}>
    <input autoFocus data-autofocus aria-label={label} placeholder={label} value={text} onFocus={(event) => event.currentTarget.select()} onChange={(event) => { setText(event.currentTarget.value); setProblem(""); }} />
    {children}
    {problem && <p className="bv-problem" role="alert">{problem}</p>}
    <div className="bv-line"><span className="grow" />
      {onCancel && <button type="button" className="ghost" disabled={busy} onClick={onCancel}>{t("common.cancel", "Cancel")}</button>}
      <button type="submit" className="primary" disabled={!text.trim() || busy}>{action}</button></div>
  </form>;
}

/** One property, one value, for every selected note. */
function BulkPanel({ host, choices, flush, onSet }: {
  host: NoteHost; choices: PropertyChoice[]; flush: { current: (() => void) | null }; onSet: (id: string, value: Json) => void;
}) {
  const own = choices.filter((choice) => columnProperty(choice.id) !== null);
  const [id, setId] = useState(own[0]?.id ?? "");
  const choice = own.find((item) => item.id === id);
  return <div className="bv-form">
    <select aria-label={t("bases.bulkProperty", "Property")} value={id} onChange={(event) => setId(event.currentTarget.value)}>
      {own.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
    {choice && <ValueEditor key={id} host={host} choice={choice} kind={choice.kind === "file" ? "text" : choice.kind} value={null} flush={flush} onSave={(value) => onSet(id, value)} />}
  </div>;
}

/** The sidebar's entry for the automatic base. */
export function BasesNav({ host, current, refresh, onTarget }: {
  host: NoteHost;
  current: BaseTarget | null;
  refresh: number;
  onTarget: (target: BaseTarget) => void;
}) {
  const [any, setAny] = useState(false);
  useEffect(() => {
    let live = true;
    baseViews(host, null).then((result) => { if (live) setAny(result.views.length > 0); }, () => { if (live) setAny(false); });
    return () => { live = false; };
  }, [host, refresh]);
  if (!any) return null;
  return (
    <nav aria-label="Bases" className="bases-nav">
      <button type="button" className="row" aria-current={current?.base === null}
        onClick={() => onTarget({ base: null, view: 0 })}>
        <Icon name="table" /><span>{t("bases.bases", "Bases")}</span>
      </button>
    </nav>
  );
}
