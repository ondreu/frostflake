import { fileEdited } from "./file-dates.ts";
import { OfferNote } from "./follow-link.ts";
import { createContext, memo, startTransition, useCallback, useContext, useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, Suspense, lazy, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { BASES } from "./object-shell-model.ts";
import { findPaths, PathFinder, pathsOf, linkTargetOf } from "./vault-paths.ts";
import { createPortal, flushSync } from "react-dom";
import { Editor, Extension, getMarkRange, Mark, Node } from "@tiptap/core";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { Fragment, type Node as PMNode, type Mark as PMMark, type ResolvedPos, type Schema } from "@tiptap/pm/model";
import type { NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import { focusLater } from "./focus-later";
import { t } from "./i18n";
import { typeWord } from "./object-props.ts";
import { errorMessage, type ImportedAttachment, type NoteDraft, type NoteHost, type PathAsk, type BlockId, type BlockKindTarget, type BlockPlan, type Comment, type Json, type VaultTask, type MermaidOperation, type Properties, type PropertyEdit, type Snapshot, type TableEdit } from "./host";

/** One-time table calculations stay with their table, not in Comments. */
const isTableFormula = (text: string): boolean => /^\s*=[A-Za-z]+\([^)]*\)\s*$/.test(text);
import type { MermaidParts } from "./mermaid-editor";
import { MermaidDialog, type MermaidResult } from "./mermaid-editor";
import { mermaidFenceIndex, mermaidSourcePatch, sameText } from "./mermaid-editor-model";
import { PropertiesCard, PropertiesFold, conflictLines } from "./properties";
import { NoteTagRow } from "./note-tag-row";
import { tagProperty } from "./note-tags.ts";
import { createDrawing, drawingNameFor } from "./drawing-model";
import { saving } from "./note-saves";
import { clearCloseDraft, closeDraftFor, decideDraftAsync, DraftQueue, draftForOpen, isMarkerOnlyLostText, nextDraftStamp, putCloseDraft, readCloseDraft, unansweredDraftKey } from "./draft-store";
import { footnoteReads, hasFootnoteText, jumpToFootnote, nextFootnote, planFootnote } from "./footnotes";
import { addressesIn, noteLinkTarget } from "./attachment-paths";
import { dateLink, displayMarkers, findUnit, footnoteDefinitions, lineEnding, mathBlockOf, safeHref, sessionPatch, visible, webHref, wholeNotePatches, type Inline, type Patch, type Unit } from "./units";
import { unitsOf as sharedUnits } from "./note-parts";
import { addedBySave, undoPatches } from "./history";
import { TaskActions, nextKeptText, sameTask, taskEnd, type TaskPlan, type TaskWriter, type Written } from "./task-actions";
import { PopMenu, type MenuPoint } from "./pop-menu";
import { TaskObjectBar, checkboxChoices, holdPress, TaskPanel, useTaskStore, type TaskStore } from "./task-parts";
import { changedBlocks, onBlocks, readBlocks, readSpaces, rereadBlocks, rereadSpaces, STANDS_AS_TEXT } from "./block-decorations";
import { farBlocks } from "./far-blocks";
import { batchNodeViews, hideFromReactSelection } from "./node-view-batch";
import { attachTasks, continuation, foldCompletion, isStatusMark, localDate, soleLink, statusInfo, statusOf, taskDescription, withTaskDescription } from "./tasks-model";
import { Comments, type CommentChange, type CommentSelection } from "./comments";
import { CalloutForm } from "./callout-form";
import { calloutSource } from "./callouts";
import { BlockControls } from "./block-controls";
import { infoWithHeight, type EmbedHeight, type BlockFacts } from "./block-menu-model";
import { writeProperty } from "./bases";
import { FormatBar, type FormatMark } from "./format-bar";
import { PhoneFormatBar } from "./phone-format-bar";
import { bytesOf, copying, pickFiles } from "./file-upload";
import { putRecording, recorder } from "./recording";
import { phoneNative, photoIntoNote } from "./phone-native.ts";
import { VARIABLE_PATTERN, exampleOf, sampleNow, variableLabel, type Sample } from "./template-variables.ts";
import { VariableMenu, VariablePicker } from "./variable-field";
import { placeholderTitle } from "./new-untitled.ts";
import { usePlainTemplate } from "./templates";
import { boxOf } from "./base-popover";
import type { Box } from "./menu-anchor.ts";
import { linkTarget } from "./link-name.ts";
import { dayOfNote, dayType, localMoment, plainOfDay, saysOnlyDay, withDay } from "./day-note.ts";
import { ObjectLinks, ObjectProperties } from "./object-page";
import { NoteMedia } from "./note-media";
import { mediaProperties } from "./object-media.ts";
import { PhoneNoteChips } from "./phone-note";
import { insertTex, nextHole } from "./symbols.ts";
import { codeIndentUnit, codeOutdent, listIndent } from "./editor-indent";
import { useIsMobile } from "./mobile";
import { Icon } from "./icons";
import { useSettings } from "./settings";
import { highlightTokens, type HighlightToken } from "./highlight";
import { renderMathHtml } from "./math";
import { BlockBody, CalloutBlock, InlineAtomView, InlineView, SoleLinkContext, TableGrid, type PartsContext } from "./preview-parts";
import { CsvFenceView } from "./sheet";
import { cardOf, changedEmbed, type EmbedChange } from "./embed-edit";
import { EmbedActionsContext, EmbedPlaceContext, type EmbedActions, type EmbedPlace } from "./embed-frame";
import { cellEmbed, embedAddress, embedAt, exactEmbed, type EmbedSpot } from "./embed-spot";
import {
  ATOM, ATOM_KEY, BLOCK_ID, CLOSING_MARKS, buildPlain, dressed, buildUnit, cellStep, fenceBody, isEmptyDocumentUnits, markKey, shiftMap, tableStep,
  type CharMap, type MarkSpec, type Piece, type Step, type TableOp,
} from "./edit-map";
import { UNWRITTEN, emptyLinesAgree, emptyLinesBetween, isUnwritten, joinMaps, mapPosition, planDocument, sliceMap, type BlockType, type DocumentPlan, type LiveBlock, type Placed } from "./block-writer";
import {
  PARAGRAPH, attrsFor, blockRule, enterRule, inlineRule, leadFor, linesRule, matchUnits, placeTakers, nextItem, pairRuns, pastedBlocks,
  type BlockAttrs, type EnterRule, type PastedBlock, type TextTarget,
} from "./block-model";
import { BlockSelection, blockIndexAt } from "./block-selection";
import { liftBlock } from "./block-lift";
import { followDrag, gapAt, gapLine } from "./drop-gap";
import { keyboardHeight, onKeyboard } from "./phone-insets";
import { softEnter } from "./soft-enter";
import { useDailySettings } from "./ai-daily";
import { UndoStack, applyPatches } from "./history";
import { hunksOf, keptMine, movedBy, type Hunk } from "./text-hunks";
import { planExpandedTable } from "./grid-growth";
import { EDIT_LINK_EVENT, textMenus } from "./menu-targets";
import { contentNodes, inlineShortcut, markSpec, plainText, setMark, textAndMarks, toMark, toggleMark, wears } from "./inline-edit";
import { CellEditor, type CellTools } from "./cell-editor";
import type { Anchor, PreviewProps } from "./preview";
import { fenceKind } from "./fence-info";
import SlashMenuView, { type SlashMenuState } from "./slash-menu-view";
import type { InsertCard } from "./insert-cards";
import { mathBody, withMathBody } from "./math-source";
import { inStep, sparesUntouched } from "./save-guard";
import { refusedTexts } from "./refused-text";
import { MathSpan } from "./math";
import { openTaskDialog } from "./task-dialog.tsx";
import {
  CARD_WRITE_ITEMS, SLASH_ITEMS, baseChoices, baseEmbed, filterItems, filterLanguages, firstMention, insertFor, languageName, linkable, itemDay, withLanguage, linkQuery, mentionRows, moveIndex, slashQuery, ADD_AGENT, setAgentItems,
} from "./slash-menu";
import { createNewBase } from "./new-base";
import { chatState, subscribeChat } from "./ai-chat-store";
import { openAi } from "./ai-open";
import { savesOnLeave } from "./leave-safely";

const AiInNote = lazy(() => import("./ai-in-note"));
const InsertCards = lazy(() => import("./insert-cards"));
const SymbolPicker = lazy(() => import("./symbol-picker").then((module) => ({ default: module.SymbolPicker })));
const AgentLines = lazy(() => import("./agent-lines"));

// The live-preview editor. The note's units become a ProseMirror document with
// one top-level node per shown unit; the core plans every write as byte patches
// (see docs/syntax-tree.md, "Editor contract"). This module never parses
// Markdown and never edits a string except through patches.

/** One top-level node of the document, aligned with `entries[i]`. */
type Entry = {
  kind: "text" | "code" | "atom";
  /** The note's unit it shows; null for a block the note has not yet got (and for an empty paragraph, which has no bytes). */
  unit: Unit | null;
  /** The Markdown in front of its text; null while the note's own stands. */
  lead: string | null;
  /** Where its text is in the note's bytes. */
  map: CharMap | null;
  /** Its content when it last matched the note. */
  base: Fragment | null;
  /** A new atom's whole Markdown. */
  raw?: string;
  /** An empty line made to type on after an insert; it is not written while it is empty. */
  place?: boolean;
};

type Item = { entry: Entry; node: PMNode };

/** The document at the moment a save read it. */
type Captured = { entries: Entry[]; nodes: PMNode[]; blocks: LiveBlock[]; clean: boolean };

/** The note the entries describe: the editor's base. */
type Base = { path: string; source: string; revision: string; bytes: Uint8Array; units: Unit[] };

type SaveOptions = { group?: boolean };

/** The open slash card: `from`/`to` are document positions around "/query". */
type MenuState = SlashMenuState & { from: number; to: number };

/** The variables written in one block, by their place in the document. */
function variablesIn(block: PMNode, start: number): { from: number; to: number; token: string }[] {
  const found: { from: number; to: number; token: string }[] = [];
  block.forEach((node, offset) => {
    for (const match of (node.isText && node.text || "").matchAll(VARIABLE_PATTERN)) found.push({ from: start + offset + match.index, to: start + offset + match.index + match[0].length, token: match[0] });
  });
  return found;
}

/** What the React shell passes in on every render. */
type Env = {
  /** The note is a template: its variables are chips, with examples of what they give. */
  variables?: Sample;
  /** A variable's chip was pressed. */
  onVariable?: (chip: { from: number; to: number; token: string; at: Box }) => void;
  /** The day the view around the note already says: a title that is only its date is not shown again. */
  day?: string;
  /** Whether the caret goes into the note as it opens: `never` where other notes stand beside it, `always` where the person asked to write. */
  startIn?: "never" | "always";
  host: NoteHost;
  /** The vault's tasks; null where a note's checkboxes are only checkboxes. */
  tasks: TaskStore | null;
  canWrite: boolean;
  /** Stable vault identity from the host; scopes unload-safe device storage. */
  vaultKey?: string;
  onNote: (note: Snapshot) => void;
  onStatus: (text: string) => void;
  onRecovery: (id: string) => void;
  /** Adds text to the "Your text was not saved" banner. */
  lost: (text: string) => void;
  /**
   * Shows the persistent conflict banner (WEX-01): both versions of a note
   * whose save overlapped a change made elsewhere, kept in the draft
   * store until Keep mine or Keep theirs answers it.
   */
  conflict: (mine: string, theirs: string) => void;
  /** Clears the persistent conflict banner. */
  clearConflict: () => void;
  /** Files were imported into the vault: refresh the explorer. */
  onFilesImported?: () => void;
  /** Creates a file for an Insert block item and returns its vault path. */
  createEmbedAsset?: (kind: "drawing" | "canvas") => Promise<string | null>;
  /** The Insert block's Mermaid item opens the visual editor, not only a fence. */
  onMermaidInserted?: (index: number) => void;
  /** Opens a block's own text for editing: a formula just inserted, or one that was clicked. */
  onEditSource?: (unit: Unit) => void;
  /** Offers every status for an ordinary checkbox. */
  onCheckboxMenu?: (at: MenuPoint, mark: string, set: (mark: string) => void) => void;
  /** A drawing made from the Insert block menu opens at once. */
  onDrawingInserted?: (path: string) => void;
  /** The document or the entries changed: redraw. */
  changed: () => void;
  /** The caret moved: what is beside the text follows right after the picture with the letter or the caret in it. */
  moved: () => void;
  /** Opens what a link to a file of the vault leads to. */
  /** `offers`: what is not there can be made (left out: yes). */
  follow: (target: string, offers?: boolean) => void;
};

const SAVE_AFTER_MS = 1000;
/** How soon a save that was due during an IME composition is tried again. */
const COMPOSED_AFTER_MS = 100;
/** Backspaces closer together than this are one key held down; a phone keyboard does not say so itself. */
const HELD_MS = 400;
/** How often a write that met yet another change made elsewhere starts over. */
const MOST_ATTEMPTS = 8;
/** On a slow device keys fall into every merge, and an agent's run of edits into every save: after the first few they are waited for, this often, this long. */
const MOST_MERGES = 100;
const BETWEEN_MERGES_MS = 100;
const TEXT_KINDS = new Set(["heading", "paragraph", "list_paragraph", "list_item", "quote"]);
const BLOCK_KINDS = new Set([
  "fence", "indented_code", "html", "reference", "rule", "footnote_definition", "math_block",
]);
/** Text copied inside a block, with its formatting. */
const INLINE_CLIP = "application/x-frostflake-inline";
const PROPERTY_ERRORS: Record<string, string> = {
  invalid_frontmatter: "The properties can't be read, so nothing was changed. Fix them in the Source view.",
  duplicate_key: "This property appears twice, so nothing was changed. Fix it in the Source view.",
  invalid_key: "A property name can't be empty, start or end with a space, or span lines.",
  unrepresentable: "This value can't be stored as a property, so nothing was changed.",
};
const CONFLICT_TASK = "The note changed elsewhere. The latest version is shown; tick the task again if it still applies.";
const CONFLICT_CELL = "The note changed elsewhere. The latest version is shown; change the cell again if it still applies.";
const CONFLICT_STRUCTURE = "The note changed elsewhere. The latest version is shown; try the table change again if it still applies.";
const CONFLICT_SAVE = "This part of the note changed elsewhere, so your edit was not saved. The latest version is shown; your text is below.";
const ASK_AGAIN = "The same words changed again. Look at both versions once more.";
const MERGED_ELSEWHERE = "Merged with changes made elsewhere.";
const highlightKey = new PluginKey<DecorationSet>("frostflakeHighlight");
/** Words between hidden HTML tags, dressed as the tags say. */
const dressKey = new PluginKey<DecorationSet>("html-dress");
const variablesKey = new PluginKey<{ of: unknown; set: DecorationSet }>("frostflakeVariables");
const spacesKey = new PluginKey<DecorationSet>("frostflakeSpaces");
const addressesKey = new PluginKey<{ path: string; set: DecorationSet }>("frostflakeAddresses");
const commentsKey = new PluginKey<DecorationSet>("frostflakeComments");
const CHANGED_ELSEWHERE = "This part of the note changed elsewhere. The latest version is shown; your text is below.";
const RECOVERY = "Review the saved recovery versions before editing again.";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** Heading text compared as Obsidian does: case, spacing, and markup ignored. */
function headingKey(text: string) {
  return text.normalize("NFC").replace(/[*_`~=[\]#]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Decodes the note bytes `start..end`, visible (`\n` line endings). */
function visibleOf(bytes: Uint8Array, start: number, end: number): string {
  return visible(decoder.decode(bytes.subarray(start, end)));
}

/** A unit that the editor shows as a node (not blank, BOM, or frontmatter). */
function isShown(unit: Unit): boolean {
  return unit.kind !== "bom" && unit.kind !== "blank" && unit.kind !== "frontmatter";
}

const childrenOf = (doc: PMNode): PMNode[] => Array.from({ length: doc.childCount }, (_unused, i) => doc.child(i));

/** A change of the entries made while a save was under way, and the entries whose maps it sets. */
type Change = { op: () => void; mapped: (Entry | null)[] };

const newEntry = (kind: Entry["kind"], lead: string | null): Entry => ({ kind, unit: null, lead, map: null, base: null });

/** Code edited as text; diagrams, sheets and embeds are drawn. */
const isPlainCode = (info: string): boolean => fenceKind(info) === "code" && !/^(csv|tsv)$/i.test(info.trim());

/** The drawn block a new atom's Markdown stands for, until the core has read it. */
const atomKind = (raw: string): string => raw.startsWith("$$") ? "math_block" : raw.startsWith(">") ? "callout" : raw.includes("|") ? "table" : "rule";

/** The width of the space in front of a line; a tab counts up to the next multiple of four. */
function columns(lead: string): number {
  let width = 0;
  for (const char of /^[ \t]*/.exec(lead)![0]) width = char === "\t" ? width + 4 - (width % 4) : width + 1;
  return width;
}

/** `lead` with `cut` columns of space taken from its front. */
function cutColumns(lead: string, cut: number): string {
  let at = 0;
  while (/[ \t]/.test(lead[at] ?? "") && columns(lead.slice(0, at + 1)) <= cut) at += 1;
  return lead.slice(at);
}

/** The note's byte at a position in a block's text. */
function byteAt(map: CharMap, offset: number): number | undefined {
  const at = Math.min(offset, map.text.length);
  const byte = Number.isNaN(map.right[at]) ? map.left[at] : map.right[at];
  return Number.isNaN(byte) ? undefined : byte;
}

/** Whether some of a block's text comes from the bytes of `unit`. */
function holds(map: CharMap, unit: Unit): boolean {
  const inside = (byte: number) => byte >= unit.start && byte < Math.max(unit.end, unit.start + 1);
  return map.text.length ? map.right.slice(0, -1).some(inside) : inside(map.left[0]);
}

/** The editor's facts about a text node, without what is only drawn. */
function attrsOf(node: PMNode): BlockAttrs {
  const { kind, level, checked, mark, marker, ordered, listHeading } = node.attrs;
  return { kind, level, checked, marker, ordered, ...(listHeading && { listHeading }), ...(mark && { mark }) };
}

/** Whether the note's block reads as the one in the editor; `map` tells what was left out of the bytes. */
function alike(read: PMNode, live: PMNode, map: CharMap | null): boolean {
  if (read.type !== live.type) return false;
  for (const key of ["kind", "level", "listHeading", "checked", "mark", "ordered", "info"]) if (read.attrs[key] !== live.attrs[key]) return false;
  const a = textAndMarks(read);
  const b = textAndMarks(live);
  const shown = Array.from(b.text, (_char) => _char).length ? Array.from({ length: b.text.length }, (_unused, i) => i)
    .filter((i) => map?.marks[i] !== UNWRITTEN) : [];
  // An id or closing marks just typed stay in sight until the note is opened again.
  const rest = b.text.slice(a.text.length);
  const ending = rest && b.text.startsWith(a.text) && (BLOCK_ID.test(rest) || ((live.attrs.kind === "heading" || live.attrs.listHeading) && CLOSING_MARKS.test(rest)));
  if (ending) shown.length = a.text.length;
  if (shown.length !== a.text.length) return false;
  return shown.every((at, i) => a.text[i] === b.text[at]
    && (a.marks[i] === b.marks[at] || /\s/.test(a.text[i]))
    && (a.raws[i] === undefined || a.raws[i] === b.raws[at]));
}

/** The visible text of an inline atom, for copying (never written back). */
function atomLabel(node: Record<string, unknown> | null): string {
  if (!node) return "";
  for (const key of ["label", "alt", "text"]) if (typeof node[key] === "string") return node[key] as string;
  if (typeof node.tag === "string") return `#${node.tag}`;
  if (typeof node.key === "string") return `${node.key}:: ${String(node.value ?? "")}`;
  return node.t === "br" ? "\n" : "";
}

/** The document-level position of the node at `index`. */
function offsetOf(doc: PMNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += doc.child(i).nodeSize;
  return pos;
}

/** The editor's list indentation for list kinds (today's inline style). */
function indentFor(kind: string, level: number): string {
  return `calc(10px + ${Math.min(level, 16) * 0.5 + (kind === "list_paragraph" ? 1.6 : 0)}em)`;
}

/** A text unit's node view: today's markup, with the content hole where the text goes. */
function blockControlEvent(event: Event): boolean {
  return event.target instanceof Element && event.target.closest(".block-controls") !== null;
}

class TextUnitView implements NodeView {
  readonly dom: HTMLElement;
  readonly contentDOM: HTMLElement;
  private node: PMNode;
  private box: HTMLInputElement | null = null;
  private marker: HTMLElement | null = null;
  private textSpan: HTMLElement | null = null;

  constructor(node: PMNode, private readonly ctl: NoteController, private readonly getPos: () => number | undefined) {
    this.node = node;
    const kind = String(node.attrs.kind);
    const level = Number(node.attrs.level);
    const outer = document.createElement("div");
    outer.className = `unit k-${kind}`;
    outer.dataset.unit = kind;
    if (kind === "list_item" || kind === "list_paragraph") outer.style.paddingLeft = indentFor(kind, level);
    if (kind === "heading") {
      const heading = document.createElement(`h${Math.min(6, Math.max(1, level))}`);
      heading.className = "u-heading";
      outer.append(heading);
      this.contentDOM = heading;
    } else if (kind === "list_item") {
      const item = document.createElement("div");
      item.className = "u-item";
      const wrap = document.createElement("span");
      wrap.contentEditable = "false";
      wrap.style.display = "contents";
      if (node.attrs.checked !== null) {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.addEventListener("change", () => this.toggle(box));
        // Every other status: the right mouse button, the menu key, or holding the box.
        const offer = () => ctl.env.onCheckboxMenu?.(box.getBoundingClientRect(), String(this.node.attrs.mark || (this.node.attrs.checked ? "x" : " ")),
          (mark) => ctl.setCheckboxAt(this.getPos(), mark));
        box.addEventListener("contextmenu", (event) => { event.preventDefault(); event.stopPropagation(); if (ctl.env.canWrite) offer(); });
        holdPress(box, offer);
        this.box = box;
        wrap.append(box);
        ctl.boxes.add(box);
      } else {
        const marker = document.createElement("span");
        marker.className = "u-marker";
        marker.setAttribute("aria-hidden", "true");
        this.marker = marker;
        wrap.append(marker);
      }
      const textSpan = document.createElement(node.attrs.listHeading ? `h${node.attrs.listHeading}` : "span");
      this.textSpan = textSpan;
      item.append(wrap, textSpan);
      outer.append(item);
      this.contentDOM = textSpan;
    } else if (kind === "quote") {
      const quote = document.createElement("blockquote");
      outer.append(quote);
      this.contentDOM = quote;
    } else {
      const paragraph = document.createElement("p");
      outer.append(paragraph);
      this.contentDOM = paragraph;
    }
    this.dom = outer;
    this.paint();
  }

  /** Sets the checkbox, marker, and done style from the node's attributes. */
  private paint(): void {
    const attrs = this.node.attrs;
    const checked = attrs.checked === true;
    if (this.box) {
      this.box.checked = checked;
      this.box.indeterminate = attrs.mark === "/";
      if (attrs.mark) this.box.dataset.mark = attrs.mark; else delete this.box.dataset.mark;
      this.box.disabled = !this.ctl.env.canWrite;
      this.box.setAttribute("aria-label", checked ? "Done; reopen the task" : "Mark the task done");
      this.box.title = attrs.mark ? statusInfo(statusOf(attrs.mark)).label : "";
    }
    if (this.marker) this.marker.textContent = attrs.ordered
      ? String(attrs.displayMarker || attrs.marker || "1.") : "•";
    if (this.textSpan) this.textSpan.className = `u-text${attrs.listHeading ? " u-heading" : ""}${checked || attrs.mark === "-" ? " done" : ""}`;
  }

  private toggle(box: HTMLInputElement): void {
    // The checkbox shows the note's state until the write lands.
    box.checked = this.node.attrs.checked === true;
    this.ctl.toggleTaskAt(this.getPos());
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    if (node.attrs.listHeading !== this.node.attrs.listHeading || node.attrs.kind !== this.node.attrs.kind || node.attrs.level !== this.node.attrs.level) return false;
    if ((node.attrs.checked === null) !== (this.node.attrs.checked === null)) return false;
    this.node = node;
    this.paint();
    return true;
  }

  stopEvent(event: Event): boolean {
    return blockControlEvent(event) || (this.box !== null && event.target === this.box);
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    if (mutation.type === "selection") return false;
    return !this.contentDOM.contains(mutation.target);
  }

  destroy(): void {
    if (this.box) this.ctl.boxes.delete(this.box);
  }
}

/** A code unit's node view: a figure with the info string and the text in `code`. */
class CodeUnitView implements NodeView {
  readonly dom: HTMLElement;
  readonly contentDOM: HTMLElement;
  private node: PMNode;

  constructor(node: PMNode, rename: ((language: string) => void) | null, place: () => void) {
    this.node = node;
    const outer = document.createElement("div");
    outer.className = "unit k-fence";
    outer.dataset.unit = "fence";
    const figure = document.createElement("figure");
    figure.className = "u-code";
    // The language only: what else stands on the opening line is Markdown of the block's own.
    const language = /^[^\s{]+/.exec(String(node.attrs.info ?? ""))?.[0] ?? "";
    if (rename) {
      const caption = document.createElement("figcaption");
      caption.contentEditable = "false";
      const field = document.createElement("input");
      Object.assign(field, { type: "text", className: "code-language", value: language, spellcheck: false, autocapitalize: "none", placeholder: t("block.language", "Language") });
      field.setAttribute("aria-label", t("block.languageOf", "Language of this code block"));
      const done = () => {
        const next = languageName(field.value);
        field.value = next;
        if (next !== language) rename(next);
      };
      field.addEventListener("blur", done);
      field.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        if (event.key === "Escape") field.value = language;
        field.blur();
      });
      caption.append(field);
      figure.append(caption);
    } else if (language) {
      const caption = document.createElement("figcaption");
      caption.contentEditable = "false";
      caption.textContent = language;
      figure.append(caption);
    }
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    pre.append(code);
    figure.append(pre);
    outer.append(figure);
    // The room beside the language, and an empty block, hold no text a press could hit: it goes into the code.
    figure.addEventListener("mousedown", (event) => {
      const at = event.target as Element;
      if (event.button || event.shiftKey || at.closest("input, button") || (pre.contains(at) && this.node.content.size)) return;
      event.preventDefault();
      place();
    });
    this.dom = outer;
    this.contentDOM = code;
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type || node.attrs.info !== this.node.attrs.info) return false;
    this.node = node;
    return true;
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    if (mutation.type === "selection") return false;
    return !this.contentDOM.contains(mutation.target);
  }

  stopEvent(event: Event): boolean {
    return blockControlEvent(event) || (event.target as Element).matches?.(".code-language");
  }
}

/** A footnote as it reads: its label, then its words with the marks they wear. */
type FootnoteText = { id: string; text: string[][] };

function drawFootnote(id: string, text: string[][]): HTMLElement {
  const definition = document.createElement("div");
  definition.className = "footnote-def";
  definition.id = `fn-${id}`;
  const label = document.createElement("span");
  label.className = "footnote-label";
  label.textContent = id;
  const body = document.createElement("span");
  body.append(" ");
  for (const [words, ...marks] of text) {
    body.append(marks.reduceRight<globalThis.Node>((inner, mark) => {
      const element = document.createElement(mark === "link" ? "span" : mark);
      element.append(inner);
      return element;
    }, document.createTextNode(words)));
  }
  body.append(" ");
  const back = document.createElement("a");
  back.className = "footnote-backref";
  back.href = `#fnref-${id}`;
  back.textContent = "↩";
  back.setAttribute("aria-label", t("footnotes.back", "Back to the footnote reference"));
  // The caret stays where it was: on a phone the note would scroll back to it over the keyboard.
  back.addEventListener("mousedown", (event) => { event.preventDefault(); event.stopPropagation(); });
  back.addEventListener("click", (event) => {
    event.preventDefault();
    jumpToFootnote(back, id, "reference");
  });
  definition.append(label, body, back);
  return definition;
}

/** The words of a unit's footnotes, each without the label in front of it. */
function footnoteTexts(ids: string[], pieces: string[][]): FootnoteText[] {
  const out: FootnoteText[] = [];
  for (const [words, ...marks] of pieces) {
    let rest = words;
    for (let next = ids[out.length]; next !== undefined; next = ids[out.length]) {
      const at = rest.indexOf(`[^${next}]:`);
      if (at < 0) break;
      const before = rest.slice(0, at).trimEnd();
      if (before && out.length) out[out.length - 1].text.push([before, ...marks]);
      out.push({ id: next, text: [] });
      rest = rest.slice(at + next.length + 4).trimStart();
    }
    if (rest && out.length) out[out.length - 1].text.push([rest, ...marks]);
  }
  return out;
}

/**
 * #26/#27: a read-only display unit drawn with plain DOM. Unlike the React
 * atom views these carry their own content, so a footnote definition or a $$
 * block cannot depend on a context lookup or a later hydration pass.
 */
class DisplayUnitView implements NodeView {
  readonly dom: HTMLElement;
  private node: PMNode;

  constructor(node: PMNode, open: () => void) {
    this.node = node;
    const kind = String(node.attrs.kind);
    const outer = document.createElement("div");
    outer.className = `unit k-${kind}`;
    outer.dataset.unit = kind;
    if (kind === "footnote_definition") {
      outer.title = t("footnotes.editHint", "Double-click to edit the footnote");
      outer.addEventListener("dblclick", open);
      for (const { id, text } of node.attrs.body as FootnoteText[]) outer.append(drawFootnote(id, text));
    } else {
      const box = document.createElement("div");
      box.className = "u-math-display";
      box.title = t("math.editHint", "Double-click to edit the formula");
      // One click moves nothing on the page (user, December 22).
      box.addEventListener("dblclick", open);
      outer.append(box);
    }
    this.dom = outer;
    this.drawMath();
  }

  update(node: PMNode): boolean {
    const { attrs } = this.node;
    if (node.type !== this.node.type || node.attrs.kind !== attrs.kind) return false;
    if (attrs.kind !== "math_block" && JSON.stringify([attrs.id, attrs.body]) !== JSON.stringify([node.attrs.id, node.attrs.body])) return false;
    this.node = node;
    if (node.attrs.content !== attrs.content) this.drawMath();
    return true;
  }

  private drawMath(): void {
    const box = this.dom.querySelector<HTMLElement>(":scope > .u-math-display");
    if (!box) return;
    const tex = String(this.node.attrs.content ?? "");
    box.toggleAttribute("data-empty", !tex);
    box.textContent = tex || t("math.empty", "Empty formula");
    if (tex) void renderMathHtml(tex, true).then((html) => { if (html && this.node.attrs.content === tex) box.innerHTML = html; });
  }

  ignoreMutation(): boolean {
    return true;
  }

  stopEvent(event: Event): boolean {
    return blockControlEvent(event);
  }
}

/** What the atom views need from the note view: the latest units and source, and the write handlers. */
type ViewState = {
  /** Opens a block's own text for writing. */
  editSource: (unit: Unit) => void;
  units: Unit[];
  bytes: Uint8Array;
  canWrite: boolean;
  parts: PartsContext;
  unitAt: (pos: number | undefined) => Unit | null;
  editCell: (unit: Unit, row: number, column: number, value: string) => Promise<void>;
  editCells: (unit: Unit, cells: { row: number; column: number; before: string; value: string }[]) => Promise<boolean>;
  cells: { schema: Schema; onTools: (tools: CellTools | null) => void; undo: () => void; redo: () => void };
  waitForTableWrites: () => Promise<void>;
  /** Task actions that write through this editor, so words being typed are saved first. */
  taskActions: TaskActions | null;
  structure: (unit: Unit, op: TableOp) => void;
  planTable: (unit: Unit, edit: TableEdit) => void;
  /** Table→CSV writes go through the controller so the open note follows the file. */
  onConverted: (saved: Snapshot) => void;
  mermaid?: MermaidParts;
  undo: () => void;
  redo: () => void;
  blockMounted: () => void;
  /** Changes one embed's own text; `spot` finds it in the block as it is once typed text is saved. */
  changeEmbed: (getPos: () => number | undefined, spot: EmbedSpot | Inline, change: EmbedChange, drawn?: Unit) => Promise<boolean>;
  /** Opens a block's Markdown in the source editor. */
  openSource: (unit: Unit) => void;
  /** Writes the lines under a task. */
  describeTask?: (unit: Unit, text: string) => void;
};

/** The newest view, in a new wrapper after each change: the wrapper says that a block may look different, the view in it is never an old one. */
type LiveView = { now: () => ViewState };
const ViewContext = createContext<LiveView | null>(null);

/**
 * Hands the view to the tables, callouts and tasks of a note. Every save moves
 * the bytes under all of them, and a long note has hundreds: they are drawn
 * again in the pauses between letters, never in the way of one.
 */
function BlockViews({ live, children }: { live: LiveView; children: ReactNode }) {
  return <ViewContext.Provider value={useDeferredValue(live)}>{children}</ViewContext.Provider>;
}

/**
 * What links, tags, embeds and the like inside a line need. Unlike ViewState it
 * stays the same object while the user types: a long note has thousands of them,
 * and each would be drawn again for every letter.
 */
type InlineState = { parts: PartsContext; canWrite: boolean; view: () => ViewState };
const InlineContext = createContext<InlineState | null>(null);
/** Changes when files changed. Only an embedded note reads it: a link has nothing to read again, and every save changes files. */
const InlineRefreshContext = createContext<number | undefined>(undefined);

/** A block that is not text or code: a table, a diagram, raw HTML, and the rest. Read-only. */
function AtomUnitNode({ node, getPos }: ReactNodeViewProps) {
  const view = useContext(ViewContext)?.now();
  const blockMounted = view?.blockMounted;
  useLayoutEffect(() => { blockMounted?.(); }, [blockMounted]);
  const kind = String(node.attrs.kind);
  if (!view) return <NodeViewWrapper className={`unit k-${kind}`} data-unit={kind} />;
  // Definitions and $$ blocks are display-only synthetic kinds: the core still
  // sends them as paragraph units, so find them by hash when the position is
  // not available yet.
  const synthetic = kind === "footnote_definition" || kind === "math_block";
  // The places in `unit` are places in these bytes. What is drawn or opened later from this picture must read them
  // here: a save moves everything, and the block is drawn again only some time after it.
  const { units, bytes } = view;
  const unit = synthetic
    ? units.find((u) => u.hash === node.attrs.hash) ?? view.unitAt(getPos())
    : view.unitAt(getPos()) ?? units.find((u) => u.hash === node.attrs.hash && (u.kind === kind || kind === "task")) ?? null;
  const text = (start: number, end: number) => visibleOf(bytes, start, end);
  let body: ReactNode = null;
  /** An embed drawn in this block, by its bytes from `from` on. */
  const embeds = (from: number, find: (unit: Unit, bytes: Uint8Array, start: number, end: number) => EmbedSpot | null): EmbedPlace | null =>
    view.canWrite && unit ? (embed) => {
      const spot = find(unit, bytes, from + embed.start, from + embed.end);
      return spot && embedActions(embed, (change) => view.changeEmbed(getPos, spot, change, unit), () => view.openSource(unit));
    } : null;
  if (unit) {
    if (kind === "task") {
      const rest = unit.vaultTask ? continuation(unit) : [];
      body = unit.vaultTask && view.taskActions && <TaskPanel task={unit.vaultTask} actions={view.taskActions} canWrite={view.canWrite}
        title={unit.titleInline && <InlineView nodes={unit.titleInline} ctx={view.parts} />}
        extra={rest.length > 0 && <InlineView nodes={rest} ctx={view.parts} />}
        description={view.describeTask && unit.vaultTask.end_byte <= unit.end ? {
          value: taskDescription(text(unit.start, unit.end), text(unit.start, unit.vaultTask.end_byte).length),
          save: (value) => view.describeTask!(unit, value),
        } : undefined} />;
    } else if (kind === "table") {
      body = (
        <TableGrid unit={unit} text={(start, end) => decoder.decode(bytes.subarray(start, end))}
          canWrite={view.canWrite} ctx={view.parts} onCellEdit={view.editCell} onCells={view.editCells} undo={view.cells.undo} redo={view.cells.redo}
          cellEditor={(open) => <CellEditor {...open} {...view.cells} bytes={bytes} ctx={view.parts} />}
          onPlanEdit={view.canWrite ? view.planTable : undefined} embedPlace={embeds(0, cellEmbed)} />
      );
    } else if (kind === "callout") {
      body = <EmbedPlaceContext.Provider value={embeds(unit.start, exactEmbed)}>
        <CalloutBlock raw={visibleRaw(bytes, unit.start, unit.end)} ctx={view.parts} />
      </EmbedPlaceContext.Provider>;
    } else if (kind === "fence" && /^\s*(`{3,}|~{3,})\s*(csv|tsv)\s*(?:\r?\n|$)/i.test(text(unit.start, unit.end))) {
      body = <CsvFenceView host={view.parts.host} notePath={view.parts.notePath} unitStart={unit.start} unitHash={unit.hash}
        canWrite={view.canWrite} onStatus={() => {}} openPath={view.parts.openPath} onConverted={view.onConverted}
        openWorkbook={/^ {0,3}(?:`{3,}|~{3,})\s*csv[ \t]*(?:\r?\n|$)/i.test(text(unit.start, unit.end))
          && view.parts.openWorkbook ? () => view.parts.openWorkbook?.(unit) : undefined} />;
    } else if (BLOCK_KINDS.has(kind)) {
      body = <BlockBody unit={unit} content={text(unit.content_start, unit.content_end)} ctx={view.parts} />;
    } else {
      body = <pre className="u-raw">{text(unit.start, unit.end)}</pre>;
    }
  }
  return (
    <NodeViewWrapper className={`unit k-${kind}`} data-unit={kind}
      onDoubleClick={kind === "callout" && unit && view.canWrite ? (event: MouseEvent) => {
        if (!(event.target as Element).closest("a, button, input, summary, table, .wikilink, .embed-note")) view.editSource(unit);
      } : undefined}
      style={kind === "task" && unit?.level ? { paddingLeft: indentFor("list_item", unit.level) } : undefined}>
      {body}
    </NodeViewWrapper>
  );
}

/** An embedded note, whose task lists are read again when files changed. */
function EmbeddedInline({ inline, ctx }: { inline: Inline; ctx: PartsContext }) {
  const taskRefresh = useContext(InlineRefreshContext);
  const fresh = useMemo(() => ({ ...ctx, taskRefresh }), [ctx, taskRefresh]);
  return <InlineAtomView node={inline} ctx={fresh} />;
}

/** Read-only inline atom: a wikilink, embed, image, tag, field, or break, or text that could not be aligned. */
function InlineAtomNode({ node, getPos }: ReactNodeViewProps) {
  const state = useContext(InlineContext);
  const inline = node.attrs.node as Inline;
  const latest = useRef(state);
  latest.current = state;
  const embed = inline.t === "image" || inline.t === "embed" || (inline.t === "wikilink" && !inline.target.startsWith("#"));
  const canWrite = state?.canWrite ?? false;
  /** What the embed's bar may do to its text; the same object while the note may be written. */
  const actions = useMemo<EmbedActions | null>(() => {
    if (!embed || !canWrite) return null;
    return embedActions(inline, (change) => latest.current!.view().changeEmbed(getPos, inline, change),
      () => { const view = latest.current?.view(); const unit = view?.unitAt(getPos()); if (unit) view!.openSource(unit); });
  }, [embed, canWrite, getPos, inline]);
  const sole = useCallback((draw: (alone: boolean) => ReactNode) => <SoleLink getPos={getPos} draw={draw} />, [getPos]);
  const content: ReactNode = inline.t === "text" ? inline.text : inline.t === "code" ? <code>{inline.text}</code>
    : !state ? null : inline.t === "embed" ? <EmbeddedInline inline={inline} ctx={state.parts} /> : <InlineAtomView node={inline} ctx={state.parts} />;
  return <NodeViewWrapper as="span"><SoleLinkContext.Provider value={sole}>
    <EmbedActionsContext.Provider value={actions}>{content}</EmbedActionsContext.Provider></SoleLinkContext.Provider></NodeViewWrapper>;
}

/** A link to a task, which looks different when it is all its line says. */
function SoleLink({ getPos, draw }: { getPos: () => number | undefined; draw: (alone: boolean) => ReactNode }) {
  const view = useContext(ViewContext)?.now();
  return draw(soleLink(view?.unitAt(getPos())?.inline ?? []));
}

/** What an embed's bar may do, given how its text is changed. */
function embedActions(embed: Inline, change: (change: EmbedChange) => Promise<boolean>, editSource: () => void): EmbedActions {
  return {
    // `![[file|words]]` has no room for a size as well (see changedEmbed).
    resize: embed.t === "embed" && embed.label !== embed.target ? null : (width) => change({ width }),
    shape: embed.t === "wikilink" ? "link" : embed.t === "embed" && cardOf(embed.label, embed.target) ? "card" : "embed",
    shapes: embed.t === "image" ? ["link"] : ["link", "embed", "card"],
    become: (shape) => void change(shape),
    retarget: (target) => change({ target }),
    setMark: (mark) => void change({ mark }),
    editSource,
  };
}

/** What the menu beside a block does. */
type EdgeActions = {
  step: (unit: Unit, plan: BlockPlan, up: Unit | undefined) => void;
  clearMarks: (unit: Unit) => void;
  makeTask: (unit: Unit) => void;
  addLine: (unit: Unit) => void;
  copyLink: (target: string) => void;
  height: (unit: Unit, info: string, height: EmbedHeight) => void;
  source: (unit: Unit) => void;
  drag: (event: ReactDragEvent, unit: Unit) => void;
  touch: (event: ReactPointerEvent, unit: Unit, block: HTMLElement) => void;
};

/** A block with a menu beside it. `unit` is what the note has for it now; the rest is what its menu shows. */
type ShownBlock = { id: number; entry: Entry; unit: Unit; element: HTMLElement; facts: BlockFacts; current: string | undefined; info: string | undefined };

/** What was read of a block the last time, and from what. */
type ReadBlock = { node: PMNode; outer: Element; hash: string; kind: Entry["kind"]; canBeTask: boolean; slash: boolean; up: boolean; shown: ShownBlock };

/**
 * The blocks of the note with their menus. Every redraw asks for them, and only
 * those that changed are read again; `edges` stays the same array while no menu
 * would look different, so a letter does not go through thousands of them.
 */
class BlockList {
  private read = new WeakMap<Entry, ReadBlock>();
  private ids = 0;
  edges: readonly ShownBlock[] = [];
  shown: readonly ShownBlock[] = [];
  /** Paragraphs that start with a slash. */
  slashes: readonly ShownBlock[] = [];
  /** What the blocks were read from; null when one of them had no element yet. */
  private from: unknown[] | null = null;
  /** The elements React drew inside a block's own: it can put others in their place. */
  private inside: HTMLElement[] = [];

  take(controller: NoteController, base: Base | null, tasks: boolean): void {
    const { doc } = controller.editor.state, { entries } = controller;
    // A letter has the page drawn a few times, and only the first of them has something new here.
    const from = [controller, doc, controller.drawn, entries, entries.length, base, controller.base, tasks];
    if (this.from?.every((each, at) => each === from[at]) && this.inside.every((element) => element.isConnected)) return;
    const drawn = controller.blockDoms();
    const first = controller.bodyStart();
    const inside: HTMLElement[] = [];
    let whole = true;
    const shown: ShownBlock[] = [], slashes: ShownBlock[] = [];
    let same = true;
    for (let index = first; base && index < entries.length; index += 1) {
      const entry = entries[index], { unit } = entry, outer = drawn[index], node = doc.maybeChild(index);
      if (!unit) continue;
      if (!outer || !node) { whole = false; continue; }
      const before = this.read.get(entry);
      // A block drawn by React has its own element inside, which comes later.
      const element = before?.outer === outer && before.shown.element === outer ? before.shown.element
        : outer.matches(".unit") ? outer : outer.querySelector<HTMLElement>(".unit");
      if (!element) { whole = false; continue; }
      if (element !== outer) inside.push(element);
      const canBeTask = tasks && !unit.vaultTask && !!unit.task;
      const up = shown.length > 0;
      let read = before;
      if (!before || before.node !== node || before.hash !== unit.hash || before.outer !== outer || before.shown.element !== element
        || before.kind !== entry.kind || before.canBeTask !== canBeTask || before.up !== up) {
        const next = this.look(entry, unit, element, node, base.bytes, canBeTask, up, before?.shown.id ?? (this.ids += 1));
        const slash = next.current === "paragraph" && visibleRaw(base.bytes, unit.start, unit.end).trimStart().startsWith("/");
        // What its menu shows is as it was: then it is the same block to the page.
        const kept = before && shallowSame(before.shown, next, "facts", "unit") && shallowSame(before.shown.facts, next.facts) ? before.shown : next;
        read = { node, outer, hash: unit.hash, kind: entry.kind, canBeTask, slash, up, shown: kept };
        this.read.set(entry, read);
      }
      read!.shown.unit = unit;
      if (this.edges[shown.length] !== read!.shown) same = false;
      shown.push(read!.shown);
      if (read!.slash) slashes.push(read!.shown);
    }
    this.shown = shown;
    this.slashes = slashes;
    if (!same || this.edges.length !== shown.length) this.edges = shown;
    this.inside = inside;
    this.from = whole ? from : null;
  }

  private look(entry: Entry, unit: Unit, element: HTMLElement, pm: PMNode, bytes: Uint8Array, canBeTask: boolean, up: boolean, id: number): ShownBlock {
    const nodeKind = String(pm.attrs.kind ?? "");
    const info = unit.kind === "fence" ? fenceBody(bytes, unit).info : undefined;
    const heading = unit.kind === "heading" || unit.listHeading ? pm.textContent.trim() : "";
    const facts: BlockFacts = {
      unitKind: unit.kind, entryKind: entry.kind, info, callout: nodeKind === "callout", hasUp: up, hasDown: true,
      marked: pm.type.name === "textUnit" && isMarked(pm), linkTarget: heading || null, task: nodeKind === "task", canBeTask,
    };
    let current: string | undefined;
    if (pm.type.name === "textUnit") {
      current = nodeKind === "heading" ? `heading:${Number(pm.attrs.level) || 1}`
        : nodeKind === "list_item" ? (pm.attrs.checked !== null ? "task" : pm.attrs.ordered ? "numberedList" : "bulletList")
          : nodeKind === "quote" ? "quote" : "paragraph";
    } else if (entry.kind === "code") current = "codeFence";
    return { id, entry, unit, element, facts, current, info };
  }

  /** What the note has for a block now, and for its neighbours; null when it is gone. */
  place(block: ShownBlock): { unit: Unit; up: Unit | undefined; down: Unit | null } | null {
    const at = this.shown.indexOf(block);
    return at < 0 ? null : { unit: block.unit, up: this.shown[at - 1]?.unit, down: this.shown[at + 2]?.unit ?? null };
  }
}

type EdgeProps = {
  block: ShownBlock;
  /** The block's Markdown, open for editing. */
  source: ReactNode;
  canSource: boolean;
  place: BlockList["place"];
  actions: () => EdgeActions;
};

/** The grip and menu beside a block. Where the block is in the note is asked when something is chosen: a save moves every block below it. */
const BlockEdge = memo(function BlockEdge({ block, source, canSource, place, actions }: EdgeProps) {
  const { element, facts, current, info } = block;
  const on = (work: (unit: Unit, up: Unit | undefined) => void) => { const now = place(block); if (now) work(now.unit, now.up); };
  return createPortal(<div className="block-controls" contentEditable={false}>
    {source || <BlockControls place={() => place(block)} facts={facts} current={current}
      onStep={(plan) => on((unit, up) => actions().step(unit, plan, up))} onAddLine={() => on((unit) => actions().addLine(unit))}
      onClearFormatting={facts.marked ? () => on((unit) => actions().clearMarks(unit)) : undefined}
      onMakeTask={facts.canBeTask ? () => on((unit) => actions().makeTask(unit)) : undefined}
      onCopyLink={facts.linkTarget ? () => actions().copyLink(facts.linkTarget!) : undefined}
      onHeight={info !== undefined ? (height) => on((unit) => actions().height(unit, info, height)) : undefined}
      onSource={canSource ? () => on((unit) => actions().source(unit)) : undefined}
      onDrag={(event) => on((unit) => actions().drag(event, unit))} onTouch={(event) => on((unit) => actions().touch(event, unit, element))} />}
  </div>, element);
});

/** All of them: passed over while the user types, as long as none of them would look different. */
const BlockEdges = memo(function BlockEdges({ blocks, open, source, ...rest }: { blocks: readonly ShownBlock[]; /** The block whose Markdown is open. */ open: ShownBlock | null } & Omit<EdgeProps, "block">) {
  return blocks.map((block) => <BlockEdge key={block.id} block={block} source={block === open ? source : null} {...rest} />);
});

function shallowSame<T extends object>(before: T, after: T, ...except: (keyof T)[]): boolean {
  return (Object.keys({ ...before, ...after }) as (keyof T)[]).every((key) => except.includes(key) || Object.is(before[key], after[key]));
}

const markedNodes = new WeakMap<PMNode, boolean>();
/** Whether a block's text wears marks; a document node never changes, so it is read once. */
function isMarked(node: PMNode): boolean {
  let marked = markedNodes.get(node);
  if (marked === undefined) markedNodes.set(node, marked = textAndMarks(node).marks.some((key) => key !== "" && key !== ATOM_KEY));
  return marked;
}

const schemaMarks = [
  Mark.create({ name: "strong", renderHTML: () => ["strong", 0] }),
  Mark.create({ name: "em", renderHTML: () => ["em", 0] }),
  Mark.create({ name: "del", renderHTML: () => ["del", 0] }),
  Mark.create({ name: "mark", renderHTML: () => ["mark", 0] }),
  Mark.create({ name: "code", inclusive: false, renderHTML: () => ["code", 0] }),
  Mark.create({
    name: "link",
    inclusive: false,
    addAttributes() {
      return { href: { default: "", rendered: false } };
    },
    renderHTML({ mark }) {
      const href = String(mark.attrs.href ?? "");
      const safe = safeHref(href);
      return safe
        ? ["a", { href: safe, target: "_blank", rel: "noreferrer noopener" }, 0]
        : ["span", { class: "link-local", title: href }, 0];
    },
  }),
];

/** A web link in the text, or the words that become one. */
export type LinkPlace = { from: number; to: number; address: string; name: string;
  /** There is more than words in it, so its name cannot be typed anew. */
  fixed: boolean };

/** The block of the note an event hit, as its element. */
function blockElementOf(note: Element, target: EventTarget | null): Element | null {
  let element = target instanceof Element ? target : null;
  while (element && element.parentElement !== note) element = element.parentElement;
  return element;
}

/**
 * The note editor's controller: owns the Tiptap editor, the entries, the base
 * note, and the one write queue. React only renders what it reports.
 */
class NoteController {
  readonly editor: Editor;
  env: Env;
  base: Base | null = null;
  entries: Entry[] = [];
  /** Checkboxes of the text units, kept in step with `canWrite`. */
  readonly boxes = new Set<HTMLInputElement>();
  /** The slash card, open while the caret holds a "/query". */
  menu: MenuState | null = null;
  /** Vault notes for the @ menu; null until the first read. */
  private mentions: PathFinder | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** A save queued that has not read the document yet; a flush joins it. */
  private waiting: Promise<unknown> | null = null;
  /** Changes of the entries since the running save read them; run again on the maps it leaves. */
  private log: Change[] | null = null;
  private timer: number | undefined;
  /** The task window is open for a line at the caret. A save now would drop the empty line it goes to. */
  private awaitingTask = false;
  /** Undo/redo of saved edits (slice 5); see history.ts. Forgetten on a note switch. */
  readonly history = new UndoStack();
  /** True while an IME composition is open; no save runs until it ends. */
  composing = false;
  /** A newer note that changed the very block an IME composition is open in: followed once it ends. */
  private behind: Snapshot | null = null;
  /**
   * The persistent draft of the open note (WEX-01/WEX-02), what the last
   * draft write held and what openDraft found when the note opened. While
   * a draft is unsaved, `beforeunload` asks before the tab goes.
   */
  private draft: NoteDraft | null = null;
  /**
   * Serialises draft writes behind a save generation (gate c8): a clear
   * (every successful save) bumps the generation and tombstones the
   * store, so a mid-typing snapshot queued before the save can never
   * land after it - that was the "$$" resurrection.
   */
  private draftQueue = new DraftQueue();
  /** Whether the held draft has landed in the persistent store. */
  private draftStored = false;
  /**
   * The note whose stored draft has been decided. Until then the store may
   * hold the only copy of older unsaved text, so nothing is written over it
   * or cleared: what is typed meanwhile waits in `draft`.
   */
  private decided: string | null = null;
  /** The draft in the banner that also waits under `unansweredDraftKey`. */
  private unanswered: NoteDraft | null = null;
  /** Whether that text is kept outside this page, however it ends. */
  private unansweredStored = false;
  /** The other version as the conflict banner shows it; the note may have changed since. */
  private asked: string | null = null;

  constructor(env: Env) {
    this.env = env;
    window.addEventListener("pkm-import-paths", this.importPaths);
    window.addEventListener("pkm-insert-template", this.insertTemplateEvent);
    this.editor = new Editor({
      extensions: this.extensions(),
      editable: env.canWrite,
      editorProps: {
        attributes: { "aria-label": "Note text", role: "textbox", "aria-multiline": "true" },
        handlePaste: (view, event) => this.paste(view, event),
        handleDrop: (view, event) => this.drop(view, event),
        handleDOMEvents: {
          compositionstart: () => { this.composing = true; return false; },
          compositionend: () => {
            this.composing = false;
            this.scheduleSave();
            if (this.behind) window.setTimeout(() => { if (this.behind && !this.editor.isDestroyed) void this.follow(this.behind); }, COMPOSED_AFTER_MS);
            return false;
          },
          pointerdown: (view, event) => {
            this.tapped = [this.tapped[1], event.pointerType === "touch" ? blockElementOf(view.dom, event.target) : null];
            return false;
          },
          mousedown: (view, event) => this.tapElsewhere(view, event),
          click: (_view, event) => {
            // Click below the last block: caret in a new empty paragraph at
            // the end (pending, saved when typed), per COMPONENTS.md.
            if (this.clickBelowLast(event)) return true;
            // #14: a web link opens outside the app; other schemes are refused.
            if (!(event.target instanceof Element)) return false;
            const inside = event.target.closest<HTMLElement>(".link-note[data-menu-link]")?.dataset.menuLink;
            if (inside) {
              event.preventDefault();
              // The words of this link are typed right here: a window in the way would not let them.
              this.env.follow(inside, false);
              return true;
            }
            const anchor = event.target.closest("a[href]");
            if (!anchor) return false;
            const href = webHref(anchor.getAttribute("href") ?? "");
            if (!href) return false;
            event.preventDefault();
            void this.env.host.openUrl(href);
            return true;
          },
        },
      },
      onUpdate: ({ transaction }) => {
        if (!transaction.getMeta("frostflake")) {
          this.scheduleSave();
          this.writeDraftSoon();
          if (!this.editor.view.composing) this.paintHighlight();
        }
        this.updateMenu();
      },
      onSelectionUpdate: () => { this.updateMenu(); this.env.moved(); this.settleTasks(); },
      onBlur: ({ event }) => {
        // A touch tap may focus a menu button; that must not dismiss the card
        // before its click handler picks the item.
        const next = event.relatedTarget;
        // A sheet takes the focus while it is open.
        if (!this.menu?.sheet && (!(next instanceof Element) || !next.closest(".slash-menu"))) this.closeMenu();
        if (!this.awaitingTask) void this.flush({ group: true });
        this.settleTasks();
      },
    });
    batchNodeViews(this.editor, createPortal);
    hideFromReactSelection(this.editor.view.dom);
  }

  /** The schema (nodes and marks) and the editing extensions. */
  private extensions() {
    const ctl = this;
    const doc = Node.create({ name: "doc", topNode: true, content: "block*" });
    const text = Node.create({ name: "text", group: "inline", inline: true });
    const textUnit = Node.create({
      name: "textUnit",
      group: "block",
      content: "inline*",
      addAttributes() {
        return {
          kind: { default: "paragraph", rendered: false },
          level: { default: 0, rendered: false },
          checked: { default: null, rendered: false },
          /** The status between the box's brackets when it is neither empty nor done. */
          mark: { default: "", rendered: false },
          listHeading: { default: 0, rendered: false },
          marker: { default: "", rendered: false },
          displayMarker: { default: "", rendered: false },
          ordered: { default: false, rendered: false },
        };
      },
      // The node view draws the unit; this plain form is for copying and serialization.
      renderHTML: ({ node }) => [node.attrs.kind === "heading" ? `h${Math.min(6, Math.max(1, node.attrs.level))}` : "p", 0],
      addNodeView() {
        return ({ node, getPos }) => new TextUnitView(node, ctl, getPos);
      },
    });
    const codeUnit = Node.create({
      name: "codeUnit",
      group: "block",
      content: "text*",
      marks: "",
      code: true,
      addAttributes() {
        return { info: { default: "", rendered: false } };
      },
      renderHTML: () => ["pre", ["code", 0]],
      addNodeView() {
        return ({ node, getPos, editor }) => new CodeUnitView(node, ctl.canWriteNote() ? (language) => ctl.setLanguage(getPos(), language) : null, () => {
          const at = getPos();
          if (at !== undefined) editor.chain().setTextSelection(at + 1).focus(undefined, { scrollIntoView: false }).run();
        });
      },
    });
    const atomNodeView = ReactNodeViewRenderer(AtomUnitNode, { stopEvent: () => true });
    const atomUnit = Node.create({
      name: "atomUnit",
      group: "block",
      atom: true,
      addAttributes() {
        return { kind: { default: "", rendered: false }, hash: { default: "", rendered: false },
          content: { default: "", rendered: false }, body: { default: [], rendered: false }, id: { default: "", rendered: false } };
      },
      renderHTML: ({ node }) => ["div", { "data-unit": node.attrs.kind }],
      addNodeView() {
        return (props) => STANDS_AS_TEXT.has(String(props.node.attrs.kind))
          ? new DisplayUnitView(props.node, () => {
            const unit = ctl.unitAt(props.getPos());
            if (unit && ctl.env.canWrite) ctl.env.onEditSource?.(unit);
          })
          : atomNodeView(props);
      },
    });
    const inlineAtom = Node.create({
      name: "inlineAtom",
      group: "inline",
      inline: true,
      atom: true,
      addAttributes() {
        return { node: { default: null, rendered: false }, raw: { default: "", rendered: false } };
      },
      renderHTML: ({ node }) => ["span", {}, atomLabel(node.attrs.node)],
      renderText: ({ node }) => atomLabel(node.attrs.node),
      addNodeView() {
        return ReactNodeViewRenderer(InlineAtomNode, { stopEvent: () => true });
      },
    });
    const keys = Extension.create({
      name: "frostflakeKeys",
      priority: 1000,
      addKeyboardShortcuts() {
        return {
          Enter: () => (ctl.menu ? ctl.chooseFromMenu() : ctl.enter()),
          Backspace: () => (ctl.menu?.kind === "languages" ? ctl.removeLanguageChar() : ctl.backspace()),
          "Shift-Enter": () => ctl.softBreak(),
          "Mod-a": () => ctl.selectAll(),
          ArrowUp: () => ctl.arrow(-1, true),
          ArrowDown: () => ctl.arrow(1, true),
          ArrowLeft: () => ctl.arrow(-1, false),
          ArrowRight: () => ctl.arrow(1, false),
          "Shift-ArrowUp": () => ctl.extend(-1),
          "Shift-ArrowDown": () => ctl.extend(1),
          "Alt-Shift-ArrowUp": () => ctl.moveBlocks(-1),
          "Alt-Shift-ArrowDown": () => ctl.moveBlocks(1),
          Delete: () => ctl.deleteForward(),
          Escape: () => (ctl.menu ? ctl.closeMenu() : ctl.escape()),
          "Mod-z": () => ctl.undo(),
          "Ctrl-z": () => ctl.undo(),
          "Ctrl-Shift-z": () => ctl.redo(),
          "Mod-Shift-z": () => ctl.redo(),
          "Mod-y": () => ctl.redo(),
          // Finding 4: Tab never leaves the editor while typing.
          Tab: () => ctl.tab(1),
          "Shift-Tab": () => ctl.tab(-1),
          "Mod-b": () => { ctl.formatMark("strong"); return true; },
          "Mod-i": () => { ctl.formatMark("em"); return true; },
          "Mod-e": () => { ctl.formatMark("code"); return true; },
          "Mod-Shift-x": () => { ctl.formatMark("del"); return true; },
          "Mod-\\": () => { ctl.clearMarks(); return true; },
        };
      },
    });
    const guard = Extension.create({
      name: "frostflakeGuard",
      addProseMirrorPlugins() {
        return [softEnter(), ctl.guard()];
      },
    });
    // #18: token colours are decorations, so the editable code text and its
    // byte ranges are never changed by highlighting.
    const highlight = Extension.create({
      name: "frostflakeHighlight",
      addProseMirrorPlugins() {
        return [new Plugin<DecorationSet>({
          key: dressKey,
          state: {
            init: () => DecorationSet.empty,
            apply: (tr, set) => (tr.getMeta(dressKey) as DecorationSet | undefined) ?? set.map(tr.mapping, tr.doc),
          },
          props: { decorations: (state) => dressKey.getState(state) ?? DecorationSet.empty },
        }), new Plugin<DecorationSet>({
          key: highlightKey,
          state: {
            init: () => DecorationSet.empty,
            apply: (tr, set) => (tr.getMeta(highlightKey) as DecorationSet | undefined) ?? ctl.recolour(tr, set),
          },
          props: { decorations: (state) => highlightKey.getState(state) ?? DecorationSet.empty },
        })];
      },
    });
    const comments = Extension.create({
      name: "frostflakeComments",
      addProseMirrorPlugins() {
        return [new Plugin<DecorationSet>({
          key: commentsKey,
          state: {
            init: () => DecorationSet.empty,
            apply: (tr, set) => (tr.getMeta(commentsKey) as DecorationSet | undefined) ?? set.map(tr.mapping, tr.doc),
          },
          props: { decorations: (state) => commentsKey.getState(state) ?? DecorationSet.empty },
        })];
      },
    });
    // A template's variables are chips with a plain name. Only their look changes, never the text.
    const variables = Extension.create({
      name: "frostflakeVariables",
      addProseMirrorPlugins() {
        const find = (block: PMNode, start: number): Decoration[] => {
          const found: Decoration[] = [];
          block.descendants((node, pos) => {
            for (const match of (node.isText && node.text || "").matchAll(VARIABLE_PATTERN)) {
              found.push(Decoration.inline(start + pos + match.index, start + pos + match.index + match[0].length, {
                class: "var-in-text", role: "button", "data-says": variableLabel(match[1], match[2]), title: exampleOf(match[0], ctl.env.variables!),
              }));
            }
          });
          return found;
        };
        type Shown = { of: unknown; set: DecorationSet };
        return [new Plugin<Shown>({
          key: variablesKey,
          state: {
            init: () => ({ of: undefined, set: DecorationSet.empty }),
            apply: (tr, shown) => {
              const of = ctl.env.variables;
              if (!of) return shown.of ? { of, set: DecorationSet.empty } : shown;
              return of === shown.of ? (tr.docChanged ? { of, set: rereadBlocks(shown.set, tr, find) } : shown) : { of, set: readBlocks(tr.doc, find) };
            },
          },
          props: {
            decorations: (state) => ctl.env.variables ? variablesKey.getState(state)?.set : null,
            handleDOMEvents: {
              // The chip opens its menu; the caret never lands between its hidden characters.
              mousedown: (_view, event) => ctl.variableAt(event) !== null && (event.preventDefault(), true),
              click: (_view, event) => {
                const chip = ctl.variableAt(event);
                if (!chip) return false;
                event.preventDefault();
                ctl.env.onVariable?.(chip);
                return true;
              },
            },
            // For the keys a chip is one thing.
            handleKeyDown: (view, event) => {
              const { selection } = view.state;
              if (!ctl.env.variables || !(selection instanceof TextSelection) || !selection.empty || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
              const back = event.key === "Backspace" || event.key === "ArrowLeft";
              if (!back && event.key !== "Delete" && event.key !== "ArrowRight") return false;
              const chip = variablesIn(selection.$from.parent, selection.$from.start()).find(({ from, to }) => back ? from < selection.from && selection.from <= to : from <= selection.from && selection.from < to);
              if (!chip) return false;
              const { tr } = view.state;
              view.dispatch(event.key.startsWith("Arrow") ? tr.setSelection(TextSelection.create(tr.doc, back ? chip.from : chip.to)) : tr.delete(chip.from, chip.to));
              return true;
            },
          },
        })];
      },
    });
    // A web address written out, and a Markdown link to a file of the vault, can be followed. Only their look changes, never the text.
    const addresses = Extension.create({
      name: "frostflakeAddresses",
      addProseMirrorPlugins() {
        const find = (block: PMNode, start: number): Decoration[] => {
          const found: Decoration[] = [], path = ctl.base?.path ?? "";
          block.descendants((node, pos) => {
            if (!node.isText || node.marks.some((mark) => mark.type.name === "code")) return;
            const from = start + pos, link = node.marks.find((mark) => mark.type.name === "link");
            const href = String(link?.attrs.href ?? "");
            const inside = link && !safeHref(href) ? noteLinkTarget(path, href) : null;
            if (inside) found.push(Decoration.inline(from, from + node.nodeSize, { class: "link-note", "data-menu-link": inside }));
            if (link) return;
            for (const each of addressesIn(node.text ?? "")) {
              const web = webHref(each.href);
              if (web) found.push(Decoration.inline(from + each.from, from + each.to, { nodeName: "a", href: web, target: "_blank", rel: "noreferrer noopener" }));
            }
          });
          return found;
        };
        type Shown = { path: string; set: DecorationSet };
        return [new Plugin<Shown>({
          key: addressesKey,
          state: {
            init: () => ({ path: "", set: DecorationSet.empty }),
            apply: (tr, shown) => {
              // Where a link to a file leads depends on the folder of the note.
              const path = ctl.base?.path ?? "";
              if (path !== shown.path) return { path, set: readBlocks(tr.doc, find) };
              return tr.docChanged ? { path, set: rereadBlocks(shown.set, tr, find) } : shown;
            },
          },
          props: { decorations: (state) => addressesKey.getState(state)?.set },
        })];
      },
    });
    const spaces = Extension.create({
      name: "frostflakeSpaces",
      addProseMirrorPlugins: () => [new Plugin<DecorationSet>({
        key: spacesKey,
        state: { init: (_config, state) => readSpaces(state.doc), apply: (tr, set) => rereadSpaces(set, tr) },
        props: { decorations: (state) => spacesKey.getState(state) },
        view: () => ({ update: () => { this.drawn += 1; } }),
      }), farBlocks()],
    });
    return [doc, text, textUnit, codeUnit, atomUnit, inlineAtom, ...schemaMarks, keys, guard, highlight, comments, variables, addresses, spaces];
  }

  /** Keys for whole blocks, typed Markdown, and a stop for any change that is not an inline edit in one block. */
  private guard(): Plugin {
    return new Plugin({
      props: {
        // A selection that reaches a second block takes whole blocks.
        createSelectionBetween: (view, $anchor, $head) => {
          const a = blockIndexAt($anchor);
          const h = blockIndexAt($head, $head.pos > $anchor.pos ? -1 : 1);
          const start = this.bodyStart();
          return a === h ? null : new BlockSelection(view.state.doc, Math.max(start, a), Math.max(start, h));
        },
        decorations: (state) => {
          const { selection, doc } = state;
          const chosen: Decoration[] = this.titleHidden(doc) ? [Decoration.node(0, doc.firstChild!.nodeSize, { class: "day-title-said" })] : [];
          if (!(selection instanceof BlockSelection)) return chosen.length ? DecorationSet.create(doc, chosen) : null;
          doc.forEach((node, offset, index) => {
            if (index >= selection.first && index <= selection.last) chosen.push(Decoration.node(offset, offset + node.nodeSize, { class: index < selection.last ? "block-selected joined" : "block-selected" }));
          });
          return onBlocks(DecorationSet.create(doc, chosen));
        },
        handleDOMEvents: {
          // Before the editor's own keys: a held key must reach none of them.
          keydown: (_view, event) => this.holdKey(event),
          dragstart: (view, event) => {
            // Selected blocks move by a handle, not as a copy of their text.
            if (!(view.state.selection instanceof BlockSelection) || (event.target instanceof Element && event.target.closest(".block-grip"))) return false;
            event.preventDefault();
            return true;
          },
          copy: (_view, event) => this.copy(event as ClipboardEvent, false),
          cut: (_view, event) => this.copy(event as ClipboardEvent, true),
          beforeinput: (view, event) => {
            const input = event as InputEvent;
            if (!this.editor.isEditable || !(view.state.selection instanceof BlockSelection) || input.isComposing) return false;
            if (/^delete/.test(input.inputType)) this.deleteSelection();
            else if (input.inputType === "insertText" && input.data) this.typeOver(input.data);
            else if (input.inputType !== "insertCompositionText") return false;
            else { this.deleteSelection(true); return false; }
            event.preventDefault();
            return true;
          },
          compositionstart: (view) => {
            if (view.state.selection instanceof BlockSelection) this.deleteSelection(true);
            return false;
          },
        },
        handleTextInput: (view, from, to, text) => {
          // While the language picker is open, typed letters filter it instead
          // of entering the note, so "/code" stays until a language is chosen.
          if (this.menu?.kind === "languages" && from === to) {
            this.menu = { ...this.menu, query: this.menu.query + text, selected: 0 };
            this.env.changed();
            return true;
          }
          if (view.state.selection instanceof BlockSelection) {
            this.typeOver(text);
            return true;
          }
          return this.typed(view, from, to, text);
        },
      },
      // A formula or another block without text is chosen as a block, however it came to be: a node picked by the
      // browser or by ProseMirror would be deleted from the page alone, and every block under it be taken for the next one.
      appendTransaction: (_trs, _old, { selection, doc, tr }) => {
        // Nobody is left typing into a title that is not shown.
        if (doc.childCount > 1 && this.titleHidden(doc) && selection.from < doc.firstChild!.nodeSize) {
          // In text only: choosing a table under it would take the caret from the click that is on its way.
          const below = Selection.findFrom(doc.resolve(doc.firstChild!.nodeSize), 1, true);
          if (selection.empty && below) return tr.setSelection(below).setMeta("frostflake", "local");
        }
        if (selection.empty || selection instanceof BlockSelection || (selection.$from.depth > 0 && selection.$from.sameParent(selection.$to))) return null;
        const start = this.bodyStart(doc);
        return tr.setSelection(new BlockSelection(doc, Math.max(start, blockIndexAt(selection.$from)), Math.max(start, blockIndexAt(selection.$to, -1)))).setMeta("frostflake", "local");
      },
      filterTransaction: (tr) => {
        // The editor's own changes set the entries first: one that did not would leave the page and the note out of step.
        if (tr.docChanged && tr.getMeta("frostflake")) {
          const fits = tr.doc.childCount === this.entries.length;
          if (!fits) this.turnAway(tr);
          return fits;
        }
        if (!tr.docChanged) return true;
        return tr.steps.every((step, i) => {
          if (!(step instanceof ReplaceStep)) return false;
          const doc = tr.docs[i];
          const $from = doc.resolve(step.from);
          const $to = doc.resolve(step.to);
          if ($from.depth < 1 || !$from.sameParent($to)) return false;
          const name = $from.parent.type.name;
          if (name !== "textUnit" && name !== "codeUnit") return false;
          if (step.slice.openStart !== 0 || step.slice.openEnd !== 0) return false;
          let inline = true;
          step.slice.content.forEach((node) => { if (!node.isInline) inline = false; });
          return inline;
        });
      },
    });
  }

  // ---- Typed Markdown --------------------------------------------------------

  private lastBackspace = -Infinity;
  /** The block a shortcut just changed; Backspace right after it gives the typed characters back. */
  private converted: { entry: Entry; doc: PMNode; attrs: BlockAttrs; typed: string } | null = null;

  /** Text typed at the caret: Markdown shortcuts become structure as they are completed. */
  private typed(view: EditorView, from: number, to: number, text: string): boolean {
    const $from = view.state.doc.resolve(from);
    if (from !== to || $from.depth !== 1 || $from.parent.type.name !== "textUnit" || view.composing) return false;
    if (!/[\s*_~=`)\]$]$/.test(text)) return false;
    const inCode = (view.state.storedMarks ?? $from.marks()).some((mark) => mark.type.name === "code");
    if (inCode) return false;
    view.dispatch(view.state.tr.insertText(text, from, to));
    if (text.endsWith("$")) this.closeFormula();
    else if (!this.blockShortcut()) this.inlineShortcut();
    return true;
  }

  /** The second $ of a closing line makes the formula, before any Enter. */
  private closeFormula(): void {
    const at = this.caretAt();
    if (!at || at.node.textContent !== "$$" || at.entry.kind !== "text") return;
    const { tr } = this.editor.state;
    if (!this.closeLines(tr, at.index, "$$", at.offset)) return;
    this.closed = this.entries[tr.selection.$from.index(0)];
    this.local(tr, true);
  }

  /** The place to type under a formula its last `$$` just closed: the Enter that ends that line has nothing left to do. */
  private closed: Entry | null = null;

  private blockShortcut(): boolean {
    const { state } = this.editor;
    const { $from } = state.selection;
    const index = $from.index(0);
    const entry = this.entries[index];
    const before = $from.parent.textBetween(0, $from.parentOffset, "", ATOM);
    const attrs = attrsOf($from.parent);
    const rule = entry && blockRule(attrs, before);
    if (!rule) return false;
    const start = $from.start();
    const tr = state.tr.delete(start, start + rule.cut);
    if (rule.lead !== null) {
      this.outdentChildren(tr, index, rule.attrs);
      this.retype(tr, index, rule.attrs, rule.attrs.listHeading && !attrs.listHeading ? this.leadOf(index) + before : rule.lead);
    }
    this.local(tr);
    this.converted = rule.lead === null ? null : { entry, doc: this.editor.state.doc, attrs, typed: before };
    return true;
  }

  private inlineShortcut(): void {
    const tr = inlineShortcut(this.editor.state);
    if (tr) this.local(tr, true);
  }

  private mark(spec: MarkSpec): PMMark {
    return toMark(this.editor.schema, spec);
  }

  /** Text as inline nodes, its closed marks and links read as Markdown. */
  private inlineNodes(text: string): PMNode[] {
    const { schema } = this.editor;
    let plain = "";
    let cells: { char: string; marks: MarkSpec[]; atom?: PMNode }[] = [];
    for (const char of text.replace(/\n/g, " ").split("")) {
      plain += char;
      cells.push({ char, marks: [] });
      if (plain.length > 4000 || !/[*_~=`)\]]/.test(char)) continue;
      const rule = inlineRule(plain);
      if (!rule || cells.slice(rule.from).some((cell) => cell.marks.some((mark) => mark.type === "code"))) continue;
      const inner = cells.slice(rule.from + rule.open, cells.length - rule.close);
      const made = rule.atom ? [{ char: ATOM, marks: [], atom: schema.nodes.inlineAtom.create({ node: rule.atom.node, raw: rule.atom.raw }) }]
        : inner.map((cell) => ({ ...cell, marks: [...cell.marks.filter((mark) => mark.type !== rule.spec!.type), rule.spec!] }));
      cells = [...cells.slice(0, rule.from), ...made];
      plain = cells.map((cell) => cell.char).join("");
    }
    return cells.map((cell) => cell.atom ?? schema.text(cell.char, cell.marks.map((mark) => this.mark(mark))));
  }

  // ---- Clipboard ---------------------------------------------------------------

  /** Whole blocks copy as their Markdown; text inside a block as text, with its formatting for a paste here. */
  private copy(event: ClipboardEvent, cut: boolean): boolean {
    const { selection } = this.editor.state;
    const data = event.clipboardData;
    if (!data || selection.empty || !this.base) return false;
    if (event.target instanceof Element && event.target.closest("input, textarea, .block-controls, [data-cell]")) return false;
    if (selection instanceof BlockSelection) {
      const { blocks } = this.capture();
      const plan = planDocument(this.base.bytes, this.base.units, blocks, true);
      const placed = plan.placed.slice(selection.first, selection.last + 1).filter((each) => each !== null);
      const bytes = encoder.encode(applyPatches(this.base.source, plan.patches));
      data.setData("text/plain", placed.length ? visible(decoder.decode(bytes.subarray(placed[0].start, placed[placed.length - 1].end))) : "");
    } else if (this.inOneBlock(selection)) {
      const slice = selection.$from.parent.slice(selection.$from.parentOffset, selection.$to.parentOffset).content;
      data.setData("text/plain", selection.$from.parent.textBetween(selection.$from.parentOffset, selection.$to.parentOffset, "",
        (node) => atomLabel(node.attrs.node)));
      if (selection.$from.parent.type.name === "textUnit") data.setData(INLINE_CLIP, JSON.stringify(slice.toJSON()));
    } else return false;
    event.preventDefault();
    if (cut && this.editor.isEditable) this.deleteSelection();
    return true;
  }

  private paste(view: EditorView, event: ClipboardEvent): boolean {
    const { selection } = view.state;
    // A system webview can name a picture it could not read: a file of no bytes.
    const native = this.env.host.clipboardPicture;
    const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.size > 0 || !native);
    // Any pasted file is imported into the vault and its embed inserted at
    // the cursor (WEB-04); plain text keeps the existing path.
    if (files.length && this.env.host.importAttachment && this.env.canWrite) {
      event.preventDefault();
      void this.importFiles(view, files, selection.from, selection.to);
      return true;
    }
    if (!this.editor.isEditable) return true;
    const clip = event.clipboardData?.getData(INLINE_CLIP);
    if (clip && this.inOneBlock(selection) && selection.$from.parent.type.name === "textUnit") {
      try {
        const nodes = Fragment.fromJSON(this.editor.schema, JSON.parse(clip));
        this.local(view.state.tr.replaceWith(selection.from, selection.to, nodes), true);
        return true;
      } catch { /* Not this editor's: the plain text says the same. */ }
    }
    const text = event.clipboardData?.getData("text/plain") ?? "";
    // An address alone is a link; on selected words it is where they lead.
    const address = /^\s*(https?:\/\/[^\s<>]+)\s*$/i.exec(text)?.[1];
    if (address && this.inOneBlock(selection) && selection.$from.parent.type.name === "textUnit") {
      this.insertLink(address, false);
      return true;
    }
    if (text) this.insertText(text, selection.from, selection.to);
    else void this.pastePicture(view);
    return true;
  }

  /** Some system webviews hand over no file for a screenshot or a file copied elsewhere; there the app asks the system. */
  private async pastePicture(view: EditorView): Promise<void> {
    const { host } = this.env;
    const path = this.base?.path;
    if (!host.clipboardPicture || !host.importAttachment || !this.env.canWrite) return;
    const here = () => !this.editor.isDestroyed && this.base?.path === path && this.env.canWrite;
    try {
      // The file itself keeps its name and its bytes; a screenshot's may be gone already, then its picture stands in.
      const paths = await host.clipboardFiles?.() ?? [];
      let failed: unknown;
      if (paths.length && host.importPaths && here()) {
        const imported = await host.importPaths({ paths, notePath: path }).catch((error: unknown) => { failed = error; return null; });
        if (imported) {
          this.env.onFilesImported?.();
          if (!here()) return;
          this.insertText(imported.map((item) => item.embed).join(" "), view.state.selection.from, view.state.selection.to);
          return;
        }
      }
      const bytes = await host.clipboardPicture();
      if (!bytes) { if (failed) throw failed; return; }
      if (!here()) return;
      const { from, to } = view.state.selection;
      await this.importFiles(view, [new File([bytes as BlobPart], `${t("menu.pastedImage", "Pasted image")}.png`, { type: "image/png" })], from, to);
    } catch (error) {
      this.env.onStatus(errorMessage(error));
    }
  }

  /** Puts text into the note at a place: a line into the block, more lines as blocks of their own. */
  private insertText(text: string, from: number, to: number): void {
    const { state } = this.editor;
    if (state.selection instanceof BlockSelection && from === state.selection.from) {
      this.deleteSelection(true);
      from = this.editor.state.selection.from;
      to = from;
    }
    const $from = this.editor.state.doc.resolve(from);
    if ($from.depth !== 1) return;
    if ($from.parent.type.name === "codeUnit") {
      this.editor.view.dispatch(this.editor.state.tr.insertText(visible(text), from, to).scrollIntoView());
      return;
    }
    const line = visible(text).replace(/\n+$/, "");
    if (!line.includes("\n") && (from > $from.start() || !/^(?:#{1,6}|[-*+]|\d+[.)]|>)[ \t]/.test(line))) {
      this.local(this.editor.state.tr.replaceWith(from, to, this.inlineNodes(line)), true);
      return;
    }
    this.insertBlocks(pastedBlocks(text), from, to);
  }

  /**
   * Puts blocks at a place in a text block. What was typed before it stays
   * above, what follows goes on after the last one; a plain first line joins
   * the block it is put in, and plain lines put into a list become its items.
   */
  private insertBlocks(blocks: PastedBlock[], from: number, to: number, ending = "", apart = false): void {
    const { state, schema } = this.editor;
    const $from = state.doc.resolve(from);
    const index = $from.index(0);
    const entry = this.entries[index];
    const node = $from.parent;
    if (!entry || !blocks.length || $from.depth !== 1 || node.type.name !== "textUnit") return;
    const at = $from.parentOffset;
    const end = Math.min(node.content.size, at + to - from);
    const { text } = textAndMarks(node);
    let list = node.attrs.kind === "list_item" ? { attrs: attrsOf(node), lead: this.leadOf(index) } : null;
    const items: Item[] = [];
    const [first] = blocks;
    const joins = !apart && first.type === "text" && (first.attrs.kind === "paragraph" || first.attrs.kind === node.attrs.kind);
    const content = (each: PastedBlock & { type: "text" }) => Fragment.fromArray(this.inlineNodes(each.text));
    if (joins && first.type === "text" && (at > 0 || first.attrs.kind === "paragraph" || node.attrs.kind === "list_item")) {
      items.push({ entry, node: node.copy(node.content.cut(0, at).append(content(first))) });
      blocks = blocks.slice(1);
    } else if (at > 0) items.push({ entry, node: node.copy(node.content.cut(0, at)) });
    for (const each of blocks) {
      if (each.type === "text") {
        let { attrs, lead } = each;
        if (list && attrs.kind === "paragraph") {
          list = nextItem(list.attrs, list.lead);
          ({ attrs, lead } = list);
        }
        items.push({ entry: newEntry("text", lead), node: schema.nodes.textUnit.create({ ...attrs }, content(each)) });
      } else if (each.type === "code" && isPlainCode(each.info)) {
        items.push({ entry: newEntry("code", null), node: schema.nodes.codeUnit.create({ info: each.info }, each.text ? [schema.text(each.text)] : []) });
      } else {
        const raw = each.type === "code" ? `\`\`\`${each.info}\n${each.text}\n\`\`\`` : each.raw;
        items.push({ entry: { ...newEntry("atom", null), raw }, node: schema.nodes.atomUnit.create({ kind: each.type === "code" ? "fence" : atomKind(raw), content: mathBlockOf(raw) ?? "" }) });
      }
    }
    const last = items[items.length - 1];
    const rest = node.content.cut(end);
    let caret = { item: last, offset: last.node.content.size + ending.length };
    if (last.node.type.name === "textUnit") {
      last.node = last.node.copy(last.node.content.append(Fragment.fromArray(ending ? [schema.text(ending)] : [])).append(rest));
    } else if (rest.size || last.node.type.name === "atomUnit") {
      const next = { entry: { ...newEntry("text", ""), place: true }, node: schema.nodes.textUnit.create({ ...PARAGRAPH }, rest) };
      items.push(next);
      if (last.node.type.name === "atomUnit") caret = { item: next, offset: 0 };
    }
    const holder = rest.size ? items[items.length - 1].entry : null;
    const head = items[0].entry === entry;
    this.change(() => {
      const { map } = entry;
      if (!map) return;
      const cut = [mapPosition(map, text, at), mapPosition(map, text, end)];
      if (holder && holder !== entry) holder.map = sliceMap(map, cut[1], map.text.length);
      if (head && holder !== entry) entry.map = sliceMap(map, 0, cut[0]);
    }, entry, holder);
    const start = offsetOf(state.doc, index);
    const tr = state.tr.replaceWith(start, start + node.nodeSize, items.map((item) => item.node));
    this.entries.splice(index, 1, ...items.map((item) => item.entry));
    const where = index + items.indexOf(caret.item);
    tr.setSelection(TextSelection.create(tr.doc, offsetOf(tr.doc, where) + 1 + caret.offset));
    this.local(tr, true);
  }

  /** A file dropped from the system into the note: import it and insert its embed at the drop position (WEB-04). */
  /** Embeds a file of the vault at a place in the note, or at the caret. */
  dropFile(path: string, at?: number): void {
    if (!this.env.canWrite) return;
    if (at !== undefined) {
      const { state, view } = this.editor;
      view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(at))));
    }
    if (!/\.md$/i.test(path)) { this.insertFormatted(`![[${path}]]`, true); return; }
    void linkTargetOf(this.env.host, path).then((target) => this.insertFormatted(`![[${target}]]`, true));
  }

  private drop(view: EditorView, event: DragEvent): boolean {
    // A block dragged by its handle: the note's own drop moves it.
    if (event.dataTransfer?.types.includes("application/x-frostflake-block")) return true;
    // A file from the Explorer is shown where it was let go, once. Its path is there as text too, for other apps.
    const own = event.dataTransfer?.getData("application/x-frostflake-path");
    if (own) {
      event.preventDefault();
      this.dropFile(own, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
      return true;
    }
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) {
      // A dropped link (from a browser or a file manager): insert its text,
      // the one thing every target agrees on. URIs arrive as text/uri-list
      // (comments and a trailing newline per line); plain text is the
      // fallback. Nothing is fetched and nothing leaves the note.
      const uriList = event.dataTransfer?.getData("text/uri-list") ?? "";
      const first = uriList.split(/\r?\n/).map((line) => line.trim())
        .find((line) => line && !line.startsWith("#"));
      const text = first || (event.dataTransfer?.getData("text/plain") ?? "").trim();
      if (!text) return false;
      event.preventDefault();
      const pos = view.posAtCoords({ left: event.clientX, top: event.clientY });
      const at = pos?.pos ?? view.state.selection.from;
      this.insertText(text, at, at);
      view.focus();
      return true;
    }
    if (!this.env.host.importAttachment || !this.env.canWrite) {
      this.env.onStatus(t("files.readOnlyDrop", "This vault is read-only, so the file was not imported."));
      return true;
    }
    event.preventDefault();
    const pos = view.posAtCoords({ left: event.clientX, top: event.clientY });
    const at = pos?.pos ?? view.state.selection.from;
    void this.importFiles(view, files, at, at);
    return true;
  }

  /** The native drop belongs to the editor under the pointer. */
  private importPaths = async (event: Event) => {
    const detail = (event as CustomEvent<{ paths: string[]; x: number; y: number; preview: Element }>).detail;
    if (!detail?.paths.length || !this.base || !this.env.host.importPaths) return;
    const view = this.editor.view;
    if (view.dom.closest(".preview") !== detail.preview) return;
    if (!this.env.canWrite) {
      this.env.onStatus(t("files.readOnlyDrop", "This vault is read-only, so the file was not imported."));
      return;
    }
    const { path } = this.base;
    let at = view.posAtCoords({ left: detail.x, top: detail.y })?.pos
      // Below the last line there is no text to hit: the file goes to the end.
      ?? (detail.y > view.dom.getBoundingClientRect().bottom - 4 ? view.state.doc.content.size : view.state.selection.from);
    const atEnd = at === view.state.doc.content.size;
    // A large file takes a while to copy. What is written meanwhile moves the place, or takes it away.
    let gone = false;
    const follow = ({ transaction }: { transaction: Transaction }) => {
      const moved = transaction.mapping.mapResult(at);
      at = moved.pos;
      gone ||= moved.deletedAcross;
    };
    this.editor.on("transaction", follow);
    try {
      const imported = await this.env.host.importPaths({ paths: detail.paths, notePath: path });
      this.env.onFilesImported?.();
      if (!view.dom.isConnected || this.editor.isDestroyed || this.base?.path !== path || !this.env.canWrite) return;
      if (atEnd) at = view.state.doc.content.size;
      else if (gone) {
        this.env.onStatus(t("files.dropNoteChanged", "The files were imported. The note changed before their links could be inserted."));
        return;
      }
      const embeds = imported.map((item) => item.embed);
      const $at = view.state.doc.resolve(at);
      if ($at.depth === 1 && $at.parent.type.name === "textUnit") view.dispatch(view.state.tr.insertText(embeds.join(" "), at));
      else {
        // Between blocks, or on one without text of its own.
        view.dispatch(view.state.tr.setSelection(TextSelection.near($at, at > 0 ? -1 : 1)));
        this.insertFormatted(embeds.join("\n\n"), true);
      }
      view.focus();
    } catch (error) {
      this.env.onStatus(errorMessage(error));
    } finally {
      this.editor.off("transaction", follow);
    }
  };

  /** Quick-switcher "Insert template…": insert at the caret (or selection). */
  private insertTemplateEvent = async (event: Event) => {
    const detail = (event as CustomEvent<{ path: string; templatePath: string }>).detail;
    if (!detail?.templatePath || !this.base || this.base.path !== detail.path) return;
    await this.insertTemplateAtCaret(detail.templatePath, this.editor.state.selection);
  };

  /** The vault's templates, which `@` leaves out; read again whenever its list is made anew. */
  private shapes: Promise<ReadonlySet<string>> | null = null;
  private shapePaths: ReadonlySet<string> = new Set();
  private async templatePaths(): Promise<ReadonlySet<string>> {
    const list = await this.env.host.listTemplates?.().catch(() => null);
    return list ? new Set(list.templates.map((template) => template.path)) : this.shapePaths;
  }

  /** Loads the vault templates for the slash picker (cached per controller). */
  private templatesCache: { path: string; name: string }[] | null = null;
  private async loadTemplates(): Promise<{ path: string; name: string }[]> {
    if (this.templatesCache) return this.templatesCache;
    if (typeof this.env.host.listTemplates !== "function") return [];
    try {
      const list = await this.env.host.listTemplates();
      this.templatesCache = list.templates;
      return this.templatesCache;
    } catch { return []; }
  }

  /**
   * Inserts one template at `sel` (the caret, or the selection it covers)
   * through the host planner in one revision-checked write, then puts the
   * caret at the planner's `{{cursor}}` byte. Pending (unsaved) edits flush
   * first so the byte range is planned against the saved note.
   */
  async insertTemplateAtCaret(templatePath: string, sel?: Selection): Promise<void> {
    if (!this.base || !this.env.canWrite || typeof this.env.host.insertTemplate !== "function") return;
    const selection = sel ?? this.editor.state.selection;
    await this.flush();
    const base = this.base;
    if (!base || !this.env.canWrite) return;
    const entries = this.entries;
    const byteAt = (pos: number): number | undefined => {
      const $pos = this.editor.state.doc.resolve(Math.max(0, Math.min(pos, this.editor.state.doc.content.size)));
      if ($pos.depth !== 1) return undefined;
      const entry = entries[$pos.index(0)];
      if (!entry?.map || !entry.unit) return undefined;
      const q = Math.min($pos.parentOffset, entry.map.text.length);
      const found = findUnit(base.units, entry.unit.hash, entry.unit.start);
      if (!found) return undefined;
      let byte = entry.map.right[q];
      if (Number.isNaN(byte)) byte = entry.map.left[q];
      return Number.isNaN(byte) ? undefined : byte + (found.start - entry.unit.start);
    };
    const from = byteAt(selection.from);
    const to = byteAt(selection.to);
    if (from === undefined || to === undefined) {
      this.env.onStatus(t("templates.noCaret", "Place the caret in the note text first, then insert the template."));
      return;
    }
    try {
      const receipt = await this.env.host.insertTemplate({
        path: base.path, revision: base.revision, atByte: from,
        replaceLen: Math.max(0, to - from), templatePath,
      });
      const saved = await this.env.host.readNote(base.path);
      await this.follow(saved);
      this.env.onNote(saved);
      const pos = positionAt(this.editor.state.doc, this.entries, receipt.cursor_byte, encoder.encode(saved.source));
      if (pos !== null) {
        this.editor.view.dispatch(this.editor.state.tr.setSelection(Selection.near(this.editor.state.doc.resolve(pos))));
      }
      this.editor.view.focus();
      this.env.onStatus(t("templates.inserted", "Template inserted."));
    } catch (error) {
      this.env.onStatus(errorMessage(error));
    }
  }

  /** Imports pasted/dropped files and inserts their embeds at `from..to`, one after another. */
  private async importFiles(view: EditorView, files: File[], from: number, to: number): Promise<void> {
    const host = this.env.host;
    const notePath = this.base?.path;
    if (!host.importAttachment) return;
    const embeds: string[] = [];
    // A long file takes a while to copy. What is written meanwhile moves the place, or takes it away.
    const place = this.followPlace(from, to);
    for (const file of files) {
      try {
        if (copying(file)) this.env.onStatus(copying(file));
        const bytes = await bytesOf(file);
        if (view.isDestroyed || this.base?.path !== notePath || !this.env.canWrite) break;
        const imported = await host.importAttachment({ bytes, name: file.name, notePath });
        embeds.push(imported.embed);
      } catch (error) {
        this.env.onStatus(embeds.length
          ? t("files.pastePartial", "{landed} of {total} files were imported; {name} was not.", {
              landed: embeds.length, total: files.length, name: file.name,
            })
          : errorMessage(error));
        break;
      }
    }
    place.end();
    if (!embeds.length) return;
    this.env.onFilesImported?.();
    if (view.isDestroyed || this.base?.path !== notePath || !this.env.canWrite || place.gone) {
      this.env.onStatus(t("files.dropNoteChanged", "The files were imported. The note changed before their links could be inserted."));
      return;
    }
    place.insert(embeds.join(" "));
    view.focus();
  }

  /** Keeps a place of the text while the text changes around it, until `end`. */
  private followPlace(from: number, to: number) {
    const { editor } = this;
    const { view } = editor;
    let gone = false, wrote = false, over = false, replaced = view.state.doc.textBetween(from, to, "\n", "\ufffc");
    const follow = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      wrote = true;
      // Only what stood there is replaced: words written at either end stay outside.
      const [start, end] = [transaction.mapping.mapResult(from, from === to && !over ? -1 : 1), transaction.mapping.mapResult(to, over ? 1 : -1)];
      gone ||= end.deletedAcross;
      const same = end.pos >= start.pos && transaction.doc.textBetween(start.pos, end.pos, "\n", "\ufffc") === replaced;
      // Written over or into it: that is what the user wants now, and the link goes after it.
      if (same) [from, to] = [start.pos, end.pos];
      else { from = to = transaction.mapping.map(to, 1); replaced = ""; over = true; }
    };
    editor.on("transaction", follow);
    return {
      get gone() { return gone; },
      end: () => { editor.off("transaction", follow); },
      insert(text: string) {
        const [before, after] = [view.state.doc.resolve(from).nodeBefore?.text ?? "", view.state.doc.resolve(to).nodeAfter?.text ?? ""];
        const space = (beside: boolean) => wrote && beside ? " " : "";
        view.dispatch(view.state.tr.insertText(space(/\S$/.test(before)) + text + space(/^\S/.test(after)), from, to));
      },
    };
  }

  private inOneBlock(sel: Selection): boolean {
    const { $from } = sel;
    if ($from.depth !== 1 || !$from.sameParent(sel.$to)) return false;
    const name = $from.parent.type.name;
    return name === "textUnit" || name === "codeUnit";
  }

  /** Points the controller at the latest environment and applies the editability. */
  setWritable(): void {
    this.editor.setEditable(this.env.canWrite);
    for (const box of this.boxes) box.disabled = !this.env.canWrite;
  }

  /** The entry index of the unit that holds `byte` (the last unit starting at or before it). */
  indexAtByte(byte: number): number {
    let found = -1;
    this.entries.forEach((entry, i) => {
      if (entry.unit && entry.unit.start <= byte) found = i;
    });
    return found;
  }

  /** The DOM of the node at `index` (its node view's element). */
  domAt(index: number): HTMLElement | null {
    const doc = this.editor.state.doc;
    if (index < 0 || index >= doc.childCount) return null;
    return this.editor.view.nodeDOM(offsetOf(doc, index)) as HTMLElement | null;
  }

  /** The DOM of every node of the document, in order; `domAt` for each would walk the note once per block. */
  blockDoms(): (HTMLElement | null)[] {
    const { doc } = this.editor.state;
    const drawn = this.editor.view.dom.children;
    // Something drawn between the blocks would shift them: then each is asked for.
    if (drawn.length === doc.childCount) return Array.from(drawn) as HTMLElement[];
    return Array.from({ length: doc.childCount }, (_, index) => this.domAt(index));
  }

  /** Another number whenever the editor may have drawn a block anew. */
  drawn = 0;

  /** The unit of the node at a document position (a node view's `getPos`). */
  unitAt(pos: number | undefined): Unit | null {
    if (pos === undefined) return null;
    const doc = this.editor.state.doc;
    if (pos < 0 || pos > doc.content.size) return null;
    const index = doc.resolve(pos).index(0);
    return this.entries[index]?.unit ?? null;
  }

  /** The table cell being edited; the tools work on it while it is open. */
  cell: CellTools | null = null;

  formatMark(name: FormatMark) {
    if (this.cell) { this.cell.mark(name); return; }
    const { state, view } = this.editor;
    const { selection, schema } = state;
    if (!this.env.canWrite) return;
    if (selection instanceof BlockSelection) {
      const texts = this.textRanges(selection);
      const off = texts.every(([from, to]) => wears(this.editor.state.doc, from, to, name));
      const tr = state.tr;
      for (const [from, to] of texts) setMark(tr, from, to, name, off);
      this.local(tr, true);
      return;
    }
    if (!this.inOneBlock(selection) || selection.$from.parent.type.name !== "textUnit") return;
    const tr = toggleMark(state, name);
    if (tr) this.local(tr, true);
    view.focus();
  }

  /** The text of each selected block, as document positions. */
  private textRanges({ first, last }: BlockSelection): [number, number][] {
    const { doc } = this.editor.state;
    return Array.from({ length: last - first + 1 }, (_unused, i) => first + i)
      .filter((i) => doc.child(i).type.name === "textUnit" && doc.child(i).content.size)
      .map((i) => [offsetOf(doc, i) + 1, offsetOf(doc, i) + 1 + doc.child(i).content.size]);
  }

  /** Removes every inline mark from the selection (or the code span at the caret), writing the plain text back. */
  clearMarks(): void {
    if (this.cell) { this.cell.plain(); return; }
    const { state, view } = this.editor;
    const { selection, schema } = state;
    if (!this.env.canWrite) return;
    if (selection instanceof BlockSelection) {
      const tr = state.tr;
      for (const [from, to] of this.textRanges(selection)) for (const mark of Object.values(schema.marks)) tr.removeMark(from, to, mark);
      this.local(tr, true);
      return;
    }
    if (!this.inOneBlock(selection) || selection.$from.parent.type.name !== "textUnit") return;
    const tr = plainText(state);
    if (tr) this.local(tr, true);
    view.focus();
  }

  /** The handle's Clear formatting: every inline mark of one text block, written back as plain text. */
  clearBlockMarks(unit: Unit): void {
    const index = this.entries.findIndex((entry) => entry.unit === unit);
    const { state, view } = this.editor;
    if (index < 0 || !this.env.canWrite) return;
    const from = offsetOf(state.doc, index) + 1;
    const node = state.doc.child(index);
    if (node.type.name !== "textUnit") return;
    const tr = state.tr.setMeta("frostflake", "format");
    for (const mark of Object.values(state.schema.marks)) tr.removeMark(from, from + node.content.size, mark);
    view.dispatch(tr);
    void this.flush();
  }

  /** The block kind under the caret, for the toolbar's block menu. */
  currentBlockKind(): BlockKindTarget | null {
    const node = this.editor.state.doc.maybeChild(this.range().first);
    if (node?.type.name !== "textUnit") return null;
    const kind = String(node.attrs.kind);
    if (kind === "heading") return { heading: Number(node.attrs.level) || 1 };
    if (kind === "list_item") {
      if (node.attrs.checked !== null) return "task";
      return node.attrs.ordered ? "numberedList" : "bulletList";
    }
    if (kind === "paragraph" || kind === "quote" || kind === "bulletList"
      || kind === "numberedList" || kind === "task" || kind === "codeFence") return kind;
    return "paragraph";
  }

  canUndo(): boolean { return this.history.canUndo(); }
  canRedo(): boolean { return this.history.canRedo(); }

  /** The inline marks active at the selection, for the toolbar's pressed states. */
  marksAtSelection(): FormatMark[] {
    if (this.cell) return this.cell.active();
    const { state } = this.editor;
    const { selection, schema, storedMarks } = state;
    const types: FormatMark[] = ["strong", "em", "del", "mark", "code"];
    return types.filter((type) => selection.empty
      ? Boolean(schema.marks[type].isInSet(storedMarks ?? selection.$from.marks()))
      : wears(this.editor.state.doc, selection.from, selection.to, type));
  }

  /** Opens the slash card at the caret without typing a slash; on the phone, the same list in a sheet. */
  openBlockMenu(sheet = false): void {
    const { state, view } = this.editor;
    let sel = state.selection;
    if (sheet && sel instanceof TextSelection && !sel.empty && this.inOneBlock(sel)) {
      // As from the insert sheet, the block goes under the one with the selected words.
      sel = TextSelection.create(state.doc, sel.to);
      view.dispatch(state.tr.setSelection(sel));
    }
    if (!this.editor.isEditable || !(sel instanceof TextSelection) || !sel.empty
      || sel.$from.depth !== 1 || sel.$from.parent.type.name !== "textUnit") return;
    const coords = view.coordsAtPos(sel.from);
    this.menu = { kind: "items", query: "", selected: 0, x: coords.left, y: coords.bottom + 6, lineTop: coords.top,
      from: sel.from, to: sel.from, sheet, variables: this.env.variables };
    this.env.changed();
  }

  commentSelection(): CommentSelection | null {
    const base = this.base;
    const selection = this.editor.state.selection;
    if (!base || selection.empty || !this.inOneBlock(selection)) return null;
    const map = this.entries[selection.$from.index(0)]?.map;
    if (!map) return null;
    const { text } = textAndMarks(selection.$from.parent);
    const start = map.right[mapPosition(map, text, selection.$from.parentOffset)];
    const end = map.left[mapPosition(map, text, selection.$to.parentOffset)];
    if (start === undefined || end === undefined || !Number.isInteger(start) || !Number.isInteger(end) || start >= end) return null;
    return { start, end, revision: base.revision };
  }

  /** The bytes of whole selected blocks, without the empty lines after them. */
  private blockBytes(): { start: number; end: number } | null {
    const { base, editor: { state: { selection } } } = this;
    if (!base || !(selection instanceof BlockSelection)) return null;
    const units = this.entries.slice(selection.first, selection.last + 1).flatMap(({ unit }) => unit ? [unit] : []);
    if (!units.length) return null;
    const { start } = units[0];
    let { end } = units[units.length - 1];
    while (end > start && [10, 13, 32, 9].includes(base.bytes[end - 1])) end -= 1;
    return end > start ? { start, end } : null;
  }
  blockText(): string | undefined {
    const at = this.blockBytes();
    return at ? decoder.decode(this.base!.bytes.subarray(at.start, at.end)) : undefined;
  }
  /** What is selected, as bytes of the saved note; null where that cannot be said. */
  async selectedBytes(): Promise<CommentSelection | null> {
    await this.flush();
    if (this.cell) return null;
    const at = this.blockBytes();
    return at ? { ...at, revision: this.base!.revision } : this.commentSelection();
  }

  /** The comment chosen in the list, by its anchor's first byte: its words are marked until the next click or key. */
  focusedComment: number | null = null;
  private paintedFocus: number | null = null;

  paintComments(items: Comment[], revision: string) {
    const base = this.base;
    if (!base || base.revision !== revision || this.editor.isDestroyed) return;
    const { state, view } = this.editor;
    const focused = this.focusedComment;
    const decorations = items.flatMap((item) => {
      if (item.anchor_start_byte === null || item.anchor_end_byte === null) return [];
      const start = positionAt(state.doc, this.entries, item.anchor_start_byte, base.bytes);
      const end = positionAt(state.doc, this.entries, item.anchor_end_byte, base.bytes);
      return start !== null && end !== null && start < end
        ? [Decoration.inline(start, end, { class: item.anchor_start_byte === focused ? "comment-range focused" : "comment-range", "data-comment-at": String(item.anchor_start_byte) })] : [];
    });
    const current = commentsKey.getState(state)?.find() ?? [];
    if (current.length === decorations.length &&
      current.every((item, index) => item.from === decorations[index].from && item.to === decorations[index].to)
      && focused === this.paintedFocus) return;
    this.paintedFocus = focused;
    const next = DecorationSet.create(state.doc, decorations);
    view.dispatch(state.tr.setMeta(commentsKey, next).setMeta("frostflake", "local").setMeta("addToHistory", false));
  }

  changeComment(change: CommentChange): Promise<boolean> {
    if (!this.env.canWrite) return Promise.resolve(false);
    return this.enqueue(async () => {
      await this.save();
      const base = this.base;
      const revision = change.kind === "add" ? change.range.revision : change.revision;
      if (!base || !this.env.canWrite || revision !== base.revision) {
        this.env.onStatus(t("comments.changed", "The note changed. Select the current text before editing its comment."));
        return false;
      }
      const { host } = this.env;
      try {
        const patch = change.kind === "add" ? await host.planCommentAdd?.(base.source, change.range.start, change.range.end, change.text)
          : change.kind === "edit" ? await host.planCommentEdit?.(base.source, change.comment, change.text)
            : await host.planCommentRemove?.(base.source, change.comment);
        if (!patch) return false;
        const saved = await host.editNote({ path: base.path, revision: base.revision, patches: [patch] });
        this.history.record(base.source, saved.source, Date.now(), false, [patch]);
        try { await this.adopt(saved); } catch { this.env.onNote(saved); }
        this.env.onStatus(t("editor.saved", "Saved."));
        return true;
      } catch (problem) {
        const recoveryId = (problem as { recovery_id?: string })?.recovery_id;
        if (recoveryId) this.env.onRecovery(recoveryId);
        this.env.onStatus(errorMessage(problem));
        return false;
      }
    }).then((result) => result ?? false);
  }

  formatBlock(kind: BlockKindTarget) {
    if (!this.env.canWrite) return;
    this.transform(this.range(), kind);
    this.editor.view.focus();
  }

  /** Puts Markdown at the caret: into the line, or as blocks of its own. */
  insertFormatted(source: string, block = false) {
    if (!this.env.canWrite) return;
    let { selection } = this.editor.state;
    if (selection instanceof BlockSelection) { this.collapse(1); ({ selection } = this.editor.state); }
    if (!this.inOneBlock(selection)) return;
    if (block && selection.$from.parent.type.name === "textUnit") {
      // Beside text it goes under the block, not through the middle of a word.
      const at = selection.$from.parentOffset > 0 ? selection.$from.end() : selection.from;
      this.insertBlocks(pastedBlocks(source), at, at, "", selection.$from.parentOffset > 0);
    } else this.insertText(source, selection.from, selection.to);
    this.editor.view.focus();
  }

  /** The web link the caret is in, or the selected text that would become one. */
  linkHere(): LinkPlace | null {
    const { selection, schema } = this.editor.state;
    if (this.cell || !this.inOneBlock(selection)) return null;
    const { $from } = selection;
    const range = getMarkRange($from, schema.marks.link) ?? getMarkRange(this.editor.state.doc.resolve(selection.to), schema.marks.link);
    if (range && range.from <= selection.from && range.to >= selection.to) {
      const mark = this.editor.state.doc.nodeAt(range.from)?.marks.find((each) => each.type === schema.marks.link);
      let fixed = false;
      this.editor.state.doc.nodesBetween(range.from, range.to, (node) => { if (node.isInline && !node.isText) fixed = true; });
      return { ...range, address: String(mark?.attrs.href ?? ""), name: this.editor.state.doc.textBetween(range.from, range.to, "", ""), fixed };
    }
    // Words of a new name take the place of the old ones; a wikilink, picture or line break among them would be lost.
    let named = true;
    this.editor.state.doc.nodesBetween(selection.from, selection.to, (node) => { if (node.isInline && !node.isText) named = false; });
    return { from: selection.from, to: selection.to, address: "", name: this.editor.state.doc.textBetween(selection.from, selection.to, "", ""), fixed: !named };
  }

  /** Puts the caret in a link of the text, so it can be changed. */
  enterLink(link: Element): boolean {
    const { view } = this.editor;
    if (!this.env.canWrite || !view.dom.contains(link)) return false;
    const at = view.posAtDOM(link, 0);
    if (!getMarkRange(view.state.doc.resolve(at + 1), view.state.schema.marks.link)) return false;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at + 1)));
    return true;
  }

  /** `name` is how the link reads; without one it reads as before, or as its address. */
  insertLink(address: string, embed: boolean, name = "") {
    if (this.cell) { if (embed) this.cell.insert(`![[${address}]]`); else this.cell.link(address); return; }
    const { state, view } = this.editor;
    const { selection } = state;
    if (embed) { this.insertFormatted(`![[${address}]]`); return; }
    if (!this.env.canWrite || !this.inOneBlock(selection) || selection.$from.parent.type.name !== "textUnit") return;
    const mark = this.mark({ type: "link", href: address.replace(/[\s()<>]/g, (char) => encodeURIComponent(char).replace("(", "%28").replace(")", "%29")) });
    const { from, to, name: before, fixed } = this.linkHere() ?? { from: selection.from, to: selection.to, name: "", fixed: false };
    const plain = (text: string) => text.replace(/\s+/g, " ").trim();
    const words = plain(name) || before || address;
    this.local(from < to && (fixed || plain(words) === plain(before)) ? state.tr.removeMark(from, to, mark.type).addMark(from, to, mark)
      : state.tr.replaceWith(from, to, state.schema.text(words, [mark])), true);
    view.focus();
  }

  /** Links the selection, or the caret, to a note; selected text stays as the link's text. */
  async linkNote(path: string) { this.insertNoteLink(await linkTargetOf(this.env.host, path)); }

  private insertNoteLink(target: string) {
    if (this.cell) { this.cell.insert(`[[${target}]]`); return; }
    const { doc, selection } = this.editor.state;
    if (!this.env.canWrite || !this.inOneBlock(selection)) return;
    const text = doc.textBetween(selection.from, selection.to, "", "").replace(/[\[\]|]/g, " ").trim();
    this.noteLink(text && text !== target ? `[[${target}|${text}]]` : `[[${target}]]`, selection.from, selection.to);
    this.editor.view.focus();
  }

  private noteLink(raw: string, from: number, to: number): void {
    this.local(this.editor.state.tr.replaceWith(from, to, this.inlineNodes(raw)), true);
  }

  /**
   * Changes one embed's own text (its width, or into a link); every other byte of the note stays.
   * The embed is looked up only once the text being typed is saved, for that may move it.
   */
  changeEmbed(getPos: () => number | undefined, spot: EmbedSpot | Inline, change: EmbedChange, drawn?: Unit): Promise<boolean> {
    if (!this.env.canWrite) return Promise.resolve(false);
    return this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base || !this.env.canWrite) return false;
      const pos = getPos();
      // A block redrawn by that save has no place on the page any more; it is found by its text.
      const unit = this.unitAt(pos) ?? (drawn && this.tableAt(base.units, drawn));
      const found = !unit ? null : typeof spot === "function" ? spot(unit, base.bytes)
        : pos === undefined ? null : this.inlineEmbed(pos, spot);
      const token = found && visibleRaw(base.bytes, found.start, found.end);
      const next = token && changedEmbed(token, change, unit?.kind === "table");
      if (!found || !next) {
        this.env.onStatus(t("embed.conflict", "This file's place in the note changed, so nothing was written. Try again."));
        return false;
      }
      if (next === token) return false;
      const saved = await this.commitPatches([{ startByte: found.start, endByte: found.end, replacement: next }],
        t("embed.conflict", "This file's place in the note changed, so nothing was written. Try again."));
      if (saved) this.env.onStatus(t("editor.saved", "Saved."));
      return saved;
    }).then((result) => result ?? false);
  }

  /** The bytes of the embed drawn at `pos` in a line of text, or null when `embed` is not there. */
  private inlineEmbed(pos: number, embed: Inline): { start: number; end: number } | null {
    const at = this.editor.state.doc.resolve(pos);
    const drawn = at.nodeAfter?.attrs.node as Inline | undefined;
    const entry = this.entries[at.index(0)];
    if (at.depth !== 1 || !drawn || embedAddress(drawn) !== embedAddress(embed) || !entry?.unit || !entry.map) return null;
    return embedAt(entry.unit.inline, embed, entry.map.right[at.parentOffset]);
  }

  attach(files: File[]) {
    if (!files.length || !this.env.canWrite) return;
    const { state, view } = this.editor;
    const { selection } = state;
    if (this.inOneBlock(selection)) void this.importFiles(view, files, selection.from, selection.to);
  }

  /**
   * Records sound for the place of the caret. The note can be written in or
   * left meanwhile; when the place is gone by the end, the recording goes to
   * the end of the note, else to the Inbox.
   */
  recordSound(): void {
    const { host } = this.env;
    const note = this.base?.path;
    if (!host.recordings || !note || !this.env.canWrite) return;
    const { selection } = this.editor.state;
    const place = this.inOneBlock(selection) ? this.followPlace(selection.to, selection.to) : null;
    const put = async (file: ImportedAttachment) => {
      place?.end();
      this.env.onFilesImported?.();
      const here = !this.editor.isDestroyed && this.base?.path === note && this.env.canWrite;
      if (place && here && !place.gone) {
        place.insert(file.embed);
        await this.flush();
        return "";
      }
      return putRecording(host, note, file);
    };
    void recorder.start(host, { note, put }).then((started) => {
      if (started) return;
      place?.end();
      this.env.onStatus(t("record.one", "Another recording is not done yet."));
    });
  }

  /** Opens the phone's camera; the photo goes to the caret, or to the Inbox when the note cannot take it. */
  async takePhoto(): Promise<void> {
    const phone = phoneNative();
    const path = this.base?.path;
    if (!phone || !path || !this.env.canWrite) return;
    try {
      const where = await photoIntoNote(phone, path, async (embed) => {
        const { state, view } = this.editor;
        const { selection } = state;
        if (this.editor.isDestroyed || this.base?.path !== path || !this.env.canWrite || !this.inOneBlock(selection)) return false;
        view.dispatch(state.tr.insertText(embed, selection.from, selection.to));
        view.focus();
        await this.flush();
        return !!this.base?.source.includes(embed);
      });
      if (where) this.env.onFilesImported?.();
      if (where === "inbox") this.env.onStatus(t("capture.photoInbox", "The photo is in your Inbox."));
    } catch (error) {
      this.env.onStatus(errorMessage(error));
    }
  }

  /** Writes only the edited source within the original unit. A stale unit keeps the open draft. */
  canWriteNote(): boolean { return this.env.canWrite; }

  /** Another language for the code block at `at`. */
  async setLanguage(at: number | undefined, language: string): Promise<void> {
    if (at === undefined) return;
    const index = this.editor.state.doc.resolve(at).index(0);
    await this.flush();
    const unit = this.entries[index]?.unit;
    if (!this.base || !unit || unit.kind !== "fence") return;
    const raw = visibleRaw(this.base.bytes, unit.start, unit.end);
    await this.editBlockSource(unit, raw, visible(withLanguage(raw, language)));
  }

  editBlockSource(unit: Unit, raw: string, value: string): Promise<boolean> {
    if (!this.env.canWrite) return Promise.resolve(false);
    if (value === visible(raw)) return Promise.resolve(true);
    return this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base || !this.env.canWrite) return false;
      const current = this.tableAt(base.units, unit);
      if (!current || visibleRaw(base.bytes, current.start, current.end) !== raw) {
        this.env.onStatus(t("block.sourceConflict", "This block changed elsewhere. Your source draft is still open."));
        return false;
      }
      const patch = sessionPatch(current.start, raw, value, lineEnding(raw, lineEnding(base.source)));
      if (!patch) return true;
      let saved: Snapshot;
      try {
        saved = await this.env.host.editNote({ path: base.path, revision: base.revision, patches: [patch] });
      } catch (error) {
        const result = error as { kind?: string; recovery_id?: string } | null;
        if (result?.kind === "conflict") {
          try { await this.adopt(await this.env.host.readNote(base.path)); } catch { /* Keep the open draft if reloading also fails. */ }
          this.env.onStatus(t("block.sourceConflict", "This block changed elsewhere. Your source draft is still open."));
        } else {
          if (result?.recovery_id) this.env.onRecovery(result.recovery_id);
          this.env.onStatus(errorMessage(error));
        }
        return false;
      }
      this.history.record(base.source, saved.source, Date.now(), false, [patch]);
      try {
        await this.adopt(saved);
        this.env.onStatus(t("editor.saved", "Saved."));
      } catch (error) {
        this.env.onNote(saved);
        this.env.onStatus(errorMessage(error));
      }
      return true;
    }).then((result) => result ?? false);
  }

  /** The colours of each code block read so far, or null while they are on their way: a node of the document never changes, an edited one is a new one. */
  private colours = new WeakMap<PMNode, HighlightToken[] | null>();
  /** Blocks whose colours have been read and are not drawn yet. */
  private arrived = new Set<PMNode>();

  /** The colours after a change: they move with the text, and a block put back or moved has its own again. An edited one keeps what it had until its new ones are read. */
  private recolour(tr: Transaction, set: DecorationSet): DecorationSet {
    if (!tr.docChanged) return set;
    const next = set.map(tr.mapping, tr.doc);
    const { from, to, pos } = changedBlocks(tr.before, tr.doc);
    return this.withColours(tr.doc, next, from, to, pos);
  }

  private withColours(doc: PMNode, set: DecorationSet, from: number, to: number, pos: number, only?: ReadonlySet<PMNode>): DecorationSet {
    const old: Decoration[] = [], found: Decoration[] = [];
    for (let index = from; index < to; index += 1) {
      const node = doc.child(index), colours = this.colours.get(node), start = pos + 1;
      pos += node.nodeSize;
      if (!colours || (only && !only.has(node))) continue;
      old.push(...set.find(start, pos - 1));
      found.push(...colours.map((each) => Decoration.inline(start + each.from, start + each.to, { class: each.className })));
    }
    if (old.length) set = set.remove(old);
    return found.length ? set.add(doc, found) : set;
  }

  /** #18: colours code tokens as decorations; the editable text and bytes stay as they are. Only blocks not read before are. */
  private paintHighlight(): void {
    const { doc } = this.editor.state;
    for (let index = 0; index < doc.childCount; index += 1) {
      const node = doc.child(index);
      if (node.type.name !== "codeUnit" || this.colours.has(node)) continue;
      this.colours.set(node, null);
      const lang = String(node.attrs.info ?? "").split(/\s+/)[0] ?? "";
      void highlightTokens(node.textContent, lang).then((tokens) => {
        this.colours.set(node, tokens);
        // Those of many blocks that come together are drawn in one go.
        this.arrived.add(node);
        if (this.arrived.size > 1) return;
        window.setTimeout(() => {
          const arrived = this.arrived;
          this.arrived = new Set();
          if (this.editor.isDestroyed) return;
          const { state, dispatch } = this.editor.view;
          dispatch(state.tr.setMeta(highlightKey, this.withColours(state.doc, highlightKey.getState(state) ?? DecorationSet.empty, 0, state.doc.childCount, 0, arrived))
            .setMeta("frostflake", "highlight").setMeta("addToHistory", false));
        });
      });
    }
  }

  // ---- Building nodes and syncing the document -----------------------------

  // ---- The document and the note ---------------------------------------------

  /** `line` gives a task as its line of text, not as its panel. */
  private build(unit: Unit, bytes: Uint8Array, line = false): Item | null {
    const schema = this.editor.schema;
    if (!isShown(unit)) return null;
    const atom = (attrs: Record<string, unknown>): Item => ({
      node: schema.nodes.atomUnit.create({ hash: unit.hash, ...attrs }),
      entry: { kind: "atom", unit, lead: null, map: null, base: null },
    });
    if (unit.vaultTask && !line) return atom({ kind: "task" });
    if (unit.kind === "quote" && calloutSource(visibleOf(bytes, unit.start, unit.end))) return atom({ kind: "callout" });
    // #26/#27: definitions and $$ blocks are read-only rendered atoms. Their
    // bytes stay in the note; only the view changes.
    if (unit.kind === "paragraph") {
      const shownText = visibleOf(bytes, unit.start, unit.end);
      const mathTex = mathBlockOf(shownText);
      if (mathTex !== null) return atom({ kind: "math_block", content: mathTex });
      const notes = footnoteDefinitions(shownText);
      if (notes.length) {
        const { pieces } = buildUnit(bytes, unit);
        const body = footnoteTexts(notes.map(({ id }) => id), pieces.map((piece) => piece.kind === "text" ? [piece.text, ...piece.marks.map((mark) => mark.type)]
          : [atomLabel(piece.node), ...(piece.marks ?? []).map((mark) => mark.type)]));
        return atom({ kind: "footnote_definition", content: shownText, body, id: notes[0].id });
      }
    }
    if (TEXT_KINDS.has(unit.kind)) {
      const { pieces, map } = buildUnit(bytes, unit);
      const marker = unit.kind === "list_item"
        ? /^\s*(\d+[.)]|[-*+])/.exec(visibleOf(bytes, unit.start, unit.content_start))?.[1] ?? "-"
        : "";
      const node = schema.nodes.textUnit.create({
        kind: unit.kind, level: unit.level, listHeading: unit.listHeading ?? 0, checked: unit.task?.checked ?? null, mark: unit.task && !/[ x]/i.test(unit.task.mark) ? unit.task.mark : "", marker, ordered: unit.ordered,
      }, contentNodes(schema, pieces, map, (start, end) => visibleRaw(bytes, start, end)));
      return { node, entry: { kind: "text", unit, lead: null, map, base: node.content } };
    }
    if (unit.kind === "fence") {
      const body = fenceBody(bytes, unit);
      if (isPlainCode(body.info)) {
        const { map } = buildPlain(bytes, body.start, body.end);
        const node = schema.nodes.codeUnit.create({ info: body.info }, map.text ? [schema.text(map.text)] : []);
        return { node, entry: { kind: "code", unit, lead: null, map, base: node.content } };
      }
    }
    return atom({ kind: unit.kind });
  }

  private live(entry: Entry, node: PMNode, base: Base): LiveBlock {
    const { unit, map, lead } = entry;
    if (entry.kind === "atom") {
      const own = entry.raw === undefined ? { clean: true } : { raw: entry.raw };
      // A task's panel is an item of its list to what stands next to it.
      if (unit?.vaultTask) return { type: "list_item", unit, lead: null, map: null, text: visibleOf(base.bytes, unit.content_start, unit.content_end), marks: [], clean: true };
      return { type: "atom", unit, lead: null, map: null, text: "", marks: [], ...own };
    }
    if (unit && lead === null && map && entry.base && (entry.base === node.content || entry.base.eq(node.content))) {
      return { type: entry.kind === "code" ? "code" : node.attrs.kind as BlockType, unit, lead, map, clean: true, text: map.text, marks: [] };
    }
    const { text, marks, raws } = textAndMarks(node);
    if (entry.kind === "code") {
      return { type: "code", unit, lead: null, map, text, marks, info: String(node.attrs.info), ...(unit ? { body: fenceBody(base.bytes, unit) } : {}) };
    }
    return { type: node.attrs.kind as BlockType, unit, lead: unit && map ? lead : lead ?? leadFor(attrsOf(node)), map, text, marks, raws, place: entry.place };
  }

  /** The document as the byte writer reads it. */
  private capture(): Captured {
    const base = this.base!;
    const nodes = childrenOf(this.editor.state.doc);
    const entries = this.entries.slice();
    const blocks = nodes.map((node, i) => this.live(entries[i], node, base));
    const units = new Set(entries.map((entry) => entry.unit));
    const clean = blocks.every((block) => block.clean || isUnwritten(base.bytes, block) && !block.unit)
      && base.units.every((unit) => !isShown(unit) || units.has(unit))
      && emptyLinesAgree(base.bytes, blocks);
    return { entries, nodes, blocks, clean };
  }

  /** Whether the entries still describe the document and the note; nothing is planned from them when they do not. */
  private sound(): boolean {
    const { base, editor } = this;
    return !base || editor.isDestroyed || inStep(this.entries, childrenOf(editor.state.doc), base.units);
  }

  /** The patches of a save, or null when they would change more than was edited here. */
  private planSave(base: Base, { blocks }: Captured): DocumentPlan | null {
    const plan = planDocument(base.bytes, base.units, blocks, true);
    return sparesUntouched(base.bytes, base.units, blocks, plan.patches) ? plan : null;
  }

  /** Whether what is held here must not be written, merged or moved onto another version: a save would be refused. */
  private refuses(): boolean {
    const { base } = this;
    if (!base) return false;
    if (!this.sound()) return true;
    try {
      const captured = this.capture();
      return !captured.clean && !this.planSave(base, captured);
    } catch {
      return true;
    }
  }

  /** The Markdown of the blocks on the page that none of `notes` has. It asks the page alone. */
  private ownText(base: Base, notes: readonly Pick<Base, "bytes" | "units">[]): string {
    const key = (node: PMNode): string => {
      const { text, marks, raws } = textAndMarks(node);
      return JSON.stringify([node.type.name, ...["kind", "level", "listHeading", "checked", "mark", "ordered", "info"].map((name) => node.attrs[name] ?? null), text, marks, raws]);
    };
    /** How often each block is in the note that has it most often. */
    const read = new Map<string, number>();
    const add = (counts: Map<string, number>, each: string, by = 1) => counts.set(each, (counts.get(each) ?? 0) + by);
    const written = (bytes: Uint8Array, unit: Unit) => decoder.decode(bytes.slice(unit.start, unit.end)).trim();
    for (const { bytes, units } of notes) {
      const here = new Map<string, number>();
      for (const unit of units) {
        const node = this.build(unit, bytes, true)?.node;
        if (node) add(here, node.isTextblock ? key(node) : written(bytes, unit));
      }
      for (const [each, count] of here) read.set(each, Math.max(count, read.get(each) ?? 0));
    }
    const own: PMNode[] = [];
    for (const node of [...childrenOf(this.editor.state.doc), ...this.turnedAway]) {
      if (!node.isTextblock || (!node.content.size && node.attrs.kind === "paragraph")) continue;
      const left = read.get(key(node)) ?? 0;
      if (left) read.set(key(node), left - 1);
      else own.push(node);
    }
    // Formulas, tables and other blocks without text that no note has got yet.
    // Whole blocks are compared: a shorter table is in the longer one, and a second divider is like the first.
    for (const { kind, unit, raw } of this.entries) if (kind === "atom" && unit && raw === undefined) add(read, written(base.bytes, unit), -1);
    const typed = this.entries.flatMap(({ raw }) => {
      if (!raw) return [];
      const left = read.get(raw.trim()) ?? 0;
      if (left > 0) { read.set(raw.trim(), left - 1); return []; }
      return [raw];
    });
    let text: string;
    try {
      const blocks = own.map((node) => this.live(newEntry(node.type.name === "codeUnit" ? "code" : "text", null), node, base));
      text = applyPatches("", planDocument(new Uint8Array(), [], blocks).patches);
    } catch {
      text = own.map((node) => node.textContent).join("\n\n");
    }
    return [text.replace(/^\n+|\s+$/g, ""), ...typed].filter(Boolean).join("\n\n");
  }

  /** The blocks that changes the page did not take would have put in: nobody sees them there, so the banner has them. */
  private turnedAway: PMNode[] = [];

  private turnAway(tr: Transaction): void {
    const [before, after] = [childrenOf(tr.before), childrenOf(tr.doc)];
    const [had, has] = [new Set(before), new Set(after)];
    const gone = before.filter((node) => !has.has(node)).map((node) => node.textContent).join("");
    let fresh = after.filter((node) => node.isTextblock && !had.has(node));
    // The halves of a block that was to be split are on the page still. What stands between them, or was added to one, is not.
    const halves = [...new Set([fresh[0], fresh[fresh.length - 1]])];
    if (halves.map((node) => node?.textContent ?? "").join("") === gone) fresh = fresh.slice(1, -1);
    this.turnedAway.push(...fresh.filter((node) => node.textContent.trim()));
  }

  /** The refusal going on, from the first look at it until the note is drawn again. */
  private refusal: { id: string; path: string; text: string } | null = null;

  /**
   * Keeps what is on the page and in none of `notes` under the note it was
   * typed in: in the store before this returns, and behind the banner there.
   */
  private keepOwn(base: Base, notes: readonly Pick<Base, "bytes" | "units">[] = [base]): void {
    const texts = refusedTexts(this.env.host, this.env.vaultKey);
    const text = this.ownText(base, notes);
    const last = this.refusal?.path === base.path ? this.refusal : null;
    if (last && texts.isAnswered(last.id)) {
      // Copied or dismissed while the note is not drawn again yet: the same text does not come back.
      if (last.text.includes(text)) return;
      // More was typed since: the new text has the copied one in it.
      texts.answer(base.path, [last.id]);
    }
    const id = last && !texts.isAnswered(last.id) ? last.id : texts.newId();
    this.refusal = { id, path: base.path, text };
    if (text) texts.keep(base.path, { id, text });
    else if (texts.of(base.path).some((part) => part.id === id)) texts.answer(base.path, [id]);
  }

  /** Whether refused text is in no persistent place yet (for the `beforeunload` guard). */
  hasUnstoredRefusal(): boolean {
    return refusedTexts(this.env.host, this.env.vaultKey).hasUnstored();
  }

  /**
   * The editor lost track of which block is which. What it holds is not
   * written: it is kept behind the banner, and the note is drawn again from
   * the file. A draft from before that is sound; it is restored as on opening.
   */
  private async startOver(): Promise<void> {
    const { base } = this;
    if (!base) return;
    this.log = null;
    // Before anything is awaited: another note may be open after it.
    this.keepOwn(base);
    const older = this.draft?.path === base.path && this.draft !== this.unanswered ? this.draft : null;
    const read = async (note: Snapshot) => ({ bytes: encoder.encode(note.source), units: await this.unitsOf(note) });
    const latest: Snapshot = await this.env.host.readNote(base.path).catch(() => ({ path: base.path, source: base.source, revision: base.revision }));
    const now = await read(latest);
    const drafted = older && await read({ path: base.path, source: older.text, revision: "" });
    if (this.editor.isDestroyed || this.base !== base) return;
    // Once more, with what was typed meanwhile and without what is safe elsewhere.
    this.keepOwn(base, [base, now, ...(drafted ? [drafted] : [])]);
    const { $head } = this.editor.state.selection;
    const [caret, offset] = [$head.index(0), $head.depth === 1 ? $head.parentOffset : 0];
    this.base = null;
    try {
      this.rebase(latest, now.units);
      this.refusal = null;
      this.turnedAway = [];
    } finally {
      // Never without a note: until it is drawn, every save is refused as this one was.
      this.base ??= base;
    }
    const { tr } = this.editor.state;
    // Where it was, as far as the text still goes: what is typed on does not land in front of it.
    const index = Math.min(caret, tr.doc.childCount - 1);
    if (index >= 0) this.caret(tr, index, Math.min(offset, tr.doc.child(index).content.size));
    this.local(tr);
    if (latest.revision !== base.revision) this.env.onNote(latest);
    if (older) await this.restoreOlder(older);
    this.env.onStatus(t("editor.guarded", "Not saved: text you did not edit would have changed."));
  }

  /** Puts back a draft this editor made while it was sound: the next one would take its place in the store. */
  private async restoreOlder(older: NoteDraft): Promise<void> {
    const { path } = older;
    const { unanswered } = this;
    if (this.draft === older) { this.draft = null; this.draftStored = false; }
    await this.draftQueue.drain();
    // What the last session left has not been looked at yet: it goes first.
    if (this.decided !== path) await this.restoreDraft(path);
    if (this.base?.path === path) await this.restoreDraft(path, older);
    if (unanswered && this.unanswered === unanswered && this.base?.path === path) this.ask(unanswered.text, this.base.source);
  }

  /** Whether the editor holds anything the note has not got. */
  private dirty(): boolean {
    return this.base !== null && !this.capture().clean;
  }

  /**
   * The map of a block whose bytes a save only moved. A block that reads as before can still hold a map
   * joined from another one or cut short ("thre", an "e" joined to it, an "e" deleted): it gets its own again.
   */
  private keptMap(entry: Entry, { map, unit }: LiveBlock, node: PMNode, was: Uint8Array, delta: number): CharMap | null {
    if (!unit) return null;
    // A task's panel has no map. Made a line of text during the save (`lines`), it needs one to keep its hidden signs.
    if (!map) return entry.kind === "text" ? shiftMap(this.build(unit as Unit, was, true)!.entry.map!, delta) : null;
    const own = map.text.length === node.content.size && map.left[0] >= unit.start && map.right[map.text.length] <= unit.end;
    const kept = own ? map : this.build(unit as Unit, was)?.entry.map;
    return kept ? shiftMap(kept, delta) : null;
  }

  /**
   * Takes over the note a save just wrote. Every block keeps its place, its
   * caret and what was typed in the meantime; only a block the core reads
   * differently from what the editor shows is drawn again. A new task stays the
   * line that was typed; settleTasks draws its panel.
   */
  private settle(captured: Captured, placed: (Placed | null)[], snapshot: Snapshot, units: Unit[], log: Change[]): void {
    const bytes = encoder.encode(snapshot.source);
    const was = this.base!.bytes;
    this.base = { path: snapshot.path, source: snapshot.source, revision: snapshot.revision, bytes, units };
    const now = new Map(childrenOf(this.editor.state.doc).map((node, i) => [this.entries[i], node]));
    const instead = new Map<Entry, Item[]>();
    const wrote: { start: number; end: number; entry: Entry; node: PMNode; same: string | null }[] = [];
    captured.entries.forEach((entry, i) => {
      const at = placed[i];
      const node = captured.nodes[i];
      const block = captured.blocks[i];
      if (at) entry.place = undefined;
      if (!at) {
        Object.assign(entry, { unit: null, map: null, base: null, lead: leadFor(attrsOf(node)) });
        return;
      }
      wrote.push({ start: at.start, end: Math.max(at.end, at.start + 1), entry, node, same: block.clean ? entry.unit!.hash : null });
      // From the map as it was saved: a split or join made since is in `log`, and must not count twice.
      entry.map = at.map ?? (at.delta !== undefined ? this.keptMap(entry, block, node, was, at.delta) : null);
      entry.lead = null;
      entry.raw = undefined;
      entry.base = node.content;
    });
    /** Still ours, but not a block of the note's on its own: written whole the next time. */
    const detach = (entry: Entry, node: PMNode) => Object.assign(entry, { unit: null, lead: leadFor(attrsOf(node)), base: null });
    const idle = (entry: Entry, node: PMNode) => now.get(entry)?.eq(node) ?? false;
    let before: Entry | null = null;
    for (const run of pairRuns(wrote, units.filter(isShown).map((unit) => ({ start: unit.start, end: unit.end, unit })))) {
      const [one] = run.wrote;
      if (!one) {
        // Nothing in the editor stands for these: they are shown, never dropped.
        const made = run.read.flatMap(({ unit }) => this.build(unit, bytes, true) ?? []);
        if (before) instead.set(before, [...(instead.get(before) ?? [{ entry: before, node: now.get(before)! }]), ...made]);
        continue;
      }
      before = run.wrote[run.wrote.length - 1].entry;
      if (run.wrote.length === 1 && run.read.length === 1) {
        const { unit } = run.read[0];
        one.entry.unit = unit;
        if (one.same === unit.hash) continue;
        const made = this.build(unit, bytes, true);
        if (made && one.entry.kind !== "atom" && alike(made.node, one.node, one.entry.map)) continue;
        if (made && idle(one.entry, one.node)) instead.set(one.entry, [made]);
        else detach(one.entry, one.node);
        continue;
      }
      if (run.wrote.every(({ entry, node }) => idle(entry, node))) {
        run.wrote.forEach(({ entry }) => instead.set(entry, []));
        instead.set(one.entry, run.read.flatMap(({ unit }) => this.build(unit, bytes, true) ?? []));
      } else for (const { entry, node } of run.wrote) detach(entry, node);
    }
    const caretBytes = (entry: Entry, offset: number) => entry.map ? byteAt(entry.map, offset) : undefined;
    const selection = this.editor.state.selection;
    const caret = selection.$from.depth === 1 ? { entry: this.entries[selection.$from.index(0)], offset: selection.$from.parentOffset } : null;
    const caretByte = caret && instead.has(caret.entry) ? caretBytes(caret.entry, caret.offset) : undefined;
    // A block made since then has no map of the saved note yet: the log gives it one.
    const saved = new Set(captured.entries);
    for (const { mapped } of log) for (const entry of mapped) if (entry && !saved.has(entry)) entry.map = null;
    for (const { op } of log) op();
    let items = this.entries.flatMap((entry) => instead.get(entry) ?? (now.has(entry) ? [{ entry, node: now.get(entry)! }] : []));
    if (instead.size) {
      // Blocks drawn anew bring the empty lines the note has between them.
      const made = new Set([...instead.values()].flat().map(({ entry }) => entry));
      items = items.flatMap((item, i) => {
        const above = items[i - 1]?.entry, { unit } = item.entry;
        return above?.unit && unit && (made.has(above) || made.has(item.entry))
          ? [...Array.from({ length: emptyLinesBetween(bytes, above.unit, unit) }, () => this.emptyLine()), item] : [item];
      });
    }
    this.show(items, caretByte);
  }

  /**
   * Moves the document onto another version of the note: blocks follow their
   * own bytes, what is typed and not yet saved stays in its block. Returns the
   * text of edited blocks that version changed as well.
   */
  private rebase(snapshot: Snapshot, units: Unit[], restoreByte?: number): string[] {
    const old = this.base && this.base.path === snapshot.path ? this.base : null;
    const bytes = encoder.encode(snapshot.source);
    const lost: string[] = [];
    const nodes = childrenOf(this.editor.state.doc);
    const captured = old && this.capture();
    const shown = units.filter(isShown);
    const was = old ? old.units.filter(isShown) : [];
    const matched = matchUnits(was, shown);
    let takers: Map<Unit, Unit> | undefined;
    let hunks: Hunk[] | undefined;
    const moved = (index: number, offset: number): number | undefined => {
      const map = this.entries[index]?.map;
      const byte = old && map ? byteAt(map, offset) : undefined;
      return byte === undefined ? undefined : movedBy(hunks ??= hunksOf(old!.bytes, bytes), byte);
    };
    const mine = new Set(this.entries.map((entry) => entry.unit));
    // Blocks deleted here and not yet in the note stay deleted.
    const gone = new Set(was.filter((unit) => !mine.has(unit)).map((unit) => matched.get(unit)));
    const claimed = new Map<Unit, Item>();
    /** Blocks above a place where empty lines were made or taken away here and are not yet in the note. */
    const respaced = new Set<Unit>();
    if (old && captured) {
      let last: Unit | null = null, empty = 0;
      captured.blocks.forEach((block, i) => {
        if (isUnwritten(old.bytes, block)) { if (!block.place) empty += 1; return; }
        const { unit } = this.entries[i];
        const to = last && matched.get(last);
        if (to && (!unit || was[was.indexOf(last!) + 1] !== unit || emptyLinesBetween(old.bytes, last!, unit) !== empty)) respaced.add(to);
        last = unit;
        empty = 0;
      });
    }
    const loose = new Map<Unit | null, Item[]>();
    /** The place to type at the end of the note stays there, whatever moves. */
    const end: Item[] = [];
    const { selection } = this.editor.state;
    const caretIndex = selection.$from.depth === 1 ? selection.$from.index(0) : -1;
    // Read before the maps below move: the ends of the selection as bytes of the newer note.
    const [anchor, head] = [selection.$anchor, selection.$head].map((end) => restoreByte
      ?? (end.depth === 1 ? moved(end.index(0), end.parentOffset) : undefined));
    let above: Unit | null = null;
    this.entries.forEach((entry, i) => {
      if (!captured) return;
      const { clean, text } = captured.blocks[i];
      const to = entry.unit ? matched.get(entry.unit) : undefined;
      // Every old unit its text comes from, and how far each of them moved.
      const from = clean ? [] : entry.map ? was.filter((unit) => holds(entry.map!, unit)) : [];
      const moves = new Set(from.map((unit) => { const next = matched.get(unit); return next ? next.start - unit.start : NaN; }));
      if ((entry.unit && !to) || moves.has(NaN)) {
        if (!clean && text.trim()) lost.push(text);
        // Another block stands there now, such as the link to what was a task: what was typed below stays below.
        if (entry.unit) above = (takers ??= placeTakers(was, shown, matched)).get(entry.unit) ?? above;
        return;
      }
      if (entry.map) {
        const by = clean ? to!.start - entry.unit!.start : [...moves][0] ?? 0;
        if (moves.size > 1) { entry.map = null; entry.lead = this.leadOf(i); } else entry.map = by ? shiftMap(entry.map, by) : entry.map;
      }
      const item = { entry, node: nodes[i] };
      if (to) {
        entry.unit = to;
        // What a task is can change with the vault's settings: then the block is drawn anew.
        if (entry.kind !== "atom" || (nodes[i].attrs.kind === "task") === !!to.vaultTask) claimed.set(to, item);
        above = to;
      } else if (i === this.entries.length - 1) end.push(item);
      else loose.set(above, [...(loose.get(above) ?? []), item]);
    });
    if (this.base && !old && this.dirty()) lost.push(...this.unsavedText());
    this.log = null;
    this.base = { path: snapshot.path, source: snapshot.source, revision: snapshot.revision, bytes, units };
    const items = [...(loose.get(null) ?? [])];
    const caretEntry = this.entries[caretIndex];
    shown.forEach((unit, i) => {
      if (!gone.has(unit)) items.push(...[claimed.get(unit) ?? this.build(unit, bytes)].filter((item) => item !== null));
      const held = loose.get(unit) ?? [];
      const below = shown[i + 1];
      if (!below || gone.has(unit) || gone.has(below) || respaced.has(unit)
        || held.some(({ node }) => node.attrs.kind !== "paragraph" || node.content.size)) { items.push(...held); return; }
      // The empty lines are the note's; the one with the caret is not taken from under it, but it is only a place to type then.
      const count = emptyLinesBetween(bytes, unit, below);
      const lines = held.filter(({ entry }) => !entry.place);
      const kept = lines.slice(0, count);
      const typing = held.find((item) => item.entry === caretEntry && !kept.includes(item));
      if (typing) typing.entry.place = true;
      items.push(...kept, ...Array.from({ length: count - kept.length }, () => this.emptyLine()), ...(typing ? [typing] : []));
    });
    items.push(...end);
    // A note opens with a paragraph to go on in, already there for the first
    // keystroke; an outside change never moves the caret to one.
    const fresh = !old;
    if (fresh) {
      const title = shown[0]?.kind === "heading" && shown[0].level === 1 ? items[0]?.node.textContent : undefined;
      this.dayTitle = title !== undefined && !!this.env.day && saysOnlyDay(title, this.env.day);
    }
    if (this.env.canWrite && (fresh || !items.length)) {
      items.push(this.emptyLine());
    }
    this.show(items, anchor, restoreByte !== undefined, fresh, head);
    if (fresh) this.readyCaret();
    this.settleTasks();
    return lost;
  }

  private emptyLine(): Item {
    return { entry: newEntry("text", ""), node: this.editor.schema.nodes.textUnit.create({ ...PARAGRAPH }) };
  }

  /** The text of the blocks the note has not got yet. */
  private unsavedText(): string[] {
    const { blocks } = this.capture();
    return blocks.filter((block) => !block.clean && block.text.trim()).map((block) => block.text);
  }

  /** Draws `items`, touching only the nodes that differ; the caret or the selected blocks stay where they are. */
  private show(items: Item[], byte?: number, forced = false, fresh = false, headByte = byte): void {
    const { state, view } = this.editor;
    const { selection } = state;
    const old = this.entries;
    const oldNodes = childrenOf(state.doc);
    const numbers = this.numbers(items);
    items = items.map((item, i) => item.node.attrs.kind === "list_item" && item.node.attrs.displayMarker !== numbers[i]
      ? { ...item, node: item.node.type.create({ ...item.node.attrs, displayMarker: numbers[i] }, item.node.content) } : item);
    const at = new Map(old.map((entry, i) => [entry, i]));
    const starts = [0];
    for (const node of oldNodes) starts.push(starts[starts.length - 1] + node.nodeSize);
    const edits: { from: number; to: number; nodes: PMNode[]; attrs?: PMNode }[] = [];
    let next = 0;
    let fill: PMNode[] = [];
    const close = (until: number) => {
      if (until > next || fill.length) edits.push({ from: starts[next], to: starts[until], nodes: fill });
      fill = [];
    };
    for (const { entry, node } of items) {
      const index = at.get(entry) ?? -1;
      if (index < next) { fill.push(node); continue; }
      close(index);
      next = index + 1;
      const was = oldNodes[index];
      if (was.eq(node)) continue;
      if (was.type === node.type && was.content.eq(node.content)) edits.push({ from: starts[index], to: starts[index], nodes: [], attrs: node });
      else edits.push({ from: starts[index], to: starts[index + 1], nodes: [node] });
    }
    close(oldNodes.length);
    const tr = state.tr;
    for (const edit of edits.reverse()) {
      if (edit.attrs) tr.setNodeMarkup(edit.from, null, edit.attrs.attrs);
      else tr.replaceWith(edit.from, edit.to, edit.nodes);
    }
    this.entries = items.map((item) => item.entry);
    const place = (pos: ResolvedPos): number | null => {
      const index = this.entries.indexOf(old[pos.index(0)]);
      return index < 0 || pos.depth !== 1 || !tr.doc.child(index).isTextblock ? null : offsetOf(tr.doc, index) + 1 + Math.min(pos.parentOffset, tr.doc.child(index).content.size);
    };
    if (tr.docChanged || forced || fresh) {
      const target = byte !== undefined ? positionAt(tr.doc, this.entries, byte, this.base!.bytes) : null;
      const [anchor, head] = [place(selection.$anchor) ?? target,
        place(selection.$head) ?? (headByte !== undefined ? positionAt(tr.doc, this.entries, headByte, this.base!.bytes) : null)];
      if (fresh) tr.setSelection(Selection.atEnd(tr.doc));
      else if (forced && target !== null) tr.setSelection(TextSelection.create(tr.doc, target));
      else if (selection instanceof BlockSelection) {
        const [first, last] = [this.entries.indexOf(old[selection.anchorBlock]), this.entries.indexOf(old[selection.headBlock])];
        if (first >= 0 && last >= 0) tr.setSelection(new BlockSelection(tr.doc, first, last));
      } else if (anchor !== null && head !== null) {
        tr.setSelection(TextSelection.create(tr.doc, anchor, head));
        tr.setStoredMarks(state.storedMarks);
      } else if (target !== null) {
        tr.setSelection(TextSelection.create(tr.doc, target));
        tr.setStoredMarks(state.storedMarks);
      }
      if (tr.selection.$from.depth === 0 && !(tr.selection instanceof BlockSelection)) tr.setSelection(Selection.near(tr.doc.resolve(Math.min(tr.selection.from, tr.doc.content.size))));
    }
    if (tr.docChanged) tr.setMeta(dressKey, this.dress(tr));
    if (tr.docChanged || tr.selectionSet) view.dispatch(tr.setMeta("frostflake", "sync").setMeta("addToHistory", false));
    this.env.changed();
    this.paintHighlight();
  }

  /** What the HTML tags in the note's text do to the words between them. */
  private dress(tr: Transaction): DecorationSet {
    const { bytes, source } = this.base!;
    const old = dressKey.getState(this.editor.state) ?? DecorationSet.empty;
    if (!/<[a-z]/i.test(source)) return DecorationSet.empty;
    let set = old.map(tr.mapping, tr.doc);
    tr.doc.forEach((node, offset, index) => {
      const { map, base } = this.entries[index];
      if (node.type.name !== "textUnit" || !map || !base || !(base === node.content || base.eq(node.content))) return;
      set = set.remove(set.find(offset + 1, offset + node.nodeSize - 1)).add(tr.doc, dressed(bytes, map)
        .map(({ from, to, tag }) => Decoration.inline(offset + 1 + from, offset + 1 + to, { nodeName: tag })));
    });
    return set;
  }

  /** The task this note itself is, when it is one. */
  objectTask: VaultTask | null = null;

  /** The note's units, its tasks marked. */
  private async unitsOf({ source, path, revision }: Snapshot): Promise<Unit[]> {
    const { host, tasks } = this.env;
    const units = await sharedUnits(host, source);
    if (!tasks || host.cardOnly || !host.noteTasks) { this.objectTask = null; return units; }
    try {
      const object = /^\ufeff?---/.test(source)
        ? (await host.noteTasks(source, path, tasks.filter)).find((task) => task.object) : undefined;
      this.objectTask = object ? { ...object, revision } : null;
      return await attachTasks(host, units, source, path, revision, tasks.filter);
    } catch (error) {
      // The note itself must open even when its tasks cannot be read.
      this.env.onStatus(errorMessage(error));
      return units;
    }
  }

  /** Reads the tasks again, once the vault's settings say what a task is. */
  refreshTasks(): void {
    void this.enqueue(async () => {
      await this.save();
      const { base } = this;
      if (!base) return;
      this.rebase({ path: base.path, source: base.source, revision: base.revision }, await this.unitsOf(base));
    });
  }

  /** New tasks become objects: takes those whose lines were just written and left. Not in `env`, which each drawing makes anew: a line left right then would stay a line. */
  tasksWritten?: (tasks: VaultTask[]) => void;

  private settling = false;

  /** Draws the panel of a task whose line was typed, once the caret has left it. */
  private settleTasks(): void {
    const typed = (index: number): boolean => {
      const { selection } = this.editor.state;
      return this.editor.view.hasFocus() && !(selection instanceof BlockSelection)
        && index >= selection.$from.index(0) && index <= selection.$to.index(0);
    };
    const written = this.tasksWritten;
    // A line with no words yet stays one to write in until it can be an object.
    const ready = (entry: Entry, index: number) => entry.kind === "text" && !!entry.unit?.vaultTask && !typed(index)
      && (!written || !!entry.unit.vaultTask.text.trim());
    if (this.settling || this.editor.isDestroyed || !this.entries.some(ready)) return;
    this.settling = true;
    void this.enqueue(async () => {
      await this.save();
      const { base } = this;
      if (!base || this.composing || this.editor.view.composing) return;
      const { blocks, nodes } = this.capture();
      const settled: VaultTask[] = [];
      const items = this.entries.map((entry, i): Item => {
        const made = ready(entry, i) && blocks[i].clean ? this.build(entry.unit!, base.bytes) : null;
        if (!made) return { entry, node: nodes[i] };
        settled.push(entry.unit!.vaultTask!);
        Object.assign(entry, { kind: "atom", map: null, base: null });
        return { entry, node: made.node };
      });
      this.show(items);
      if (settled.length) written?.(settled);
    }).finally(() => { this.settling = false; });
  }

  /** Runs a task's write after what is being typed; its refusal goes to the caller. */
  private async taskJob<T>(job: (base: Base) => Promise<T>): Promise<T> {
    const done = await this.enqueue(async () => {
      try {
        await this.save();
        if (!this.base) throw new Error(t("tasks.noNote", "The note is not open."));
        return { value: await job(this.base) };
      } catch (error) {
        return { error };
      }
    });
    if (!done || "error" in done) throw done?.error;
    return done.value;
  }

  private taskIn(base: Base, task: VaultTask): VaultTask | null {
    const own = base.units.flatMap((unit) => unit.vaultTask ?? []);
    return sameTask(this.objectTask ? [...own, this.objectTask] : own, task);
  }

  /** Writes tasks of the open note; tasks of other notes go to the shared writer. */
  readonly taskWriter: TaskWriter = {
    changed: (path) => {
      if (path === this.base?.path) {
        void this.enqueue(async () => {
          const latest = await this.env.host.readNote(path);
          if (latest.revision !== this.base?.revision) await this.adopt(latest);
        });
      }
      this.env.tasks?.actions.writer.changed(path);
    },
    moved: (from, to) => this.env.tasks?.actions.writer.moved?.(from, to),
    settle: (task) => task.path !== this.base?.path ? this.env.tasks!.actions.writer.settle(task)
      : this.taskJob(async (base) => this.taskIn(base, task)),
    write: (task, plan) => task.path !== this.base?.path ? this.env.tasks!.actions.writer.write(task, plan)
      : this.taskJob((base) => this.writeTask(base, task, plan)),
  };

  private async writeTask(base: Base, task: VaultTask, plan: TaskPlan): Promise<Written> {
    const found = this.taskIn(base, task);
    if (!found) return { outcome: "conflict" };
    const patches = await plan(base.source, found);
    if (!patches) return { outcome: "unchanged" };
    const saved = await this.writePlanned(base, patches);
    if (!saved) return { outcome: "conflict" };
    const inverse = undoPatches(base.source, patches, saved.source);
    return { outcome: "saved", undo: () => this.taskJob(async (now) =>
      now.revision === saved.revision && await this.writePlanned(now, inverse) !== null) };
  }

  /** One write at the base revision, kept as one undo step; null when the note changed elsewhere. */
  private async writePlanned(base: Base, patches: Patch[]): Promise<Snapshot | null> {
    const { host } = this.env;
    let saved: Snapshot;
    try {
      saved = await host.editNote({ path: base.path, revision: base.revision, patches });
    } catch (error) {
      const problem = error as { kind?: string; recovery_id?: string } | null;
      if (problem?.recovery_id) this.env.onRecovery(problem.recovery_id);
      if (problem?.kind !== "conflict") throw error;
      await this.adopt(await host.readNote(base.path));
      return null;
    }
    this.history.record(base.source, saved.source, Date.now(), false, patches);
    await this.adopt(saved);
    this.env.tasks?.actions.writer.changed(base.path);
    return saved;
  }

  /** An ordinary checkbox becomes a task: the core adds what marks it as one. */
  makeTask(unit: Unit): void {
    const { host, tasks } = this.env;
    if (!tasks || !host.planTaskEdit) return;
    void this.taskJob(async (base) => {
      const current = findUnit(base.units, unit.hash, unit.start);
      if (!current?.task) return;
      const patch = await host.planTaskEdit!(base.source, firstLine(base.bytes, current), { kind: "make_task", filter: tasks.filter });
      if (patch) await this.writePlanned(base, [patch]);
    }).catch((error) => this.env.onStatus(errorMessage(error)));
  }

  /** Puts a finished task line where the caret is. */
  insertTask(line: string): void {
    this.awaitingTask = false;
    if (this.editor.isDestroyed || !this.env.canWrite) return;
    const { state } = this.editor;
    const { selection } = state;
    const written = /^- (\[.\] )(.*)$/.exec(line);
    if (!written || !this.inOneBlock(selection) || selection.$from.parent.type.name !== "textUnit") return;
    const { $from, from, to } = selection;
    const index = $from.index(0);
    const [, box, words] = written;
    const own = attrsOf($from.parent);
    const inList = own.kind === "list_item";
    const attrs: BlockAttrs = { ...(inList ? own : { ...PARAGRAPH, kind: "list_item", marker: "-" }), checked: box === "[x] " };
    if (inList || !$from.parent.content.size) {
      // The line it was asked for in becomes the task; a list keeps its own marker.
      const lead = `${inList ? this.leadOf(index).replace(/\[.\] $/, "") : "- "}${box}`;
      const tr = state.tr.replaceWith(from, to, this.inlineNodes(words));
      this.retype(tr, index, attrs, lead);
      this.local(tr, true);
    } else this.insertBlocks([{ type: "text", attrs, lead: `- ${box}`, text: words }], from, to, "", true);
    this.editor.commands.blur();
  }

  /** Applies a newer note from outside: an edit that is open follows its block, is merged into it, or is kept in the conflict banner. */
  follow(snapshot: Snapshot): Promise<void> {
    return this.enqueue(async () => {
      const { base } = this;
      this.behind = null;
      if (base?.path === snapshot.path) {
        if (base.revision === snapshot.revision) return;
        // The shell hands notes over a moment later, one this editor wrote included: the file says what is newest.
        const latest = await this.env.host.readNote(snapshot.path).catch(() => snapshot);
        if (this.editor.isDestroyed) return;
        if ((this.composing || this.editor.view.composing) && this.touchesCaret(await this.unitsOf(latest))) {
          this.behind = latest;
          return;
        }
        await this.takeIn(latest);
        if (latest.revision !== snapshot.revision && this.base?.revision === latest.revision) this.env.onNote(latest);
        return;
      }
      if (base) { this.history.clear(); this.unanswered = null; }
      const units = await this.unitsOf(snapshot);
      if (this.base && this.refuses()) { this.keepOwn(this.base); this.refusal = null; this.turnedAway = []; this.base = null; }
      const lost = this.rebase(snapshot, units);
      if (lost.length > 0) {
        this.env.lost(lost.join("\n\n"));
        this.env.onStatus(CHANGED_ELSEWHERE);
      }
      // No stored-draft decision here: follow() must settle (and its sync
      // render land) before the anchor effect can jump. The draft check
      // runs in its own effect in RichEditor, after the jump has had its
      // chance (WEX-01/WEX-02 vs the main anchor ordering).
    });
  }

  /** Whether `units`, a newer version of the note, changed the block the caret is in. */
  private touchesCaret(units: Unit[]): boolean {
    const unit = this.entries[this.editor.state.selection.$from.index(0)]?.unit;
    return !!unit && !matchUnits(this.base!.units.filter(isShown), units.filter(isShown)).has(unit);
  }

  /** The entries edited here in a block that `units`, a newer version of the note, changed as well. */
  private clashes(units: Unit[]): number[] {
    const base = this.base!;
    const matched = matchUnits(base.units.filter(isShown), units.filter(isShown));
    return this.capture().blocks.flatMap((block, i) => {
      const { unit, map } = this.entries[i];
      return !block.clean && block.text.trim() && (unit && !matched.has(unit)
        || map && base.units.some((each) => isShown(each) && holds(map, each) && !matched.has(each))) ? [i] : [];
    });
  }

  /**
   * Moves the document onto a newer version that changed other places of the
   * blocks `edited` here: each open edit is made again at its place in the
   * new text, and stays open. All in one go, so no key falls in between.
   * False, with nothing done, when an edit is more than one stretch of its
   * block or touches what the newer version changed. `merged`: the newer
   * version is what was held here merged with another one, so letters typed since
   * go on in that text, also where the other's words now follow at the caret.
   */
  private carry(latest: Snapshot, units: Unit[], edited: number[], merged = false): boolean {
    const base = this.base!;
    const { state } = this.editor;
    const bytes = encoder.encode(latest.source);
    const hunks = hunksOf(base.bytes, bytes);
    const edits: { index: number; from: number; to: number; start: number; oldEnd: number; newEnd: number; map: CharMap; content: Fragment }[] = [];
    for (const index of edited) {
      const { unit, lead } = this.entries[index];
      const node = state.doc.child(index);
      const old = unit && lead === null ? this.build(unit, base.bytes, true) : null;
      const map = old?.entry.map;
      if (!old || !map || old.node.type !== node.type
        || ["kind", "level", "listHeading", "checked", "mark", "ordered", "info"].some((key) => old.node.attrs[key] !== node.attrs[key])) return false;
      const start = old.node.content.findDiffStart(node.content);
      const end = old.node.content.findDiffEnd(node.content);
      if (start === null || !end) return false;
      const over = Math.max(0, start - Math.min(end.a, end.b));
      const [oldEnd, newEnd] = [end.a + over, end.b + over];
      const [first, last] = [byteAt(map, start), byteAt(map, oldEnd)];
      if (first === undefined || last === undefined) return false;
      const goesOn = (hunk: Hunk) => merged && first === last && first === hunk.start && hunk.start === hunk.end && /\s/.test(String.fromCharCode(bytes[hunk.newStart]));
      if (hunks.some((hunk) => first <= hunk.end && last >= hunk.start && !goesOn(hunk))) return false;
      const [from, to] = [movedBy(hunks, first), movedBy(hunks, last)];
      const now = units.find((each) => isShown(each) && each.content_start <= from && to <= each.content_end);
      if (!now || this.build(now, bytes)?.node.type !== node.type) return false;
      edits.push({ index, from, to, start, oldEnd, newEnd, map, content: node.content.cut(start, newEnd) });
    }
    const blockSelected = state.selection instanceof BlockSelection;
    // Each end of the selection inside an edited block, as a byte of the newer note or a place in the edit.
    const ends = [state.selection.$anchor, state.selection.$head].map((end) => {
      const edit = end.depth === 1 ? edits.find(({ index }) => index === end.index(0)) : undefined;
      if (!edit) return null;
      const at = end.parentOffset;
      if (at > edit.start && at <= edit.newEnd) return { edit, into: at - edit.start };
      const byte = byteAt(edit.map, at <= edit.start ? at : at - edit.newEnd + edit.oldEnd);
      return byte === undefined ? null : { byte: movedBy(hunks, byte), side: at <= edit.start ? -1 : 1 };
    });
    const lost = this.rebase(latest, units);
    const { doc, tr } = this.editor.state;
    const spots = edits.flatMap((edit) => {
      const [from, to] = [edit.from, edit.to].map((byte) => positionAt(doc, this.entries, byte, bytes));
      return from == null || to == null ? [] : [{ edit, from, to }];
    });
    // Every edit was found above, before anything changed. Should one still have no place, or more than
    // these be left out, all of it is shown to the user instead of dropped.
    if (spots.length < edits.length || lost.length > edits.length) {
      this.env.lost(lost.join("\n\n"));
      this.env.onStatus(CHANGED_ELSEWHERE);
    }
    const placed = ends.map((end) => {
      if (!end) return null;
      const at = end.edit ? spots.find(({ edit }) => edit === end.edit)?.from : positionAt(doc, this.entries, end.byte, bytes);
      return at == null ? null : end.edit ? { at, side: -1, into: end.into } : { at, side: end.side, into: 0 };
    });
    for (const { edit, from, to } of [...spots].sort((x, y) => y.from - x.from)) tr.replaceWith(from, to, edit.content);
    if (!blockSelected && placed.some((end) => end)) {
      const [anchor, head] = [tr.selection.anchor, tr.selection.head].map((at, i) => {
        const end = placed[i];
        return end ? tr.mapping.map(end.at, end.side) + end.into : at;
      });
      tr.setSelection(TextSelection.create(tr.doc, anchor, head));
    }
    tr.setStoredMarks(state.storedMarks);
    this.editor.view.dispatch(tr.setMeta("frostflake", "local").setMeta("addToHistory", false));
    this.scheduleSave();
    this.writeDraftSoon();
    this.env.changed();
    return true;
  }

  /**
   * Moves the document onto a newer version of the note. Open edits follow
   * their blocks, also into one that version changed elsewhere; where both are
   * next to each other the core merges them and the merged note is written at
   * once. What was typed during all that stays an open edit. Only the same
   * words changed on both sides are a conflict: the whole text held here then
   * waits behind the banner.
   * Returns whether nothing was left out of the document.
   */
  private async takeIn(newer: Snapshot, options: SaveOptions = {}): Promise<boolean> {
    const { host } = this.env;
    let latest = newer;
    let settled = false;
    for (let attempt = 0; ; attempt += 1) {
      const units = await this.unitsOf(latest);
      // As a save: what may not be written is not carried over or merged either.
      if (this.refuses()) { await this.startOver(); return false; }
      const base = this.base!;
      const edited = this.dirty() ? this.clashes(units) : [];
      if (edited.length && this.carry(latest, units, edited, settled)) return true;
      if (!edited.length) {
        const lost = this.rebase(latest, units);
        // The merge cleared the draft; what was typed during it has none yet.
        if (attempt > 0 && this.dirty()) this.writeDraftSoon();
        if (lost.length === 0) return true;
        this.env.lost(lost.join("\n\n"));
        this.env.onStatus(CHANGED_ELSEWHERE);
        return false;
      }
      if (attempt >= MOST_ATTEMPTS) await new Promise((done) => window.setTimeout(done, BETWEEN_MERGES_MS));
      const merged = attempt < MOST_MERGES ? await this.mergedInto(base, latest) : null;
      if (!merged) {
        if (this.refuses()) { await this.startOver(); return false; }
        const held = this.heldText();
        const lost = this.rebase(latest, units);
        if (lost.length === 0) return true;
        this.env.onStatus(CONFLICT_SAVE);
        if (!this.keepHeldDraftText(base, latest, held)) this.env.lost(lost.join("\n\n"));
        return false;
      }
      if ("moved" in merged) { latest = merged.moved; continue; }
      if (merged.saved.source !== latest.source) {
        this.history.record(latest.source, merged.saved.source, Date.now(), options.group === true, merged.patches);
      }
      latest = merged.saved;
      settled = true;
      this.env.onNote(latest);
      if (latest.recovery_id) this.env.onRecovery(latest.recovery_id);
      this.clearDraft();
      if (!this.unanswered) this.env.clearConflict();
      this.env.onStatus(MERGED_ELSEWHERE);
    }
  }

  /**
   * Writes what this editor holds, merged with `latest`, over `latest`. The
   * document then counts as read from the text it held, so that only what was
   * typed since is open. Null when they do not merge; `moved` is the note
   * when it changed once more before the write.
   */
  private async mergedInto(base: Base, latest: Snapshot): Promise<{ saved: Snapshot; patches: Patch[] } | { moved: Snapshot } | null> {
    const { host } = this.env;
    if (!host.mergeNotes) return null;
    const captured = this.capture();
    const log: Change[] = [];
    try {
      const plan = this.sound() ? this.planSave(base, captured) : null;
      if (!plan) return null;
      const held = applyPatches(base.source, plan.patches);
      this.log = log;
      const units = await this.unitsOf({ path: base.path, source: held, revision: base.revision });
      const merged = await host.mergeNotes(base.source, held, latest.source);
      if (!merged.clean) return null;
      const patches = wholeNotePatches(latest.source, merged.text);
      let saved = latest;
      if (patches.length) {
        try {
          saved = await host.editNote({ path: latest.path, revision: latest.revision, patches, typing: true });
        } catch (error) {
          if ((error as { kind?: string } | null)?.kind !== "conflict") throw error;
          return { moved: await host.readNote(latest.path) };
        }
      }
      if (this.log === log && this.sound()) this.settle(captured, plan.placed, { path: base.path, source: held, revision: base.revision }, units, log);
      return { saved, patches };
    } catch (error) {
      this.env.onStatus(errorMessage(error));
      return null;
    } finally {
      this.log = null;
    }
  }

  /** Applies a note this editor just wrote (or re-read) and tells the parent. */
  private async adopt(snapshot: Snapshot, options: { restoreByte?: number } = {}): Promise<void> {
    const units = await this.unitsOf(snapshot);
    if (this.refuses()) {
      this.env.onNote(snapshot);
      if (snapshot.recovery_id) this.env.onRecovery(snapshot.recovery_id);
      await this.startOver();
      return;
    }
    const lost = this.rebase(snapshot, units, options.restoreByte);
    this.env.onNote(snapshot);
    if (snapshot.recovery_id) this.env.onRecovery(snapshot.recovery_id);
    if (lost.length > 0) {
      this.env.lost(lost.join("\n\n"));
      this.env.onStatus(CHANGED_ELSEWHERE);
    }
  }

  // ---- Writes ---------------------------------------------------------------

  /** Runs one job after the earlier writes; a failed job reports its error and the queue goes on. */
  private enqueue<T>(job: () => Promise<T>): Promise<T | undefined> {
    const run = this.queue.then(() => this.sound() ? job() : this.startOver().then(job)).catch(async (error) => {
      this.env.onStatus(errorMessage(error));
      // A job that broke off half way may have left the entries behind the note.
      if (!this.sound()) await this.startOver().catch(() => undefined);
      return undefined;
    });
    this.queue = run;
    return run;
  }

  /** Wait for queued table edits and flush any editor draft before changing tables. */
  async waitForTableWrites(): Promise<void> {
    await this.queue;
    await this.flush();
  }

  /**
   * Saves the open edits now. During an IME composition nothing is saved
   * (slice 5): the flush is deferred until the composition ends, so no
   * intermediate composition text is ever planned or written.
   */
  flush(options: SaveOptions = {}): Promise<unknown> {
    if (this.composing || this.editor.view.composing) {
      this.scheduleSave();
      return Promise.resolve(undefined);
    }
    window.clearTimeout(this.timer);
    this.timer = undefined;
    // A save that has not read the document yet covers this one too.
    if (this.waiting) return this.waiting;
    const run = this.enqueue(() => {
      this.waiting = null;
      return this.save(options).finally(() => this.settleTasks());
    });
    this.waiting = run;
    return this.base ? saving(this.base.path, run) : run;
  }

  /** Saves this long after the first change not saved yet: going on typing does not put it off, so the text gets to the other devices as it is written. */
  private scheduleSave(after = SAVE_AFTER_MS): void {
    if (this.timer !== undefined) return;
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      if (this.composing || this.editor.view.composing) this.scheduleSave(COMPOSED_AFTER_MS);
      else if (this.awaitingTask) this.scheduleSave();
      else void this.flush({ group: true });
    }, after);
  }

  /**
   * V9R-02: a close/hide event inside the debounce window. The queued
   * draft write and the save are both async and may die with the page, so
   * first put one synchronous copy where the next open finds it; then start
   * the normal save, whose successful clear drops that copy.
   */
  flushOnClose(): void {
    const base = this.base;
    if (base && this.env.canWrite) {
      const held = this.heldText();
      const draft = closeDraftFor(base, held, nextDraftStamp());
      if (draft) {
        if (putCloseDraft(draft, this.env.vaultKey)) this.draftStored = true;
      } else if (held !== null) {
        // No pending edit: never leave a stale copy to restore later.
        clearCloseDraft(base.path, this.env.vaultKey);
      } else this.keepOwn(base);
    }
    void this.flush();
  }

  // ---- Drafts (WEX-01/WEX-02) ----------------------------------------------
  // Every editor change also writes the whole note the editor holds to the
  // host's persistent draft store (outside the vault), with its base
  // revision and text. A reload, a crash, or a refused save in a stale
  // tab finds it on the next open; a saved draft is deleted.

  /** The note as it would be saved now: exactly what the next save writes, so a restored draft is what the editor held. */
  private heldText(): string | null {
    const base = this.base;
    if (!base) return null;
    try {
      // A draft is written into the note when it is opened again, so it is held to the same as a save.
      if (!this.sound()) return null;
      const captured = this.capture();
      if (captured.clean) return base.source;
      const plan = this.planSave(base, captured);
      return plan && applyPatches(base.source, plan.patches);
    } catch {
      return null;
    }
  }

  /** Writes the current held text to the draft store, unless it equals the saved base. */
  private writeDraftSoon(): void {
    try {
      this.writeDraftSoonInner();
    } catch {
      // A draft write must never break a keystroke (the created-empty
      // first-keystroke race: any throw inside onUpdate can drop input).
      // The autosave remains the safety net for this change.
    }
  }

  private writeDraftSoonInner(): void {
    const base = this.base;
    const host = this.env.host;
    if (!base || !host.putDraft || !this.env.canWrite) return;
    const text = this.heldText();
    // No draft then, and the one in the store stays; what was typed is kept beside it.
    if (text === null) { this.keepOwn(base); return; }
    if (text === base.source) {
      this.clearDraft();
      return;
    }
    const draft: NoteDraft = {
      path: base.path, baseRevision: base.revision, baseText: base.source, text, time: Date.now(),
    };
    this.draft = draft;
    this.draftStored = false;
    if (this.decided !== base.path) return;
    // Generation-gated: a save's clear bumps the generation, so this put
    // is dropped if it runs after the save (gate c8). Identity alone was
    // not enough - the put carries its queue generation with it.
    const generation = this.draftQueue.generationOf(draft);
    this.draftQueue.enqueuePutAt(generation, draft, async (d) => {
      await host.putDraft!(d);
      // The store now holds a draft for this note (this put landed at the
      // current generation): beforeunload stays silent. A newer
      // keystroke's write replaces it in the store in turn; identity of
      // the in-memory draft is not required (that was the reload hang).
      if (this.draft && this.draft.path === d.path) this.draftStored = true;
    });
  }

  /**
   * Deletes the stored draft once the note is saved or the conflict
   * answered. The queue bump is the tombstone: every put queued before
   * this clear is dropped, and a post-save keystroke starts a new
   * generation against the new base - it can never resurrect the
   * pre-save snapshot (gate c8).
   */
  private clearDraft(): void {
    this.draft = null;
    this.draftStored = false;
    const base = this.base;
    const host = this.env.host;
    if (base && this.decided !== base.path) return;
    // A successful save/answer drops both copies; the synchronous one must
    // go now, before an unload can restore text the vault already holds.
    if (base) clearCloseDraft(base.path, this.env.vaultKey);
    if (!base || !host.clearDraft) return;
    this.draftQueue.enqueueClear(async (clearedAt) => {
      await host.clearDraft!(base.path, clearedAt);
    });
  }

  /** Whether text is held that is not in the note: an open edit, or one waiting for an answer that no store has yet (for the `beforeunload` guard). */
  hasUnsavedDraft(): boolean {
    return this.draft !== null || (this.unanswered !== null && !this.unansweredStored);
  }

  /**
   * Whether the held draft is safely in the persistent store: once it
   * has landed, leaving the tab loses nothing (the next open restores
   * it), so `beforeunload` stays silent. A host without a draft store
   * never lands it, and the guard asks. The put callback flips
   * draftStored only when the write actually ran (a generation-dropped
   * put never lands, and the guard keeps asking - correct: nothing was
   * stored for this text).
   */
  hasStoredDraft(): boolean {
    return (this.draft === null || this.draftStored) && (this.unanswered === null || this.unansweredStored);
  }

  /**
   * Finds the stored draft for the note being opened and decides it
   * (WEX-01/WEX-02): restore it when the base still matches, merge it
   * when the note moved cleanly, or show the persistent conflict banner
   * when the edits overlap. It runs in the write queue, so no save falls
   * into it.
   */
  async openDraft(snapshot: Snapshot): Promise<void> {
    if (!this.env.canWrite) return;
    await this.enqueue(async () => {
      const { path } = snapshot;
      if (this.base?.path !== path) return;
      // What this editor holds itself (typed here, moved by follow(), or shown in the banner) has its own way
      // to be saved, merged or answered; the store has nothing newer.
      if (this.decided === path && (this.unanswered || this.draft || this.dirty())) return;
      this.decided = null;
      // On a slow device the store is behind the keys: the draft it holds may be one this editor has
      // saved, changed or deleted since. Merged into the note now, it would bring deleted text back.
      await this.draftQueue.drain();
      await this.restoreDraft(path);
    });
  }

  /** The unsaved text the last session left for the note, unless a later save already held it. */
  private async storedDraft(path: string): Promise<NoteDraft | null> {
    const { host } = this.env;
    // The async store may be unavailable; the synchronous close copy below is still a valid source.
    const stored = await host.getDraft?.(path).catch(() => null) ?? null;
    // V9R-02: a close inside the debounce writes its last-chance copy here.
    // It is always newer than anything the async queue could have landed
    // before the unload, so it wins over an older mid-typing snapshot.
    const draft = draftForOpen(readCloseDraft(path, this.env.vaultKey) ?? stored, path);
    // Tombstone gate (gate c8): a draft written before the last clear was
    // already saved then; restoring or merging it resurrects old text.
    const tombstone = draft && await host.draftTombstone?.(path).catch(() => null);
    if (draft && !(tombstone && draft.time < tombstone.clearedAt)) return draft;
    const key = unansweredDraftKey(path);
    const waiting = readCloseDraft(key, this.env.vaultKey) ?? await host.getDraft?.(key).catch(() => null);
    return waiting ? { ...waiting, path } : null;
  }

  /**
   * Keeps a draft that waits for an answer in a place of its own: typing and
   * saving go on, and neither may take it away. The synchronous copy is there
   * before anything else runs; it goes once the store has the text. False
   * when neither took it.
   */
  private async storeUnanswered(draft: NoteDraft): Promise<boolean> {
    const { host, vaultKey } = this.env;
    const waiting = { ...draft, path: unansweredDraftKey(draft.path) };
    let stored = putCloseDraft(waiting, vaultKey);
    const landed = () => {
      if (this.unanswered === draft) this.unansweredStored = stored;
      if (stored && this.draft === draft) this.draftStored = true;
    };
    landed();
    if (!host.putDraft) return stored;
    try {
      await host.putDraft(waiting);
      stored = true;
      if (readCloseDraft(waiting.path, vaultKey)?.time === draft.time) clearCloseDraft(waiting.path, vaultKey);
    } catch {
      // The synchronous copy stays, if there is one.
    }
    landed();
    return stored;
  }

  /** Drops the draft that waited for an answer, unless another one waits there by now. */
  private async forgetUnanswered(draft: NoteDraft): Promise<void> {
    const { host } = this.env;
    const key = unansweredDraftKey(draft.path);
    if (readCloseDraft(key, this.env.vaultKey)?.text === draft.text) clearCloseDraft(key, this.env.vaultKey);
    const waiting = await host.getDraft?.(key).catch(() => null);
    if (waiting?.text === draft.text) await host.clearDraft?.(key).catch(() => undefined);
  }

  /**
   * Writes the stored draft into the file and then follows the file, as after
   * any change made elsewhere: what was typed meanwhile moves along, is merged,
   * or stays behind the conflict banner.
   */
  private async restoreDraft(path: string, own?: NoteDraft): Promise<void> {
    const { host } = this.env;
    const draft = own ?? await this.storedDraft(path);
    const merge = async (baseText: string, ours: string, theirs: string) =>
      await host.mergeNotes?.(baseText, ours, theirs).catch(() => ({ clean: false } as const)) ?? { clean: false } as const;
    let current: { revision: string; source: string } | null = this.base?.path === path ? this.base : null;
    let kept = false;
    let merged = false;
    let waits = false;
    try {
      for (let attempt = 0; draft && current; attempt += 1) {
        const outcome = await decideDraftAsync(draft, current, merge);
        if (outcome.action === "saved") break;
        kept = outcome.action === "conflict" || attempt === 4;
        if (kept) break;
        const patches = wholeNotePatches(current.source, outcome.action === "merged" ? outcome.text : draft.text);
        if (patches.length === 0) break;
        try {
          current = await host.editNote({ path, revision: current.revision, patches });
          merged = outcome.action === "merged";
          break;
        } catch (error) {
          if ((error as { kind?: string } | null)?.kind !== "conflict") throw error;
          // The note moved again: the draft is decided against what it holds now.
          current = await host.readNote(path);
        }
      }
      if (this.base?.path !== path) return;
      if (this.editor.isDestroyed) {
        // Another tab took the editor's place meanwhile, such as the Grid of this note: it still hears of the change.
        // The store keeps what it holds for the next open.
        if (current && current.revision !== this.base.revision) this.env.onNote(await host.readNote(path));
        return;
      }
      if (!kept) {
        // The file holds the stored draft, so the store is free for what was typed meanwhile.
        this.decided = path;
        // The copy of a close is read before the store: left here, it would hide a newer draft after a crash.
        clearCloseDraft(path, this.env.vaultKey);
        if (this.dirty()) this.writeDraftSoon();
        if (draft) await this.forgetUnanswered(draft);
      } else if (draft) {
        // Another one may wait there already: that one is asked about the next time.
        const waiting = await host.getDraft?.(unansweredDraftKey(path));
        waits = waiting ? waiting.text === draft.text : await this.storeUnanswered(draft);
      }
      if (this.base?.path !== path) return;
      if (current && current.revision !== this.base.revision) await this.reload({});
      // The reload may have saved what was typed meanwhile: the banner shows what the file holds after it.
      if (kept) current = await host.readNote(path);
    } catch (error) {
      kept = draft !== null;
      this.env.onStatus(errorMessage(error));
    }
    if (this.base?.path !== path) return;
    this.decided = path;
    if (draft && kept) {
      if (this.draft || this.dirty()) {
        clearCloseDraft(path, this.env.vaultKey);
        this.env.lost(draft.text);
      } else {
        // The draft came from the store, so leaving the page loses nothing while the banner is up.
        this.draft = draft;
        this.unanswered = draft;
        this.unansweredStored = waits;
        this.draftStored = true;
        if (current && current.source !== draft.text) this.ask(draft.text, current.source);
        return;
      }
    }
    if (this.dirty()) this.writeDraftSoon();
    else if (this.draft) {
      const held = this.draft;
      await this.syncDraftStore();
      if (this.draft === held) this.draftStored = true;
    } else if (draft) {
      this.clearDraft();
      this.env.clearConflict();
    }
    if (merged) this.env.onStatus(MERGED_ELSEWHERE);
  }

  /** Persists the in-memory draft again (after a restore raced a newer edit). */
  private async syncDraftStore(): Promise<void> {
    const draft = this.draft;
    const host = this.env.host;
    if (!draft || !host.putDraft) return;
    // Generation-gated like every other put: a clear since (an answer, a
    // save) makes this write stale and it is dropped.
    const generation = this.draftQueue.generationOf(draft);
    await new Promise<void>((resolve) => {
      this.draftQueue.enqueuePutAt(generation, draft, async (d) => {
        await host.putDraft!(d);
        resolve();
      });
      void this.draftQueue.drain().then(() => resolve());
    });
  }

  /**
   * Answers the persistent conflict banner (WEX-01): Keep mine writes the
   * draft in the banner over the latest file as one revision-checked edit;
   * Keep theirs discards that draft. What was typed since the banner came up
   * is no part of the answer: it goes on as an open edit.
   */
  async answerConflict(choice: "mine" | "theirs"): Promise<void> {
    await this.enqueue(async () => {
      const draft = this.unanswered ?? this.draft;
      const base = this.base;
      if (!draft || !base || draft.path !== base.path) return;
      const answered = async () => {
        if (this.draft === draft) this.clearDraft();
        this.env.clearConflict();
        if (this.unanswered !== draft) return;
        this.unanswered = null;
        await this.forgetUnanswered(draft);
      };
      if (choice === "theirs") {
        await answered();
        this.env.onStatus("Kept the latest version; your draft was discarded.");
        return;
      }
      try {
        const latest = await this.env.host.readNote(base.path);
        const { host } = this.env;
        const kept = await keptMine(draft.baseText, draft.text, this.asked ?? latest.source, latest.source, host.mergeNotes?.bind(host));
        if (kept === null) {
          this.ask(draft.text, latest.source);
          this.env.onStatus(ASK_AGAIN);
          return;
        }
        const patches = wholeNotePatches(latest.source, kept);
        if (patches.length > 0) await this.env.host.editNote({ path: base.path, revision: latest.revision, patches });
        await answered();
        this.env.onStatus("Saved your version.");
      } catch (error) {
        const result = error as { kind?: string } | null;
        if (result?.kind === "conflict") {
          // The note moved again: keep the draft, re-banner against it.
          try {
            const latest = await this.env.host.readNote(base.path);
            this.ask(draft.text, latest.source);
          } catch {
            // The in-memory draft still holds the text.
          }
          return;
        }
        this.env.onStatus(errorMessage(error));
        return;
      }
      if (this.base?.path === base.path) await this.reload({});
      if (this.dirty()) this.writeDraftSoon();
    });
  }

  /** Saves the open edits as one write of byte patches; see the save contract in plan.md. */
  private async save(options: SaveOptions = {}, attempt = 0): Promise<void> {
    const base = this.base;
    if (!base) return;
    const captured = this.capture();
    if (captured.clean) return;
    const { host } = this.env;
    let plan: DocumentPlan | null;
    try {
      plan = this.sound() ? this.planSave(base, captured) : null;
    } catch (error) {
      this.env.lost(this.unsavedText().join("\n\n"));
      this.env.onStatus(errorMessage(error));
      return;
    }
    if (!plan) { await this.startOver(); return; }
    if (plan.patches.length === 0) return;
    const log: Change[] = [];
    this.log = log;
    const drafted = this.draft;
    let snapshot: Snapshot;
    try {
      snapshot = await host.editNote({ path: base.path, revision: base.revision, patches: plan.patches, typing: true });
    } catch (error) {
      this.log = null;
      const result = error as { kind?: string; recovery_id?: string } | null;
      if (result?.kind === "conflict" && attempt < MOST_MERGES) {
        // An agent can write faster than a long note is saved: its run is waited for, and the text stays open.
        if (attempt >= MOST_ATTEMPTS) await new Promise((done) => window.setTimeout(done, BETWEEN_MERGES_MS));
        await this.reload(options, attempt);
        return;
      }
      if (result?.kind === "recovery_required" && result.recovery_id) {
        this.env.onRecovery(result.recovery_id);
        this.env.onStatus(`${RECOVERY} Your text is kept below.`);
      } else this.env.onStatus(result?.kind === "conflict" ? CONFLICT_SAVE : errorMessage(error));
      this.env.lost(this.unsavedText().join("\n\n"));
      return;
    }
    let lost: string[] = [];
    let broke = false;
    try {
      const next = await this.unitsOf(snapshot);
      // The host may have written the object's `updated` with this save: that is above every block.
      const added = addedBySave(base.source, plan.patches, snapshot.source);
      const above = !added || plan.placed.every((at) => !at || at.start >= added.end);
      const placed = !added ? plan.placed : plan.placed.map((at) => at && { ...at,
        start: at.start + added.by, contentStart: at.contentStart + added.by, contentEnd: at.contentEnd + added.by, end: at.end + added.by,
        map: at.map && shiftMap(at.map, added.by), ...(at.delta === undefined ? {} : { delta: at.delta + added.by }) });
      broke = !this.sound();
      if (broke) this.log = null;
      else if (this.log === log && above) this.settle(captured, placed, snapshot, next, log);
      else lost = this.rebase(snapshot, next);
    } finally {
      this.log = null;
    }
    // One undo step per save (typing saves group in the stack; slice 5).
    this.history.record(base.source, snapshot.source, Date.now(), options.group === true, plan.patches);
    this.env.onNote(snapshot);
    if (snapshot.recovery_id) this.env.onRecovery(snapshot.recovery_id);
    // It lost track while the file was written: what was typed since goes the way of a refused save.
    if (broke) {
      if (this.draft === drafted) this.clearDraft();
      else if (this.draft) {
        // A draft made while the file was written goes on from the text this save wrote, not from the one before it.
        const held = applyPatches(base.source, plan.patches);
        this.draft = { ...this.draft, baseText: held, baseRevision: held === snapshot.source ? snapshot.revision : "" };
      }
      await this.startOver();
      return;
    }
    this.env.onStatus("Saved.");
    // The saved text is the vault's now: the persistent draft goes, unless more was typed since.
    // One that waits for an answer stays, and so does its banner.
    this.clearDraft();
    if (this.dirty()) this.writeDraftSoon();
    if (!this.unanswered) this.env.clearConflict();
    if (lost.length > 0) {
      this.env.lost(lost.join("\n\n"));
      this.env.onStatus(CONFLICT_SAVE);
    }
  }

  /** Re-reads the note after a conflict, moves the open edits onto it, and saves again when they all followed. */
  private async reload(options: SaveOptions, attempt = 0): Promise<void> {
    if (!this.base) return;
    const latest = await this.env.host.readNote(this.base.path);
    const whole = await this.takeIn(latest, options);
    if (this.base?.revision === latest.revision) this.env.onNote(latest);
    if (whole) await this.save(options, attempt + 1);
  }

  /** Keeps the held text as the note's persistent draft behind the conflict banner. */
  private keepHeldDraftText(base: Base, latest: Snapshot, held: string | null): boolean {
    // One conflict at a time: a second text goes to the other banner, never over the first.
    if (held === null || held === base.source || this.unanswered) return false;
    const draft: NoteDraft = {
      path: base.path, baseRevision: base.revision, baseText: base.source, text: held, time: Date.now(),
    };
    this.draft = draft;
    this.draftStored = false;
    this.unanswered = draft;
    this.ask(held, latest.source);
    void this.storeUnanswered(draft);
    return true;
  }

  /** Shows the conflict banner with both versions. */
  private ask(mine: string, theirs: string): void {
    this.asked = theirs;
    this.env.conflict(mine, theirs);
  }

  /** Writes planned patches (already core-planned) through the shared tail. */
  private async commitPatches(patches: Patch[], conflict: string, restoreByte?: number): Promise<boolean> {
    const base = this.base;
    if (!base) return false;
    try {
      const saved = await this.env.host.editNote({ path: base.path, revision: base.revision, patches });
      await this.adopt(saved, { restoreByte });
      if (saved.source !== base.source) {
        this.history.record(base.source, saved.source, Date.now(), false, patches);
      }
      return true;
    } catch (error) {
      const result = error as { kind?: string; recovery_id?: string; code?: string } | null;
      if (result?.kind === "conflict" || result?.code === "stale_unit") {
        const latest = await this.env.host.readNote(base.path);
        await this.adopt(latest);
        this.env.onStatus(conflict);
      } else if (result?.kind === "recovery_required" && result.recovery_id) {
        this.env.onRecovery(result.recovery_id);
        this.env.onStatus(RECOVERY);
      } else {
        this.env.onStatus(errorMessage(error));
      }
      return false;
    }
  }

  /** Applies a core-planned patch made outside the editor as one undoable step. */
  async applyExternalPatches(patches: Patch[]): Promise<boolean> {
    return this.commitPatches(patches, "The note changed elsewhere. Review it before converting.");
  }

  /** Plans steps through the transaction and writes them. */
  private async commit(steps: Step[], conflict: string, restoreByte?: number): Promise<boolean> {
    const base = this.base;
    if (!base) return false;
    try {
      const patches = await this.env.host.planTransaction(base.source, steps);
      return this.commitPatches(patches, conflict, restoreByte);
    } catch (error) {
      const result = error as { kind?: string; recovery_id?: string; code?: string } | null;
      if (result?.kind === "conflict" || result?.code === "stale_unit") {
        const latest = await this.env.host.readNote(base.path);
        await this.adopt(latest);
        this.env.onStatus(conflict);
      } else if (result?.kind === "recovery_required" && result.recovery_id) {
        this.env.onRecovery(result.recovery_id);
        this.env.onStatus(RECOVERY);
      } else {
        this.env.onStatus(errorMessage(error));
      }
      return false;
    }
  }

  /** Ticks or unticks the task of the list item at a node position. */
  /** Writes one status mark into an ordinary checkbox, and nothing else. */
  setCheckboxAt(pos: number | undefined, mark: string): void {
    if (pos === undefined || !this.env.canWrite || !isStatusMark(mark)) return;
    const entry = this.entries[this.editor.state.doc.resolve(pos).index(0)];
    void this.enqueue(async () => {
      await this.save();
      const task = entry?.unit?.task;
      if (!this.base || !task || task.mark === mark) return;
      await this.commitPatches([{ startByte: task.offset, endByte: task.offset + 1, replacement: mark }], CONFLICT_TASK);
    });
  }

  toggleTaskAt(pos: number | undefined): void {
    if (pos === undefined || !this.env.canWrite) return;
    const entry = this.entries[this.editor.state.doc.resolve(pos).index(0)];
    void this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base) return;
      const current = entry?.unit;
      if (!current?.task) return;
      const { checked } = current.task;
      const done = !checked;
      const today = localDate(new Date());
      // The planner works on whole lines; a list item's unit may span
      // continuation lines, so plan against its first line only. Ranges
      // here are UTF-8 bytes (units, patches, the core), never string
      // indices - find the line end in the raw bytes.
      const itemRange = firstLine(base.bytes, current);
      try {
        // The one completion semantics: mark + completion stamp, and the
        // next occurrence after a recurring line - planned by the core
        // against the whole line, folded into this unit's steps.
        const host = this.env.host;
        let patches: Patch[] | null = null;
        let spawned = false;
        let kept = false;
        if (!current.vaultTask && this.env.tasks && host.planTaskEdit) {
          // An ordinary checkbox: its mark, and nothing written after it.
          const patch = await host.planTaskEdit(base.source, itemRange, { kind: "check", done });
          if (patch) await this.commitPatches(foldCompletion(patch, null, base.source), CONFLICT_TASK);
          return;
        }
        if (host.planTaskCompletion) {
          const wire = await host.planTaskCompletion(base.source, itemRange, done, today);
          if (!wire) return;
          patches = foldCompletion(
            { startByte: wire.startByte, endByte: wire.endByte, replacement: wire.replacement },
            wire.nextLine ?? null, base.source);
          spawned = !!wire.nextLine;
          kept = !!wire.nextKept;
        } else if (host.planTaskEdit) {
          const patch = await host.planTaskEdit(base.source, itemRange,
            { kind: "status", status: done ? "done" : "open", today });
          if (!patch) return;
          patches = foldCompletion(patch, patch.nextLine, base.source);
        } else {
          return;
        }
        // The completion patch covers the whole line (and, on a
        // recurrence spawn, the next line after it): outside this
        // unit's content range, so it cannot go through transaction
        // steps. Write it directly at the base revision instead -
        // same revision check, same adopt tail.
        if (await this.commitPatches(patches, CONFLICT_TASK)) {
          if (done && !checked && spawned) {
            this.env.onStatus(t("tasks.doneSpawned", "Task done. Next occurrence added."));
          } else if (done && !checked) {
            this.env.onStatus(t("tasks.donePlain", "Task done."));
          } else {
            this.env.onStatus(kept ? nextKeptText() : t("tasks.reopened", "Task reopened."));
          }
        }
      } catch (error) {
        this.env.onStatus(errorMessage(error));
      }
    });
  }

  openCell(tools: CellTools | null): void {
    this.cell = tools;
    if (tools) this.collapse(1);
    this.env.changed();
  }

  /** Writes one table cell. */
  editCell(unit: Unit, row: number, column: number, value: string): Promise<void> {
    if (!this.env.canWrite) return Promise.resolve();
    return this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base) return;
      const current = this.tableAt(base.units, unit);
      const cell = current?.cells[row]?.[column];
      if (!current || !cell) {
        this.env.onStatus(CONFLICT_CELL);
        return;
      }
      if (decoder.decode(base.bytes.subarray(cell.start, cell.end)) === value) return;
      if (await this.commit([cellStep(base.bytes, current, cell, value)], CONFLICT_CELL)) {
        this.env.onStatus("Saved.");
      }
    }).then(() => undefined);
  }

  /** Writes a pasted block of cells as one undoable revision-checked edit. */
  editCells(unit: Unit, cells: { row: number; column: number; before: string; value: string }[]): Promise<boolean> {
    if (!this.env.canWrite || cells.length === 0) return Promise.resolve(false);
    return this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base) return false;
      const current = this.tableAt(base.units, unit);
      // What the cells held when they were chosen must still be there.
      const held = (cell: { row: number; column: number }) => {
        const found = current?.cells[cell.row]?.[cell.column];
        return found ? decoder.decode(base.bytes.subarray(found.start, found.end)) : "";
      };
      if (!current || cells.some((cell) => held(cell) !== cell.before)) {
        this.env.onStatus(CONFLICT_CELL);
        return false;
      }
      const shape = { rows: current.cells.length, columns: current.cells[0]?.length ?? 0 };
      if (cells.some((cell) => cell.row >= shape.rows || cell.column >= shape.columns)) {
        // A paste past the edge: the table grows, in the same one change.
        const { host } = this.env;
        const patch = await planExpandedTable(base.source, current, shape, cells.map(({ row, column, value }) => ({ at: { row, column }, value })),
          (source, range, edit) => host.planTableEdit(source, range, edit),
          async (source, start) => (await host.blocks(source)).find((found) => found.kind === "table" && found.start === start)?.cells ?? null);
        return !patch || this.commitPatches([patch], CONFLICT_CELL);
      }
      const steps: Step[] = [];
      for (const cell of cells) {
        const found = current.cells[cell.row]?.[cell.column];
        if (!found) {
          this.env.onStatus(CONFLICT_CELL);
          return false;
        }
        if (cell.before !== cell.value) steps.push(cellStep(base.bytes, current, found, cell.value));
      }
      if (!steps.length) return true;
      if (!await this.commit(steps, CONFLICT_CELL)) return false;
      this.env.onStatus("Saved.");
      return true;
    }).then((saved) => saved === true);
  }

  /**
   * The table a queued edit meant: the same bytes (hash), else the table at
   * the same start. A cell's own earlier save in this queue changed the
   * table's hash before the grid redrew, so a later queued edit still names
   * the old hash. A table that only moved is found by its hash; one that
   * changed and moved at once (an outside change) is not found, and the edit
   * is refused with a message instead.
   */
  private tableAt(units: Unit[], unit: Unit): Unit | null {
    const found = findUnit(units, unit.hash, unit.start)
      ?? units.find((candidate) => candidate.kind === "table" && candidate.start === unit.start);
    if (found) return found;
    // A node view can briefly carry the table's old offsets after an edit above
    // it; with exactly one table in the note the table is unambiguous.
    const tables = units.filter((candidate) => candidate.kind === "table");
    return tables.length === 1 ? tables[0]! : null;
  }

  /** Applies a core-planned table operation against the captured table. */
  planTable(unit: Unit, edit?: TableEdit): void {
    if (!this.env.canWrite) return;
    void this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base || !this.env.canWrite) return;
      const current = this.tableAt(base.units, unit);
      if (!current) {
        this.env.onStatus(t("grid.changed", "The table changed. Review the current cells and try again."));
        return;
      }
      const { host } = this.env;
      const range = { start: current.start, end: current.end };
      if (!edit) return;
      const patch = await host.planTableEdit(base.source, range, edit);
      const patches = patch ? [patch] : [];
      if (!patches.length) {
        this.env.onStatus(t("grid.unchanged", "The table is up to date."));
        return;
      }
      try {
        const note = await host.editNote({ path: base.path, revision: base.revision, patches });
        this.history.record(base.source, note.source, Date.now(), false, patches);
        await this.adopt(note);
        this.env.onStatus(t("editor.saved", "Saved."));
      } catch (error) {
        const result = error as { kind?: string; recovery_id?: string } | null;
        if (result?.kind === "conflict") {
          await this.adopt(await host.readNote(base.path));
          this.env.onStatus(t("grid.changed", "The table changed. Review the current cells and try again."));
        } else {
          if (result?.recovery_id) this.env.onRecovery(result.recovery_id);
          this.env.onStatus(errorMessage(error));
        }
      }
    });
  }

  /**
   * Writes one visual Mermaid operation through the same revision-checked
   * note edit every other core feature uses. Nothing but the planned patches
   * is written; a concurrent change reloads the note instead of overwriting.
   */
  mermaidEdit(index: number, operations: MermaidOperation[]): Promise<MermaidResult | undefined> {
    if (!this.env.canWrite) return Promise.resolve(undefined);
    return this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base || !this.env.canWrite) return undefined;
      try {
        const plan = await this.env.host.planMermaidEdit?.(base.source, index, operations);
        if (!plan?.changed || !plan.patches.length) {
          this.env.onStatus(t("mermaid.unchanged", "The diagram is up to date."));
          return null;
        }
        const note = await this.env.host.editNote({ path: base.path, revision: base.revision, patches: plan.patches });
        this.history.record(base.source, note.source, Date.now(), false, plan.patches);
        await this.adopt(note);
        this.env.onStatus(t("editor.saved", "Saved."));
        return null;
      } catch (error) {
        const changed = (error as { kind?: string })?.kind === "conflict";
        if (changed) await this.adopt(await this.env.host.readNote(base.path));
        const message = changed ? t("mermaid.changed", "The diagram changed elsewhere. The note was reloaded; review it.") : errorMessage(error);
        this.env.onStatus(message);
        return { message, changed };
      }
    });
  }

  /**
   * Applies a hand-edited fence body with a byte-minimal patch (CRLF kept).
   * `from` is the body the edit started from: a diagram that is different by
   * now is not overwritten.
   */
  mermaidApplySource(index: number, body: string, from: string): Promise<MermaidResult | undefined> {
    if (!this.env.canWrite) return Promise.resolve(undefined);
    return this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base || !this.env.canWrite) return undefined;
      try {
        const result = await this.env.host.mermaidModel?.(base.source);
        const fence = result?.fences.find((item) => item.index === index);
        if (!fence) throw new Error(t("mermaid.editorMissing", "The diagram could not be read."));
        const oldBody = decoder.decode(base.bytes.subarray(fence.body_start_byte, fence.body_end_byte));
        if (!sameText(oldBody, from)) {
          return { message: t("mermaid.changed", "The diagram changed elsewhere. The note was reloaded; review it."), changed: true };
        }
        const patch = mermaidSourcePatch(oldBody, fence.body_start_byte, fence.body_end_byte, body);
        if (!patch) {
          this.env.onStatus(t("mermaid.unchanged", "The diagram is up to date."));
          return null;
        }
        const note = await this.env.host.editNote({ path: base.path, revision: base.revision, patches: [patch] });
        this.history.record(base.source, note.source, Date.now(), false, [patch]);
        await this.adopt(note);
        this.env.onStatus(t("editor.saved", "Saved."));
        return null;
      } catch (error) {
        const changed = (error as { kind?: string })?.kind === "conflict";
        if (changed) await this.adopt(await this.env.host.readNote(base.path));
        const message = changed ? t("mermaid.changed", "The diagram changed elsewhere. The note was reloaded; review it.") : errorMessage(error);
        this.env.onStatus(message);
        return { message, changed };
      }
    });
  }

  /** Reads the note again after an outside write and refreshes the open diagram. */
  mermaidReload(): Promise<void> {
    return this.enqueue(async () => {
      await this.save();
      const path = this.base?.path;
      if (path) await this.adopt(await this.env.host.readNote(path));
    });
  }

  /** Adds or removes a table row or column. */
  structure(unit: Unit, op: TableOp): void {
    if (!this.env.canWrite) return;
    void this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base) return;
      const current = this.tableAt(base.units, unit);
      if (!current) {
        this.env.onStatus(CONFLICT_STRUCTURE);
        return;
      }
      const step = tableStep(base.bytes, current, op);
      if (!step) return;
      if (await this.commit([step], CONFLICT_STRUCTURE)) this.env.onStatus("Saved.");
    });
  }

  /** Adopt a note written by a shared part outside a Tiptap transaction. */
  adoptExternal(snapshot: Snapshot): void {
    void this.enqueue(async () => { await this.adopt(snapshot); });
  }

  /**
   * A property edit: the core plans the byte patch from the latest source,
   * after any open text edit; a stale revision is planned again on the latest
   * version (a property edit says what to set, not where).
   */
  editProperties(edit: PropertyEdit): Promise<boolean> {
    if (!this.env.canWrite) return Promise.resolve(false);
    return this.enqueue(async () => {
      await this.save();
      const { host } = this.env;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const latest = this.base;
        if (!latest) return false;
        let patch: Patch | null;
        try {
          patch = await host.planPropertyEdit(latest.source, edit);
        } catch (error) {
          this.env.onStatus(PROPERTY_ERRORS[(error as { code?: string })?.code ?? ""] ?? errorMessage(error));
          return false;
        }
        if (!patch) return true;
        try {
          const saved = await host.editNote({ path: latest.path, revision: latest.revision, patches: [patch] });
          await this.adopt(saved);
          if (saved.source !== latest.source) {
            this.history.record(latest.source, saved.source, Date.now(), false, [patch]);
          }
          this.env.onStatus("Saved.");
          return true;
        } catch (error) {
          const result = error as { kind?: string; recovery_id?: string } | null;
          if (result?.kind === "conflict") {
            await this.adopt(await host.readNote(latest.path));
            continue;
          }
          if (result?.kind === "recovery_required" && result.recovery_id) {
            this.env.onRecovery(result.recovery_id);
            this.env.onStatus(RECOVERY);
          } else {
            this.env.onStatus(errorMessage(error));
          }
          return false;
        }
      }
      this.env.onStatus("The note kept changing elsewhere, so the property was not saved. Try again.");
      return false;
    }).then((result) => result ?? false);
  }

  // ---- The caret at the end of the note --------------------------------------

  /** The empty paragraph at the end, when there is one; it is not written until text is typed. */
  private emptyEnd(): number {
    const index = this.entries.length - 1;
    const last = this.editor.state.doc.lastChild;
    return index >= 0 && this.entries[index].kind === "text" && last?.attrs.kind === "paragraph" && !last.content.size ? index : -1;
  }

  hasPending(): boolean {
    return this.emptyEnd() >= 0;
  }

  /** A click inside the editor's box, below its last block. */
  private clickBelowLast(event: MouseEvent): boolean {
    if (!this.env.canWrite) return false;
    const last = this.editor.view.dom.lastElementChild;
    if (!last || event.clientY <= last.getBoundingClientRect().bottom + 2) return false;
    this.placeCaretAtEnd();
    return true;
  }

  /** The caret in an empty paragraph at the end of the note. */
  private placeCaretAtEnd(): void {
    if (this.emptyEnd() < 0) {
      const { state } = this.editor;
      const tr = state.tr;
      this.insertAt(tr, this.entries.length, PARAGRAPH, "");
      this.caret(tr, tr.doc.childCount - 1, 0);
      this.local(tr);
    }
    // A click's own default action (mousedown focusing the scroll container)
    // runs after this handler and would take the focus back, so the caret is
    // placed after it and once more on the next frame.
    queueMicrotask(() => this.focusEnd());
    requestAnimationFrame(() => {
      if (!this.editor.isDestroyed && !this.editor.view.hasFocus() && this.focusStillWanted()) this.focusEnd();
    });
  }

  /** The blocks the last two taps of a finger hit, the newer one last; null for a mouse. */
  private tapped: [Element | null, Element | null] = [null, null];

  /**
   * The note scrolls after a tap, so another block can come under the finger. The browser takes a
   * quick second tap there for a double tap: it would select a word and open the menu with Cut
   * under the next tap. Two taps on two blocks are two taps: the caret goes to the second.
   */
  private tapElsewhere(view: EditorView, event: MouseEvent): boolean {
    // Beside a table ProseMirror sets the caret itself, and where it was there already it tells the page only
    // a moment later: a letter typed in between would go nowhere.
    queueMicrotask(() => { if (!this.editor.isDestroyed && view.hasFocus() && !getSelection()?.rangeCount) view.focus(); });
    const [first, second] = this.tapped;
    if (event.detail < 2 || !first || !second || first === second) return false;
    if (event.target instanceof Element && event.target.closest("button, a, input, textarea, select, .block-controls")) return false;
    const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
    if (!at) return false;
    event.preventDefault();
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at.pos), -1)));
    view.focus();
    return true;
  }

  /**
   * Clicks below the last block (React pointerdown on the preview shell).
   * A click below the last node lands on the .ProseMirror element itself or
   * its padding, so targets inside the editor are NOT excluded here; only
   * clicks on buttons, links, task boxes or the lost banner keep their own
   * behaviour.
   */
  clickBelow(event: { clientY: number; target: EventTarget | null }): void {
    const target = event.target;
    if (!(target instanceof Element) || !this.env.canWrite) return;
    // Only a press on empty space below the text adds a paragraph: never one
    // on a control under the note (the properties fold, the phone format
    // bar, a comment), which would shift the control away mid-tap.
    if (target.closest("button, a[href], input, select, textarea, label, details, [role=button], [role=dialog], [role=toolbar], .banner, .block-controls, .block-source, .format-stack, .comment-rail, .comment-markers")) return;
    const last = this.editor.view.dom.lastElementChild;
    if (!last || event.clientY <= last.getBoundingClientRect().bottom + 2) return;
    this.placeCaretAtEnd();
  }

  /**
   * A deferred focus retry may only re-assert the caret while the user has not
   * claimed focus elsewhere. Opening a control (View options, a dialog) right
   * after a note loads otherwise gets its focus stolen a frame later; that
   * control's blur handler then closes the menu the user just opened.
   */
  private focusStillWanted(): boolean {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return true;
    // Only a control that closes on blur must keep focus once the user has
    // opened it (the View options details, a dialog, the slash menu). Focus
    // on a navigation button is fine to take: opening that note is exactly
    // when the caret must be ready for typing.
    return !active.closest("details[open], dialog[open], [role='dialog'][open], .slash-menu");
  }

  /**
   * On a phone focus brings up the keyboard over half the note, so opening a
   * note that has text leaves it alone; a tap starts writing. A note that is
   * empty, or only has its title, is there to be written, except in a tab
   * (Daily), where the keyboard would cover the way to the other tabs.
   */
  private readsFirst(): boolean {
    return window.matchMedia("(max-width: 820px)").matches
      && (this.entries.length > 2 || !!this.editor.view.dom.closest(".phone-tab"));
  }

  /**
   * The caret in the empty last paragraph and the focus in the editor, both
   * at once. editor.commands.focus() must not be used here: Tiptap focuses
   * inside requestAnimationFrame, and every key that arrives before that frame
   * (a note typed into the moment it opens, on a busy machine) goes to no
   * element and is lost.
   */
  private focusEnd(opened = false): void {
    const index = this.emptyEnd();
    if (index < 0 || this.editor.isDestroyed) return;
    const { view } = this.editor;
    const target = offsetOf(view.state.doc, index) + 1;
    if (view.state.selection.from !== target || !view.state.selection.empty) {
      const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc, target)).setMeta("frostflake", "local");
      view.dispatch(opened ? tr : tr.scrollIntoView());
    }
    // A note opens at its top, with its picture in sight; the first key goes to the caret.
    if (opened) view.dom.focus({ preventScroll: true });
    view.focus();
  }

  focusReopenedNote(revision: string): void {
    if (this.base?.revision === revision && isEmptyDocumentUnits(this.base.units)) this.readyCaret();
  }

  /** A note just opened: its last, empty paragraph takes the first keystroke. */
  private readyCaret(): void {
    if (!this.env.canWrite) return;
    if (this.env.startIn === "never") {
      // The place to go on is ready all the same, for whoever comes here by a key.
      const index = this.emptyEnd();
      if (index < 0 || this.editor.isDestroyed || this.editor.view.hasFocus()) return;
      const { state, view } = this.editor;
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, offsetOf(state.doc, index) + 1)).setMeta("frostflake", "local").setMeta("addToHistory", false));
      return;
    }
    const ready = () => {
      if (!this.editor.isDestroyed && this.emptyEnd() >= 0 && !this.editor.view.hasFocus() && this.focusStillWanted()
        && (this.env.startIn === "always" || !this.readsFirst())) this.focusEnd(true);
    };
    ready();
    // The view may not be on the page yet.
    if (!this.editor.view.hasFocus()) requestAnimationFrame(ready);
  }

  // ---- Undo/redo (slice 5) ---------------------------------------------------

  /**
   * Undoes the last saved edit, or redoes the last undone one, as one atomic
   * byte-patch edit; the open edits are saved first. When an outside change
   * altered the bytes the step would replace, it REFUSES with a status message
   * and the step stays on the stack: nothing is overwritten. The caret goes to
   * the end of what changed; keys typed meanwhile wait for it.
   */
  private step(back: boolean): boolean {
    if (!this.editor.isEditable || this.composing || this.editor.view.composing) return false;
    const refused = back ? "The note changed elsewhere, so undo was refused. Your text is unchanged."
      : "The note changed elsewhere, so redo was refused. Your text is unchanged.";
    void this.holding(this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base || !(back ? this.history.canUndo() : this.history.canRedo())) {
        this.env.onStatus(back ? "Nothing to undo yet." : "Nothing to redo yet.");
        return;
      }
      if (!(back ? this.history.checkUndo(base.source) : this.history.checkRedo(base.source)).ok) {
        this.env.onStatus(refused);
        return;
      }
      // Read after the check, which moves the step to where its text is now.
      const entry = (back ? this.history.peekUndo() : this.history.peekRedo())!;
      try {
        const patches = back ? entry.inverse : entry.forward;
        const saved = await this.env.host.editNote({ path: base.path, revision: base.revision, patches });
        if (back) { this.history.popUndo(); this.history.pushRedo(entry); } else { this.history.popRedo(); this.history.pushUndo(entry); }
        const before = patches.slice(0, -1).reduce((sum, patch) => sum + encoder.encode(patch.replacement).length - (patch.endByte - patch.startByte), 0);
        const last = patches[patches.length - 1];
        await this.adopt(saved, { restoreByte: last && last.startByte + before + encoder.encode(last.replacement).length });
        this.env.onStatus(back ? "Undone." : "Redone.");
      } catch (error) {
        const kind = (error as { kind?: string } | null)?.kind;
        this.env.onStatus(kind === "conflict" || kind === "recovery_required" ? refused : errorMessage(error));
      }
    }));
    return true;
  }

  undo(): boolean { return this.step(true); }
  redo(): boolean { return this.step(false); }

  // ---- Blocks ----------------------------------------------------------------

  /** Runs a change of the entries now, and again on the saved maps when a save is under way. `mapped`: whose maps it sets. */
  private change(op: () => void, ...mapped: (Entry | null)[]): void {
    op();
    this.log?.push({ op, mapped });
  }

  /** Applies an edit of this module's own: numbers the lists, saves, and draws. `now` saves at once, as its own undo step. */
  private local(tr: Transaction, now = false): void {
    if (tr.docChanged) {
      this.number(tr);
      this.scheduleSave();
    }
    this.editor.view.dispatch(tr.setMeta("frostflake", "local").scrollIntoView());
    if (tr.docChanged) {
      this.writeDraftSoon();
      this.paintHighlight();
    }
    this.updateMenu();
    this.env.changed();
    if (now && tr.docChanged) void this.flush();
  }

  /** #12: numbering is display-only; the bytes keep the numbers the user typed. */
  private numbers(items: Item[]): string[] {
    const units: Pick<Unit, "kind" | "level" | "ordered">[] = [];
    const raw: string[] = [];
    const at = items.map(({ entry, node }, i) => {
      const before = items[i - 1]?.entry.unit;
      // A blank line in the note starts the count anew.
      if (before && entry.unit && before.end < entry.unit.start) raw[units.push({ kind: "blank", level: 0, ordered: false }) - 1] = "";
      if (entry.kind === "atom" && entry.unit?.vaultTask && this.base) {
        raw[units.length] = /^\s*(\d+[.)]|[-*+])/.exec(visibleOf(this.base.bytes, entry.unit.start, entry.unit.content_start))?.[1] ?? "-";
        return units.push(entry.unit) - 1;
      }
      raw[units.length] = String(node.attrs.marker ?? "");
      return units.push({ kind: node.attrs.kind, level: node.attrs.level ?? 0, ordered: !!node.attrs.ordered }) - 1;
    });
    const shown = displayMarkers(units as Unit[], raw);
    return at.map((i) => shown[i]);
  }

  private number(tr: Transaction): void {
    const nodes = childrenOf(tr.doc);
    const shown = this.numbers(nodes.map((node, i) => ({ entry: this.entries[i], node })));
    let pos = 0;
    nodes.forEach((node, i) => {
      if (node.attrs.kind === "list_item" && node.attrs.displayMarker !== shown[i]) tr.setNodeAttribute(pos, "displayMarker", shown[i]);
      pos += node.nodeSize;
    });
  }

  /** The Markdown in front of the text of the block at `index`. */
  private leadOf(index: number): string {
    const entry = this.entries[index];
    if (entry.lead !== null) return entry.lead;
    if (entry.unit && this.base) return visibleRaw(this.base.bytes, entry.unit.start, entry.unit.content_start);
    return leadFor(attrsOf(this.editor.state.doc.child(index)));
  }

  private retype(tr: Transaction, index: number, attrs: BlockAttrs, lead: string): void {
    const entry = this.entries[index];
    tr.setNodeMarkup(offsetOf(tr.doc, index), null, { ...attrs, displayMarker: "" });
    this.change(() => { entry.lead = lead; });
  }

  /** The items under the list item at `index` move out with it when it leaves the list. */
  private outdentChildren(tr: Transaction, index: number, next: BlockAttrs): void {
    const { doc } = tr;
    const own = doc.child(index).attrs;
    if (own.kind !== "list_item" || next.kind === "list_item") return;
    let cut = -1;
    for (let i = index + 1; i < doc.childCount; i += 1) {
      const { kind, level } = doc.child(i).attrs;
      if ((kind !== "list_item" && kind !== "list_paragraph") || level <= own.level) break;
      if (cut < 0) cut = level - (kind === "list_item" ? own.level : level);
      if (cut > 0) this.reindent(tr, i, (lead) => cutColumns(lead, cut));
    }
  }

  /**
   * The document with the task panels among `first..last`, and those under them,
   * as the lines they are, for a change of those lines. Saved, they are panels again.
   */
  private lines(first: number, last: number): Transaction {
    const { state } = this.editor;
    const tr = state.tr;
    const { base } = this;
    if (!base) return tr;
    const levels = this.entries.slice(first, last + 1).flatMap(({ unit }) => unit?.kind === "list_item" ? unit.level : []);
    for (let i = first; i < this.entries.length; i += 1) {
      const entry = this.entries[i];
      if (i > last && !(entry.unit && /^list_/.test(entry.unit.kind) && entry.unit.level > Math.min(...levels))) break;
      const made = entry.kind === "atom" && entry.unit?.vaultTask ? this.build(entry.unit, base.bytes, true) : null;
      if (!made) continue;
      const pos = offsetOf(tr.doc, i);
      tr.replaceWith(pos, pos + tr.doc.child(i).nodeSize, made.node);
      // The same entry goes on, so that a save under way still finds its block.
      Object.assign(entry, { kind: "text", map: made.entry.map, base: made.entry.base });
    }
    if (tr.docChanged && state.selection instanceof BlockSelection) {
      tr.setSelection(new BlockSelection(tr.doc, state.selection.anchorBlock, state.selection.headBlock));
    }
    return tr;
  }

  private reindent(tr: Transaction, index: number, by: (lead: string) => string): void {
    const attrs = attrsOf(tr.doc.child(index));
    const lead = by(this.leadOf(index));
    this.retype(tr, index, { ...attrs, level: columns(lead) }, lead);
  }

  /** Removes the blocks `first..last`; what stands around them stays as it is. */
  private take(tr: Transaction, first: number, last: number): void {
    tr.delete(offsetOf(tr.doc, first), offsetOf(tr.doc, last + 1));
    this.entries.splice(first, last - first + 1);
  }

  /** A new block in the document, in front of the one at `index`. */
  private insertAt(tr: Transaction, index: number, attrs: BlockAttrs, lead: string, content?: Fragment): Entry {
    const entry = newEntry("text", lead);
    tr.insert(offsetOf(tr.doc, index), this.editor.schema.nodes.textUnit.create({ ...attrs }, content));
    this.entries.splice(index, 0, entry);
    return entry;
  }

  private caret(tr: Transaction, index: number, offset: number): void {
    const node = tr.doc.maybeChild(index);
    if (!node) return;
    const pos = offsetOf(tr.doc, index);
    tr.setSelection(node.isTextblock ? TextSelection.create(tr.doc, pos + 1 + Math.min(offset, node.content.size))
      : new BlockSelection(tr.doc, index, index));
  }

  /**
   * Where the text starts: after the note's title, the level-1 heading it opens
   * with. The title is typed in like any text, but it is no block among others:
   * selecting, moving and deleting blocks all begin below it.
   */
  bodyStart({ firstChild: first } = this.editor.state.doc): number {
    return !this.env.host.cardOnly && first?.attrs.kind === "heading" && first.attrs.level === 1 ? 1 : 0;
  }

  /** The note opened with a title that says only the day the view already says. */
  private dayTitle = false;

  /** Whether the title is left out of the page; it stays in the note. One that is being written is never taken away. */
  titleHidden(doc = this.editor.state.doc): boolean {
    return this.dayTitle && !!this.env.day && this.bodyStart(doc) === 1 && saysOnlyDay(doc.firstChild!.textContent, this.env.day);
  }

  private selectBlocks(first: number, last: number): void {
    const { state, view } = this.editor;
    const start = this.bodyStart();
    if (state.doc.childCount <= start) return;
    first = Math.max(first, start);
    last = Math.max(last, start);
    view.dispatch(state.tr.setSelection(new BlockSelection(state.doc, first, last)).setMeta("frostflake", "local").scrollIntoView());
  }

  /** Deletes what is selected; `typing` leaves an empty block to go on in. */
  private deleteSelection(typing = false): void {
    const { state } = this.editor;
    const { selection } = state;
    if (!(selection instanceof BlockSelection)) {
      this.local(state.tr.deleteSelection());
      return;
    }
    const { first, last } = selection;
    const start = this.bodyStart();
    const tr = state.tr;
    this.take(tr, first, last);
    const next = tr.doc.maybeChild(first);
    if (typing || !next?.isTextblock) {
      if (!typing && first > start && tr.doc.child(first - 1).isTextblock) {
        this.caret(tr, first - 1, tr.doc.child(first - 1).content.size);
      } else {
        this.insertAt(tr, first, PARAGRAPH, "").place = !typing;
        this.caret(tr, first, 0);
      }
    } else this.caret(tr, first, 0);
    this.local(tr, !typing);
  }

  private typeOver(text: string): void {
    this.deleteSelection(true);
    const { state } = this.editor;
    this.local(state.tr.insertText(text));
  }

  /** The selected blocks, or the one with the caret. */
  private range(): { first: number; last: number } {
    const { selection } = this.editor.state;
    if (selection instanceof BlockSelection) return { first: selection.first, last: selection.last };
    const index = selection.$from.index(0);
    return { first: index, last: index };
  }

  /** The block numbers a command on `unit` means: all selected ones when it is among them. */
  private rangeOf(unit: BlockId): { first: number; last: number } | null {
    const index = this.entries.findIndex((entry) => entry.unit && entry.unit.start === unit.start && entry.unit.hash === unit.hash);
    if (index < 0) return null;
    const { selection } = this.editor.state;
    if (selection instanceof BlockSelection && index >= selection.first && index <= selection.last) return { first: selection.first, last: selection.last };
    return { first: index, last: index };
  }

  /** Whether the block of `unit` is one of several selected ones. */
  selectedWith(unit: BlockId): boolean {
    const range = this.rangeOf(unit);
    return !!range && range.last > range.first;
  }

  /** A command from a block's menu, its handle, or the phone's bar. */
  editBlockStructure(plan: BlockPlan): void {
    if (!this.env.canWrite) return;
    const range = this.rangeOf(plan.op === "transform" ? plan.unit : plan.units[0]);
    const start = this.bodyStart();
    if (!range || (plan.op !== "transform" && range.first < start)) return;
    if (plan.op === "transform") this.transform(range, plan.kind);
    else if (plan.op === "delete") this.removeRange(range);
    else if (plan.op === "duplicate") this.plan(() => ({ op: "duplicate", units: this.unitsIn(range) }));
    else if (this.movesTo(plan.units[0], plan.before)) {
      const before = this.entries[this.indexOf(plan.before)];
      const moved = this.entries.slice(range.first, range.last + 1);
      this.plan(() => ({ op: "move", units: moved.flatMap((entry) => entry.unit ?? []), before: before?.unit ?? null }));
    }
  }

  /** The place of a block, or past the last one for none. */
  private indexOf(unit: BlockId | null): number {
    const at = unit ? this.entries.findIndex((entry) => entry.unit?.start === unit.start && entry.unit.hash === unit.hash) : -1;
    return at < 0 ? this.entries.length : at;
  }

  /** Whether moving `unit`, and what is selected with it, in front of `before` (null: to the end) changes anything. */
  movesTo(unit: BlockId, before: BlockId | null): boolean {
    const range = this.rangeOf(unit);
    if (!range || range.first < this.bodyStart()) return false;
    const at = this.indexOf(before);
    if (at < this.bodyStart()) return false;
    // Between the selected blocks there is nowhere to go to, and the empty place to type at the end is no block to pass.
    return at < range.first || this.entries.slice(range.last + 1, at).some((entry) => entry.unit);
  }

  private removeRange(range: { first: number; last: number }): void {
    const { state } = this.editor;
    const start = this.bodyStart();
    if (range.last < start) return;
    const tr = state.tr;
    this.take(tr, Math.max(start, range.first), range.last);
    if (tr.doc.childCount <= start) this.insertAt(tr, start, PARAGRAPH, "");
    const near = Math.min(range.first, tr.doc.childCount - 1);
    if (state.selection instanceof BlockSelection) this.caret(tr, tr.doc.child(near).isTextblock ? near : Math.max(start, near - 1), 0);
    this.local(tr, true);
  }

  /** Duplicates or deletes the selected blocks, or the one with the caret. */
  actOnBlocks(action: "duplicate" | "delete"): void {
    if (!this.env.canWrite) return;
    const range = this.range();
    if (action === "delete") this.removeRange(range);
    else if (range.last >= this.bodyStart()) this.plan(() => ({ op: "duplicate", units: this.unitsIn(range) }));
  }

  /** How many whole blocks are selected. */
  chosen(): number {
    const { selection } = this.editor.state;
    return selection instanceof BlockSelection ? selection.last - selection.first + 1 : 0;
  }

  canMove({ first, last } = this.range()): { up: boolean; down: boolean } {
    const start = this.bodyStart();
    const written = first >= start && this.entries.slice(first, last + 1).some((entry) => entry.unit);
    return { up: written && this.entries.slice(start, first).some((entry) => entry.unit), down: written };
  }

  /** Whether the block at `index` is an empty line of the note: a paragraph with a hidden comment is none, nor is a place to type. */
  private isEmptyLine(index: number): boolean {
    const entry = this.entries[index];
    const node = this.editor.state.doc.maybeChild(index);
    return !!entry && !!node && !!this.base && !entry.place && entry.kind === "text" && isUnwritten(this.base.bytes, this.live(entry, node, this.base));
  }

  /** Makes an empty line under the block of `unit` and goes on in it. */
  addEmptyLine(unit: BlockId): void {
    const range = this.env.canWrite && this.rangeOf(unit);
    if (!range) return;
    const { tr } = this.editor.state;
    this.insertAt(tr, range.last + 1, PARAGRAPH, "");
    this.caret(tr, range.last + 1, 0);
    this.local(tr, true);
    this.editor.view.focus();
  }

  /** Whether nothing written stands under the block of `unit`, and what is selected with it. */
  isLast(unit: BlockId): boolean {
    const range = this.rangeOf(unit);
    return !!range && range.first >= this.bodyStart() && !this.entries.slice(range.last + 1).some((entry) => entry.unit);
  }

  /** Moves the block of `unit`, and what is selected with it, one step. */
  stepBlock(unit: BlockId, dir: 1 | -1): void {
    const range = this.rangeOf(unit);
    if (range) this.moveBlocks(dir, range);
  }

  /** Selecting whole blocks without a keyboard or a mouse. */
  choose(change: "start" | "more" | "less" | "end"): void {
    const { first, last } = this.range();
    if (change === "end") this.collapse(1);
    else if (change === "start") this.selectBlocks(first, last);
    else this.selectBlocks(first, Math.min(this.entries.length - 1, Math.max(first, last + (change === "more" ? 1 : -1))));
    this.env.changed();
  }

  private unitsIn({ first, last }: { first: number; last: number }): Unit[] {
    return this.entries.slice(first, last + 1).flatMap((entry) => entry.unit ?? []);
  }

  /**
   * Moves the selected blocks, or the one with the caret, past their neighbour:
   * a block or an empty line. The last block goes lower too, with an empty line above it.
   */
  moveBlocks(dir: 1 | -1, { first, last } = this.range()): boolean {
    if (!this.env.canWrite) return false;
    const start = this.bodyStart();
    if (first < start) return true;
    const isLast = !this.entries.slice(last + 1).some((entry) => entry.unit);
    const passes = dir < 0 ? first > start && this.isEmptyLine(first - 1)
      : isLast ? this.canMove({ first, last }).down : this.isEmptyLine(last + 1);
    if (passes) {
      // The empty line changes sides; under the last block there is none in the note.
      const { tr } = this.editor.state;
      if (dir < 0) {
        this.take(tr, first - 1, first - 1);
        if (!isLast) this.insertAt(tr, last, PARAGRAPH, "");
      } else {
        if (!isLast) this.take(tr, last + 1, last + 1);
        this.insertAt(tr, first, PARAGRAPH, "");
      }
      this.local(tr, true);
      return true;
    }
    const moved = this.entries.slice(first, last + 1);
    const rest = (dir < 0 ? this.entries.slice(start, first).reverse() : this.entries.slice(last + 1)).filter((entry) => entry.unit);
    if (!rest.length) return true;
    this.plan(() => ({ op: "move", units: moved.flatMap((entry) => entry.unit ?? []), before: (dir < 0 ? rest[0] : rest[1])?.unit ?? null }));
    return true;
  }

  /** Has the core plan a change of blocks once what is typed is saved. Keys wait for it. */
  private plan(request: () => BlockPlan): void {
    void this.holding(this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base || !this.env.canWrite) return;
      const id = ({ start, end, hash }: BlockId): BlockId => ({ start, end, hash });
      const plan = request();
      if (plan.op === "transform") plan.unit = id(plan.unit);
      else {
        if (!plan.units.length) return;
        plan.units = plan.units.map(id);
        if (plan.op === "move") plan.before = plan.before && id(plan.before);
      }
      const steps = await this.env.host.planBlock(base.source, plan);
      if (steps.length && await this.commit(steps, t("block.conflict", "This block changed elsewhere. Review the latest version and try again."))) {
        this.env.onStatus(t("editor.saved", "Saved."));
      }
    }));
  }

  /** Turns blocks into another kind; each keeps its text and its formatting. */
  private transform({ first, last }: { first: number; last: number }, kind: BlockKindTarget): void {
    const tr = this.lines(first, last);
    let number = 1;
    for (let i = first; i <= last; i += 1) {
      const entry = this.entries[i];
      const node = tr.doc.child(i);
      if (entry.kind === "atom") continue;
      // Among several blocks, the empty place to type is none of them.
      if (last > first && !entry.unit && !node.content.size && node.attrs.kind === "paragraph") continue;
      if (entry.kind === "code" || kind === "codeFence") {
        if (entry.kind === "code" && kind === "codeFence") continue;
        this.plan(() => entry.unit ? { op: "transform", unit: entry.unit, kind } : { op: "delete", units: [] });
        continue;
      }
      const own = attrsOf(node);
      let next = attrsFor(kind as TextTarget);
      if (next.kind === "list_item" && own.kind === "list_item") next = { ...next, level: own.level };
      if (next.ordered) next.marker = `${number}.`;
      number += 1;
      if (next.kind === own.kind && next.level === own.level && next.ordered === own.ordered && (next.checked === null) === (own.checked === null)) continue;
      this.outdentChildren(tr, i, next);
      this.retype(tr, i, next, leadFor(next));
    }
    if (tr.docChanged) this.local(tr, true);
  }

  // ---- Keys -----------------------------------------------------------------

  /** Keys typed while an undo or a move is on its way; they run on what it leaves. */
  private held: KeyboardEvent[] | null = null;

  private async holding<T>(job: Promise<T>): Promise<T> {
    const mine = this.held ? null : (this.held = []);
    if (mine) {
      const release = () => {
        if (this.held !== mine) return;
        this.held = null;
        window.clearTimeout(limit);
        if (!this.editor.isDestroyed) for (const event of mine) this.replay(event);
      };
      const limit = window.setTimeout(release, 4000);
      void job.then(release, release);
    }
    return job;
  }

  private holdKey(event: KeyboardEvent): boolean {
    if (!this.held || event.isComposing || event.key === "Unidentified" || event.key === "Process" || event.key === "Dead") return false;
    if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) return false;
    this.held.push(event);
    event.preventDefault();
    return true;
  }

  private replay(event: KeyboardEvent): void {
    if (this.held) { this.held.push(event); return; }
    const { view, state } = this.editor;
    const { selection } = state;
    const text = event.key.length === 1 && ((!event.ctrlKey && !event.metaKey) || event.getModifierState("AltGraph"));
    if (text) {
      if (!view.someProp("handleTextInput", (handle) => handle(view, selection.from, selection.to, event.key, () => state.tr))) {
        view.dispatch(state.tr.insertText(event.key));
      }
      return;
    }
    if (view.someProp("handleKeyDown", (handle) => handle(view, event))) return;
    const step = event.key === "ArrowLeft" || event.key === "Backspace" ? -1 : event.key === "ArrowRight" || event.key === "Delete" ? 1 : 0;
    if (!step || !(selection instanceof TextSelection)) return;
    const to = selection.empty ? Math.max(1, Math.min(state.doc.content.size - 1, selection.head + step)) : selection.head;
    if (event.key.startsWith("Arrow")) view.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(to), step)));
    else view.dispatch(state.tr.delete(Math.min(selection.anchor, to), Math.max(selection.anchor, to)));
  }

  /** The caret's block when the caret is in text, with nothing selected. */
  private caretAt(): { index: number; entry: Entry; node: PMNode; offset: number } | null {
    const { selection } = this.editor.state;
    if (!(selection instanceof TextSelection) || !selection.empty || selection.$from.depth !== 1) return null;
    const index = selection.$from.index(0);
    const entry = this.entries[index];
    return entry ? { index, entry, node: selection.$from.parent, offset: selection.$from.parentOffset } : null;
  }

  enter(): boolean {
    if (!this.editor.isEditable) return false;
    if (this.editor.state.selection instanceof BlockSelection) return this.goOnBelow();
    if (!this.editor.state.selection.empty) this.local(this.editor.state.tr.deleteSelection());
    const at = this.caretAt();
    if (!at) return false;
    const { index, entry, node, offset } = at;
    const { state } = this.editor;
    const ended = this.closed === entry && !node.content.size;
    this.closed = null;
    if (ended) return true;
    if (entry.kind === "code") {
      this.editor.view.dispatch(state.tr.insertText("\n").scrollIntoView());
      return true;
    }
    const attrs = attrsOf(node);
    const { text } = textAndMarks(node);
    const tr = state.tr;
    const rule = enterRule(attrs, text.slice(0, offset));
    if (rule || this.closeLines(tr, index, text, offset)) {
      if (rule) this.fromLine(tr, index, rule, node.content.cut(offset));
      this.local(tr, true);
      return true;
    }
    if (!node.content.size && attrs.kind === "list_item") {
      if (attrs.level > 0 && this.indentItems(tr, index, index, -1)) this.local(tr, true);
      else this.toParagraph(index);
      return true;
    }
    if (!node.content.size && attrs.kind === "quote") {
      this.toParagraph(index);
      return true;
    }
    if (offset === 0 && node.content.size) {
      // The text keeps its block; the new one goes above it.
      const above = attrs.kind === "list_item"
        ? { attrs: { ...attrs, checked: attrs.checked === null ? null : false }, lead: this.leadOf(index).replace(/\[[^\][]\]/, "[ ]") }
        : { attrs: PARAGRAPH, lead: "" };
      this.insertAt(tr, index, above.attrs, above.lead);
      this.caret(tr, index + 1, 0);
      this.local(tr, true);
      return true;
    }
    const end = offset === node.content.size;
    const next = attrs.kind === "list_item" ? nextItem(attrs, this.leadOf(index))
      : attrs.kind === "list_paragraph" || (attrs.kind === "quote" && !end) ? { attrs, lead: attrs.kind === "quote" ? "> " : this.leadOf(index) }
        : { attrs: PARAGRAPH, lead: "" };
    const start = offsetOf(state.doc, index) + 1;
    tr.delete(start + offset, start + node.content.size);
    const made = this.insertAt(tr, index + 1, next.attrs, next.lead, node.content.cut(offset));
    // Enter on the place to type makes that an empty line, and goes on below it.
    if (entry.place && !node.content.size) [entry.place, made.place] = [undefined, true];
    this.change(() => {
      const { map } = entry;
      if (!map) return;
      const cut = mapPosition(map, text, offset);
      if (!end) {
        made.map = sliceMap(map, cut, map.text.length);
        entry.map = sliceMap(map, 0, cut);
      }
    }, entry, made);
    this.caret(tr, index + 1, 0);
    if (state.storedMarks) tr.setStoredMarks(state.storedMarks);
    this.local(tr, true);
    return true;
  }

  /** Enter on selected blocks: the caret goes to the end of their text, or under a block that has none. */
  private goOnBelow(): boolean {
    const { state } = this.editor;
    const { last } = state.selection as BlockSelection;
    if (state.doc.child(last).isTextblock) return this.collapse(1);
    const tr = state.tr;
    const next = state.doc.maybeChild(last + 1);
    if (!next?.isTextblock || next.content.size) this.insertAt(tr, last + 1, PARAGRAPH, "").place = true;
    this.caret(tr, last + 1, 0);
    this.local(tr);
    return true;
  }

  /** A line break inside the block. */
  private softBreak(): boolean {
    const at = this.caretAt();
    if (!this.editor.isEditable) return false;
    if (!at || at.entry.kind !== "text" || at.node.attrs.kind === "heading") return this.enter();
    const { kind } = at.node.attrs;
    const indent = kind === "quote" ? "> " : kind === "list_item" ? " ".repeat(this.leadOf(at.index).replace(/\[[^\][]\]\s*$/, "").length)
      : kind === "list_paragraph" ? this.leadOf(at.index) : "";
    const { state } = this.editor;
    const br = this.editor.schema.nodes.inlineAtom.create({ node: { t: "br" }, raw: `  \n${indent}` });
    this.local(state.tr.replaceSelectionWith(br, false));
    return true;
  }

  /** ``` and --- typed on a line of their own become the block they stand for. */
  private fromLine(tr: Transaction, index: number, rule: EnterRule, rest: Fragment): void {
    const { schema } = this.editor;
    const start = offsetOf(tr.doc, index);
    const end = start + tr.doc.child(index).nodeSize;
    if (rule.type === "code") {
      const code = rest.textBetween(0, rest.size, "", "");
      const node = schema.nodes.codeUnit.create({ info: rule.info }, code ? [schema.text(code)] : []);
      tr.replaceWith(start, end, node);
      this.entries.splice(index, 1, newEntry("code", null));
      this.caret(tr, index, 0);
      return;
    }
    tr.replaceWith(start, end, [schema.nodes.atomUnit.create({ kind: "rule" }), schema.nodes.textUnit.create({ ...PARAGRAPH }, rest)]);
    this.entries.splice(index, 1, { ...newEntry("atom", null), raw: rule.raw }, { ...newEntry("text", ""), place: true });
    this.caret(tr, index + 1, 0);
  }

  /** The last line of a formula or a table typed line by line: the lines become that one block. */
  private closeLines(tr: Transaction, index: number, text: string, offset: number): boolean {
    if (offset !== text.length || !/^\$\$$|\|$/.test(text)) return false;
    let first = index;
    const isLine = (i: number) => this.entries[i]?.kind === "text" && tr.doc.child(i).attrs.kind === "paragraph";
    while (first > 0 && index - first < 200 && isLine(first - 1)) first -= 1;
    if (!isLine(index)) return false;
    const lines = Array.from({ length: index - first + 1 }, (_unused, i) => textAndMarks(tr.doc.child(first + i)).text);
    const rule = linesRule(lines);
    if (!rule || lines.slice(rule.from).some((line) => line.includes(ATOM))) return false;
    first += rule.from;
    tr.replaceWith(offsetOf(tr.doc, first), offsetOf(tr.doc, index + 1), this.editor.schema.nodes.atomUnit.create({ kind: atomKind(rule.raw), content: mathBlockOf(rule.raw) ?? "" }));
    this.entries.splice(first, index - first + 1, { ...newEntry("atom", null), raw: rule.raw });
    this.insertAt(tr, first + 1, PARAGRAPH, "").place = true;
    this.caret(tr, first + 1, 0);
    return true;
  }

  private toParagraph(index: number): void {
    const { state } = this.editor;
    const tr = this.lines(index, index);
    const { selection } = state;
    this.outdentChildren(tr, index, PARAGRAPH);
    this.retype(tr, index, PARAGRAPH, "");
    this.caret(tr, index, selection.$from.parentOffset);
    this.local(tr, true);
  }

  backspace(): boolean {
    if (!this.editor.isEditable) return false;
    const now = performance.now();
    const held = now - this.lastBackspace < HELD_MS;
    this.lastBackspace = now;
    const { state } = this.editor;
    if (state.selection instanceof BlockSelection) {
      this.deleteSelection();
      return true;
    }
    const at = this.caretAt();
    if (!at || at.offset > 0) return false;
    const { index, entry, node } = at;
    const undo = this.converted;
    if (undo && undo.entry === entry && undo.doc.eq(state.doc)) {
      // The shortcut was not meant: the characters stay as they were typed.
      this.converted = null;
      const tr = state.tr;
      this.retype(tr, index, undo.attrs, leadFor(undo.attrs));
      this.local(tr.insertText(undo.typed, tr.selection.from));
      return true;
    }
    if (entry.kind === "code") {
      if (node.content.size) return true;
      const tr = state.tr;
      this.take(tr, index, index);
      this.insertAt(tr, index, PARAGRAPH, "");
      this.caret(tr, index, 0);
      this.local(tr, true);
      return true;
    }
    const { kind, level } = node.attrs;
    if (kind === "list_item" && level > 0) {
      const tr = this.lines(index, index);
      if (this.indentItems(tr, index, index, -1)) { this.local(tr, true); return true; }
    }
    // The title keeps being the title until it is empty.
    if (index < this.bodyStart() && node.content.size) return true;
    if (kind !== "paragraph") {
      this.toParagraph(index);
      return true;
    }
    if (index === 0 || (index === 1 && this.titleHidden())) return true;
    // The title is the note's name: the text of the first line never joins it,
    // and a key that is held down to delete text stops before it.
    if (index === this.bodyStart() && (held || node.content.size)) return true;
    this.join(index - 1, index, true);
    return true;
  }

  deleteForward(): boolean {
    if (!this.editor.isEditable) return false;
    if (this.editor.state.selection instanceof BlockSelection) {
      this.deleteSelection();
      return true;
    }
    const at = this.caretAt();
    if (!at || at.offset < at.node.content.size) return false;
    // Text of the first line does not join the title, which is the name of the note.
    if (at.index + 1 === this.bodyStart() && this.editor.state.doc.child(at.index + 1)?.content.size) return true;
    if (at.index + 1 < this.entries.length) this.join(at.index, at.index + 1, false);
    return true;
  }

  /** Joins two neighbours. Next to a block without text of its own, that block is selected first: the next key removes it. */
  private join(first: number, second: number, back: boolean): void {
    const { state } = this.editor;
    const tr = state.tr;
    const [a, b] = [this.entries[first], this.entries[second]];
    const [one, two] = [state.doc.child(first), state.doc.child(second)];
    const empty = (entry: Entry, node: PMNode) => entry.kind === "text" && node.attrs.kind === "paragraph" && !node.content.size;
    if (empty(b, two) && back) {
      this.take(tr, second, second);
      this.caret(tr, first, one.content.size);
    } else if (empty(a, one)) {
      this.take(tr, first, first);
      this.caret(tr, first, 0);
    } else if (a.kind !== "text" || b.kind !== "text") {
      const other = back ? first : second;
      if (this.entries[other].kind === "code") this.caret(tr, other, back ? one.content.size : 0);
      else tr.setSelection(new BlockSelection(tr.doc, other, other));
    } else {
      this.outdentChildren(tr, second, PARAGRAPH);
      const texts = [textAndMarks(one).text, textAndMarks(two).text];
      const at = offsetOf(tr.doc, first) + 1 + one.content.size;
      this.take(tr, second, second);
      tr.insert(at, two.content);
      this.change(() => {
        const cut = a.map && mapPosition(a.map, texts[0], texts[0].length);
        a.map = joinMaps(a.map && sliceMap(a.map, 0, cut!), b.map);
      }, a, b);
      this.caret(tr, first, one.content.size);
    }
    this.local(tr, true);
  }

  /**
   * Tab / Shift+Tab: list items indent or outdent with their children; in a
   * code block Tab inserts the block's indentation. Elsewhere the key is kept
   * in the editor so focus never jumps out while typing.
   */
  tab(dir: 1 | -1): boolean {
    if (this.menu) return true;
    const { state, view } = this.editor;
    if (!this.editor.isEditable || !view.hasFocus()) return false;
    const { selection } = state;
    const { first, last } = this.range();
    if (!(selection instanceof BlockSelection) && selection.$from.parent.type.name === "codeUnit") {
      this.indentCode(dir);
      return true;
    }
    const tr = this.lines(first, last);
    if (this.indentItems(tr, first, last, dir) || tr.docChanged) this.local(tr, true);
    return true;
  }

  private indentCode(dir: 1 | -1): void {
    const { state, view } = this.editor;
    const { $from, $to, empty, from, to } = state.selection;
    const code = $from.parent.textContent;
    const unit = codeIndentUnit(code);
    const start = $from.start();
    const toOffset = $to.sameParent($from) ? $to.parentOffset : $from.parentOffset;
    // Every line the selection touches (or the caret's line).
    const lineStarts: number[] = [];
    let at = code.lastIndexOf("\n", $from.parentOffset - 1) + 1;
    while (at <= toOffset) {
      lineStarts.push(at);
      const next = code.indexOf("\n", at);
      if (next < 0 || next >= toOffset) break;
      at = next + 1;
    }
    const tr = state.tr;
    if (dir === 1 && empty) tr.insertText(unit, from, to);
    else for (const line of lineStarts.reverse()) {
      if (dir === 1) tr.insertText(unit, start + line);
      else {
        const cut = codeOutdent(code, line, unit);
        if (cut) tr.delete(start + line, start + line + cut);
      }
    }
    if (tr.docChanged) view.dispatch(tr);
  }

  /** Indents the list items among `first..last`, each with the items under it. */
  private indentItems(tr: Transaction, first: number, last: number, dir: 1 | -1): boolean {
    const inList = (i: number) => /^(?:list_|task$)/.test(String(tr.doc.maybeChild(i)?.attrs.kind ?? ""));
    let done = -1;
    let changed = false;
    for (let i = first; i <= last; i += 1) {
      if (tr.doc.child(i).attrs.kind !== "list_item" || i <= done) continue;
      let from = i;
      let to = i;
      while (from > 0 && inList(from - 1)) from -= 1;
      while (inList(to + 1)) to += 1;
      // The list as its lines, one for each block.
      const lines = Array.from({ length: to - from + 1 }, (_unused, k) => `${this.leadOf(from + k)}x`);
      const starts: number[] = [];
      lines.reduce((at, line) => { starts.push(at); return at + encoder.encode(line).length + 1; }, 0);
      const result = listIndent(lines.join("\n"), starts[i - from], dir);
      if (!result) continue;
      for (const patch of result.patches) {
        const index = from + starts.indexOf(patch.startByte);
        this.reindent(tr, index, (lead) => patch.replacement + lead.slice(patch.endByte - patch.startByte));
        done = Math.max(done, index);
      }
      changed = true;
    }
    return changed;
  }

  /** Ctrl+A: the text of the block first, then all blocks of the note. */
  selectAll(): boolean {
    const { state, view } = this.editor;
    const { selection, doc } = state;
    const { $from, $to } = selection;
    const start = $from.depth === 1 ? $from.start() : 0;
    if ($from.depth === 1 && $from.sameParent($to) && $from.parent.content.size
      && (selection.from > start || selection.to < $from.end())) {
      view.dispatch(state.tr.setSelection(TextSelection.create(doc, start, $from.end())).setMeta("frostflake", "local"));
    } else this.selectBlocks(0, doc.childCount - 1);
    return true;
  }

  /** From selected blocks back to a caret, at their start or end. */
  private collapse(side: 1 | -1): boolean {
    const { state, view } = this.editor;
    const { selection } = state;
    if (!(selection instanceof BlockSelection)) return false;
    const index = side < 0 ? selection.first : selection.last;
    const pos = offsetOf(state.doc, index);
    const node = state.doc.child(index);
    view.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(side < 0 ? pos : pos + node.nodeSize - (node.isTextblock ? 1 : 0)), side))
      .setMeta("frostflake", "local").scrollIntoView());
    return true;
  }

  private extend(dir: 1 | -1): boolean {
    const { state, view } = this.editor;
    const { selection } = state;
    if (!(selection instanceof BlockSelection)) return false;
    view.dispatch(state.tr.setSelection(new BlockSelection(state.doc, selection.anchorBlock, Math.max(this.bodyStart(), selection.headBlock + dir)))
      .setMeta("frostflake", "local").scrollIntoView());
    return true;
  }

  private arrow(dir: 1 | -1, vertical: boolean): boolean {
    if (vertical && this.menu) return this.moveMenu(dir);
    if (this.collapse(dir)) return true;
    // Below a last block that is code or drawn, down makes room to go on.
    const { state, view } = this.editor;
    const last = this.entries.length - 1;
    if (!vertical || dir < 0 || !this.editor.isEditable || !state.selection.empty || this.entries[last]?.kind === "text"
      || state.selection.$from.index(0) !== last || !view.endOfTextblock("down")) return false;
    this.placeCaretAtEnd();
    return true;
  }

  escape(): boolean {
    if (this.collapse(1)) return true;
    // Flush first, blur only after the save settles.
    void this.flush({ group: true }).finally(() => { if (!this.editor.isDestroyed) this.editor.view.dom.blur(); });
    return true;
  }

  // ---- Slash menu -----------------------------------------------------------

  /** Reads "/query" at the caret, or closes the card when it is not there. */
  updateMenu(): void {
    // A sheet is over the note: nothing is typed under it.
    if (this.menu?.sheet) return;
    const { state } = this.editor;
    const sel = state.selection;
    if (this.menu?.kind === "languages" || this.menu?.kind === "templates") {
      // A choice replaces "/query" up to the caret: once the caret is elsewhere it would take other text too.
      if (!sel.empty || sel.from !== this.menu.to) this.closeMenu();
      return;
    }
    if (!this.editor.isEditable || !(sel instanceof TextSelection) || !sel.empty
      || sel.$from.depth !== 1 || sel.$from.parent.type.name !== "textUnit") {
      this.closeMenu();
      return;
    }
    const before = sel.$from.parent.textBetween(0, sel.$from.parentOffset, "", ATOM);
    const found = slashQuery(before);
    const after = sel.$from.parent.textBetween(sel.$from.parentOffset, sel.$from.parent.content.size, "", ATOM);
    const mention = found ? null : linkQuery(before, after);
    if (!found && !mention) {
      this.closeMenu();
      return;
    }
    if (mention) {
      const finder = this.mentions ??= new PathFinder(this.env.host, { endings: [".md", ".canvas", ".artifact.html", ".excalidraw"] });
      const templates = this.shapes ??= this.templatePaths();
      void Promise.all([finder.find(mention.query), templates]).then(([other, shapes]) => {
        const menu = this.menu;
        const learned = shapes !== this.shapePaths;
        this.shapePaths = shapes;
        if (!other && !learned || menu?.kind !== "mentions" || finder !== this.mentions) return;
        const paths = linkable(finder.paths!, shapes);
        this.menu = { ...menu, paths, selected: firstMention(mentionRows(paths, menu.query, !!menu.canCreate), menu.query) };
        this.env.changed();
      }, () => { /* leave the menu empty */ });
      const mentioned = linkable(finder.paths ?? [], this.shapePaths);
      const from = sel.from - before.length + mention.from;
      const coords = this.editor.view.coordsAtPos(sel.from);
      const previous = this.menu;
      const same = previous?.kind === "mentions" && previous.from === from && previous.query === mention.query;
      this.menu = {
        kind: "mentions", paths: mentioned, from, to: sel.from + mention.closing, query: mention.query,
        canCreate: this.canCreateNotes(),
        selected: same ? previous.selected : firstMention(mentionRows(mentioned, mention.query, this.canCreateNotes()), mention.query),
        x: coords.left, y: coords.bottom + 6, lineTop: coords.top,
      };
      this.env.changed();
      return;
    }
    if (!found) { this.closeMenu(); return; }
    const from = sel.from - before.length + found.from;
    const coords = this.editor.view.coordsAtPos(sel.from);
    const x = coords.left;
    const y = coords.bottom + 6;
    const { host } = this.env;
    // The agents' names are read when the menu opens; it shows them as they come.
    if (!this.menu && host.aiFiles && !host.cardOnly) void import("./agent-choices").then(({ agentChoices }) => agentChoices(host)).then(({ cards, own }) => {
      if (setAgentItems(cards, own) && this.menu?.kind === "items") this.env.changed();
    }, () => undefined);
    const previous = this.menu;
    if (previous && previous.from === from && previous.query === found.query
      && previous.to === sel.from && previous.x === x && previous.y === y) return;
    const choices = filterItems(found.query, !this.env.host.cardOnly, this.env.variables);
    const length = choices.length;
    const sameQuery = previous?.from === from && previous.query === found.query;
    this.menu = {
      kind: "items", from, to: sel.from, query: found.query, cardOnly: !!this.env.host.cardOnly, variables: this.env.variables,
      selected: sameQuery ? Math.min(previous!.selected, Math.max(0, length - 1)) : 0, x, y, lineTop: coords.top,
    };
    this.env.changed();
  }

  /** The note moved under the card, or the room for it changed: the card goes with its line. */
  followMenu(): void {
    const { menu } = this;
    if (!menu || menu.sheet || this.editor.isDestroyed) return;
    const at = this.editor.view.coordsAtPos(Math.min(menu.to, this.editor.state.doc.content.size));
    this.menu = { ...menu, x: at.left, y: at.bottom + 6, lineTop: at.top };
    this.env.changed();
  }

  closeMenu(): boolean {
    if (!this.menu) return false;
    this.menu = null;
    this.env.changed();
    return true;
  }

  moveMenu(delta: number): boolean {
    const menu = this.menu;
    if (!menu) return false;
    const length = menu.kind === "items" ? filterItems(menu.query, !this.env.host.cardOnly, this.env.variables).length
      : menu.kind === "templates" ? (menu.templates ?? []).length
      : menu.kind === "bases" ? (menu.bases ?? []).length
      : menu.kind === "mentions" ? mentionRows(menu.paths ?? [], menu.query, !!menu.canCreate).length
        : filterLanguages(menu.query).length;
    if (length > 0) {
      this.menu = { ...menu, selected: moveIndex(menu.selected, delta, length) };
      this.env.changed();
    }
    return true;
  }

  hoverMenu(index: number): void {
    const menu = this.menu;
    if (menu && menu.selected !== index) {
      this.menu = { ...menu, selected: index };
      this.env.changed();
    }
  }

  /** `typed` is what was written in the phone's sheet, whose rows it narrowed. */
  pickMenu(index: number, typed?: string): void {
    if (!this.menu) return;
    this.menu = { ...this.menu, selected: index, ...(typed ? { query: typed } : {}) };
    this.chooseFromMenu();
  }

  removeLanguageChar(): boolean {
    const menu = this.menu;
    if (!menu || menu.kind !== "languages") return false;
    this.menu = { ...menu, query: menu.query.slice(0, -1), selected: 0 };
    this.env.changed();
    return true;
  }

  /** Enter: pick an item, or open the language picker for a code block. */
  private chooseFromMenu(): boolean {
    let menu = this.menu;
    if (!menu || !this.editor.isEditable) return false;
    const { state } = this.editor;
    const sel = state.selection;
    if (!(sel instanceof TextSelection) || !sel.empty || sel.$from.depth !== 1
      || sel.$from.parent.type.name !== "textUnit") return false;
    // What was typed may have been saved since the sheet opened: the caret says where it is now.
    if (menu.sheet) this.menu = menu = { ...menu, from: sel.from, to: sel.from };
    if (menu.kind === "templates") {
      if (this.env.host.cardOnly) { this.closeMenu(); return true; }
      const template = (menu.templates ?? [])[menu.selected];
      this.menu = null;
      // The template takes the place of the "/query" that asked for it.
      if (template) void this.insertTemplateAtCaret(template.path, TextSelection.create(state.doc, menu.from, menu.to));
      else this.env.changed();
      return true;
    }
    if (menu.kind === "bases") {
      if (this.env.host.cardOnly && !(menu.bases ?? [])[menu.selected]?.path) { this.closeMenu(); return true; }
      // Finding 7: a Base embeds like a drawing or canvas; "New base" creates
      // the file first (next to the note), then embeds it.
      const choice = (menu.bases ?? [])[menu.selected];
      const at = { from: menu.from, to: menu.to };
      this.menu = null;
      if (!choice) { this.env.changed(); return true; }
      if (choice.path) { this.insertMarkdownAt(baseEmbed(choice.path), at.from, at.to); return true; }
      const notePath = this.base?.path ?? "";
      const folder = notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "";
      void createNewBase(this.env.host, folder).then((made) => {
        this.env.onFilesImported?.();
        if (this.editor.isEditable) this.insertMarkdownAt(baseEmbed(made.path), at.from, at.to);
      }, (error) => {
        this.env.onStatus(errorMessage(error));
        this.env.changed();
      });
      return true;
    }
    if (menu.kind === "languages") {
      const language = filterLanguages(menu.query)[menu.selected];
      const code = SLASH_ITEMS.find((candidate) => candidate.id === "code");
      if (language && code) { this.menu = null; this.insertMarkdownAt(insertFor(code, language), menu.from, menu.to); }
      else this.closeMenu();
      return true;
    }
    if (menu.kind === "mentions") {
      const row = mentionRows(menu.paths ?? [], menu.query, !!menu.canCreate)[menu.selected];
      this.menu = null;
      if (!row) { this.env.changed(); return true; }
      if (row.path === null) { this.openCard("object", row.name, menu); return true; }
      const { doc } = this.editor.state;
      const { from, to } = menu;
      const write = (target: string) => { if (this.editor.state.doc.eq(doc)) this.noteLink(`[[${target}]]`, from, to); };
      // Every file is here already in all but the largest vaults: no wait then.
      if (this.mentions?.all) write(linkTarget(row.path, this.mentions.paths));
      else void linkTargetOf(this.env.host, row.path).then(write);
      return true;
    }
    const item = filterItems(menu.query, !this.env.host.cardOnly, this.env.variables)[menu.selected];
    if (this.env.host.cardOnly && item && CARD_WRITE_ITEMS.has(item.id)) { this.closeMenu(); return true; }
    if (!item) {
      this.closeMenu();
      return true;
    }
    if (item.id === "record") {
      this.closeMenu();
      this.editor.view.dispatch(state.tr.delete(menu.from, menu.to));
      this.recordSound();
      return true;
    }
    if (item.id === "upload" || item.id === "photo") {
      this.closeMenu();
      if (!this.env.canWrite || !this.env.host.importAttachment) return true;
      const view = this.editor.view;
      if (item.id === "photo" && phoneNative()) {
        view.dispatch(state.tr.delete(menu.from, menu.to));
        void this.takePhoto();
      } else {
        const doc = view.state.doc;
        const path = this.base?.path;
        void pickFiles(item.id === "photo").then((files) => {
          if (view.isDestroyed || this.base?.path !== path || !this.env.canWrite || !view.state.doc.eq(doc)) return;
          if (files.length && !files.some(copying)) void this.importFiles(view, files, menu.from, menu.to);
          else {
            view.dispatch(view.state.tr.delete(menu.from, menu.to));
            view.focus();
            // The command does not stay in the text for as long as a long file takes.
            if (files.length) void this.importFiles(view, files, menu.from, menu.from);
          }
        });
      }
      return true;
    }
    if (item.id === "date" || item.id === "symbol") { this.openCard(item.id, "", menu); return true; }
    if (item.id === "task-list") { this.openCard("tasks", "", menu); return true; }
    const day = itemDay(item.id, new Date());
    if (day) {
      this.menu = null;
      this.noteLink(`[[${day}]]`, menu.from, menu.to);
      return true;
    }
    if (item.id === "task") {
      this.menu = null;
      this.awaitingTask = true;
      this.editor.view.dispatch(state.tr.delete(menu.from, menu.to));
      this.env.changed();
      openTaskDialog({ insert: (line) => this.insertTask(line), closed: () => {
        if (!this.awaitingTask) return;
        this.awaitingTask = false;
        if (!this.editor.isDestroyed) void this.flush();
      } });
      return true;
    }
    if (item.id === ADD_AGENT) {
      this.editor.view.dispatch(state.tr.delete(menu.from, menu.to));
      this.menu = null;
      this.env.changed();
      openAi({ addAgent: true });
      return true;
    }
    if (item.group === "Agents" || item.group === "Variables") {
      this.menu = null;
      const tr = state.tr.insertText(item.insert, menu.from, menu.to);
      this.editor.view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(menu.to)))));
      this.env.changed();
      return true;
    }
    if (item.id === "code") {
      this.menu = { ...menu, kind: "languages", query: "", selected: 0 };
      this.env.changed();
      return true;
    }
    if (item.id === "drawing" || item.id === "canvas") {
      // The file is created first; the "/query" positions are captured now,
      // before the await, so a focus change cannot move the insertion.
      const at = { from: menu.from, to: menu.to };
      this.menu = null;
      const kind = item.id;
      void this.createBlockAsset(kind).then((path) => {
        if (path && this.editor.isEditable) this.insertMarkdownAt(`![[${path}]]`, at.from, at.to);
        if (path && kind === "drawing") void this.flush().then(() => this.env.onDrawingInserted?.(path));
        else this.env.changed();
      });
      return true;
    }
    if (item.id === "base") {
      void pathsOf(this.env.host, BASES).catch(() => [] as string[]).then((paths) => {
        if (!this.menu) return;
        this.menu = { ...this.menu, kind: "bases", query: "", selected: 0, cardOnly: !!this.env.host.cardOnly, bases: baseChoices(paths, "", !this.env.host.cardOnly) };
        this.env.changed();
      });
      return true;
    }
    if (item.id === "template") {
      // Second-level picker, like code languages: load the vault list, then
      // show it at the same card position.
      void this.loadTemplates().then((templates) => {
        if (!this.menu) return;
        this.menu = { ...this.menu, kind: "templates", query: "", selected: 0, cardOnly: !!this.env.host.cardOnly, templates };
        this.env.changed();
      });
      return true;
    }
    const at = this.mermaidIndexAt(sel.$from.index(0));
    this.insertMarkdownAt(insertFor(item), menu.from, menu.to);
    if (item.id === "mermaid") this.env.onMermaidInserted?.(at);
    if (item.id === "callout") void this.flush().then(() => {
      const unit = this.entries.slice(sel.$from.index(0)).find((entry) => entry.unit && entry.kind === "atom")?.unit;
      if (unit && this.base && visibleRaw(this.base.bytes, unit.start, unit.end).trimEnd() === insertFor(item)) this.env.onEditSource?.(unit);
    });
    if (item.id === "math") void this.flush().then(() => {
      const unit = this.entries.slice(sel.$from.index(0)).find((entry) => entry.unit && entry.kind === "atom")?.unit;
      if (unit && this.base && mathBlockOf(visibleRaw(this.base.bytes, unit.start, unit.end)) === "") this.env.onEditSource?.(unit);
    });
    return true;
  }

  /** The variable under a pointer event, where it stands in the text. */
  variableAt(event: Event): { from: number; to: number; token: string; at: Box } | null {
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>(".var-in-text") : null;
    if (!element || !this.env.variables) return null;
    const inside = this.editor.view.posAtDOM(element, 0);
    const $at = this.editor.state.doc.resolve(inside);
    const chip = variablesIn($at.parent, $at.start()).find(({ from, to }) => from <= inside && inside < to);
    return chip ? { ...chip, at: boxOf(element) } : null;
  }

  /** Puts a variable where the caret was, or in place of `chip`; an empty one takes it away. */
  writeVariable(token: string, chip?: { from: number; to: number; token: string }): void {
    if (!this.editor.isEditable) return;
    const { state, view } = this.editor;
    if (chip && state.doc.textBetween(chip.from, Math.min(chip.to, state.doc.content.size)) !== chip.token) return;
    let { from, to } = chip ?? state.selection;
    if (!chip && !state.doc.resolve(from).parent.isTextblock) from = to = Selection.atEnd(state.doc).from;
    const tr = token ? state.tr.insertText(token, from, to) : state.tr.delete(from, to);
    view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(from + token.length), -1)));
    view.focus();
  }

  private canCreateNotes(): boolean {
    const { host, canWrite } = this.env;
    return canWrite && !host.cardOnly && !!(host.createNote || (host.createObject && host.objectTypes));
  }

  /** The card that asks for a day or a new object; its link goes where the query stood. */
  card: (InsertCard & { at: number }) | null = null;
  private openCard(kind: InsertCard["kind"], name: string, menu: MenuState): void {
    this.menu = null;
    // The focus goes to the card: the place for the link must outlast that.
    this.awaitingTask = true;
    this.card = { kind, name, x: menu.x, y: menu.y, at: menu.from };
    this.editor.view.dispatch(this.editor.state.tr.delete(menu.from, menu.to));
    this.env.changed();
  }

  /**
   * The footnote button: beside a reference it goes to its text, on a text back to the reference. Anywhere else it
   * asks for the text of a new one; so it does for a reference that has none.
   */
  footnote(): void {
    const { state, view } = this.editor;
    const { selection } = state;
    if (!this.env.canWrite || !this.base) return;
    const place = t("footnotes.place", "Put the cursor in the text where the footnote belongs. Tables and code take none from here.");
    if (this.cell) { this.env.onStatus(place); return; }
    const chosen = selection instanceof NodeSelection ? selection.node : selection instanceof BlockSelection ? state.doc.maybeChild(selection.first) : null;
    if (chosen?.attrs.kind === "footnote_definition") {
      const drawn = view.nodeDOM(selection.from);
      const back = drawn instanceof Element ? drawn.querySelector(".footnote-backref") : null;
      if (!back || !jumpToFootnote(back, String(chosen.attrs.id), "reference")) this.env.onStatus(t("footnotes.unused", "Nothing in the note refers to this footnote."));
      return;
    }
    const near = [selection.$from.nodeAfter, selection.$to.nodeBefore].map((node) => node?.attrs.node as Inline | undefined).find((node) => node?.t === "footnote");
    // Without a text Markdown takes `[^1]` for plain words.
    const words = selection.$to.parent.isTextblock ? textAndMarks(selection.$to.parent).text.slice(0, selection.$to.parentOffset) : "";
    const id = near?.t === "footnote" ? near.id : /\[\^([^\]\s]+)\]$/.exec(words)?.[1] ?? "";
    if (id && hasFootnoteText(this.base.source, this.base.units, id)) {
      const reference = Array.from(view.dom.querySelectorAll(`[data-footnote-ref="${CSS.escape(id)}"]`))
        .find((one) => { const at = view.posAtDOM(one, 0); return at >= selection.from - 2 && at <= selection.to + 1; });
      jumpToFootnote(reference ?? view.dom, id, "text");
      return;
    }
    if (!this.inOneBlock(selection) || this.entries[selection.$from.index(0)]?.kind !== "text" || !selection.$from.parent.textContent.trim()) {
      this.env.onStatus(place);
      return;
    }
    const { left, bottom } = view.coordsAtPos(selection.to);
    this.askFootnote(id, "", { x: left, y: bottom });
  }
  private askFootnote(id: string, text: string, { x, y }: { x: number; y: number }): void {
    this.menu = null;
    this.awaitingTask = true;
    this.card = { kind: "footnote", name: text, id: id || nextFootnote(this.base?.source ?? ""), known: !!id, x, y, at: this.editor.state.selection.to };
    this.env.changed();
  }

  /** Writes a footnote as one step: its reference after the caret's place, and its text under the others. */
  private addFootnote(card: InsertCard, text: string): void {
    void this.enqueue(async () => {
      await this.save();
      const { base } = this;
      const { selection } = this.editor.state;
      if (!base || !this.env.canWrite) return false;
      const again = () => { this.askFootnote(card.known ? card.id! : "", text, card); return false; };
      const entry = this.entries[selection.$to.index(0)];
      const at = card.known ? null : entry?.kind === "text" && entry.map && selection.$to.depth === 1
        ? entry.map.right[mapPosition(entry.map, textAndMarks(selection.$to.parent).text, selection.$to.parentOffset)] : undefined;
      const id = card.known ? card.id! : nextFootnote(base.source);
      const nowhere = t("footnotes.nowhere", "A footnote cannot stand there, such as in code or a link. Nothing was written.");
      if (at === undefined || (at !== null && !Number.isInteger(at))) { this.env.onStatus(nowhere); return again(); }
      const { patches, caret } = planFootnote(base.source, base.units, at, id, text);
      const next = applyPatches(base.source, patches);
      if (!footnoteReads(next, await this.env.host.blocks(next), id)) { this.env.onStatus(nowhere); return again(); }
      const saved = await this.commitPatches(patches, t("footnotes.conflict", "The note changed elsewhere, so the footnote was not written. Try again."), caret ?? undefined);
      if (!saved) return again();
      this.env.onStatus(t("footnotes.added", "Footnote {id} added.", { id }));
      return true;
    });
  }

  /** A note was made from here: `@` and the file list know it at once. */
  noteCreated(): void {
    this.mentions = null;
    this.shapes = null;
    this.env.onFilesImported?.();
  }

  /** The card answered with a link, or was closed without one. */
  closeCard(raw: string | null): void {
    const { card } = this;
    if (!card) return;
    this.card = null;
    this.awaitingTask = false;
    this.env.changed();
    if (this.editor.isDestroyed) return;
    const { doc } = this.editor.state;
    const at = card.at <= doc.content.size && doc.resolve(card.at).depth === 1 ? card.at : this.editor.state.selection.from;
    if (raw && this.env.canWrite && card.kind === "footnote") this.addFootnote(card, raw);
    else if (raw && this.env.canWrite) {
      if (card.kind === "tasks") this.insertMarkdownAt(raw, at, at); else this.noteLink(raw, at, at);
      this.editor.view.dispatch(this.editor.state.tr.setSelection(Selection.near(this.editor.state.doc.resolve(at + 1), -1)).setMeta("frostflake", "local"));
    } else void this.flush();
    this.editor.view.focus();
  }

  /** How many diagrams the note holds above its `index`th block. */
  private mermaidIndexAt(index: number): number {
    const above = this.entries.slice(0, index).filter((entry) => entry.unit).at(-1)?.unit;
    return above ? mermaidFenceIndex(this.base?.source ?? "", above.end) : 0;
  }

  /**
   * Puts Markdown in the place of the typed "/query". Without one (All blocks)
   * it goes to the caret: into an empty line, or under the block with text.
   */
  private insertMarkdownAt(markdown: string, from: number, to: number): void {
    const { doc } = this.editor.state;
    if (from < 0 || to < from || to > doc.content.size) {
      this.env.changed();
      return;
    }
    this.menu = null;
    const caret = doc.resolve(to);
    if (from === to && caret.depth === 1 && caret.parentOffset > 0) {
      this.insertBlocks(pastedBlocks(markdown), caret.end(), caret.end(), "", true);
      this.editor.view.focus();
      return;
    }
    // A task's tag ends with the space the next word goes after.
    this.insertBlocks(pastedBlocks(markdown), from, to, /\S $/.test(markdown) && !/^(?:#+|[-*+]|\d+\.|>|- \[ \]) $/.test(markdown) ? " " : "");
    this.editor.view.focus();
  }

  /** Creates the file behind an Insert block item; the caller embeds the returned path. */
  private async createBlockAsset(kind: "drawing" | "canvas"): Promise<string | null> {
    const create = this.env.createEmbedAsset;
    if (!create) {
      this.env.onStatus(t("insert.assetUnavailable", "This app cannot create that file here."));
      return null;
    }
    try {
      return await create(kind);
    } catch (error) {
      this.env.onStatus(errorMessage(error));
      return null;
    }
  }

  /** Saves what is open and drops the editor (after the queue is empty). */
  dispose(): void {
    window.removeEventListener("pkm-import-paths", this.importPaths);
    window.removeEventListener("pkm-insert-template", this.insertTemplateEvent);
    window.clearTimeout(this.timer);
    if (this.base && this.env.canWrite && this.refuses()) this.keepOwn(this.base);
    void this.flush().then(() => this.editor.destroy());
  }
}

/** The empty lines a block ends with. */
const emptyEnd = (text: string): string => /(?:\n[ \t]*)*$/.exec(text)![0];

/** The Markdown an open block source stands for; a formula left as it was keeps its bytes. */
function blockSourceOf({ raw, value, math }: { raw: string; value: string; math?: boolean }): string {
  const was = visible(raw);
  // The empty lines under a block keep the next one apart from it.
  return !math ? value.trim() ? value + emptyEnd(was) : value : value === mathBody(was) ? was : withMathBody(was, value);
}

/** The raw text `start..end` of the note bytes (line endings kept). */
/** The link name of a note path: its file name without `.md`. */
function noteTitle(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

/** A fence's raw text with the info string on its opening line replaced. */
function withFenceInfo(raw: string, info: string, next: string): string {
  const eol = raw.search(/\r?\n/);
  const first = eol < 0 ? raw : raw.slice(0, eol);
  const at = first.indexOf(info.trim());
  if (at < 0) return raw;
  return first.slice(0, at) + next + first.slice(at + info.trim().length) + (eol < 0 ? "" : raw.slice(eol));
}

function visibleRaw(bytes: Uint8Array, start: number, end: number): string {
  return decoder.decode(bytes.subarray(start, end));
}

/** The document position for `byte` in a node's text (the first character whose map reaches it), or null. */
function positionAt(doc: PMNode, entries: Entry[], byte: number, bytes: Uint8Array): number | null {
  let offset = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    const node = doc.child(i);
    const entry = entries[i];
    if (entry && (entry.kind === "text" || entry.kind === "code") && entry.unit && entry.map) {
      const range = entry.kind === "code"
        ? fenceBody(bytes, entry.unit)
        : { start: entry.unit.content_start, end: entry.unit.content_end };
      if (range.start <= byte && byte <= range.end) {
        const map = entry.map;
        let q = map.text.length;
        for (let k = 0; k <= map.text.length; k += 1) {
          if (map.right[k] >= byte) {
            q = k;
            break;
          }
        }
        return offset + 1 + Math.min(q, node.content.size);
      }
    }
    offset += node.nodeSize;
  }
  return null;
}

/** The line a list item starts on: tasks are planned on lines, and an item can go on below its own. */
function firstLine(bytes: Uint8Array, unit: Unit): { start_byte: number; end_byte: number } {
  let end = bytes.indexOf(10, unit.start);
  if (end < 0) end = bytes.length;
  if (end > unit.start && bytes[end - 1] === 13) end -= 1;
  return { start_byte: unit.start, end_byte: end };
}

/** The document range that shows the bytes `start..end`: text to the character, other blocks whole. */
function rangeOfBytes(doc: PMNode, entries: Entry[], start: number, end: number, bytes: Uint8Array): { from: number; to: number } | null {
  let offset = 0;
  let found: { from: number; to: number } | null = null;
  let before: { from: number; to: number } | null = null;
  for (let i = 0; i < doc.childCount; i += 1) {
    const size = doc.child(i).nodeSize;
    const unit = entries[i]?.unit;
    if (unit && unit.start <= end && unit.end >= start && (unit.end > start || end === start)) {
      const inText = (byte: number) => positionAt(doc, entries, Math.min(unit.content_end, Math.max(unit.content_start, byte)), bytes);
      const from = inText(start), to = inText(end);
      const range = from !== null && to !== null && from > offset && to < offset + size ? { from, to } : { from: offset, to: offset + size };
      found = found ? { from: found.from, to: range.to } : range;
    } else if (unit && unit.end <= start) before = { from: offset + size, to: offset + size };
    offset += size;
  }
  return found ?? before;
}

/** The anchor's target among the rendered units: a heading or a block id, else the unit at a byte. */
function anchorTarget(root: HTMLElement, controller: NoteController, anchor: Anchor): HTMLElement | null {
  if (anchor.heading) {
    const key = headingKey(anchor.heading);
    return Array.from(root.querySelectorAll<HTMLElement>(".unit"))
      .find((block) => block.querySelector(".u-heading")
        && headingKey((block.querySelector(".u-heading") ?? block).textContent ?? "") === key) ?? null;
  }
  if (anchor.block) {
    const pattern = new RegExp(`\\^${anchor.block.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
    return Array.from(root.querySelectorAll<HTMLElement>(".unit"))
      .find((block) => pattern.test(block.textContent ?? "")) ?? null;
  }
  if (anchor.byte !== undefined) {
    const dom = controller.domAt(controller.indexAtByte(anchor.byte));
    if (!dom) return null;
    return dom.classList.contains("unit") ? dom : dom.querySelector<HTMLElement>(".unit") ?? dom;
  }
  return null;
}

/** The note editor: the Tiptap document, its writes, and the parts shared with the read-only views. */
/** The caret is laid out in one height, and drawn in that of its line. */
const CARET = 20;
/** A quiet 2 px caret that glides between positions instead of blinking harshly. */
function SmoothCaret({ editor, root }: { editor: Editor; root: React.RefObject<HTMLDivElement | null> }) {
  const [at, setAt] = useState<{ left: number; top: number; height: number } | null>(null);
  // A caret that has just moved starts its blink anew, lit: another name for the same animation does that.
  const turn = useRef({ place: "", odd: false });
  const place = at ? `${at.left} ${at.top}` : "";
  if (turn.current.place !== place) turn.current = { place, odd: !turn.current.odd };
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const view = editor.view;
      const box = root.current?.getBoundingClientRect();
      if (!box || !view.hasFocus() || !editor.state.selection.empty) { setAt(null); return; }
      const coords = view.coordsAtPos(editor.state.selection.head);
      // On a zoomed canvas the note is drawn at another size than it is laid out in.
      const zoom = box.width / (root.current!.offsetWidth || box.width) || 1;
      setAt({ left: (coords.left - box.left) / zoom, top: (coords.top - box.top) / zoom, height: Math.max(1, (coords.bottom - coords.top) / zoom) });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    editor.on("selectionUpdate", schedule);
    editor.on("transaction", schedule);
    editor.on("focus", schedule);
    editor.on("blur", schedule);
    // No scroll listener: the caret is placed relative to the editor root,
    // which scrolls with the text, so scrolling never moves it. Measuring on
    // every scroll frame forced a layout and a React render per frame.
    window.addEventListener("resize", schedule);
    // Something above the caret grew, such as an image or an agent's line, or the properties over the text.
    const grown = new ResizeObserver(schedule);
    grown.observe(editor.view.dom);
    if (root.current) grown.observe(root.current);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      grown.disconnect();
      editor.off("selectionUpdate", schedule);
      editor.off("transaction", schedule);
      editor.off("focus", schedule);
      editor.off("blur", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [editor, root]);
  if (!at) return null;
  return <span className={turn.current.odd ? "smooth-caret odd" : "smooth-caret"} aria-hidden="true"
    style={{ transform: `translate(${at.left}px, ${at.top}px) scaleY(${at.height / CARET})`, height: CARET }} />;
}

export default function RichEditor(props: PreviewProps) {
  const { settings } = useSettings();
  const daily = useDailySettings();
  const phone = useIsMobile();
  const { host, note, canWrite, vaultKey, onNote, onStatus, onRecovery, openPath, anchor, activation, onFilesImported, onAbandonedBlockDraft, taskRefresh, onOpenWorkbook } = props;
  const aiHere = useSyncExternalStore(subscribeChat, () => chatState().conversations.length > 0, () => false);
  const [version, setVersion] = useState(0);
  const blockMounted = useCallback(() => setVersion((value) => value + 1), []);
  /** Lost text belongs to one note; a different note must not inherit the banner. */
  const [lost, setLost] = useState<{ path: string; text: string } | null>(null);
  /** What a save refused to write, by the note it was typed in; it is in the store until it is copied or dismissed. */
  const refusals = refusedTexts(host, vaultKey);
  const refused = useSyncExternalStore(refusals.watch, () => refusals.of(note.path));
  useEffect(() => { void refusals.load(note.path); }, [refusals, note.path]);
  /** Both versions of a persistent conflict (WEX-01): mine held here, theirs on disk. */
  const [conflict, setConflict] = useState<{ mine: string; theirs: string } | null>(null);
  useEffect(() => {
    setLost(null);
    setConflict(null);
  }, [note.path]);
  const [properties, setProperties] = useState<Properties | null>(null);
  /** The note these properties were read from. */
  const [propertiesOf, setPropertiesOf] = useState<string | null>(null);
  const [objectTypes, setObjectTypes] = useState<import("./host").ObjectType[]>([]);
  const [propertyTypes, setPropertyTypes] = useState<Record<string, string>>({});
  const [propertyTypesRevision, setPropertyTypesRevision] = useState<string | null>(null);
  useEffect(() => {
    if (typeof host.objectTypes !== "function") return;
    let live = true;
    host.objectTypes().then((set) => { if (live) setObjectTypes(set.types); }, () => {});
    if (typeof host.listPropertyTypes === "function") {
      host.listPropertyTypes().then((result) => {
        if (!live) return;
        setPropertyTypes(result.types);
        setPropertyTypesRevision(result.revision);
      }, () => {});
    }
    return () => { live = false; };
  }, [host, note.path]);
  const noteTypeValue = properties?.properties?.find(([key]) => key === "type")?.[1];
  // A daily note shows its day and its dates where the file does not say them yet.
  const dailySettings = useDailySettings();
  const day = propertiesOf === null || host.cardOnly ? null : props.day ?? dayOfNote(propertiesOf, typeof noteTypeValue === "string" ? noteTypeValue : null, dailySettings);
  const [changedAt, setChangedAt] = useState<string | null>(null);
  useEffect(() => {
    setChangedAt(null);
    if (!day || !host.fileInfo) return;
    let live = true;
    host.fileInfo(note.path).then(({ modified }) => { if (live && modified) setChangedAt(localMoment(new Date(modified))); }, () => {});
    return () => { live = false; };
  }, [host, note.path, note.revision, day]);
  const declaredObjectType = typeof noteTypeValue === "string"
    ? objectTypes.find((type) => type.name === noteTypeValue) : undefined;
  const loadPaths = useCallback(async (asks: PathAsk[]) => (await findPaths(host, asks)).flatMap(({ paths }) => paths), [host]);
  const unknownObjectType = typeof noteTypeValue === "string" && objectTypes.length > 0 && !declaredObjectType
    ? noteTypeValue : null;
  const [comments, setComments] = useState<{ items: Comment[]; revision: string } | null>(null);
  const [commentError, setCommentError] = useState("");
  const [commentSelection, setCommentSelection] = useState<CommentSelection | null>(null);
  /** Phone: the comment whose margin marker opened the sheet (its start byte). */
  const [commentSheet, setCommentSheet] = useState<number | null>(null);
  // The rail uses the free margin; a narrow one takes a little from the text
  // column so the cards stay readable without moving the column itself.
  const commentSheetRef = useRef<HTMLDivElement>(null);
  // A sheet opened from a margin marker takes focus, so the keyboard (and
  // Escape) reaches it; one opened while composing leaves focus in the draft.
  useEffect(() => {
    if (commentSheet === null) return;
    const sheet = commentSheetRef.current;
    if (sheet && !sheet.contains(document.activeElement)) sheet.focus();
  }, [commentSheet]);
  const [blockDraft, setBlockDraft] = useState<{ unit: Unit; raw: string; value: string; math?: boolean } | null>(null);
  const pendingBlockSource = useRef(blockDraft);
  const sourceField = useRef<HTMLTextAreaElement>(null);
  pendingBlockSource.current = blockDraft;
  const [blockSaving, setBlockSaving] = useState(false);
  const [blockProblem, setBlockProblem] = useState(false);
  const [mermaidVisual, setMermaidVisual] = useState<{ index: number; before: number; pending: boolean } | null>(null);
  const blockWrite = useRef<Promise<boolean> | null>(null);
  const finishBlock = useRef<() => void>(() => {});
  const sourceTrigger = useRef<HTMLElement | null>(null);
  const [boxMenu, setBoxMenu] = useState<{ at: MenuPoint; mark: string; set: (mark: string) => void } | null>(null);
  /** The line where dragged blocks land, in the note's own box. */
  const [blockDrop, setBlockDrop] = useState<{ top: number; left: number; width: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** What kind of pointer went down last: the click it ends in does not say it everywhere. */
  const pressed = useRef("mouse");
  /** The last jump shown, so later redraws (after edits) do not jump again. */
  const jumped = useRef<number | null>(null);

  const store = useTaskStore();
  const templateType = props.objects?.types.find((type) => type.template === note.path || type.templates?.includes(note.path));
  /** A template of a folder notebook: a note in the folder its templates are in. */
  const plainTemplate = usePlainTemplate(host, props.objects ? null : note.path);
  const isTemplate = !!templateType || plainTemplate;
  const sample = useMemo(() => sampleNow(templateType?.name ?? t("note.one", "Note"), templateType ? placeholderTitle(templateType) : t("note.untitled", "Untitled note")), [templateType]);
  const [variableChip, setVariableChip] = useState<{ from: number; to: number; token: string; at: Box } | null>(null);
  const [variablePick, setVariablePick] = useState<Box | null>(null);
  const templateRefused = useRef(false);
  const env: Env = {
    variables: isTemplate ? sample : undefined,
    day: props.dayPage && props.day,
    startIn: props.dayPage?.startIn,
    onVariable: (chip) => { if (canWrite) setVariableChip(chip); },
    host, tasks: store, canWrite, vaultKey, onNote, onStatus, onRecovery, onFilesImported,
    onMermaidInserted: (index) => {
      // The save is async; wait for the fence to land before opening the
      // editor, so it reads the diagram the user just inserted.
      setMermaidVisual({ index, before: mermaidFenceIndex(base?.source ?? "", Infinity), pending: true });
    },
    onEditSource: (unit) => openBlockSource(unit),
    follow: (target, offers) => void follow(target, offers),
    onCheckboxMenu: (at, mark, set) => setBoxMenu({ at, mark, set }),
    onDrawingInserted: (path) => openPath(path),
    createEmbedAsset: async (kind) => {
      if (!canWrite) return null;
      if (kind === "drawing") {
        if (!host.createDrawing) throw { kind: "failed", code: "read_only", message: t("insert.drawingUnavailable", "This app cannot create drawings.") };
        const made = await createDrawing(host, settings.excalidrawFolder, drawingNameFor(note.path));
        fileEdited(host, made.path, true);
        onFilesImported?.();
        return made.path;
      }
      if (!host.importAttachment) throw { kind: "failed", code: "read_only", message: t("insert.canvasUnavailable", "This app cannot create a Canvas file.") };
      const made = await host.importAttachment({
        bytes: encoder.encode('{\n  "nodes": [],\n  "edges": []\n}\n'),
        name: "Blank canvas.canvas",
        notePath: note.path,
      });
      onFilesImported?.();
      return made.path;
    },
    lost: (text) => {
      templateRefused.current = true;
      // A bare Markdown marker is not the user's words: the old banner showed
      // "Your text was not saved: -" for a split multi-block edit.
      if (isMarkerOnlyLostText(text)) return;
      setLost((previous) => {
        // Never re-report text the banner already holds, and never let a
        // different note's banner survive a switch.
        const held = previous?.path === note.path ? previous.text : null;
        if (held === null) return { path: note.path, text };
        if (held.split("\n\n").includes(text)) return { path: note.path, text: held };
        const kept = held.split("\n\n").filter((part) => !text.split("\n\n").includes(part));
        const joined = [...kept, text].join("\n\n");
        return { path: note.path, text: joined === held ? held : joined };
      });
    },
    conflict: (mine, theirs) => { templateRefused.current = true; setConflict({ mine, theirs }); },
    clearConflict: () => setConflict(null),
    changed: () => setVersion((value) => value + 1),
    moved: () => startTransition(() => setVersion((value) => value + 1)),
  };
  const [controller] = useState(() => new NoteController(env));
  controller.env = env;
  useImperativeHandle(props.templateSave, () => async () => {
    if (conflict || blockDraft || controller.editor.view.composing) return false;
    // Flush reports refusals through the UI callbacks, even when its promise resolves.
    templateRefused.current = false;
    await controller.flush();
    return controller.base?.path === note.path && !templateRefused.current && !controller.hasUnsavedDraft();
  });
  // The vault's settings are read after the first note opens; what a task is may then change.
  const taskTag = store?.filter;
  const drawnTag = useRef(taskTag);
  useEffect(() => {
    if (drawnTag.current === taskTag) return;
    drawnTag.current = taskTag;
    controller.refreshTasks();
  }, [controller, taskTag]);
  const taskActions = useMemo(() => (taskTag === undefined ? null : new TaskActions(host, controller.taskWriter, taskTag)), [host, controller, taskTag]);
  // Where new tasks are objects, a line becomes one once it was written.
  const makesObjects = settings.newTasks === "object" && canWrite && !host.cardOnly && !!host.convertTask && !!taskActions;
  useLayoutEffect(() => {
    controller.tasksWritten = !makesObjects ? undefined : (tasks) => void (async () => {
      let past = 0;
      for (const task of tasks) {
        // What is under a task goes with it.
        if (task.start_byte < past) continue;
        if (await taskActions!.convert(task)) past = taskEnd(task);
      }
    })();
  });
  useEffect(() => () => { controller.tasksWritten = undefined; }, [controller]);
  // The types can arrive after the text: draw the template's words then.
  useEffect(() => {
    if (isTemplate && !controller.editor.isDestroyed) controller.editor.view.dispatch(controller.editor.state.tr.setMeta("frostflake", "local").setMeta("addToHistory", false));
  }, [controller, isTemplate]);
  const lastActivation = useRef(activation);
  useLayoutEffect(() => {
    if (activation !== lastActivation.current) {
      lastActivation.current = activation;
      controller.focusReopenedNote(note.revision);
    }
  }, [activation, controller, note.revision]);

  function finishBlockSource() {
    if (!blockDraft || blockWrite.current || !canWrite) return;
    setBlockSaving(true);
    setBlockProblem(false);
    const write = controller.editBlockSource(blockDraft.unit, blockDraft.raw, blockSourceOf(blockDraft));
    blockWrite.current = write;
    void write.then((ok) => {
      blockWrite.current = null;
      setBlockSaving(false);
      if (ok) { pendingBlockSource.current = null; setBlockDraft(null); }
      else setBlockProblem(true);
    });
  }

  finishBlock.current = finishBlockSource;

  const offerNote = useContext(OfferNote);
  /** Follows a wikilink as the core resolves it: by name, path, heading, or block. */
  async function follow(target: string, offers = true) {
    try {
      const found = await host.resolveLink(note.path, target);
      // A day that has no note yet gets one, in the place the daily notes go.
      const day = found ? null : dateLink(target.split("#")[0]);
      if (day && host.dailyNote && canWrite && !host.cardOnly) {
        openPath((await host.dailyNote(day, daily)).path);
        return;
      }
      if (!found && offers && offerNote) { offerNote(target, note.path, openPath); return; }
      if (!found) {
        onStatus(`No file named “${target.split("#")[0] || target}” yet.`);
        return;
      }
      openPath(found.path, { heading: found.heading, block: found.block });
    } catch (error) {
      onStatus(errorMessage(error));
    }
  }

  // Keeps the editor's editability and checkboxes in step with `canWrite`.
  useEffect(() => {
    controller.setWritable();
  }, [controller, canWrite]);

  // A pointer outside the card closes it without changing the typed text.
  useEffect(() => {
    if (!controller.menu || controller.menu.sheet) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest(".slash-menu")) controller.closeMenu();
    };
    let frame = 0;
    const follow = (event?: Event) => {
      if (event?.target instanceof Element && event.target.closest(".slash-menu")) return;
      frame ||= requestAnimationFrame(() => { frame = 0; controller.followMenu(); });
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("scroll", follow, { capture: true, passive: true });
    window.addEventListener("resize", follow);
    const keyboard = onKeyboard(() => follow());
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("scroll", follow, { capture: true });
      window.removeEventListener("resize", follow);
      keyboard();
    };
  }, [controller, controller.menu]);

  // The note changed (on load, or from outside): the editor follows it.
  // The follow's sync bumps the version through env.changed(), but a sync
  // that changes nothing (a fresh load whose document is already the built
  // one) may not: force one render after it settles so the anchor effect
  // below sees the drawn units. follow() settles BEFORE any stored-draft
  // decision (see follow()): the anchor jump keeps main's ordering.
  useEffect(() => {
    if (controller.base?.revision === note.revision) return;
    void controller.follow(note).then(() => setVersion((value) => value + 1));
  }, [controller, note]);

  // A stored draft for the open note (crash, reload, stale tab) is
  // restored, merged, or bannered AFTER the follow and its anchor jump
  // settle: keyed on the note path and revision, so a fresh open (or an
  // outside change) re-checks without disturbing the jump ordering. The
  // controller.base dep re-runs it once the follow lands the base (the
  // first run on a fresh load has no base yet and must not spend the
  // check). NOT keyed on version: that changes per keystroke, and
  // re-deciding mid-typing is both wasteful and racy.
  useEffect(() => {
    if (!controller.base || controller.base.path !== note.path) return;
    void controller.openDraft(note);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, note.path, note.revision, controller.base]);

  useEffect(() => {
    let live = true;
    host.properties(note.source).then((next) => { if (live) { setProperties(next); setPropertiesOf(note.path); } }, (error) => onStatus(errorMessage(error)));
    return () => { live = false; };
  }, [host, note.source, note.path, onStatus]);

  useEffect(() => {
    if (!host.listComments) return;
    let active = true;
    setCommentError("");
    void host.listComments(note.source).then((items) => {
      // A one-time table calculation is surfaced by the host as a comment-like
      // range, but it belongs to the table, not to the user's Comments.
      const visible = items.filter((comment) => !isTableFormula(comment.text));
      if (active) setComments({ items: visible, revision: note.revision });
    }, (error) => { if (active) setCommentError(errorMessage(error)); });
    return () => { active = false; };
  }, [host, note.source, note.revision]);

  useEffect(() => {
    if (comments) controller.paintComments(comments.items, comments.revision);
  }, [controller, comments, version]);

  // Saves on close, reload, or switching away; the editor is dropped after its last save.
  // V9R-02: pagehide covers a tab/window closing on web and in the WebView
  // hosts (desktop, Android); visibilitychange covers a backgrounded tab.
  useEffect(() => {
    const save = () => controller.flushOnClose();
    const hidden = () => { if (document.visibilityState === "hidden") save(); };
    // WEX-02: while a draft is unsaved the tab asks before it goes -
    // unless the draft is already safely in the persistent store, in
    // which case the reload restores it and no prompt would help. A
    // draft whose store write failed (or a host without one) still asks.
    const guard = (event: BeforeUnloadEvent) => {
      if ((controller.hasUnsavedDraft() && !controller.hasStoredDraft()) || controller.hasUnstoredRefusal()) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    const leaving = savesOnLeave(async () => {
      await controller.flush();
      // The source of one block, open for editing: written as when the note is left.
      const draft = pendingBlockSource.current;
      if (!draft || blockSourceOf(draft) === visible(draft.raw)) return;
      finishBlock.current();
      if (!await blockWrite.current) throw new Error("the block is not saved");
    });
    window.addEventListener("beforeunload", save);
    window.addEventListener("beforeunload", guard);
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      leaving();
      window.removeEventListener("beforeunload", save);
      window.removeEventListener("beforeunload", guard);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", hidden);
      const draft = pendingBlockSource.current;
      if (draft && blockSourceOf(draft) !== visible(draft.raw)) {
        const write = blockWrite.current ?? controller.editBlockSource(draft.unit, draft.raw, blockSourceOf(draft));
        void write.then((ok) => { if (!ok) onAbandonedBlockDraft?.(note.path, draft.value); });
      }
      controller.dispose();
    };
  }, [controller]);

  /** Takes the mark off the block a link led to. */
  const marked = useRef<(() => void) | null>(null);
  useEffect(() => () => marked.current?.(), []);
  // Shows the heading, block, or unit a link pointed at, once the note is drawn.
  useEffect(() => {
    if (!anchor || !controller.base || !root.current || jumped.current === anchor.nonce) return;
    const target = anchorTarget(root.current, controller, anchor);
    if (!target) {
      // Not drawn yet (the note's units are still syncing into the DOM):
      // retry on the next render instead of spending the jump. Only a
      // settled miss -- the note drawn and no such heading/block -- is
      // reported, once. (With a trailing pending paragraph the editor now
      // renders a unit before the note's own units land, so an early miss
      // here would never retry.)
      if (root.current.querySelectorAll(".unit").length === 0) return;
      jumped.current = anchor.nonce;
      if (anchor.heading || anchor.block) {
        onStatus(anchor.heading ? `The heading “${anchor.heading}” is not in this note.` : "That block is not in this note.");
      }
      return;
    }
    jumped.current = anchor.nonce;
    // A byte anchor (a template's `{{cursor}}`) also places the caret there.
    if (anchor.byte !== undefined) {
      const pos = positionAt(controller.editor.state.doc, controller.entries, anchor.byte, controller.base.bytes);
      if (pos !== null) {
        controller.editor.view.dispatch(
          controller.editor.state.tr.setSelection(Selection.near(controller.editor.state.doc.resolve(pos))));
        controller.editor.view.focus();
      }
    }
    // The heading the note is named by is its top: the picture above it stays in sight.
    if (controller.entries[0]?.unit?.kind === "heading" && target === root.current.querySelector(".ProseMirror .unit")) {
      target.closest(".doc-scroll")?.scrollTo({ top: 0 });
      return;
    }
    target.scrollIntoView({ block: "start" });
    // The mark stays its whole time: the note is drawn again right after the jump, which must not take it away.
    marked.current?.();
    target.classList.add("anchored");
    const timer = window.setTimeout(() => marked.current?.(), 1600);
    marked.current = () => {
      window.clearTimeout(timer);
      target.classList.remove("anchored");
      marked.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor?.nonce, version, controller.base]);

  const base = controller.base;
  const openBlockSource = (drawn: Unit) => {
    const current = controller.base;
    if (!current) return;
    // It may have moved since it was drawn.
    const unit = findUnit(current.units, drawn.hash, drawn.start) ?? drawn;
    const raw = visibleRaw(current.bytes, unit.start, unit.end);
    sourceTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBlockProblem(false);
    // A formula is edited without its $$ marks.
    const formula = mathBody(visible(raw));
    setBlockDraft(formula === null ? { unit, raw, value: visible(raw).slice(0, visible(raw).length - emptyEnd(visible(raw)).length) } : { unit, raw, value: formula, math: true });
  };
  const view = useMemo<ViewState>(() => ({
    // The ones `unitAt` answers from: a block drawn between a change and this component would read its place in the old text.
    get units() { return controller.base?.units ?? []; },
    get bytes() { return controller.base?.bytes ?? new Uint8Array(); },
    canWrite,
    parts: {
      host,
      notePath: note.path,
      canWrite,
      settings: { relativeDates: settings.relativeDates, loadRemote: settings.loadRemote },
      follow: (target) => void follow(target),
      openPath,
      taskRefresh,
      openWorkbook: onOpenWorkbook ? (unit) => {
        void controller.waitForTableWrites().then(() => host.readNote(note.path)).then((saved) =>
          onOpenWorkbook(saved, { start: unit.start, hash: unit.hash }), (error) => onStatus(errorMessage(error)));
      } : undefined,
      /** Block conversions plan their own patches; record them so Ctrl+Z works. */
      applyPatches: canWrite ? (patches) => controller.applyExternalPatches(patches) : undefined,
      onConverted: (saved: Snapshot) => { controller.adoptExternal(saved); },
      editBlock: canWrite ? (unit, value) => {
        const now = controller.base;
        if (!now) return Promise.resolve(false);
        const raw = visibleRaw(now.bytes, unit.start, unit.end);
        // A unit ends after the empty lines under it, and those stay.
        return controller.editBlockSource(unit, raw, value + emptyEnd(visible(raw)));
      } : undefined,
      editBaseProperty: canWrite ? async (path, edit) => {
        if (path === note.path) {
          const before = controller.base?.revision;
          if (!(await controller.editProperties(edit))) throw new Error(t("bases.cellRefused", "The cell could not be saved."));
          const revision = controller.base?.revision;
          if (!revision || revision === before) return null;
          return { path, revision, patch: { startByte: 0, endByte: 0, replacement: "" },
            own: async () => { await controller.flush(); return controller.base?.revision === revision && controller.undo(); } };
        }
        return writeProperty(host, path, edit);
      } : undefined,
      mermaid: canWrite ? {
        host, source: base?.source ?? "", canWrite,
        indexAt: (start) => mermaidFenceIndex(base?.source ?? "", start),
        apply: (index, operations) => controller.mermaidEdit(index, operations),
        applySource: (index, body, from) => controller.mermaidApplySource(index, body, from),
        reload: () => controller.mermaidReload(),
        undo: () => { controller.undo(); },
        redo: () => { controller.redo(); },
        status: onStatus,
        openSource: (start) => {
          const current = controller.base;
          const unit = current?.units.find((candidate) => candidate.kind === "fence" && candidate.start === start);
          if (!current || !unit) return;
          openBlockSource(unit);
        },
      } : undefined,
    },
    taskActions,
    editSource: openBlockSource,
    unitAt: (pos) => controller.unitAt(pos),
    onConverted: (saved: Snapshot) => { controller.adoptExternal(saved); },
    editCell: (unit, row, column, value) => controller.editCell(unit, row, column, value),
    editCells: (unit, cells) => controller.editCells(unit, cells),
    cells: {
      schema: controller.editor.schema,
      onTools: (tools) => controller.openCell(tools),
      undo: () => { controller.undo(); },
      redo: () => { controller.redo(); },
    },
    waitForTableWrites: () => controller.waitForTableWrites(),
    structure: (unit, op) => controller.structure(unit, op),
    planTable: (unit, edit) => controller.planTable(unit, edit),
    mermaid: undefined,
    undo: () => { controller.undo(); },
    redo: () => { controller.redo(); },
    blockMounted,
    changeEmbed: (getPos, spot, change, drawn) => controller.changeEmbed(getPos, spot, change, drawn),
    openSource: openBlockSource,
    describeTask: canWrite ? (drawn, value) => {
      const now = controller.base;
      const unit = now && (findUnit(now.units, drawn.hash, drawn.start) ?? drawn);
      if (!now || !unit?.vaultTask) return;
      const raw = visibleRaw(now.bytes, unit.start, unit.end);
      const own = visible(visibleRaw(now.bytes, unit.start, unit.vaultTask.end_byte)).length;
      void controller.editBlockSource(unit, raw, withTaskDescription(visible(raw), own, value));
    } : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [base, canWrite, host, note.path, settings.relativeDates, settings.loadRemote, openPath, taskRefresh, onOpenWorkbook, taskActions, store]);

  const latestView = useRef(view);
  latestView.current = view;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const liveView = useMemo<LiveView>(() => ({ now: () => latestView.current }), [view]);
  // The same element each time, so drawing this component again does not go through the note's blocks.
  const noteText = useMemo(() => <EditorContent editor={controller.editor} />, [controller.editor]);
  const inlineState = useMemo<InlineState>(() => ({
    canWrite,
    parts: {
      host, notePath: note.path, canWrite,
      openPath: (path, anchor) => latestView.current.parts.openPath(path, anchor),
      settings: { relativeDates: settings.relativeDates, loadRemote: settings.loadRemote },
      follow: (target) => latestView.current.parts.follow(target),
      editBaseProperty: canWrite ? (path, edit) => latestView.current.parts.editBaseProperty!(path, edit) : undefined,
    },
    view: () => latestView.current,
  }), [canWrite, host, note.path, settings.relativeDates, settings.loadRemote]);

  useEffect(() => {
    if (!mermaidVisual?.pending) return;
    if (mermaidFenceIndex(base?.source ?? "", Infinity) > mermaidVisual.before) setMermaidVisual({ ...mermaidVisual, pending: false });
  }, [base?.source, mermaidVisual]);

  const hasFrontmatter = base?.units.some((unit) => unit.kind === "frontmatter") ?? false;
  // The properties card stays outside the document, keyed the same whether or not the note has frontmatter.
  // Frontmatter written elsewhere is in the properties before it is in the document: the card stays, with what is typed in it.
  // A canvas's text card is no note: it has none.
  const showCard = base !== null && !host.cardOnly && (hasFrontmatter || (properties !== null && canWrite));
  // An object's page: its type's properties, in place, and what links to it.
  const ownType = props.objects && typeof noteTypeValue === "string" ? props.objects.types.find((type) => type.name === noteTypeValue) : undefined;
  const objectType = ownType && dayType(ownType, day);
  const shownProperties = properties && withDay(properties, day, ownType ?? declaredObjectType, changedAt);
  const media = !host.cardOnly && base !== null && properties ? mediaProperties(properties.properties ?? [], objectType?.properties) : {};
  const mediaKeys = new Set(Object.values(media).filter((item) => item.media || canWrite).map((item) => item.key));
  // A page of the Daily view shows what a person gave the day; the rest, and what could be added, only when its details are asked for.
  const { dayPage } = props;
  const dayClosed = !!dayPage && !dayPage.details;
  const onPage = base !== null, onDrawn = dayPage?.onDrawn;
  useLayoutEffect(() => { if (onPage) onDrawn?.(); }, [onPage, onDrawn]);
  const noteMedia = (mediaKeys.size > 0 || !!objectType && canWrite && !host.cardOnly && base !== null && !!properties) && <NoteMedia addsTarget={props.mediaAddsTarget} offers={!dayClosed} host={host} path={note.path} properties={properties!.properties ?? []} type={objectType} canWrite={canWrite} loadRemote={settings.loadRemote}
    busy={propertiesOf !== note.path || base?.path !== note.path} onEdit={(edit) => controller.editProperties(edit)} onOpen={(path) => openPath(path)} onImported={props.onFilesImported} />;
  // Tags stand right under the title, where they are changed: an object's rows do not say them again.
  /** What "Add property" needs to give the note a cover or a picture, whether or not its type has one. */
  const mediaChoice = { host, path: note.path, onImported: props.onFilesImported };
  // While another note opens, what is shown is still that of the note before it: it is looked at, not used.
  const cardBefore = propertiesOf !== note.path || base?.path !== note.path;
  const tagRow = props.tagsTarget !== undefined && !host.cardOnly && base !== null && properties?.properties
    ? <NoteTagRow key={propertiesOf} host={host} properties={properties.properties} canWrite={canWrite} busy={cardBefore} onEdit={(edit) => controller.editProperties(edit)} /> : null;
  const shownAbove = tagRow ? new Set([...mediaKeys, tagProperty(properties!.properties!).key]) : mediaKeys;
  const ownOfDay = (key: string, value: Json | undefined) => {
    if (dayPage?.own === false) return false;
    return !shownAbove.has(key) && !plainOfDay(key, value, day ?? "", (objectType ?? declaredObjectType)?.properties.some((property) => property.key === key && property.auto));
  };
  const objectPage = objectType && !host.cardOnly && properties ? <ObjectProperties host={host} bare={!!dayPage} only={dayClosed ? ownOfDay : undefined} type={objectType} types={props.objects!.types} properties={shownProperties!} shownAbove={shownAbove}
    propertyTypes={propertyTypes} canWrite={canWrite} relativeDates={settings.relativeDates} variables={isTemplate ? sample : undefined} onEdit={(edit) => controller.editProperties(edit)}
    onOpen={(path) => openPath(path)} media={mediaChoice} onTypeChanged={props.objects!.onTypeChanged && ((said) => void controller.flush().then(() => props.objects!.onTypeChanged!(said)))} /> : null;
  const placement = props.objects ? settings.objectProperties : settings.propertyPlacement;
  const propertiesInSide = placement === "side" && props.propertiesTarget !== undefined;
  const dayRows = dayClosed ? (shownProperties?.properties ?? []).some(([key, value]) => ownOfDay(key, value))
    || (objectType?.properties.some(({ key }) => key !== "date" && ownOfDay(key, null)) ?? false) : true;
  const propertyCard = showCard && dayRows && (placement !== "hidden" || !!dayPage?.details) && (objectPage ? <div className="unit k-frontmatter" data-unit="frontmatter" inert={cardBefore}>{objectPage}</div> :
    <div className="unit k-frontmatter" data-unit={hasFrontmatter ? "frontmatter" : undefined} inert={cardBefore}>
      {properties && <PropertiesCard key={propertiesOf} only={dayClosed ? ownOfDay : undefined} onOpen={(path) => openPath(path)} onUrl={(url) => void host.openUrl(url)} host={host} properties={shownProperties!} stored={properties.properties} media={mediaChoice} canWrite={canWrite && !host.cardOnly} relativeDates={settings.relativeDates}
        declaredType={declaredObjectType && dayType(declaredObjectType, day)} types={objectTypes} variables={isTemplate ? sample : undefined}
        loadPaths={loadPaths} unknownType={unknownObjectType}
        propertyTypes={propertyTypes}
        typeConflicts={declaredObjectType ? conflictLines(declaredObjectType, propertyTypes) : undefined}
        onSetPropertyType={async (property, kind) => {
          if (host.cardOnly || typeof host.setPropertyType !== "function") return false;
          try {
            const result = await host.setPropertyType({ property, kind, expected_revision: propertyTypesRevision });
            setPropertyTypes((current) => {
              const next = { ...current };
              if (kind === null) delete next[property];
              else next[property] = kind;
              return next;
            });
            if (result.revision) setPropertyTypesRevision(result.revision);
            return true;
          } catch {
            return false;
          }
        }}
        onEdit={(edit) => controller.editProperties(edit)} />}
    </div>
  );
  // On a phone the note must read first: the properties stay reachable behind
  // one chip under the title, which opens them in a bottom sheet.
  const propertyCount = shownProperties?.properties?.length ?? 0;
  // A note that starts with a level-1 heading reads it as its title: the tags
  // and the in-note properties go right under it. Any other heading is text,
  // and comes after them, except in a side panel, where it is the title.
  const firstEntry = controller.entries.findIndex((entry) => entry.unit !== null);
  const firstDom = firstEntry === 0 ? controller.domAt(0) : null;
  const titleBlock = firstDom && !props.titleAbove && !controller.titleHidden() && controller.entries[0]?.unit?.kind === "heading" && (controller.entries[0].unit.level === 1 || props.beside || props.tagsTarget === undefined)
    ? (firstDom.matches(".unit") ? firstDom : firstDom.querySelector<HTMLElement>(".unit")) : null;
  const phoneType = phone ? declaredObjectType : null;
  const phoneChips = phone && !dayPage && !objectPage && !host.cardOnly && base !== null ? <PhoneNoteChips count={propertyCount} card={propertyCard || null}
    type={phoneType} onType={props.onChangeType} /> : null;
  const taskBar = taskActions && controller.objectTask && <TaskObjectBar task={controller.objectTask} actions={taskActions} canWrite={canWrite} />;
  const canComment = canWrite && !!host.planCommentAdd && !!host.planCommentEdit && !!host.planCommentRemove;
  // Finding 9: comments float beside the text, level with their anchors (a
  // rail in the doc's right margin); on a phone a marker in the margin opens
  // them in a sheet. Anchor tops are read relative to the editor root.
  const anchorTopOf = (byte: number, fallback: number): number | null => {
    const host = root.current;
    if (!host) return null;
    const origin = host.getBoundingClientRect().top;
    const range = host.querySelector<HTMLElement>(`[data-comment-at="${byte}"]`);
    if (range) return range.getBoundingClientRect().top - origin;
    const element = controller.domAt(controller.indexAtByte(fallback));
    return element ? element.getBoundingClientRect().top - origin : null;
  };
  const latestComments = useRef(comments);
  latestComments.current = comments;
  const shownComments = comments?.revision === note.revision ? comments.items : null;
  const jumpTo = (comment: Comment) => {
    const position = comment.anchor_start_byte ?? comment.block_start_byte;
    const element = controller.domAt(controller.indexAtByte(position));
    if (comments && comment.anchor_start_byte !== null) {
      controller.focusedComment = comment.anchor_start_byte;
      controller.paintComments(comments.items, comments.revision);
      const words = root.current?.querySelector(".comment-range.focused");
      if (words) {
        words.scrollIntoView({ block: "center" });
        const done = () => {
          window.removeEventListener("pointerdown", done, true);
          window.removeEventListener("keydown", done, true);
          controller.focusedComment = null;
          controller.paintComments(latestComments.current?.items ?? [], latestComments.current?.revision ?? "");
        };
        // Not the press that chose it, which may still be under way.
        window.setTimeout(() => {
          window.addEventListener("pointerdown", done, true);
          window.addEventListener("keydown", done, true);
        }, 0);
        return;
      }
      controller.focusedComment = null;
    }
    // Words the page cannot mark, such as a table's: the block they are in.
    element?.scrollIntoView({ block: "center" });
    if (element) {
      element.classList.add("anchored");
      window.setTimeout(() => element.classList.remove("anchored"), 1600);
    }
  };
  const commentPanel = host.listComments && <Comments items={shownComments}
    selection={commentSelection} revision={note.revision} error={commentError} canWrite={canComment}
    closeSelection={() => { setCommentSelection(null); if (phone) setCommentSheet(null); }}
    change={(command) => controller.changeComment(command)}
    layout={phone ? "panel" : "rail"} relayout={version} focus={phone ? commentSheet : null}
    anchorTop={(comment) => anchorTopOf(comment.anchor_start_byte ?? comment.block_start_byte, comment.block_start_byte)}
    draftTop={() => commentSelection ? anchorTopOf(commentSelection.start, commentSelection.start) : null}
    jump={jumpTo} />;
  const hasComments = !!shownComments?.length || !!commentSelection;
  useLayoutEffect(() => {
    if (phone || !hasComments || !root.current) return;
    const preview = root.current;
    const inner = preview.parentElement;
    const scroll = preview.closest(".doc-scroll");
    if (!inner || !scroll) return;
    // Measure the unshrunk column (doc-inner), so the correction cannot feed
    // back into itself on the next observer tick.
    const measure = () => {
      const free = scroll.getBoundingClientRect().right - inner.getBoundingClientRect().right - 12;
      const rail = Math.min(240, Math.max(140, free));
      const shrink = Math.max(0, rail + 8 - free);
      preview.style.setProperty("--comment-rail", `${rail}px`);
      preview.style.setProperty("--comment-shrink", `${shrink}px`);
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(scroll);
    observer?.observe(inner);
    return () => observer?.disconnect();
  }, [phone, hasComments]);
  const commentMarkers = phone && !!shownComments?.length && <div className="comment-markers" aria-hidden={commentSheet !== null}>
    {shownComments.map((comment) => {
      const top = anchorTopOf(comment.anchor_start_byte ?? comment.block_start_byte, comment.block_start_byte);
      return top === null ? null : <button key={comment.start_byte} type="button" className="comment-marker"
        style={{ top }} aria-label={t("comments.open", "Comment: {text}", { text: comment.text })}
        onClick={() => setCommentSheet(comment.start_byte)}><Icon name="comment" /></button>;
    })}
  </div>;
  const empty = base !== null && base.units.every((unit) => unit.kind === "bom" || unit.kind === "blank")
    && !controller.hasPending();

  const [list] = useState(() => new BlockList());
  list.take(controller, base, !!store && !host.cardOnly);
  const agentBlocks = !base || !host.aiFiles || host.cardOnly ? [] : list.slashes.map(({ unit, element }) =>
    ({ element, key: `${unit.start}:${unit.hash}`, text: visibleRaw(base.bytes, unit.start, unit.end).trim() }));
  const draftBlock = blockDraft && list.shown.find(({ unit }) =>
    unit.start === blockDraft.unit.start && unit.hash === blockDraft.unit.hash);
  const sourceInput = blockDraft && <form className="block-source" contentEditable={false} aria-label={t("block.source", "Block source")}
    onSubmit={(event) => { event.preventDefault(); finishBlockSource(); }}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget) && !blockProblem) finishBlockSource(); }}
    onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      finishBlockSource();
    }}>
    {blockDraft.math && (blockDraft.value.trim() ? <MathSpan tex={blockDraft.value} display />
      : <div className="u-math-display" data-empty>{t("math.empty", "Empty formula")}</div>)}
    {!blockDraft.math && blockDraft.unit.kind === "quote" && calloutSource(blockDraft.raw) ? <CalloutForm value={blockDraft.value}
      readOnly={!canWrite || blockSaving} onChange={(value) => setBlockDraft({ ...blockDraft, value })} /> : <textarea aria-label={blockDraft.math ? t("math.formula", "Formula in LaTeX") : t("block.sourceMarkdown", "Block Markdown")} autoFocus
      placeholder={blockDraft.math ? "E = mc^2" : undefined} value={blockDraft.value}
      readOnly={!canWrite || blockSaving} spellCheck={false} rows={Math.min(14, Math.max(3, blockDraft.value.split("\n").length))}
      ref={sourceField} onChange={(event) => setBlockDraft({ ...blockDraft, value: event.currentTarget.value })}
      onKeyDown={blockDraft.math ? (event) => {
        // Tab goes through the places a piece left to fill in, then on as everywhere.
        const hole = event.key === "Tab" && !event.shiftKey ? nextHole(blockDraft.value, event.currentTarget.selectionEnd) : null;
        if (hole === null) return;
        event.preventDefault();
        event.currentTarget.setSelectionRange(hole, hole);
      } : undefined} />}
    {blockDraft.math && canWrite && <Suspense fallback={null}><SymbolPicker tex onPick={(piece) => {
      const field = sourceField.current;
      if (!field || blockSaving) return;
      const next = insertTex(blockDraft.value, field.selectionStart, field.selectionEnd, piece);
      flushSync(() => setBlockDraft({ ...blockDraft, value: next.value }));
      field.focus();
      field.setSelectionRange(next.at, next.at);
    }} /></Suspense>}
    {blockProblem && <p role="alert">{t("block.keepSource", "The source could not be saved. You can copy or keep editing your draft.")}</p>}
    <div className="actions">
      <button type="submit" disabled={!canWrite || blockSaving}>{blockSaving ? t("block.saving", "Saving…") : t("block.done", "Done")}</button>
      <button type="button" className="secondary" disabled={blockSaving} onClick={() => {
        setBlockDraft(null);
        setBlockProblem(false);
        focusLater(() => sourceTrigger.current?.isConnected ? sourceTrigger.current : null);
      }}>{t("common.cancel", "Cancel")}</button>
    </div>
    {/* The block itself is not shown meanwhile. Here and not in the style sheet: while a rule for "any child but this" of a :has()
        is there, each element that comes or goes anywhere has the browser work out the style of the whole page again. */}
    <style>{".preview .unit:has(> .block-controls .block-source) > :not(.block-controls) { display: none; }"}</style>
  </form>;
  /** A block on its way: shows the line where it would land, and puts it there. */
  const moving = (unit: Unit) => {
    let before: Unit | null | undefined;
    /** The last block, dropped under its own place: an empty line comes above it. */
    let lower = false;
    return {
      // Anywhere in the note's pane counts, the margins beside the text too: only the height decides.
      over: (x: number, y: number) => {
        const preview = root.current;
        const pane = (preview?.closest(".doc-scroll, .phone-tab") ?? preview)?.getBoundingClientRect();
        const now = list.shown;
        before = undefined;
        lower = false;
        if (!preview || !pane || !now.length || x < pane.left || x > pane.right || y < pane.top || y > pane.bottom) { setBlockDrop(null); return false; }
        const spans = now.map(({ element }) => { const { top, bottom } = element.getBoundingClientRect(); return { start: top, end: bottom }; });
        const gap = gapAt(spans, y);
        const next = now[gap]?.unit ?? null;
        const last = spans[spans.length - 1];
        lower = !next && y > last.end + 12 && !controller.movesTo(unit, next) && controller.isLast(unit);
        if (!lower && !controller.movesTo(unit, next)) { setBlockDrop(null); return true; }
        before = next;
        const own = preview.getBoundingClientRect(), beside = now[Math.min(gap, now.length - 1)].element.getBoundingClientRect();
        const line = { top: Math.round((lower ? last.end + (last.end - last.start < 40 ? last.end - last.start : 28) : gapLine(spans, gap)!) - own.top), left: Math.round(beside.left - own.left), width: Math.round(beside.width) };
        setBlockDrop((shown) => shown && shown.top === line.top && shown.left === line.left && shown.width === line.width ? shown : line);
        return true;
      },
      drop: () => { if (lower) controller.stepBlock(unit, 1); else if (before !== undefined) controller.editBlockStructure({ op: "move", units: [unit], before }); },
      end: () => setBlockDrop(null),
    };
  };
  const edge = useRef<EdgeActions>(null!);
  edge.current = {
    step: (unit, plan, up) => {
      if (plan.op === "move") controller.stepBlock(unit, plan.before && plan.before.start === up?.start ? -1 : 1);
      else controller.editBlockStructure(plan);
    },
    clearMarks: (unit) => controller.clearBlockMarks(unit),
    makeTask: (unit) => controller.makeTask(unit),
    addLine: (unit) => controller.addEmptyLine(unit),
    copyLink: (heading) => {
      void linkTargetOf(host, note.path).then((target) => navigator.clipboard.writeText(`[[${target}#${heading}]]`))
        .then(() => onStatus(t("block.linkCopied", "Link copied.")), () => onStatus(t("block.linkNotCopied", "The link could not be copied.")));
    },
    height: (unit, info, height) => {
      if (!base) return;
      const raw = visibleRaw(base.bytes, unit.start, unit.end);
      const next = withFenceInfo(raw, info, infoWithHeight(info, height));
      if (next !== raw) void controller.editBlockSource(unit, raw, visible(next));
    },
    source: (unit) => openBlockSource(unit),
    drag: (event, unit) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("application/x-frostflake-block", unit.hash);
      followDrag(moving(unit));
    },
    touch: (event, unit, block) => liftBlock({
      pointer: event.pointerId, x: event.clientX, y: event.clientY, block,
      scroller: root.current?.closest<HTMLElement>(".doc-scroll, .phone-tab") ?? null,
      covered: () => keyboardHeight() + (document.querySelector<HTMLElement>(".phone-tools")?.offsetHeight ?? 0),
      ...moving(unit),
    }),
  };
  const openLink = useRef<(() => void) | null>(null);
  const edgeActions = useCallback(() => edge.current, []);
  const placeOf = useCallback<BlockList["place"]>((block) => list.place(block), [list]);
  const visibleLost = lost?.path === note.path ? lost.text : null;
  // "Edit link" in a link's menu: the caret goes into it and the bar opens its window.
  useEffect(() => {
    const page = root.current;
    if (!page || !canWrite) return;
    const edit = (event: Event) => { if (event.target instanceof Element && controller.enterLink(event.target)) openLink.current?.(); };
    page.addEventListener(EDIT_LINK_EVENT, edit);
    return () => page.removeEventListener(EDIT_LINK_EVENT, edit);
  }, [controller, canWrite]);
  const formatActions = {
    mark: (name: FormatMark) => controller.formatMark(name),
    transform: (kind: BlockKindTarget) => controller.formatBlock(kind),
    insertBlock: (source: string) => controller.insertFormatted(source, true),
    applyLink: (url: string, embed: boolean, name?: string) => controller.insertLink(url, embed, name),
    linkHere: () => controller.linkHere(), openLink,
    suggest: host,
    current: controller.currentBlockKind(), active: controller.marksAtSelection(),
    canUndo: controller.canUndo(), canRedo: controller.canRedo(),
    undo: () => { controller.undo(); }, redo: () => { controller.redo(); },
    openBlockMenu: () => controller.openBlockMenu(phone),
    attach: host.importAttachment ? (files: File[]) => controller.attach(files) : undefined,
    photo: phoneNative() && host.importAttachment ? () => void controller.takePhoto() : undefined,
    record: host.recordings ? () => controller.recordSound() : undefined,
    comment: canComment ? () => {
      const selection = controller.commentSelection();
      if (!selection) {
        onStatus(t("comments.selectText", "Select text within a block to add a comment."));
        return;
      }
      setCommentSelection(selection);
    } : undefined,
    footnote: () => controller.footnote(),
  };
  // The right-click menu on the text: through the editor's own functions, as the bar does it.
  useEffect(() => {
    if (root.current) textMenus.set(root.current, () => ({
      canWrite: canWrite && !!base, selectAll: () => controller.selectAll(), mark: formatActions.mark, active: controller.marksAtSelection(),
      undo: canWrite && controller.canUndo() ? formatActions.undo : undefined, redo: canWrite && controller.canRedo() ? formatActions.redo : undefined,
      comment: controller.commentSelection() ? formatActions.comment : undefined,
      blocks: controller.blockText(), selectedBytes: () => controller.selectedBytes(),
    }));
  });
  const formatting = canWrite && base && <FormatBar {...formatActions} clearMarks={() => controller.clearMarks()} />;
  const atVariableButton = (button: ReactNode) => props.mediaAddsTarget ? createPortal(button, props.mediaAddsTarget) : <div className="var-line">{button}</div>;
  // After the window has given the focus back.
  const later = (work: () => void) => { window.setTimeout(work); };
  const atToolbar = (bar: ReactNode) => props.toolbarTarget === undefined ? bar : props.toolbarTarget && createPortal(bar, props.toolbarTarget);
  const chosen = controller.chosen();

  return (
    <div className={hasComments && !phone ? "preview has-comments" : "preview"} ref={root}
      // A finger that lands below the text may be about to scroll: it writes there only once it has tapped.
      onPointerDown={(event) => { pressed.current = event.pointerType; if (event.pointerType === "mouse") controller.clickBelow(event); }}
      onClick={(event) => { if (pressed.current !== "mouse") controller.clickBelow(event); }}
      onDragOver={(event) => { if (event.dataTransfer.types.includes("application/x-frostflake-path")) event.preventDefault(); }}
      onDrop={(event) => {
        const path = event.dataTransfer.getData("application/x-frostflake-path");
        // In the text the editor has taken it already.
        if (!path || event.defaultPrevented) return;
        event.preventDefault();
        controller.dropFile(path);
      }}>
      {blockDrop && <span className="block-drop-indicator" style={blockDrop} aria-hidden="true" />}
      {conflict && (
        <div className="banner draft-conflict" role="alert">
          <p>This part of the note changed elsewhere, so your edit was not saved. Your text is kept below until you choose.</p>
          <p>Your version:</p>
          <pre>{conflict.mine}</pre>
          <p>Latest version:</p>
          <pre>{conflict.theirs}</pre>
          <div className="actions">
            <button type="button" onClick={() => void controller.answerConflict("mine")}>Keep mine</button>
            <button type="button" className="secondary" onClick={() => void controller.answerConflict("theirs")}>Keep theirs</button>
            <button type="button" className="secondary"
              onClick={() => void navigator.clipboard?.writeText(conflict.mine).then(() => onStatus("Copied."))}>
              Copy my text
            </button>
          </div>
        </div>
      )}
      {refused.length > 0 && (
        <div className="banner refused-text" role="alert">
          <p>{t("editor.guardedWhy", "Saving would have changed text you did not edit, so this was not written. It is kept here until you copy or dismiss it.")}</p>
          <p>{t("editor.lostText", "Your text was not saved:")}</p>
          <pre>{refused.map((part) => part.text).join("\n\n")}</pre>
          <div className="actions">
            <button type="button" className="secondary" onClick={() => {
              // It is let go only once the clipboard has it.
              void navigator.clipboard?.writeText(refused.map((part) => part.text).join("\n\n")).then(() => {
                refusals.answer(note.path, refused.map((part) => part.id), true);
                onStatus("Copied.");
              }, (error) => onStatus(errorMessage(error)));
            }}>{t("common.copyMyText", "Copy my text")}</button>
            <button type="button" className="secondary" onClick={() => refusals.answer(note.path, refused.map((part) => part.id))}>{t("common.dismiss", "Dismiss")}</button>
          </div>
        </div>
      )}
      {visibleLost !== null && (
        <div className="banner" role="alert">
          <p>{t("editor.lostText", "Your text was not saved:")}</p>
          <pre>{visibleLost}</pre>
          <div className="actions">
            <button type="button" className="secondary"
              onClick={() => void navigator.clipboard?.writeText(visibleLost).then(() => onStatus("Copied."))}>
              {t("common.copyMyText", "Copy my text")}
            </button>
            <button type="button" className="secondary" onClick={() => setLost(null)}>{t("common.dismiss", "Dismiss")}</button>
          </div>
        </div>
      )}
      {base === null && <p className="instruction">Reading the note…</p>}
      {!phone && atToolbar(formatting)}
      {noteMedia && (props.mediaTarget ? createPortal(noteMedia, props.mediaTarget) : props.mediaTarget === undefined && noteMedia)}
      {propertiesInSide ? (props.propertiesTarget && base !== null ? createPortal(<>
        {shownProperties?.properties?.length === 0 && <p className="ctx-empty">{t("panel.noProperties", "No properties.")}</p>}
        {propertyCard}
      </>, props.propertiesTarget) : null)
        : (phone && !objectPage && !dayPage) || !propertyCard || (titleBlock && !dayPage) ? null : objectPage || dayPage ? propertyCard : <PropertiesFold count={propertyCount}>{propertyCard}</PropertiesFold>}
      {!titleBlock && phoneChips}
      {!titleBlock && taskBar}
      <InlineContext.Provider value={inlineState}><InlineRefreshContext.Provider value={taskRefresh}>
        <BlockViews live={liveView}>{noteText}</BlockViews>
        <SmoothCaret editor={controller.editor} root={root} />
        {!host.cardOnly && aiHere && base && <Suspense fallback={null}>
          <AiInNote editor={controller.editor} root={root} base={() => controller.base} revision={base.revision}
            rangeOf={(start, end) => controller.base && rangeOfBytes(controller.editor.state.doc, controller.entries, start, end, controller.base.bytes)}
            onChanged={(path) => { void host.readNote(path).then((saved) => { if (saved.path === note.path) onNote(saved); }, () => {}); }} />
        </Suspense>}
        {objectType && !host.cardOnly && !(dayClosed && dayPage?.own === false) && <ObjectLinks host={host} path={note.path} type={objectType} types={props.objects!.types} refresh={taskRefresh} canWrite={canWrite} onOpen={(path) => openPath(path)} onStatus={onStatus} />}
      </InlineRefreshContext.Provider></InlineContext.Provider>
      {/* The note's title (the heading it starts with) stays above the properties. */}
      {tagRow && (titleBlock ? createPortal(<div className="block-controls tags-after-title" contentEditable={false}>{tagRow}</div>, titleBlock)
        : props.tagsTarget && createPortal(tagRow, props.tagsTarget))}
      {titleBlock && !dayPage && propertyCard && !propertiesInSide && (!phone || objectPage) && createPortal(
        <div className="block-controls props-after-title" contentEditable={false}>
          {objectPage ? propertyCard : <PropertiesFold count={propertyCount}>{propertyCard}</PropertiesFold>}
        </div>, titleBlock)}
      {titleBlock && phoneChips && createPortal(phoneChips, titleBlock)}
      {titleBlock && taskBar && createPortal(taskBar, titleBlock)}
      {canWrite && base && agentBlocks.length > 0 && <Suspense fallback={null}>
        <AgentLines host={host} path={note.path} blocks={agentBlocks} flush={() => controller.flush()} onStatus={onStatus} />
      </Suspense>}
      {canWrite && <BlockEdges blocks={list.edges} open={draftBlock || null} source={draftBlock ? sourceInput : null} canSource={!blockDraft && !!base} place={placeOf} actions={edgeActions} />}
      {blockDraft && (!draftBlock || !canWrite) && sourceInput}
      {commentPanel && !phone && hasComments && commentPanel}
      {commentMarkers}
      {commentPanel && phone && (commentSheet !== null || commentSelection) && <div className="comment-sheet" role="dialog"
        ref={commentSheetRef} tabIndex={-1} aria-label={t("comments.title", "Comments")}
        onKeyDown={(event) => {
          // Escape closes the sheet, as any dialog, unless a field inside
          // handled it first (a comment being edited cancels its edit).
          if (event.key !== "Escape" || event.defaultPrevented) return;
          event.preventDefault();
          setCommentSheet(null);
          setCommentSelection(null);
        }}>
        <button type="button" className="icobtn comment-sheet-close" aria-label={t("common.close", "Close")}
          onClick={() => { setCommentSheet(null); setCommentSelection(null); }}><Icon name="x" /></button>
        {commentPanel}
      </div>}
      {phone && canWrite && base && atToolbar(<PhoneFormatBar root={root} {...formatActions} clearMarks={() => controller.clearMarks()}
        insertText={(text) => controller.insertFormatted(text)} linkNote={(path) => void controller.linkNote(path)}
        indent={(direction) => { controller.tab(direction); }} canMove={controller.canMove()} selected={chosen}
        select={(change) => controller.choose(change)}
        blockAction={(action) => {
          if (action === "moveUp" || action === "moveDown") controller.moveBlocks(action === "moveUp" ? -1 : 1);
          else controller.actOnBlocks(action);
        }} />)}
      {isTemplate && canWrite && !host.cardOnly && atVariableButton(<button type="button" className="ghost note-media-add var-insert" data-insert-variable aria-haspopup="dialog"
        onMouseDown={(event) => event.preventDefault()} onClick={(event) => setVariablePick(boxOf(event.currentTarget))}><Icon name="plus" />{t("variables.insert", "Insert a variable")}</button>)}
      {variablePick && <VariablePicker at={variablePick} place="text" sample={sample} onClose={() => setVariablePick(null)}
        onPick={(token) => { setVariablePick(null); later(() => controller.writeVariable(token)); }} />}
      {variableChip && <VariableMenu at={variableChip.at} token={variableChip.token} place="text" sample={sample} onClose={() => setVariableChip(null)}
        onChange={(token) => { setVariableChip(null); later(() => controller.writeVariable(token, variableChip)); }}
        onRemove={() => { setVariableChip(null); later(() => controller.writeVariable("", variableChip)); }} />}
      {canWrite && controller.menu && (
        <SlashMenuView state={controller.menu} onHover={(index) => controller.hoverMenu(index)}
          onPick={(index, typed) => controller.pickMenu(index, typed)} onClose={() => controller.closeMenu()} />
      )}
      {boxMenu && <PopMenu start at={boxMenu.at} label={t("tasks.field.status", "Status")} onClose={() => setBoxMenu(null)}
        items={checkboxChoices(boxMenu.mark, boxMenu.set)} />}
      {canWrite && controller.card && <Suspense fallback={null}>
        <InsertCards card={controller.card} host={host} note={note.path} sheet={phone} onDone={(raw, created) => {
          controller.closeCard(raw);
          if (created) controller.noteCreated();
        }} />
      </Suspense>}
      {empty && !canWrite && <p className="instruction">This note is empty.</p>}
      {mermaidVisual && !mermaidVisual.pending && <MermaidDialog start
        onClose={() => setMermaidVisual(null)} api={{
          host, source: base?.source ?? "", index: mermaidVisual.index, canWrite,
          apply: (operations) => controller.mermaidEdit(mermaidVisual.index, operations),
          applySource: (body, from) => controller.mermaidApplySource(mermaidVisual.index, body, from),
          openSource: () => { setMermaidVisual(null); onStatus(t("mermaid.editSource", "Edit source")); },
          reload: () => controller.mermaidReload(),
          undo: () => { controller.undo(); },
          redo: () => { controller.redo(); },
          status: onStatus,
        }} />}
    </div>
  );
}
