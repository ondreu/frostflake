import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, Suspense, lazy, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Editor, Extension, Mark, Node } from "@tiptap/core";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Node as PMNode, Mark as PMMark } from "@tiptap/pm/model";
import type { NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import { t } from "./i18n";
import { typeWord } from "./object-props.ts";
import { errorMessage, type NoteDraft, type NoteHost, type BlockId, type BlockKindTarget, type BlockPlan, type Comment, type VaultTask, type MermaidOperation, type Properties, type PropertyEdit, type Snapshot, type TableEdit } from "./host";

/** One-time table calculations stay with their table, not in Comments. */
const isTableFormula = (text: string): boolean => /^\s*=[A-Za-z]+\([^)]*\)\s*$/.test(text);
import type { MermaidParts } from "./mermaid-editor";
import { MermaidDialog, type MermaidResult } from "./mermaid-editor";
import { mermaidFenceIndex, mermaidSourcePatch, sameText } from "./mermaid-editor-model";
import { PropertiesCard, PropertiesFold, conflictLines } from "./properties";
import { createDrawing, drawingNameFor } from "./drawing-model";
import { clearCloseDraft, closeDraftFor, decideDraftAsync, DraftQueue, draftForOpen, isMarkerOnlyLostText, nextDraftStamp, putCloseDraft, readCloseDraft } from "./draft-store";
import { displayMarkers, findUnit, footnoteDefinition, lineEnding, mathBlockOf, rebuildFromBytes, safeHref, sessionPatch, stripDuplicateTaskMarker, taskMarkerOf, visible, webHref, wholeNotePatches, type Inline, type Patch, type Unit } from "./units";
import { invertPatches } from "./history";
import { TaskActions, nextKeptText, sameTask, type TaskPlan, type TaskWriter, type Written } from "./task-actions";
import { TaskObjectBar, TaskPanel, useTaskStore, type TaskStore } from "./task-parts";
import { attachTasks, continuation, foldCompletion, localDate, soleLink } from "./tasks-model";
import { Comments, type CommentChange, type CommentSelection } from "./comments";
import { calloutSource } from "./callouts";
import { BlockControls } from "./block-controls";
import { infoWithHeight, type BlockFacts } from "./block-menu-model";
import { writeProperty } from "./bases";
import { FormatBar, type FormatMark } from "./format-bar";
import { PhoneFormatBar } from "./phone-format-bar";
import { phoneNative, photoIntoNote } from "./phone-native.ts";
import { ObjectLinks, ObjectProperties } from "./object-page";
import { PhoneNoteChips } from "./phone-note";
import { codeSpanAt, expandToCodeSpans, planMark } from "./inline-format-model";
import { codeIndentUnit, codeOutdent, listIndent } from "./editor-indent";
import { useIsMobile } from "./mobile";
import { Icon } from "./icons";
import { useSettings } from "./settings";
import { highlightTokens } from "./highlight";
import { renderMathHtml } from "./math";
import { BlockBody, CalloutBlock, InlineAtomView, InlineView, SoleLinkContext, TableGrid, type PartsContext } from "./preview-parts";
import { CsvFenceView } from "./sheet";
import { changedEmbed, type EmbedChange } from "./embed-edit";
import { EmbedActionsContext, EmbedPlaceContext, type EmbedActions, type EmbedPlace } from "./embed-frame";
import { cellEmbed, embedAddress, embedAt, exactEmbed, type EmbedSpot } from "./embed-spot";
import {
  ATOM, ATOM_KEY, EditMapError, appendEdit, buildPlain, buildUnit, cellStep, crossUnitSteps, enterBreak, fenceBody,
  isEmptyDocumentUnits, joinNextSteps, joinSteps, markKey, matchSavedPending, pasteLines, pasteParts, pendingSeparator, planUnit, prependEdit, rebaseMap, shiftMap, tableStep, utf16At,
  type CharMap, type MarkSpec, type Piece, type Planned, type Step, type TableOp,
} from "./edit-map";
import { UndoStack } from "./history";
import type { Anchor, PreviewProps } from "./preview";
import { fenceKind } from "./fence-info";
import SlashMenuView, { filterMentions, type SlashMenuState } from "./slash-menu-view";
import { openTaskDialog } from "./task-dialog.tsx";
import {
  CARD_WRITE_ITEMS, SLASH_ITEMS, baseChoices, baseEmbed, filterItems, filterLanguages, insertFor, moveIndex, slashQuery, ADD_AGENT, setAgentItems,
} from "./slash-menu";
import { createNewBase } from "./new-base";
import { chatState, subscribeChat } from "./ai-chat-store";
import { agentsView, refreshAgents } from "./ai-agents";
import { openAi } from "./ai-open";

const AiInNote = lazy(() => import("./ai-in-note"));
const AgentLines = lazy(() => import("./agent-lines"));

// The live-preview editor. The note's units become a ProseMirror document with
// one top-level node per shown unit; the core plans every write as byte patches
// (see docs/syntax-tree.md, "Editor contract"). This module never parses
// Markdown and never edits a string except through patches.

/** One top-level node of the document, aligned with `entries[i]`. */
type Entry = {
  kind: "text" | "code" | "atom" | "pending";
  unit: Unit | null;
  map: CharMap | null;
  baseText: string;
  baseMarks: string[];
  /** Pending nodes only: the unit the new paragraph follows (null: the end of the note). */
  after?: Unit | null;
  /** Pending nodes above a unit (Enter at its start): the unit they precede. */
  before?: Unit | null;
};

/** A cross-unit replacement to resolve against the base after its flush (slice 5). */
type CrossSpec = {
  headHash: string; headStart: number; headPrefix: string;
  tailHash: string; tailStart: number; tailSuffix: string;
  headIndex: number; tailIndex: number;
  from: number; to: number; text: string;
};

/** A node whose text the editor changed and the note has not yet got. */
type Captured = { entry: Entry; text: string; marks: string[]; planned: Planned[];
  /** Extra pending entries merged into this capture (same anchor, WEB-02). */
  extraEntries?: Entry[];
};

/** The note the entries describe: the editor's base. */
type Base = { path: string; source: string; revision: string; bytes: Uint8Array; units: Unit[] };

type SaveOptions = { restore?: { entry: Entry; position: number }; group?: boolean; caret?: { entry: Entry; offset: number } | null };
type SyncOptions = { restoreByte?: number; discard?: Set<Entry>; rebased?: Set<Entry> };

/** The open slash card: `from`/`to` are document positions around "/query". */
type MenuState = SlashMenuState & { from: number; to: number };

/** The `@query` just before the caret, when it starts a word. */
function mentionQuery(before: string): { from: number; query: string } | null {
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && !/[\s(]/.test(before[at - 1])) return null;
  const query = before.slice(at + 1);
  if (/\s/.test(query)) return null;
  return { from: at, query };
}

/** What the React shell passes in on every render. */
type Env = {
  /** The note is a template: the words shown for {{title}} and {{date}}. */
  blanks?: Record<string, string>;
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
  /** A drawing made from the Insert block menu opens at once. */
  onDrawingInserted?: (path: string) => void;
  /** The document or the entries changed: redraw. */
  changed: () => void;
};

const SAVE_AFTER_MS = 1000;
const TEXT_KINDS = new Set(["heading", "paragraph", "list_paragraph", "list_item", "quote"]);
const BLOCK_KINDS = new Set([
  "fence", "indented_code", "html", "reference", "rule", "footnote_definition", "math_block",
]);
const PENDING_ATTRS = { kind: "paragraph", level: 0, hash: "", checked: null, marker: "", ordered: false };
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
const MERGED_ELSEWHERE = "Merged with changes made elsewhere.";
const highlightKey = new PluginKey<DecorationSet>("frostflakeHighlight");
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

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** The text and mark keys of a text or code node, one per UTF-16 unit (atoms are `ATOM`). */
function textAndMarks(node: PMNode): { text: string; marks: string[] } {
  let text = "";
  const marks: string[] = [];
  node.forEach((child) => {
    if (child.isText) {
      const key = markKey(child.marks.map(markSpec));
      const value = child.text ?? "";
      for (let i = 0; i < value.length; i += 1) marks.push(key);
      text += value;
    } else if (child.type.name === "inlineAtom") {
      text += ATOM;
      marks.push(ATOM_KEY);
    }
  });
  return { text, marks };
}

function markSpec(mark: PMMark): MarkSpec {
  return { type: mark.type.name as MarkSpec["type"], href: mark.attrs.href as string | undefined };
}

/** An inline node JSON with its byte ranges removed, as the `inlineAtom` attribute stores it. */
function stripRanges(node: Inline): Record<string, unknown> {
  const { start: _start, end: _end, ...rest } = node as Inline & Record<string, unknown>;
  void _start;
  void _end;
  if (Array.isArray(rest.children)) rest.children = (rest.children as Inline[]).map(stripRanges);
  return rest;
}

/** The last index whose unit starts at or before `byte` (-1 when none). */
/** The visible text of an inline atom, for copying (never written back). */
function atomLabel(node: Record<string, unknown> | null): string {
  if (!node) return "";
  for (const key of ["label", "alt", "text"]) if (typeof node[key] === "string") return node[key] as string;
  if (typeof node.tag === "string") return `#${node.tag}`;
  if (typeof node.key === "string") return `${node.key}:: ${String(node.value ?? "")}`;
  return node.t === "br" ? "\n" : "";
}

function lastAtOrBefore(units: Unit[], byte: number): number {
  let found = -1;
  units.forEach((unit, i) => {
    if (unit.start <= byte) found = i;
  });
  return found;
}

/**
 * The shown units a dirty node covers: its first unit (holding the start of its
 * text) and its last (holding the end). Null when the text is in no unit.
 */
function trackSpan(units: Unit[], map: CharMap): { first: number; last: number } | null {
  const left = map.left[0];
  const right = map.right[map.text.length];
  let first = lastAtOrBefore(units, left);
  if (first < 0) return null;
  while (first < units.length && !isShown(units[first])) first += 1;
  if (first >= units.length) return null;
  let last = first;
  for (let i = first + 1; i < units.length && units[i].start < right; i += 1) last = i;
  return { first, last };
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
      const textSpan = document.createElement("span");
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
      this.box.disabled = !this.ctl.env.canWrite;
      this.box.setAttribute("aria-label", checked ? "Done; reopen the task" : "Mark the task done");
    }
    if (this.marker) this.marker.textContent = attrs.ordered
      ? String(attrs.displayMarker || attrs.marker || "1.") : "•";
    if (this.textSpan) this.textSpan.className = checked ? "u-text done" : "u-text";
  }

  private toggle(box: HTMLInputElement): void {
    // The checkbox shows the note's state until the write lands.
    box.checked = this.node.attrs.checked === true;
    this.ctl.toggleTaskAt(this.getPos());
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    if (node.attrs.kind !== this.node.attrs.kind || node.attrs.level !== this.node.attrs.level) return false;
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

  constructor(node: PMNode) {
    this.node = node;
    const outer = document.createElement("div");
    outer.className = "unit k-fence";
    outer.dataset.unit = "fence";
    const figure = document.createElement("figure");
    figure.className = "u-code";
    const info = String(node.attrs.info ?? "");
    if (info) {
      const caption = document.createElement("figcaption");
      caption.contentEditable = "false";
      caption.textContent = info;
      figure.append(caption);
    }
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    pre.append(code);
    figure.append(pre);
    outer.append(figure);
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
    return blockControlEvent(event);
  }
}

/**
 * #26/#27: a read-only display unit drawn with plain DOM. Unlike the React
 * atom views these carry their own content, so a footnote definition or a $$
 * block cannot depend on a context lookup or a later hydration pass.
 */
class DisplayUnitView implements NodeView {
  readonly dom: HTMLElement;
  private node: PMNode;

  constructor(node: PMNode) {
    this.node = node;
    const kind = String(node.attrs.kind);
    const outer = document.createElement("div");
    outer.className = `unit k-${kind}`;
    outer.dataset.unit = kind;
    if (kind === "footnote_definition") {
      const id = String(node.attrs.id ?? "");
      const definition = document.createElement("div");
      definition.className = "footnote-def";
      definition.id = `fn-${id}`;
      const label = document.createElement("span");
      label.className = "footnote-label";
      label.textContent = `[^${id}]:`;
      const body = document.createElement("span");
      body.textContent = ` ${String(node.attrs.content ?? "")} `;
      const back = document.createElement("a");
      back.className = "footnote-backref";
      back.href = `#fnref-${id}`;
      back.textContent = "↩";
      back.setAttribute("aria-label", "Back to the footnote reference");
      back.addEventListener("click", (event) => {
        event.preventDefault();
        document.querySelector(`[data-footnote-ref="${CSS.escape(id)}"]`)?.scrollIntoView();
      });
      definition.append(label, body, back);
      outer.append(definition);
    } else {
      const tex = String(node.attrs.content ?? "");
      const box = document.createElement("div");
      box.className = "u-math-display";
      box.textContent = tex;
      void renderMathHtml(tex, true).then((html) => { if (html) box.innerHTML = html; });
      outer.append(box);
    }
    this.dom = outer;
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type || node.attrs.kind !== this.node.attrs.kind) return false;
    this.node = node;
    return true;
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
  units: Unit[];
  bytes: Uint8Array;
  canWrite: boolean;
  parts: PartsContext;
  unitAt: (pos: number | undefined) => Unit | null;
  editCell: (unit: Unit, row: number, column: number, value: string) => Promise<void>;
  editCells: (unit: Unit, cells: { row: number; column: number; value: string }[]) => Promise<void>;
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
};

const ViewContext = createContext<ViewState | null>(null);

/** A block that is not text or code: a table, a diagram, raw HTML, and the rest. Read-only. */
function AtomUnitNode({ node, getPos }: ReactNodeViewProps) {
  const view = useContext(ViewContext);
  const blockMounted = view?.blockMounted;
  useLayoutEffect(() => { blockMounted?.(); }, [blockMounted]);
  const kind = String(node.attrs.kind);
  if (!view) return <NodeViewWrapper className={`unit k-${kind}`} data-unit={kind} />;
  // Definitions and $$ blocks are display-only synthetic kinds: the core still
  // sends them as paragraph units, so find them by hash when the position is
  // not available yet.
  const synthetic = kind === "footnote_definition" || kind === "math_block";
  const unit = synthetic
    ? view.units.find((u) => u.hash === node.attrs.hash) ?? view.unitAt(getPos())
    : view.unitAt(getPos()) ?? view.units.find((u) => u.hash === node.attrs.hash && (u.kind === kind || kind === "task")) ?? null;
  const text = (start: number, end: number) => visibleOf(view.bytes, start, end);
  let body: ReactNode = null;
  /** An embed drawn in this block, by its bytes from `from` on. */
  const embeds = (from: number, find: (unit: Unit, bytes: Uint8Array, start: number, end: number) => EmbedSpot | null): EmbedPlace | null =>
    view.canWrite && unit ? (embed) => {
      const spot = find(unit, view.bytes, from + embed.start, from + embed.end);
      return spot && embedActions(embed, (change) => view.changeEmbed(getPos, spot, change, unit), () => view.openSource(unit));
    } : null;
  if (unit) {
    if (kind === "task") {
      const rest = unit.vaultTask ? continuation(unit) : [];
      body = unit.vaultTask && view.taskActions && <TaskPanel task={unit.vaultTask} actions={view.taskActions} canWrite={view.canWrite}
        title={unit.titleInline && <InlineView nodes={unit.titleInline} ctx={view.parts} />}
        extra={rest.length > 0 && <InlineView nodes={rest} ctx={view.parts} />} />;
    } else if (kind === "table") {
      body = (
        <TableGrid unit={unit} text={(start, end) => decoder.decode(view.bytes.subarray(start, end))}
          canWrite={view.canWrite} ctx={view.parts} onCellEdit={view.editCell}
          onPlanEdit={view.canWrite ? view.planTable : undefined} embedPlace={embeds(0, cellEmbed)} />
      );
    } else if (kind === "callout") {
      body = <EmbedPlaceContext.Provider value={embeds(unit.start, exactEmbed)}>
        <CalloutBlock raw={visibleRaw(view.bytes, unit.start, unit.end)} ctx={view.parts} />
      </EmbedPlaceContext.Provider>;
    } else if (kind === "fence" && /^\s*(`{3,}|~{3,})\s*(csv|tsv)\s*(?:\r?\n|$)/i.test(text(unit.start, unit.end))) {
      body = <CsvFenceView host={view.parts.host} notePath={view.parts.notePath} unitStart={unit.start} unitHash={unit.hash}
        canWrite={view.canWrite} onStatus={() => {}} onConverted={view.onConverted}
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
      style={kind === "task" && unit?.level ? { paddingLeft: indentFor("list_item", unit.level) } : undefined}>
      {body}
    </NodeViewWrapper>
  );
}

/** Read-only inline atom: a wikilink, embed, image, tag, field, or break, or text that could not be aligned. */
function InlineAtomNode({ node, getPos }: ReactNodeViewProps) {
  const view = useContext(ViewContext);
  const inline = node.attrs.node as Inline;
  const latest = useRef(view);
  latest.current = view;
  const embed = inline.t === "image" || inline.t === "embed";
  const canWrite = view?.canWrite ?? false;
  /** What the embed's bar may do to its text; the same object while the note may be written. */
  const actions = useMemo<EmbedActions | null>(() => {
    if (!embed || !canWrite) return null;
    return embedActions(inline, (change) => latest.current!.changeEmbed(getPos, inline, change),
      () => { const unit = latest.current?.unitAt(getPos()); if (unit) latest.current!.openSource(unit); });
  }, [embed, canWrite, getPos, inline]);
  const content: ReactNode = inline.t === "text" ? inline.text : inline.t === "code" ? <code>{inline.text}</code>
    : view ? <InlineAtomView node={inline} ctx={view.parts} /> : null;
  const alone = inline.t === "wikilink" && soleLink(view?.unitAt(getPos())?.inline ?? []);
  return <NodeViewWrapper as="span"><SoleLinkContext.Provider value={alone}>
    <EmbedActionsContext.Provider value={actions}>{content}</EmbedActionsContext.Provider></SoleLinkContext.Provider></NodeViewWrapper>;
}

/** What an embed's bar may do, given how its text is changed. */
function embedActions(embed: Inline, change: (change: EmbedChange) => Promise<boolean>, editSource: () => void): EmbedActions {
  return {
    // `![[file|words]]` has no room for a size as well (see changedEmbed).
    resize: embed.t === "embed" && embed.label !== embed.target ? null : (width) => change({ width }),
    asLink: () => void change("link"),
    editSource,
  };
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
  private mentionPaths: string[] | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** Promises of saves queued or running right now; a flush joins them. */
  private saveInFlight: Promise<unknown> | null = null;
  private timer: number | undefined;
  private generation = 0;
  private rejectedNotice = false;
  /** True while Escape's own blur (after its flush) is in flight. */
  private blurredByEscape = false;
  /** The task window is open for a line at the caret. A save now would drop the empty line it goes to. */
  private awaitingTask = false;
  /** Undo/redo of saved edits (slice 5); see history.ts. Forgetten on a note switch. */
  readonly history = new UndoStack();
  /** True while an IME composition is open; no save runs until it ends. */
  composing = false;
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
  /** Bumped by every sync(); a deferred focus may only act for the latest. */
  private syncGeneration = 0;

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
            return false;
          },
          pointerdown: () => { this.rejectedNotice = false; return false; },
          keyup: () => { this.rejectedNotice = false; return false; },
          click: (_view, event) => {
            // Click below the last block: caret in a new empty paragraph at
            // the end (pending, saved when typed), per COMPONENTS.md.
            if (this.clickBelowLast(event)) return true;
            // #14: a web link opens outside the app; other schemes are refused.
            if (!(event.target instanceof Element)) return false;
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
      onSelectionUpdate: () => { this.updateMenu(); this.env.changed(); this.settleTasks(); },
      onBlur: ({ event }) => {
        // A touch tap may focus a menu button; that must not dismiss the card
        // before its click handler picks the item.
        const next = event.relatedTarget;
        if (!(next instanceof Element) || !next.closest(".slash-menu")) this.closeMenu();
        // Escape blurs only after its flush settles; a blur flush here would
        // queue a second save that re-captures the still-unsaved pending
        // node and reports it lost (WEB-02). The queued save covers this blur.
        if (!this.blurredByEscape && !this.awaitingTask) void this.flush({ group: true });
        this.settleTasks();
      },
    });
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
          hash: { default: "", rendered: false },
          checked: { default: null, rendered: false },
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
        return { hash: { default: "", rendered: false }, info: { default: "", rendered: false } };
      },
      renderHTML: () => ["pre", ["code", 0]],
      addNodeView() {
        return ({ node }) => new CodeUnitView(node);
      },
    });
    const atomNodeView = ReactNodeViewRenderer(AtomUnitNode, { stopEvent: () => true });
    const atomUnit = Node.create({
      name: "atomUnit",
      group: "block",
      atom: true,
      addAttributes() {
        return { kind: { default: "", rendered: false }, hash: { default: "", rendered: false },
          content: { default: "", rendered: false }, id: { default: "", rendered: false } };
      },
      renderHTML: ({ node }) => ["div", { "data-unit": node.attrs.kind }],
      addNodeView() {
        return (props) => ["footnote_definition", "math_block"].includes(String(props.node.attrs.kind))
          ? new DisplayUnitView(props.node)
          : atomNodeView(props);
      },
    });
    const inlineAtom = Node.create({
      name: "inlineAtom",
      group: "inline",
      inline: true,
      atom: true,
      addAttributes() {
        return { node: { default: null, rendered: false } };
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
          ArrowUp: () => ctl.moveMenu(-1),
          ArrowDown: () => ctl.moveMenu(1),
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
        return [ctl.guard()];
      },
    });
    // #18: token colours are decorations, so the editable code text and its
    // byte ranges are never changed by highlighting.
    const highlight = Extension.create({
      name: "frostflakeHighlight",
      addProseMirrorPlugins() {
        return [new Plugin<DecorationSet>({
          key: highlightKey,
          state: {
            init: () => DecorationSet.empty,
            apply: (tr, set) => (tr.getMeta(highlightKey) as DecorationSet | undefined)
              ?? set.map(tr.mapping, tr.doc),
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
    // A template's {{title}} reads as what will stand there. Only its look changes, never the text.
    const blanks = Extension.create({
      name: "frostflakeBlanks",
      addProseMirrorPlugins() {
        return [new Plugin({
          props: {
            decorations: (state) => {
              const words = ctl.env.blanks;
              if (!words) return null;
              const found: Decoration[] = [];
              state.doc.descendants((node, pos) => {
                for (const match of (node.isText && node.text || "").matchAll(/\{\{\s*(\w+)\s*\}\}/g)) {
                  const says = words[match[1]];
                  if (says) found.push(Decoration.inline(pos + match.index, pos + match.index + match[0].length, { class: "template-blank", "data-says": says }));
                }
              });
              return DecorationSet.create(state.doc, found);
            },
          },
        })];
      },
    });
    return [doc, text, textUnit, codeUnit, atomUnit, inlineAtom, ...schemaMarks, keys, guard, highlight, comments, blanks];
  }

  /** Rejects every user change that is not a plain inline edit inside one text or code unit. */
  private guard(): Plugin {
    return new Plugin({
      props: {
        handleDOMEvents: {
          // Slice 5: a cross-unit delete/typing arrives as a beforeinput the
          // guard transaction would reject; route range replacements (and
          // plain deletes of a non-empty range) through the one atomic
          // cross-unit edit instead. Caret-only inputs pass through.
          beforeinput: (view, event) => {
            const input = event as InputEvent;
            if (!this.editor.isEditable) return false;
            const cross = this.crossRange(view.state.selection);
            if (!cross) return false;
            if (input.inputType === "deleteContentBackward" || input.inputType === "deleteContentForward") {
              event.preventDefault();
              this.replaceCrossUnit(cross, "");
              return true;
            }
            if (input.inputType === "insertText" && input.data) {
              event.preventDefault();
              this.replaceCrossUnit(cross, input.data);
              return true;
            }
            if (input.inputType === "insertFromPaste") {
              event.preventDefault();
              const text = (input as InputEvent & { dataTransfer?: DataTransfer | null }).dataTransfer?.getData("text/plain") ?? "";
              if (text) this.replaceCrossUnit(cross, text);
              return true;
            }
            return false;
          },
        },
        // While the language picker is open, typed letters filter it instead
        // of entering the note, so "/code" stays until a language is chosen.
        handleTextInput: (view, from, to, text) => {
          if (this.menu?.kind === "languages" && from === to) {
            this.menu = { ...this.menu, query: this.menu.query + text, selected: 0 };
            this.env.changed();
            return true;
          }
          // Typing over a selection that spans units replaces it as one edit
          // (slice 5); a code unit or an atom stops it with a message.
          const cross = this.crossRange(view.state.selection);
          if (cross && from !== to) {
            this.replaceCrossUnit(cross, text);
            return true;
          }
          return false;
        },
      },
      filterTransaction: (tr) => {
        if (!tr.docChanged || tr.getMeta("frostflake")) return true;
        const allowed = tr.steps.every((step, i) => {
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
        if (!allowed) this.notifyRejected();
        return allowed;
      },
    });
  }

  private notifyRejected(): void {
    if (this.rejectedNotice) return;
    this.rejectedNotice = true;
    this.env.onStatus("Edit one block at a time for now.");
  }

  /** Paste inserts the plain text into one text or code unit; across units it is one edit (slice 5). */
  private paste(view: EditorView, event: ClipboardEvent): boolean {
    const { state } = view;
    const sel = state.selection;
    const files = Array.from(event.clipboardData?.files ?? []);
    // Any pasted file is imported into the vault and its embed inserted at
    // the cursor (WEB-04); plain text keeps the existing path.
    if (files.length && this.env.host.importAttachment && this.env.canWrite) {
      event.preventDefault();
      void this.importFiles(view, files, sel.from, sel.to);
      return true;
    }
    const text = event.clipboardData?.getData("text/plain") ?? "";
    const cross = this.crossRange(sel);
    if (cross) {
      if (text) this.replaceCrossUnit(cross, text);
      return true;
    }
    if (!this.inOneBlock(sel)) return true;
    if (text) this.insertPastedText(view, sel, text);
    return true;
  }

  /**
   * Plain text is written as the lines the editor shows. A single newline
   * inside a unit would parse back as a soft break (the words join with a
   * space), so every pasted line becomes its own paragraph node: the DOM
   * before the debounced save is then the same structure the bytes rebuild.
   */
  private insertPastedText(view: EditorView, sel: Selection, text: string): void {
    const lines = pasteLines(text);
    // A non-empty selection inside one block goes through the same split: the
    // raw insertText fallback would keep the clipboard newlines in one unit
    // and the next reparse would render them as a space.
    if (lines.length <= 1 || !(sel instanceof TextSelection) || sel.$from.depth !== 1) {
      view.dispatch(view.state.tr.insertText(text, sel.from, sel.to));
      return;
    }
    const index = sel.$from.index(0);
    const entry = this.entries[index];
    const node = view.state.doc.child(index);
    if (!entry || !node || (entry.kind !== "text" && entry.kind !== "pending")) {
      view.dispatch(view.state.tr.insertText(text, sel.from, sel.to));
      return;
    }
    const start = offsetOf(view.state.doc, index) + 1;
    const from = Math.min(sel.$from.parentOffset, node.content.size);
    const to = Math.min(sel.to - start, node.content.size);
    if (from > to) return;
    const parts = pasteParts(textAndMarks(node).text, from, to, lines);
    const anchor = entry.unit ?? entry.after ?? null;
    let tr = view.state.tr;
    // The old suffix moves to the last pasted line: remove it here, or the
    // user's words appear twice in the saved note.
    tr = tr.delete(start + parts.deleteFrom, Math.min(start + parts.deleteTo, start + node.content.size));
    tr = tr.insertText(parts.first, start + parts.deleteFrom);
    view.dispatch(tr.setMeta("frostflake", "local"));
    for (let i = 1; i < lines.length; i += 1) {
      this.insertPendingAt(index + i, anchor);
      const at = view.state.selection.from;
      const line = i === lines.length - 1 ? parts.last : lines[i];
      view.dispatch(view.state.tr.insertText(line, at).setMeta("frostflake", "local"));
    }
    void this.flush();
  }

  /** A file dropped from the system into the note: import it and insert its embed at the drop position (WEB-04). */
  private drop(view: EditorView, event: DragEvent): boolean {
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
      view.dispatch(view.state.tr.insertText(text, at, at));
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
    const before = view.state.doc;
    const at = view.posAtCoords({ left: detail.x, top: detail.y })?.pos ?? view.state.selection.from;
    try {
      const imported = await this.env.host.importPaths({ paths: detail.paths, notePath: path });
      this.env.onFilesImported?.();
      if (!view.dom.isConnected || this.editor.isDestroyed || this.base?.path !== path || !this.env.canWrite) return;
      if (!view.state.doc.eq(before)) {
        this.env.onStatus(t("files.dropNoteChanged", "The files were imported. The note changed before their links could be inserted."));
        return;
      }
      view.dispatch(view.state.tr.insertText(imported.map((item) => item.embed).join(" "), at));
      view.focus();
    } catch (error) {
      this.env.onStatus(errorMessage(error));
    }
  };

  /** Quick-switcher "Insert template…": insert at the caret (or selection). */
  private insertTemplateEvent = async (event: Event) => {
    const detail = (event as CustomEvent<{ path: string; templatePath: string }>).detail;
    if (!detail?.templatePath || !this.base || this.base.path !== detail.path) return;
    await this.insertTemplateAtCaret(detail.templatePath, this.editor.state.selection);
  };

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
    let at = from;
    let end = to;
    let landed = 0;
    for (const file of files) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const imported = await host.importAttachment({ bytes, name: file.name, notePath });
        const text = imported.embed;
        view.dispatch(view.state.tr.insertText(text, at, end));
        at += text.length;
        end = at;
        landed += 1;
        this.env.onFilesImported?.();
      } catch (error) {
        this.env.onStatus(
          landed > 0
            ? t("files.pastePartial", "{landed} of {total} files were imported; {name} was not.", {
                landed, total: files.length, name: file.name,
              })
            : errorMessage(error),
        );
        return;
      }
    }
    view.focus();
  }

  /**
   * The endpoints of a selection spanning more than one top-level node, as
   * entry indexes and offsets in the nodes' text; null when it sits inside
   * one node. Blank units have no node, so indexes count shown nodes only;
   * the caller maps them back to base units.
   */
  private crossRange(sel: Selection): { head: number; from: number; tail: number; to: number } | null {
    if (sel.empty) return null;
    const { $from, $to } = sel;
    if ($from.depth !== 1 || $to.depth !== 1) return null;
    const head = $from.index(0);
    const tail = $to.index(0);
    if (head === tail) return null;
    return { head, from: $from.parentOffset, tail, to: $to.parentOffset };
  }

  /**
   * Replaces a cross-unit selection with `text` as one atomic edit (slice 5):
   * flushes the open edits first, then plans the steps over the saved base
   * (per-unit steps, one planTransaction, one editNote). Endpoints are
   * re-resolved against the flushed base by unit hash, else by the kept
   * prefix/suffix text; when they cannot be found the edit is refused and
   * nothing is written. A selection touching a non-text unit (table, fence,
   * atom, pending) likewise refuses with a message.
   */
  private replaceCrossUnit(range: { head: number; from: number; tail: number; to: number }, text: string): void {
    const base = this.base;
    if (!base) return;
    const shown = base.units.filter(isShown);
    const headUnit = shown[range.head];
    const tailUnit = shown[range.tail];
    const headEntry = this.entries[range.head];
    const tailEntry = this.entries[range.tail];
    if (!headUnit || !tailUnit || !headEntry?.unit || !tailEntry?.unit) {
      this.notifyRejected();
      return;
    }
    if (headEntry.kind !== "text" || tailEntry.kind !== "text") {
      this.notifyRejected();
      return;
    }
    const spec: CrossSpec = {
      headHash: headUnit.hash, headStart: headUnit.start,
      headPrefix: textAndMarks(this.editor.state.doc.child(range.head)).text.slice(0, range.from),
      tailHash: tailUnit.hash, tailStart: tailUnit.start,
      tailSuffix: textAndMarks(this.editor.state.doc.child(range.tail)).text.slice(range.to),
      headIndex: range.head, tailIndex: range.tail,
      from: range.from, to: range.to, text,
    };
    void this.enqueue(async () => {
      await this.save();
      await this.applyCrossUnit(spec);
    });
  }

  /** The resolved endpoints of a cross-unit replacement against a fresh base. */
  private applyCrossUnit(spec: CrossSpec): Promise<void> {
    const base = this.base;
    if (!base) return Promise.resolve();
    const resolve = (hash: string, start: number, kept: string, atStart: boolean) => {
      const byHash = findUnit(base.units, hash, start);
      if (byHash) return byHash;
      // The unit was edited by the flush (its hash changed): find the text unit
      // whose text still starts (head) or ends (tail) with the kept part.
      return base.units.find((unit) => TEXT_KINDS.has(unit.kind)
        && (atStart
          ? visibleOf(base.bytes, unit.content_start, unit.content_end).startsWith(kept)
          : visibleOf(base.bytes, unit.content_start, unit.content_end).endsWith(kept))) ?? null;
    };
    let head = resolve(spec.headHash, spec.headStart, spec.headPrefix, true);
    let tail = resolve(spec.tailHash, spec.tailStart, spec.tailSuffix, false);
    // Position fallback: the shown units in order (hash/text misses happen
    // when the flush saved an edit inside an endpoint unit).
    const shownNow = base.units.filter(isShown);
    if (!head) head = shownNow[spec.headIndex] ?? null;
    if (!tail) tail = shownNow[spec.tailIndex] ?? null;
    const deny = () => {
      this.notifyRejected();
      return Promise.resolve();
    };
    if (!head || !tail) return deny();
    const headIndex = base.units.indexOf(head);
    const tailIndex = base.units.indexOf(tail);
    if (headIndex < 0 || tailIndex <= headIndex) return deny();
    const headBuilt = buildUnit(base.bytes, head);
    const tailBuilt = buildUnit(base.bytes, tail);
    const steps = crossUnitSteps(base.bytes, base.units, [
      { text: headBuilt.map.text, marks: headBuilt.map.marks },
      { text: tailBuilt.map.text, marks: tailBuilt.map.marks },
    ], headIndex, spec.from, tailIndex, spec.to, spec.text, (unit) => TEXT_KINDS.has(unit.kind));
    if (!steps || steps.length === 0) return deny();
    // Caret byte: just after the junction in the kept head text.
    const junction = headBuilt.map.right[spec.from] ?? head.content_start;
    return this.commit(steps, CONFLICT_SAVE, junction).then(() => {
      this.editor.view.focus();
    });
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

  hasPending(): boolean {
    return this.entries.some((entry) => entry.kind === "pending");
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

  /** The unit of the node at a document position (a node view's `getPos`). */
  unitAt(pos: number | undefined): Unit | null {
    if (pos === undefined) return null;
    const doc = this.editor.state.doc;
    if (pos < 0 || pos > doc.content.size) return null;
    const index = doc.resolve(pos).index(0);
    return this.entries[index]?.unit ?? null;
  }

  /** Plans structure from the current revision after queued text edits settle. */
  editBlockStructure(plan: BlockPlan): void {
    if (!this.env.canWrite) return;
    void this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base || !this.env.canWrite) return;
      const id = ({ start, end, hash }: BlockId): BlockId => ({ start, end, hash });
      const request: BlockPlan = plan.op === "transform" ? { ...plan, unit: id(plan.unit) }
        : plan.op === "move" ? { ...plan, units: plan.units.map(id), before: plan.before && id(plan.before) }
          : { ...plan, units: plan.units.map(id) };
      const steps = await this.env.host.planBlock(base.source, request);
      if (steps.length && await this.commit(steps, t("block.conflict", "This block changed elsewhere. Review the latest version and try again."))) {
        this.env.onStatus(t("editor.saved", "Saved."));
      }
    });
  }

  formatMark(name: FormatMark) {
    const { state, view } = this.editor;
    const { selection, schema } = state;
    if (!this.env.canWrite || !this.inOneBlock(selection) || selection.$from.parent.type.name !== "textUnit") return;
    const mark = schema.marks[name];
    // Finding 5: a code span is never split; marks wrap it whole, and code at
    // a bare caret inside a span removes the span (Obsidian behaviour).
    const parent = selection.$from.parent;
    const start = selection.$from.start();
    const plan = planMark(textAndMarks(parent).marks, name, selection.$from.parentOffset, selection.$to.parentOffset);
    if (plan.kind === "none") return;
    const tr = state.tr.setMeta("frostflake", "format");
    if (plan.kind === "stored") {
      const marked = Boolean(mark.isInSet(state.storedMarks ?? selection.$from.marks()));
      if (marked) tr.removeStoredMark(mark);
      else tr.addStoredMark(mark.create());
      view.dispatch(tr);
      view.focus();
      return;
    }
    const from = start + plan.from;
    const to = start + plan.to;
    if (state.doc.rangeHasMark(from, to, mark)) tr.removeMark(from, to, mark);
    else tr.addMark(from, to, mark.create());
    view.dispatch(tr);
    view.focus();
    void this.flush();
  }

  /** Removes every inline mark from the selection (or the code span at the caret), writing the plain text back. */
  clearMarks(): void {
    const { state, view } = this.editor;
    const { selection, schema } = state;
    if (!this.env.canWrite || !this.inOneBlock(selection) || selection.$from.parent.type.name !== "textUnit") return;
    const keys = textAndMarks(selection.$from.parent).marks;
    const range = selection.empty
      ? codeSpanAt(keys, selection.$from.parentOffset)
      : expandToCodeSpans(keys, selection.$from.parentOffset, selection.$to.parentOffset);
    if (!range || range.from === range.to) return;
    const start = selection.$from.start();
    const tr = state.tr.setMeta("frostflake", "format");
    for (const mark of Object.values(schema.marks)) tr.removeMark(start + range.from, start + range.to, mark);
    view.dispatch(tr);
    view.focus();
    void this.flush();
  }

  /**
   * Tab / Shift+Tab: a list item or task indents or outdents with its
   * children (byte patches at the note's revision, like the outliner); in a
   * code block Tab inserts the block's indentation. Elsewhere the key is kept
   * in the editor so focus never jumps out while typing.
   */
  tab(dir: 1 | -1): boolean {
    if (this.menu) return true;
    const { state, view } = this.editor;
    const sel = state.selection;
    if (!this.editor.isEditable || !view.hasFocus()) return false;
    const { $from } = sel;
    if ($from.depth !== 1) return true;
    const parent = $from.parent;
    if (parent.type.name === "codeUnit") {
      const code = parent.textContent;
      const unit = codeIndentUnit(code);
      const start = $from.start();
      const fromOffset = $from.parentOffset;
      const toOffset = sel.$to.sameParent($from) ? sel.$to.parentOffset : fromOffset;
      // Every line the selection touches (or the caret's line).
      const lineStarts: number[] = [];
      let at = code.lastIndexOf("\n", fromOffset - 1) + 1;
      while (at <= toOffset) {
        lineStarts.push(at);
        const next = code.indexOf("\n", at);
        if (next < 0 || next >= toOffset) break;
        at = next + 1;
      }
      let tr = state.tr;
      if (dir === 1 && sel.empty) {
        tr = tr.insertText(unit, sel.from, sel.to);
      } else {
        for (const line of [...lineStarts].reverse()) {
          if (dir === 1) tr = tr.insertText(unit, start + line);
          else {
            const cut = codeOutdent(code, line, unit);
            if (cut) tr = tr.delete(start + line, start + line + cut);
          }
        }
      }
      if (tr.docChanged) view.dispatch(tr);
      return true;
    }
    if (parent.type.name !== "textUnit" || String(parent.attrs.kind) !== "list_item" || !this.env.canWrite) return true;
    const index = $from.index(0);
    const entry = this.entries[index];
    const offset = $from.parentOffset;
    if (!entry?.unit) return true;
    void this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base || !this.env.canWrite) return;
      const current = findUnit(base.units, entry.unit!.hash, entry.unit!.start) ?? entry.unit!;
      const result = listIndent(base.source, current.content_start, dir);
      if (!result) return;
      const caret = this.cursorByte(entry, offset, base.units);
      await this.commitPatches(result.patches, t("block.conflict", "This block changed elsewhere. Review the latest version and try again."),
        caret === undefined ? undefined : caret + result.shift);
      this.editor.view.focus();
    });
    return true;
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
    const { selection } = this.editor.state;
    const node = selection.$from.parent;
    if (node.type.name !== "textUnit") return null;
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
    const { state } = this.editor;
    const { selection, schema, storedMarks } = state;
    const types: FormatMark[] = ["strong", "em", "del", "code"];
    return types.filter((type) => selection.empty
      ? Boolean(schema.marks[type].isInSet(storedMarks ?? selection.$from.marks()))
      : state.doc.rangeHasMark(selection.from, selection.to, schema.marks[type]));
  }

  /** Opens the slash card at the caret without typing a slash. */
  openBlockMenu(): void {
    const { state, view } = this.editor;
    const sel = state.selection;
    if (!this.editor.isEditable || !(sel instanceof TextSelection) || !sel.empty
      || sel.$from.depth !== 1 || sel.$from.parent.type.name !== "textUnit") return;
    const coords = view.coordsAtPos(sel.from);
    this.menu = { kind: "items", query: "", selected: 0, x: coords.left, y: coords.bottom + 6,
      from: sel.from, to: sel.from };
    this.env.changed();
  }

  commentSelection(): CommentSelection | null {
    const base = this.base;
    const selection = this.editor.state.selection;
    if (!base || selection.empty || !this.inOneBlock(selection)) return null;
    const map = this.entries[selection.$from.index(0)]?.map;
    const start = map?.right[selection.$from.parentOffset];
    const end = map?.left[selection.$to.parentOffset];
    if (start === undefined || end === undefined || !Number.isInteger(start) || !Number.isInteger(end) || start >= end) return null;
    return { start, end, revision: base.revision };
  }

  paintComments(items: Comment[], revision: string) {
    const base = this.base;
    if (!base || base.revision !== revision || this.editor.isDestroyed) return;
    const { state, view } = this.editor;
    const decorations = items.flatMap((item) => {
      if (item.anchor_start_byte === null || item.anchor_end_byte === null) return [];
      const start = positionAt(state.doc, this.entries, item.anchor_start_byte, base.bytes);
      const end = positionAt(state.doc, this.entries, item.anchor_end_byte, base.bytes);
      return start !== null && end !== null && start < end
        ? [Decoration.inline(start, end, { class: "comment-range", "data-comment-at": String(item.anchor_start_byte) })] : [];
    });
    const current = commentsKey.getState(state)?.find() ?? [];
    if (current.length === decorations.length &&
      current.every((item, index) => item.from === decorations[index].from && item.to === decorations[index].to)) return;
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
        this.history.record(base.source, saved.source, Date.now(), false);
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
    const { selection, doc } = this.editor.state;
    const unit = this.entries[selection.$from.index(0)]?.unit;
    if (unit && selection.$from.pos <= doc.content.size) {
      this.editBlockStructure({ op: "transform", unit, kind });
      this.editor.view.focus();
    }
  }

  insertFormatted(source: string, block = false) {
    const { view, state } = this.editor;
    const { selection } = state;
    if (!this.env.canWrite || !this.inOneBlock(selection)) return;
    const next = block && selection.$from.parent.content.size > 0 ? `\n\n${source}\n\n` : source;
    view.dispatch(state.tr.insertText(next, selection.from, selection.to));
    view.focus();
    void this.flush();
  }

  insertLink(address: string, embed: boolean) {
    const { doc, selection } = this.editor.state;
    const text = doc.textBetween(selection.from, selection.to, "", "").replace(/[\[\]\\]/g, "\\$&");
    this.insertFormatted(embed ? `![[${address}]]` : `[${text || address}](${address})`);
  }

  /** Links the selection, or the caret, to a note; selected text stays as the link's text. */
  insertNoteLink(target: string) {
    const { doc, selection } = this.editor.state;
    const text = doc.textBetween(selection.from, selection.to, "", "").replace(/[\[\]|]/g, " ").trim();
    this.insertFormatted(text && text !== target ? `[[${target}|${text}]]` : `[[${target}]]`);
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
      this.history.record(base.source, saved.source, Date.now(), false);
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

  private highlightGeneration = 0;

  /** #18: colours code tokens as decorations; the editable text and bytes stay as they are. */
  private paintHighlight(): void {
    const generation = ++this.highlightGeneration;
    const jobs: Promise<Decoration[]>[] = [];
    this.editor.state.doc.forEach((node, offset) => {
      if (node.type.name !== "codeUnit") return;
      const lang = String(node.attrs.info ?? "").split(/\s+/)[0] ?? "";
      jobs.push(highlightTokens(node.textContent, lang).then((tokens) => tokens.map((token) =>
        Decoration.inline(offset + 1 + token.from, offset + 1 + token.to, { class: token.className }))));
    });
    const before = highlightKey.getState(this.editor.state);
    if (jobs.length === 0 && (!before || before.find().length === 0)) return;
    void Promise.all(jobs).then((groups) => {
      if (generation !== this.highlightGeneration || this.editor.isDestroyed) return;
      const { view } = this.editor;
      const set = DecorationSet.create(view.state.doc, groups.flat());
      view.dispatch(view.state.tr.setMeta(highlightKey, set)
        .setMeta("frostflake", "highlight").setMeta("addToHistory", false));
    });
  }

  // ---- Building nodes and syncing the document -----------------------------

  /** `typing` keeps a task's line as text while the caret is still in it. */
  private build(unit: Unit, bytes: Uint8Array, displayMarker = "", typing = false): { node: PMNode; entry: Entry } | null {
    const schema = this.editor.schema;
    if (unit.kind === "bom" || unit.kind === "blank" || unit.kind === "frontmatter") return null;
    if (unit.vaultTask && !typing) {
      return {
        node: schema.nodes.atomUnit.create({ kind: "task", hash: unit.hash }),
        entry: { kind: "atom", unit, map: null, baseText: "", baseMarks: [] },
      };
    }
    if (unit.kind === "quote" && calloutSource(visibleOf(bytes, unit.start, unit.end))) {
      return {
        node: schema.nodes.atomUnit.create({ kind: "callout", hash: unit.hash }),
        entry: { kind: "atom", unit, map: null, baseText: "", baseMarks: [] },
      };
    }
    // #26/#27: definitions and $$ blocks are read-only rendered atoms. Their
    // bytes stay in the note; only the view changes.
    if (unit.kind === "paragraph") {
      const shownText = visibleOf(bytes, unit.start, unit.end);
      const mathTex = mathBlockOf(shownText);
      const definition = footnoteDefinition(shownText);
      const kind = mathTex !== null ? "math_block" : definition ? "footnote_definition" : null;
      if (kind) {
        return {
          node: schema.nodes.atomUnit.create({ kind, hash: unit.hash,
            content: mathTex ?? definition?.body ?? "", id: definition?.id ?? "" }),
          entry: { kind: "atom", unit, map: null, baseText: "", baseMarks: [] },
        };
      }
    }
    if (TEXT_KINDS.has(unit.kind)) {
      const built = buildUnit(bytes, unit);
      const marker = unit.kind === "list_item"
        ? /^\s*(\d+[.)]|[-*+])/.exec(visibleOf(bytes, unit.start, unit.content_start))?.[1] ?? "-"
        : "";
      const node = schema.nodes.textUnit.create({
        kind: unit.kind,
        level: unit.level,
        hash: unit.hash,
        checked: unit.task?.checked ?? null,
        marker,
        displayMarker,
        ordered: unit.ordered,
      }, this.contentNodes(built.pieces));
      return {
        node,
        entry: { kind: "text", unit, map: built.map, baseText: built.map.text, baseMarks: built.map.marks },
      };
    }
    if (unit.kind === "fence") {
      const body = fenceBody(bytes, unit);
      const sheetInfo = body.info.trim().toLowerCase();
      // CSV/TSV fences are live grids (atom units), not editable code blocks.
      if (fenceKind(body.info) === "code" && sheetInfo !== "csv" && sheetInfo !== "tsv") {
        const built = buildPlain(bytes, body.start, body.end);
        const content = built.map.text ? [schema.text(built.map.text)] : [];
        const node = schema.nodes.codeUnit.create({ hash: unit.hash, info: body.info }, content);
        return {
          node,
          entry: { kind: "code", unit, map: built.map, baseText: built.map.text, baseMarks: built.map.marks },
        };
      }
    }
    return {
      node: schema.nodes.atomUnit.create({ kind: unit.kind, hash: unit.hash }),
      entry: { kind: "atom", unit, map: null, baseText: "", baseMarks: [] },
    };
  }

  /** Inline nodes for a text unit's pieces: text with marks, and atoms. */
  private contentNodes(pieces: Piece[]): PMNode[] {
    const schema = this.editor.schema;
    return pieces.map((piece) => {
      if (piece.kind === "atom") return schema.nodes.inlineAtom.create({ node: stripRanges(piece.node) });
      const marks = piece.marks.map((mark) => schema.marks[mark.type].create(
        mark.type === "link" ? { href: mark.href ?? "" } : null,
      ));
      return schema.text(piece.text, marks);
    });
  }

  /**
   * Dirty text and code nodes, and non-empty pending nodes, with their
   * current text. Consecutive pending nodes that share one anchor (Enter
   * at the end of a pending paragraph creates the next one after the same
   * unit) are ONE pending block: their texts join with newlines into a
   * single append, never two inserts at the same byte (WEB-02).
   */
  private capture(): Captured[] {
    const out: Captured[] = [];
    this.editor.state.doc.forEach((node, _offset, index) => {
      const entry = this.entries[index];
      if (!entry) return;
      if (entry.kind === "pending") {
        const { text, marks } = textAndMarks(node);
        if (text.length === 0) return;
        const prev = out[out.length - 1];
        const sameAnchor = prev && prev.entry.kind === "pending"
          && (prev.entry.after?.hash ?? "") === (entry.after?.hash ?? "")
          && (prev.entry.after?.start ?? -1) === (entry.after?.start ?? -1);
        if (sameAnchor) {
          prev.text += pendingSeparator(entry.after?.kind ?? null, prev.text) + text;
          prev.marks = [...prev.marks, ...(prev.marks.length ? [prev.marks[prev.marks.length - 1]] : []), ...marks];
          (prev.extraEntries ??= []).push(entry);
        } else {
          out.push({ entry, text, marks, planned: [] });
        }
        return;
      }
      if (entry.kind !== "text" && entry.kind !== "code") return;
      let { text, marks } = textAndMarks(node);
      // Enter in a task already made the next checkbox. If the user typed the
      // marker again, it is not prose: strip it from the captured edit so the
      // saved bytes never read "- [ ] - [ ] Bread".
      if (entry.unit?.task && this.base) {
        const prefix = visibleRaw(this.base.bytes, entry.unit.start, entry.unit.content_start);
        const stripped = stripDuplicateTaskMarker(prefix, text);
        if (stripped !== text) {
          marks = marks.slice(text.length - stripped.length);
          text = stripped;
        }
      }
      if (text !== entry.baseText || !sameList(marks, entry.baseMarks)) {
        out.push({ entry, text, marks, planned: [] });
      }
    });
    return out;
  }

  /**
   * Moves the dirty entries (and pending nodes) onto a newer note: each one
   * follows its unit by hash, shifted by how far the unit moved. A unit that
   * changed or vanished takes its entry out (`discard`); its text is returned.
   */
  private relocate(units: Unit[], discard: Set<Entry>, skip: Set<Entry> = new Set()): string[] {
    const lost: string[] = [];
    for (const captured of this.capture()) {
      const { entry } = captured;
      if (skip.has(entry) || discard.has(entry)) continue;
      if (entry.kind === "pending") {
        if (entry.after) entry.after = findUnit(units, entry.after.hash, entry.after.start);
        if (entry.before) entry.before = findUnit(units, entry.before.hash, entry.before.start);
        continue;
      }
      const found = findUnit(units, entry.unit!.hash, entry.unit!.start);
      if (found) {
        entry.map = shiftMap(entry.map!, found.start - entry.unit!.start);
        entry.unit = found;
      } else {
        lost.push(captured.text);
        discard.add(entry);
      }
    }
    return lost;
  }

  /**
   * Makes the document show `units` of `snapshot`: rebuilds only the nodes that
   * changed (the common prefix and suffix of equal nodes stay), keeps dirty and
   * non-empty pending nodes where they are tracked, and places the cursor.
   */
  private sync(snapshot: Snapshot, units: Unit[], options: SyncOptions = {}): void {
    this.generation += 1;
    this.syncGeneration += 1;
    const { editor } = this;
    const bytes = encoder.encode(snapshot.source);
    // #12: numbering is display-only. Compute it over the whole note; the
    // bytes keep the `1.` the user typed on every line.
    const rawMarkers = units.map((unit) => unit.kind === "list_item"
      ? /^\s*(\d+[.)]|[-*+])/.exec(visibleOf(bytes, unit.start, unit.content_start))?.[1] ?? "-"
      : "");
    const markers = displayMarkers(units, rawMarkers);
    const oldDoc = editor.state.doc;
    const oldNodes: PMNode[] = [];
    oldDoc.forEach((node) => { oldNodes.push(node); });
    const oldEntries = this.entries;
    const discard = options.discard ?? new Set<Entry>();
    // A line that has just become a task stays text until the caret leaves it.
    const typed = this.base?.path === snapshot.path && editor.view.hasFocus() && editor.state.selection.$from.depth === 1
      ? oldEntries[editor.state.selection.$from.index(0)] : undefined;
    const typing = typed?.kind === "text" && typed.map ? trackSpan(units, typed.map)?.first ?? -1 : -1;
    this.base = { path: snapshot.path, source: snapshot.source, revision: snapshot.revision, bytes, units };

    // Dirty nodes and non-empty pending nodes are the editor's own text: they stay.
    const kept = new Map<number, { node: PMNode; entry: Entry; last: number }>();
    const pendings: { node: PMNode; entry: Entry }[] = [];
    const beforePendings: { node: PMNode; entry: Entry }[] = [];
    oldNodes.forEach((node, i) => {
      const entry = oldEntries[i];
      if (!entry || discard.has(entry)) return;
      if (entry.kind === "pending") {
        if (textAndMarks(node).text.length === 0) return;
        // An unsaved paragraph above a unit must stay above it across a sync;
        // an `after`-anchored one belongs below its anchor as before.
        (entry.before ? beforePendings : pendings).push({ node, entry });
        return;
      }
      if (entry.kind !== "text" && entry.kind !== "code") return;
      const { text, marks } = textAndMarks(node);
      if (text === entry.baseText && sameList(marks, entry.baseMarks)) return;
      // TYP-01: several Enter-separated pending paragraphs are captured as
      // ONE append, and the save maps that merged text onto one paragraph
      // unit. The head node itself still holds only its first line: keeping
      // it as a dirty node would absorb the saved unit and roll the editor
      // back to that first line while the file holds every line. Rebuild
      // that node from the saved bytes. A node with text beyond the saved
      // prefix is a real edit typed during the save and stays dirty.
      if (options.rebased?.has(entry) && text.length > 0 && text !== entry.baseText
        && entry.baseText.startsWith(text)) return;
      const span = entry.map ? trackSpan(units, entry.map) : null;
      if (!span) {
        this.env.lost(text);
        return;
      }
      const unit = units[span.first];
      const prefix = unit ? visibleRaw(bytes, unit.start, unit.content_start) : "";
      // The save's strip changed only the captured text, not the ProseMirror
      // node. Rebuild from the clean bytes so the last checkbox shows "B",
      // not "- [ ] B", before the next reload (R1).
      if (rebuildFromBytes({
        rebased: Boolean(options.rebased?.has(entry)), liveText: text, baseText: entry.baseText,
        taskPrefix: taskMarkerOf(prefix),
      })) return;
      // The same applies when the saved bytes parse the typed Markdown into
      // structure: a fast-typed "- [ ] A" is saved as a task item whose visible
      // text is "A". Keeping the raw node would show the typed syntax beside
      // the freshly built item, so rebuild it from the saved bytes (finding 1).
      if (options.rebased?.has(entry) && text === entry.baseText
        && buildUnit(bytes, unit).map.text !== text) return;
      kept.set(span.first, { node, entry, last: span.last });
    });
    const absorbed = new Set<number>();
    for (const [first, keep] of kept) {
      for (let u = first + 1; u <= keep.last; u += 1) if (isShown(units[u])) absorbed.add(u);
    }

    type Slot = { node: PMNode; entry: Entry; first: number; last: number;
      pendings: { node: PMNode; entry: Entry }[]; beforePendings: { node: PMNode; entry: Entry }[] };
    const slots: Slot[] = [];
    units.forEach((unit, u) => {
      if (!isShown(unit) || absorbed.has(u)) return;
      const keep = kept.get(u);
      if (keep) {
        keep.entry.unit = unit;
        if (keep.node.type.name === "textUnit" && String(keep.node.attrs.displayMarker ?? "") !== markers[u]) {
          keep.node = keep.node.type.create({ ...keep.node.attrs, displayMarker: markers[u] }, keep.node.content);
        }
        slots.push({ node: keep.node, entry: keep.entry, first: u, last: keep.last, pendings: [], beforePendings: [] });
        return;
      }
      const made = this.build(unit, bytes, markers[u], u === typing);
      if (made) slots.push({ node: made.node, entry: made.entry, first: u, last: u, pendings: [], beforePendings: [] });
    });

    // A pending node follows its unit; without one (or a vanished one) it goes last.
    const tail: { node: PMNode; entry: Entry }[] = [];
    for (const pending of beforePendings) {
      const target = pending.entry.before;
      const index = target ? units.findIndex((u) => u.hash === target.hash && u.start === target.start) : -1;
      const slot = index >= 0 ? slots.find((s) => s.first <= index && index <= s.last) : undefined;
      if (slot) slot.beforePendings.push(pending);
      else tail.push(pending);
    }
    for (const pending of pendings) {
      const after = pending.entry.after;
      const index = after ? units.findIndex((u) => u.hash === after.hash && u.start === after.start) : -1;
      const slot = index >= 0 ? slots.find((s) => s.first <= index && index <= s.last) : undefined;
      if (slot) slot.pendings.push(pending);
      else tail.push(pending);
    }
    const newNodes: PMNode[] = [];
    const newEntries: Entry[] = [];
    for (const slot of slots) {
      for (const pending of slot.beforePendings) {
        newNodes.push(pending.node);
        newEntries.push(pending.entry);
      }
      newNodes.push(slot.node);
      newEntries.push(slot.entry);
      for (const p of slot.pendings) {
        newNodes.push(p.node);
        newEntries.push(p.entry);
      }
    }
    for (const p of tail) {
      newNodes.push(p.node);
      newEntries.push(p.entry);
    }

    // Where the cursor was, in bytes, before the nodes change. Captured
    // before the pending node below joins newNodes: on a note switch the
    // old document's sizes must never be read against the new one.
    const { state } = editor;
    const sel = state.selection;
    const oldIndex = sel.$from.depth >= 1 ? sel.$from.index(0) : -1;

    // The trailing pending paragraph is part of THIS document, not a later
    // insert. An empty (blank/BOM-only) note has no shown nodes, so it
    // follows nothing; a note whose last shown unit is real content (a
    // freshly created "# Title\n") follows that unit. Building it here
    // means the first keystroke after opening already lands in a node that
    // exists with the caret in it: there is no insert-then-focus window --
    // and for the created note, no caret stranded in the heading -- to lose
    // it in. Only a fresh load (a note switch) gets one: a sync that follows
    // an outside change must not yank the caret to the end of the note.
    const isFreshLoad = oldEntries.length === 0;
    const oldChildCount = oldNodes.length;
    const isEmptyDoc = isEmptyDocumentUnits(units);
    if (this.env.canWrite && isFreshLoad && !newEntries.some((entry) => entry.kind === "pending")
      && (isEmptyDoc || newNodes.length > 0)) {
      const after = isEmptyDoc ? null : (newEntries[newEntries.length - 1]?.unit ?? null);
      newNodes.push(editor.schema.nodes.textUnit.create(PENDING_ATTRS));
      newEntries.push({ kind: "pending", unit: null, map: null, baseText: "", baseMarks: [], after });
    }
    this.entries = newEntries;

    // Replace only the changed middle, so later nodes keep their DOM.
    // Computed here, against the final newNodes (pending included): the
    // common prefix/suffix lengths must describe this document, or the
    // replacement range walks off the end of it.
    const limit = Math.min(oldNodes.length, newNodes.length);
    let prefix = 0;
    while (prefix < limit && oldNodes[prefix].eq(newNodes[prefix])) prefix += 1;
    let suffix = 0;
    while (suffix < limit - prefix && oldNodes[oldNodes.length - 1 - suffix].eq(newNodes[newNodes.length - 1 - suffix])) {
      suffix += 1;
    }
    const starts: number[] = [];
    let total = 0;
    for (const node of oldNodes) {
      starts.push(total);
      total += node.nodeSize;
    }
    const startOf = (index: number) => (index < oldNodes.length ? starts[index] : total);
    const from = startOf(prefix);
    const to = startOf(oldNodes.length - suffix);
    const middle = newNodes.slice(prefix, newNodes.length - suffix);
    const replaced = oldIndex >= prefix && oldIndex < oldNodes.length - suffix;
    let byte = options.restoreByte;
    if (byte === undefined && replaced) byte = this.cursorByte(oldEntries[oldIndex], sel.$from.parentOffset, units);

    let tr = state.tr;
    if (from !== to || middle.length > 0) tr = tr.replaceWith(from, to, middle);
    const at = byte !== undefined ? positionAt(tr.doc, newEntries, byte, bytes) : null;
    if (at !== null) {
      tr = tr.setSelection(TextSelection.create(tr.doc, at));
    } else if (replaced || options.restoreByte !== undefined) {
      const mapped = Math.min(tr.mapping.map(sel.from), tr.doc.content.size);
      tr = tr.setSelection(Selection.near(tr.doc.resolve(mapped)));
    }
    if (tr.selection.$from.depth === 0) {
      tr = tr.setSelection(Selection.near(tr.doc.resolve(Math.min(tr.selection.from, tr.doc.content.size))));
    }
    // The pending node built above takes the caret in this same transaction:
    // no selection anywhere else (the heading of a created note included)
    // can steal the first keystroke's target. A restoreByte (an undo or a
    // save rebase) still wins: it names where the caret belongs.
    const pendingIndex = newEntries.findIndex((entry) => entry.kind === "pending");
    if (pendingIndex >= 0 && pendingIndex === newEntries.length - 1 && middle.length > 0
      && options.restoreByte === undefined && at === null && !this.editor.view.hasFocus()) {
      const lastPos = tr.doc.content.size - 1;
      // The caret sits at the END of the last paragraph (its content end),
      // never past it -- and never for a note switch, where the old
      // document's sizes do not describe this one.
      const lastNode = tr.doc.lastChild;
      const lastSize = lastNode ? lastNode.nodeSize : 0;
      if (lastPos >= 0 && lastSize >= 2 && tr.doc.childCount === newEntries.length) {
        tr = tr.setSelection(TextSelection.create(tr.doc, lastPos));
      }
    }
    if (tr.docChanged || tr.selectionSet) {
      editor.view.dispatch(tr.setMeta("frostflake", "sync").setMeta("addToHistory", false));
    }
    this.ensureEmptyCaret();
    this.env.changed();
    this.paintHighlight();
  }

  /** The byte under the cursor of a node that is about to be replaced, moved with its unit. */
  private cursorByte(entry: Entry | undefined, offset: number, units: Unit[]): number | undefined {
    if (!entry?.map || !entry.unit) return undefined;
    const q = Math.min(offset, entry.map.text.length);
    let byte = entry.map.right[q];
    if (Number.isNaN(byte)) byte = entry.map.left[q];
    if (Number.isNaN(byte)) return undefined;
    const found = findUnit(units, entry.unit.hash, entry.unit.start);
    return found ? byte + (found.start - entry.unit.start) : undefined;
  }

  /** The task this note itself is, when it is one. */
  objectTask: VaultTask | null = null;

  /** The note's units, its tasks marked. */
  private async unitsOf({ source, path, revision }: Snapshot): Promise<Unit[]> {
    const { host, tasks } = this.env;
    const units = await host.blocks(source);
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
      this.sync({ path: base.path, source: base.source, revision: base.revision }, await this.unitsOf(base));
    });
  }

  private settling = false;

  /** Draws the panel of a task whose line was typed, once the caret has left it. */
  private settleTasks(): void {
    const left = () => {
      const at = this.editor.view.hasFocus() ? this.editor.state.selection.$from.index(0) : -1;
      return this.entries.filter((entry, index) => entry.kind === "text" && entry.unit?.vaultTask && index !== at);
    };
    if (this.settling || left().length === 0) return;
    this.settling = true;
    void this.enqueue(async () => {
      await this.save();
      if (!this.composing) this.syncUnchanged(new Set(left()));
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
    const inverse = invertPatches(base.bytes, patches);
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
    this.history.record(base.source, saved.source, Date.now(), false);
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
    if (this.editor.isDestroyed) return;
    const { state, view } = this.editor;
    const { selection } = state;
    const { attrs, content } = selection.$from.parent;
    // Inside a list the line's own marker, and in a checkbox its box, is already there.
    if (selection.$from.depth === 1 && attrs.kind === "list_item") {
      this.insertFormatted(line.replace(attrs.checked === null ? /^- / : /^- \[.\] /, ""));
    } else if (this.env.canWrite && this.inOneBlock(selection)) {
      // A line of its own: an empty line apart from the text it was asked for in.
      const before = selection.$from.parentOffset > 0 ? "\n\n" : "";
      const after = selection.$to.parentOffset < content.size ? "\n\n" : "";
      view.dispatch(state.tr.insertText(`${before}${line}${after}`, selection.from, selection.to));
      void this.flush();
    }
    this.editor.commands.blur();
  }

  /** Applies a newer note from outside: an edit that is open follows its unit, or its text is kept below. */
  async follow(snapshot: Snapshot): Promise<void> {
    if (this.base && snapshot.path !== this.base.path) this.history.clear();
    const seen = this.generation;
    let next: Unit[];
    try {
      next = await this.unitsOf(snapshot);
    } catch (error) {
      this.env.onStatus(errorMessage(error));
      return;
    }
    if (seen !== this.generation) return;
    const discard = new Set<Entry>();
    const lost = this.base ? this.relocate(next, discard) : [];
    this.sync(snapshot, next, { discard });
    if (lost.length > 0) {
      this.env.lost(lost.join("\n\n"));
      this.env.onStatus(CHANGED_ELSEWHERE);
    }
    // No stored-draft decision here: follow() must settle (and its sync
    // render land) before the anchor effect can jump. The draft check
    // runs in its own effect in RichEditor, after the jump has had its
    // chance (WEX-01/WEX-02 vs the main anchor ordering).
  }

  /** Applies a note this editor just wrote (or re-read) and tells the parent. */
  private async adopt(snapshot: Snapshot, options: SyncOptions = {}): Promise<void> {
    const next = await this.unitsOf(snapshot);
    const discard = options.discard ?? new Set<Entry>();
    const lost = this.base ? this.relocate(next, discard) : [];
    this.sync(snapshot, next, { ...options, discard });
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
    const run = this.queue.then(job).catch((error) => {
      this.env.onStatus(errorMessage(error));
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

  /** Where the caret is, as an entry plus offset, or null outside a text node. */
  private caretSnapshot(): { entry: Entry; offset: number } | null {
    const sel = this.editor.state.selection;
    if (!(sel instanceof TextSelection) || !sel.empty) return null;
    const { $from } = sel;
    if ($from.depth !== 1) return null;
    const entry = this.entries[$from.index(0)];
    if (!entry || entry.kind === "atom") return null;
    return { entry, offset: $from.parentOffset };
  }

  /**
   * Saves the open edits now. During an IME composition nothing is saved
   * (slice 5): the flush is deferred until the composition ends, so no
   * intermediate composition text is ever planned or written.
   */
  flush(options: SaveOptions = {}): Promise<unknown> {
    // Snapshot where the caret is NOW. The save's sync() rebuilds nodes and
    // ProseMirror restores its own selection afterwards; without the
    // snapshot the caret lands in whichever node the rebuild kept, and the
    // next keystroke REPLACES the text typed so far (run 48921454478: the
    // created note kept only the last character).
    const caret = this.caretSnapshot();
    if (this.composing || this.editor.view.composing) {
      this.scheduleSave();
      return Promise.resolve(undefined);
    }
    window.clearTimeout(this.timer);
    // A save that is already queued or running covers this flush: queueing a
    // second one re-captures the same unsaved nodes against the pre-save
    // base and then discards them as lost (WEB-02, the Escape+blur race).
    if (this.saveInFlight) return this.saveInFlight;
    const run = this.enqueue(async () => {
      options.caret ??= caret;
      try {
        await this.save(options);
      } finally {
        if (this.saveInFlight === run) this.saveInFlight = null;
      }
    });
    this.saveInFlight = run;
    return run;
  }

  private scheduleSave(): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      if (this.composing || this.editor.view.composing || this.awaitingTask) {
        this.scheduleSave();
        return;
      }
      void this.flush({ group: true });
    }, SAVE_AFTER_MS);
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
      }
    }
    void this.flush();
  }

  // ---- Drafts (WEX-01/WEX-02) ----------------------------------------------
  // Every editor change also writes the whole note the editor holds to the
  // host's persistent draft store (outside the vault), with its base
  // revision and text. A reload, a crash, or a refused save in a stale
  // tab finds it on the next open; a saved draft is deleted.

  /**
   * The note text the editor now holds, built as patches over the base:
   * a text/code edit replaces its unit's visible range, a pending append
   * inserts exactly what `appendEdit` would write, at the byte its
   * anchor ends. The draft is only a safety net, but a wrong
   * reconstruction would restore text the editor never held, so nothing
   * here is guessed. `appendEdit` returns a step for the in-unit form:
   * `stepAt` inserts `text` at the anchor byte (`at..at`), which the
   * step carries - reuse it verbatim instead of recomputing the lead/tail.
   */
  private heldText(): string | null {
    const base = this.base;
    if (!base) return null;
    const captured = this.capture();
    if (captured.length === 0) return base.source;
    const patches: Patch[] = [];
    for (const c of captured) {
      if (c.entry.kind === "pending") {
        const edit = c.entry.before && !c.entry.after
          ? prependEdit(base.bytes, c.entry.before, c.text)
          : appendEdit(base.bytes, base.units, c.entry.after ?? null, c.text);
        if ("patch" in edit) {
          patches.push(edit.patch);
          continue;
        }
        const at = c.entry.after ? c.entry.after.end : c.entry.before ? c.entry.before.start : base.bytes.length;
        patches.push({ startByte: at, endByte: at, replacement: edit.step.text });
        continue;
      }
      const unit = c.entry.unit!;
      patches.push({ startByte: unit.content_start, endByte: unit.content_end, replacement: c.text });
    }
    if (patches.length === 0) return base.source;
    const bytes = encoder.encode(base.source);
    // Byte offsets are the base source's own; a patch that overlaps
    // another means the reconstruction cannot be trusted: keep no draft.
    const sorted = [...patches].sort((a, b) => a.startByte - b.startByte);
    let out = "";
    let at = 0;
    for (const patch of sorted) {
      if (patch.startByte < at) return null;
      out += decoder.decode(bytes.subarray(at, patch.startByte));
      out += patch.replacement;
      at = patch.endByte;
    }
    out += decoder.decode(bytes.subarray(at));
    return out;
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
    if (text === null) return;
    if (text === base.source) {
      this.clearDraft();
      return;
    }
    const draft: NoteDraft = {
      path: base.path, baseRevision: base.revision, baseText: base.source, text, time: Date.now(),
    };
    this.draft = draft;
    this.draftStored = false;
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
    // A successful save/answer drops both copies; the synchronous one must
    // go now, before an unload can restore text the vault already holds.
    if (base) clearCloseDraft(base.path, this.env.vaultKey);
    if (!base || !host.clearDraft) return;
    this.draftQueue.enqueueClear(async (clearedAt) => {
      await host.clearDraft!(base.path, clearedAt);
    });
  }

  /** Whether an unsaved draft is held right now (for the `beforeunload` guard). */
  hasUnsavedDraft(): boolean {
    return this.draft !== null;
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
    return this.draftStored;
  }

  /**
   * Finds the stored draft for the note being opened and decides it
   * (WEX-01/WEX-02): restore it when the base still matches, merge it
   * when the note moved cleanly, or show the persistent conflict banner
   * when the edits overlap. Called each time `follow` applies a note.
   */
  async openDraft(snapshot: Snapshot): Promise<void> {
    const host = this.env.host;
    if (!this.env.canWrite) return;
    const base = this.base;
    // A stale second tab's live edits: this editor already holds unsaved
    // text for the note (typed in this session, or relocated by follow()).
    // That text IS the draft - its own save path (reload/mergeHeld)
    // decides merge-vs-banner with the correct held text, and an
    // openDraft banner/restore over it would duplicate or clobber it.
    // A fresh load captures nothing (capture() counts only changed
    // text/code nodes and non-empty pendings; the trailing pending
    // paragraph sync() builds is empty), so reopening after a crash or
    // reload still restores/banners.
    const live = base !== null && base.path === snapshot.path && this.capture().length > 0;
    if (live) return;
    // A draft already held in memory (the save path's conflict banner, or
    // a just-restored draft) owns the decision: re-deciding from the
    // stored snapshot here would overwrite its banner with a possibly
    // partial mid-typing snapshot.
    if (this.draft) return;
    let stored: NoteDraft | null = null;
    if (host.getDraft) {
      try {
        stored = await host.getDraft(snapshot.path);
      } catch {
        // The async store may be unavailable; the synchronous close copy
        // below is still a valid recovery source.
      }
    }
    // V9R-02: a close inside the debounce writes its last-chance copy here.
    // It is always newer than anything the async queue could have landed
    // before the unload, and it carries its own base/merge data, so it wins
    // over an older mid-typing snapshot from the store.
    const closed = readCloseDraft(snapshot.path, this.env.vaultKey);
    if (closed) stored = closed;
    const draft = draftForOpen(stored, snapshot.path);
    if (!draft) return;
    if (closed) this.draftStored = true; // the synchronous copy holds it
    // Tombstone gate (gate c8): a draft written before the last clear was
    // already saved then; restoring or merging it resurrects old text.
    // Discard it (clearDraft re-tombstones) and keep the note as-is.
    if (host.draftTombstone) {
      const tombstone = await host.draftTombstone(snapshot.path).catch(() => null);
      if (tombstone && draft.time < tombstone.clearedAt) {
        this.clearDraft();
        this.env.clearConflict();
        return;
      }
    }
    const merge = async (baseText: string, ours: string, theirs: string) => {
      if (!host.mergeNotes) return { clean: false } as const;
      try {
        return await host.mergeNotes(baseText, ours, theirs);
      } catch {
        return { clean: false } as const;
      }
    };
    const outcome = await decideDraftAsync(draft, { revision: snapshot.revision, source: snapshot.source }, merge);
    if (outcome.action === "saved") {
      this.draft = null;
      this.clearDraft();
      this.env.clearConflict();
      return;
    }
    if (outcome.action === "restore") {
      this.draft = draft;
      if (draft.text !== snapshot.source) {
        await this.restoreDraftText(draft.text, snapshot);
      }
      return;
    }
    if (outcome.action === "merged") {
      this.draft = { ...draft, text: outcome.text };
      await this.restoreDraftText(outcome.text, snapshot, MERGED_ELSEWHERE);
      return;
    }
    // Overlap: the draft stays in the store and the banner shows both
    // versions until Keep mine or Keep theirs answers it. The draft came
    // FROM the store, so it is stored by definition: the beforeunload
    // guard must stay silent on reloads while the banner is up.
    this.draft = draft;
    this.draftStored = true;
    this.env.conflict(draft.text, snapshot.source);
  }

  /** Puts a restored draft's text into the editor and saves it over `snapshot`. */
  private async restoreDraftText(text: string, snapshot: Snapshot, notice?: string): Promise<void> {
    const base = this.base;
    if (!base || base.path !== snapshot.path) return;
    const patches = wholeNotePatches(snapshot.source, text);
    if (patches.length === 0) {
      this.clearDraft();
      return;
    }
    try {
      const saved = await this.env.host.editNote({ path: snapshot.path, revision: snapshot.revision, patches });
      await this.adopt(saved);
      this.clearDraft();
      this.env.clearConflict();
      if (notice) this.env.onStatus(notice);
    } catch (error) {
      const result = error as { kind?: string } | null;
      if (result?.kind === "conflict") {
        // The note moved again while restoring: keep the draft and show
        // the conflict banner against the newest version.
        try {
          const latest = await this.env.host.readNote(snapshot.path);
          this.draft = { path: snapshot.path, baseRevision: this.draft?.baseRevision ?? snapshot.revision,
            baseText: this.draft?.baseText ?? snapshot.source, text, time: Date.now() };
          this.env.conflict(text, latest.source);
          await this.syncDraftStore();
        } catch {
          // The in-memory draft and banner still hold the text.
        }
        return;
      }
      this.env.onStatus(errorMessage(error));
    }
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
   * held draft over the latest file as one revision-checked edit; Keep
   * theirs discards the draft. Both clear the banner and the store.
   */
  async answerConflict(choice: "mine" | "theirs"): Promise<void> {
    const draft = this.draft;
    const base = this.base;
    if (!draft || !base || draft.path !== base.path) return;
    if (choice === "theirs") {
      this.clearDraft();
      this.env.clearConflict();
      this.env.onStatus("Kept the latest version; your draft was discarded.");
      return;
    }
    try {
      const latest = await this.env.host.readNote(base.path);
      const patches = wholeNotePatches(latest.source, draft.text);
      if (patches.length > 0) {
        const saved = await this.env.host.editNote({ path: base.path, revision: latest.revision, patches });
        await this.adopt(saved);
      }
      this.clearDraft();
      this.env.clearConflict();
      this.env.onStatus("Saved your version.");
    } catch (error) {
      const result = error as { kind?: string } | null;
      if (result?.kind === "conflict") {
        // The note moved again: keep the draft, re-banner against it.
        try {
          const latest = await this.env.host.readNote(base.path);
          this.env.conflict(draft.text, latest.source);
        } catch {
          // The in-memory draft still holds the text.
        }
        return;
      }
      this.env.onStatus(errorMessage(error));
    }
  }

  /** Saves the open edits as one write of byte patches; see the save contract in plan.md. */
  private async save(options: SaveOptions = {}, attempt = 0): Promise<void> {
    const base = this.base;
    if (!base) return;
    const captured = this.capture();
    if (captured.length === 0) return;
    const { host } = this.env;
    const steps: Step[] = [];
    const direct: Patch[] = [];
    const live: Captured[] = [];
    const discard = new Set<Entry>();
    const failed: string[] = [];
    const unmatched: string[] = [];
    for (const c of captured) {
      if (c.entry.kind === "pending") {
        // Enter at the start of a unit wrote no bytes yet: insert the typed
        // line before that unit instead of appending after an anchor.
        const edit = c.entry.before && !c.entry.after
          ? prependEdit(base.bytes, c.entry.before, c.text)
          : appendEdit(base.bytes, base.units, c.entry.after ?? null, c.text);
        if ("step" in edit) steps.push(edit.step);
        else direct.push(edit.patch);
        live.push(c);
        continue;
      }
      try {
        const planned = planUnit(base.bytes, c.entry.unit!.hash, c.entry.map!, c.text, c.marks);
        steps.push(...planned.steps);
        c.planned = planned.planned;
        live.push(c);
      } catch (error) {
        if (!(error instanceof EditMapError)) throw error;
        discard.add(c.entry);
        failed.push(c.text);
      }
    }
    if (failed.length > 0) {
      this.env.lost(failed.join("\n\n"));
      this.env.onStatus("This edit can't be mapped to the note; your text is below.");
    }

    let patches: Patch[] = [];
    if (steps.length > 0) {
      try {
        patches = await host.planTransaction(base.source, steps);
      } catch (error) {
        if ((error as { code?: string } | null)?.code === "stale_unit" && attempt === 0) {
          await this.reload(options, attempt, discard);
          return;
        }
        this.env.onStatus(errorMessage(error));
        this.env.lost(live.map((c) => c.text).join("\n\n"));
        for (const c of live) discard.add(c.entry);
        this.syncUnchanged(discard);
        return;
      }
    }
    patches = [...patches, ...direct].sort((a, b) => a.startByte - b.startByte);

    let snapshot: Snapshot = { path: base.path, source: base.source, revision: base.revision };
    let next = base.units;
    const wrote = patches.length > 0;
    if (wrote) {
      try {
        snapshot = await host.editNote({ path: base.path, revision: base.revision, patches });
      } catch (error) {
        const result = error as { kind?: string; recovery_id?: string } | null;
        if (result?.kind === "recovery_required" && result.recovery_id) {
          this.env.onRecovery(result.recovery_id);
          this.env.onStatus(`${RECOVERY} Your text is kept below.`);
          this.env.lost(live.map((c) => c.text).join("\n\n"));
          this.syncUnchanged(discard);
          return;
        }
        if (result?.kind === "conflict" && attempt === 0) {
          await this.reload(options, attempt, discard);
          return;
        }
        this.env.onStatus(errorMessage(error));
        this.env.lost(live.map((c) => c.text).join("\n\n"));
        this.syncUnchanged(discard);
        return;
      }
      next = await this.unitsOf(snapshot);
    }

    // The saved text: dirty nodes now follow the new bytes exactly.
    const bytesNow = encoder.encode(snapshot.source);
    const rebased = new Set<Entry>();
    let mergedCaretEnd: number | undefined;
    const eolOf = (unit: Unit) => lineEnding(visibleRaw(base.bytes, unit.start, unit.end), lineEnding(base.source));
    for (const c of live) {
      const { entry } = c;
      if (entry.kind === "pending") {
        const anchor = entry.after ? findUnit(next, entry.after.hash, entry.after.start) : null;
        // A paste can replace the unit the pendings were anchored to. The old
        // anchor's end is then behind the written text; using it would refuse
        // the match and leave a duplicate trailing node in the document.
        const minByte = anchor ? anchor.end : 0;
        // The merged capture spans several pending paragraphs joined by
        // newlines; the live head alone is only its first line. Match the
        // written (merged) text in the saved bytes, not the live head.
        const match = matchSavedPending(bytesNow, next, c.text, c.text, minByte);
        if (match) {
          for (const extra of c.extraEntries ?? []) discard.add(extra);
          entry.kind = "text";
          // A pending paragraph typed as a list item plus its Enter
          // continuation saved as two units; the synthetic map spans both,
          // so keep the first unit as the entry's unit and let trackSpan
          // (in sync) absorb the continuation instead of rebuilding it.
          entry.unit = "units" in match ? match.units[0] : match.unit;
          entry.map = match.map;
          entry.baseText = match.baseText;
          entry.baseMarks = match.map.marks;
          entry.after = undefined;
          rebased.add(entry);
          // The caret was in one of the merged pending paragraphs: those
          // entries are gone now, so put it at the end of the text just
          // written instead of leaving it stranded in the rebuilt head.
          if (options.caret && (options.caret.entry === entry
            || (c.extraEntries ?? []).includes(options.caret.entry))) {
            const last = "units" in match ? match.units[match.units.length - 1] : match.unit;
            // The caret belongs at the end of the WRITTEN TEXT, not past its
            // line ending: `unit.end` is outside `positionAt`'s content range
            // and would drop the caret into the trailing empty paragraph.
            mergedCaretEnd = Math.min(last.content_end, bytesNow.length);
          }
        } else {
          discard.add(entry);
          // The merged extras hold the later lines. Leaving them in the
          // document duplicates those lines after sync() rebuilds from bytes.
          for (const extra of c.extraEntries ?? []) discard.add(extra);
          unmatched.push(c.text);
        }
        continue;
      }
      entry.map = rebaseMap(entry.map!, c.planned, c.marks, eolOf(entry.unit!));
      entry.baseText = c.text;
      entry.baseMarks = c.marks;
      rebased.add(entry);
      const found = trackSpan(next, entry.map);
      if (found) entry.unit = next[found.first];
      else discard.add(entry);
    }
    let restoreByte: number | undefined;
    const restore = options.restore;
    if (restore && rebased.has(restore.entry) && !discard.has(restore.entry)) {
      const byte = restore.entry.map?.right[restore.position];
      if (byte !== undefined && !Number.isNaN(byte)) restoreByte = byte;
    }
    if (mergedCaretEnd !== undefined) restoreByte = mergedCaretEnd;
    const lost = this.relocate(next, discard, rebased);
    lost.push(...unmatched);
    this.sync(snapshot, next, { restoreByte, discard, rebased });
    // The save rebuilt nodes; put the caret back where typing left it (the
    // same entry object, rebased onto its new unit), clamped to its text,
    // unless an explicit restore already placed it.
    if (!restore && options.caret && !discard.has(options.caret.entry)) {
      const caretEntry = options.caret.entry;
      const caretIndex = this.entries.indexOf(caretEntry);
      const caretNode = caretIndex >= 0 ? this.editor.state.doc.child(caretIndex) : null;
      if (caretNode && caretNode.type.name === "textUnit") {
        const at = offsetOf(this.editor.state.doc, caretIndex) + 1
          + Math.min(options.caret.offset, caretNode.content.size);
        this.editor.view.dispatch(this.editor.view.state.tr
          .setSelection(TextSelection.create(this.editor.view.state.doc, at))
          .setMeta("frostflake", "local"));
      }
    }
    if (wrote) {
      // One undo step per save (typing saves group in the stack; slice 5).
      this.history.record(base.source, snapshot.source, Date.now(), options.group === true);
      this.env.onNote(snapshot);
      if (snapshot.recovery_id) this.env.onRecovery(snapshot.recovery_id);
      this.env.onStatus("Saved.");
      // The saved text is the vault's now: the persistent draft goes.
      this.clearDraft();
      this.env.clearConflict();
    }
    if (lost.length > 0) {
      // A refused rebase is not lost text when the bytes just written already
      // carry it (a typed list item plus its continuation). Only report what
      // is genuinely absent from the file.
      const saved = visible(snapshot.source);
      const genuinelyLost = lost.filter((text) => !saved.includes(visible(text)));
      if (genuinelyLost.length > 0) {
        this.env.lost(genuinelyLost.join("\n\n"));
        this.env.onStatus(CONFLICT_SAVE);
      }
    }
  }

  /**
   * Re-reads the note after a conflict, relocates the open edits, and saves once more when they all followed.
   * The held edits are captured before the relocate, because after it the
   * discarded nodes no longer hold their text (WEX-01).
   */
  private async reload(options: SaveOptions, attempt: number, discard: Set<Entry>): Promise<void> {
    const base = this.base;
    if (!base) return;
    const heldBefore = this.heldText();
    let latest: Snapshot;
    let next: Unit[];
    try {
      latest = await this.env.host.readNote(base.path);
      next = await this.unitsOf(latest);
    } catch (error) {
      this.env.onStatus(errorMessage(error));
      return;
    }
    const lost = this.relocate(next, discard);
    this.sync(latest, next, { discard });
    this.env.onNote(latest);
    if (lost.length > 0) {
      // WEX-01: the open edits overlapped a change made elsewhere. Try
      // the core three-way merge first (base = the text the edits were
      // typed against, mine = the held text, theirs = the latest file);
      // a clean merge saves both, an overlap keeps the whole held draft
      // in the persistent store behind the banner. The banner holds the
      // whole held text, so the fragment `lost` banner would only
      // duplicate it: show it only when no held draft could be kept.
      if (heldBefore !== null && await this.mergeHeldText(base, latest, heldBefore)) return;
      this.env.onStatus(CONFLICT_SAVE);
      const kept = this.keepHeldDraftText(base, latest, heldBefore);
      if (!kept) this.env.lost(lost.join("\n\n"));
      return;
    }
    if (attempt === 0) await this.save(options, attempt + 1);
  }

  /**
   * Tries the core three-way merge for held edits a refused save could
   * not place (WEX-01): base is the text the edits were typed against,
   * mine the held text, theirs the latest file. A clean merge is saved
   * as one revision-checked whole-note edit and announced; an overlap
   * (or a host without the merge) returns false and the caller banners.
   */
  private async mergeHeldText(base: Base, latest: Snapshot, held: string): Promise<boolean> {
    const host = this.env.host;
    if (!host.mergeNotes || held === base.source) return false;
    let merged: { clean: true; text: string } | { clean: false };
    try {
      merged = await host.mergeNotes(base.source, held, latest.source);
    } catch {
      return false;
    }
    if (!merged.clean) return false;
    const patches = wholeNotePatches(latest.source, merged.text);
    if (patches.length === 0) {
      this.clearDraft();
      return true;
    }
    try {
      const saved = await host.editNote({ path: latest.path, revision: latest.revision, patches });
      await this.adopt(saved);
      this.clearDraft();
      this.env.clearConflict();
      this.env.onStatus(MERGED_ELSEWHERE);
      return true;
    } catch {
      return false;
    }
  }

  /** Keeps the held text as the note's persistent draft behind the conflict banner. */
  private keepHeldDraftText(base: Base, latest: Snapshot, held: string | null): boolean {
    if (held === null || held === base.source) return false;
    this.draft = {
      path: base.path, baseRevision: base.revision, baseText: base.source, text: held, time: Date.now(),
    };
    this.draftStored = false;
    this.env.conflict(held, latest.source);
    void this.syncDraftStore().then(() => {
      if (this.draft?.text === held) this.draftStored = true;
    });
    return true;
  }

  /** Rebuilds the discarded nodes from the base without a write. */
  private syncUnchanged(discard: Set<Entry>): void {
    if (!this.base || discard.size === 0) return;
    this.sync({ path: this.base.path, source: this.base.source, revision: this.base.revision }, this.base.units, { discard });
  }

  /** Writes one step list atomically and applies the note that results; false when it did not write. */
  /** Writes planned patches (already core-planned) through the shared tail. */
  private async commitPatches(patches: Patch[], conflict: string, restoreByte?: number): Promise<boolean> {
    const base = this.base;
    if (!base) return false;
    try {
      const saved = await this.env.host.editNote({ path: base.path, revision: base.revision, patches });
      await this.adopt(saved, { restoreByte });
      if (saved.source !== base.source) {
        this.history.record(base.source, saved.source, Date.now(), false);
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

  /** Writes steps already planned against this base (task completions). */
  private async commitSteps(steps: Step[], conflict: string): Promise<boolean> {
    return this.commit(steps, conflict);
  }

  /** Ticks or unticks the task of the list item at a node position. */
  toggleTaskAt(pos: number | undefined): void {
    if (pos === undefined || !this.env.canWrite) return;
    const unit = this.unitAt(pos);
    if (!unit) return;
    const { hash, start } = unit;
    void this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base) return;
      const current = findUnit(base.units, hash, start);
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
  editCells(unit: Unit, cells: { row: number; column: number; value: string }[]): Promise<void> {
    if (!this.env.canWrite || cells.length === 0) return Promise.resolve();
    return this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base) return;
      const current = this.tableAt(base.units, unit);
      if (!current) {
        this.env.onStatus(CONFLICT_CELL);
        return;
      }
      const steps: Step[] = [];
      for (const cell of cells) {
        const found = current.cells[cell.row]?.[cell.column];
        if (!found) {
          this.env.onStatus(CONFLICT_CELL);
          return;
        }
        if (decoder.decode(base.bytes.subarray(found.start, found.end)) === cell.value) continue;
        steps.push(cellStep(base.bytes, current, found, cell.value));
      }
      if (steps.length > 0 && await this.commit(steps, CONFLICT_CELL)) this.env.onStatus("Saved.");
    }).then(() => undefined);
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
        this.history.record(base.source, note.source, Date.now(), false);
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
        this.history.record(base.source, note.source, Date.now(), false);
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
        this.history.record(base.source, note.source, Date.now(), false);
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
            this.history.record(latest.source, saved.source, Date.now(), false);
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

  // ---- Local structure edits ------------------------------------------------

  /** Inserts a new, empty paragraph node at entry index `at`; it is not written until text is typed. */
  private insertPendingAt(at: number, after: Unit | null): void {
    const { state } = this.editor;
    const index = Math.min(at, this.entries.length);
    const pos = index < state.doc.childCount ? offsetOf(state.doc, index) : state.doc.content.size;
    const node = this.editor.schema.nodes.textUnit.create(PENDING_ATTRS);
    this.entries.splice(index, 0, { kind: "pending", unit: null, map: null, baseText: "", baseMarks: [], after });
    const tr = state.tr.insert(pos, node).setMeta("frostflake", "local");
    tr.setSelection(TextSelection.create(tr.doc, pos + 1));
    this.editor.view.dispatch(tr);
    this.env.changed();
  }

  /**
   * Enter at the start of a unit: an empty paragraph ABOVE it. Writing the
   * break as text inside the unit (the old path) reparses to a blank line, so
   * the empty paragraph is dropped and the caret snaps back to the old line.
   * A pending node is the editor's own representation of an empty paragraph;
   * its bytes are written only when the user types into it.
   */
  private insertPendingBefore(index: number, before: Unit | null, after: Unit | null): void {
    const { state } = this.editor;
    const pos = index < state.doc.childCount ? offsetOf(state.doc, index) : state.doc.content.size;
    const node = this.editor.schema.nodes.textUnit.create(PENDING_ATTRS);
    this.entries.splice(index, 0, { kind: "pending", unit: null, map: null, baseText: "", baseMarks: [], before, after });
    const tr = state.tr.insert(pos, node).setMeta("frostflake", "local");
    tr.setSelection(TextSelection.create(tr.doc, pos + 1));
    this.editor.view.dispatch(tr);
    this.env.changed();
  }

  /**
   * A click below the last block: caret in a new empty paragraph at the end.
   * ProseMirror's own click handling runs first and places the caret in the
   * last node for clicks inside the editor box; this catches clicks in the
   * preview area below every node (the .preview padding and the strip under
   * the editor), where handleClick does not fire at all.
   */
  private clickBelowLast(event: MouseEvent): boolean {
    if (!this.env.canWrite) return false;
    // handleClick only fires for clicks inside the editor box; a click there
    // below the last node means "caret at the end".
    const last = this.editor.view.dom.lastElementChild;
    if (!last) return false;
    if (event.clientY <= last.getBoundingClientRect().bottom + 2) return false;
    return this.placeCaretAtEnd();
  }

  /** Caret in a new empty paragraph at the end (pending, saved when typed). */
  private placeCaretAtEnd(): boolean {
    if (this.hasPending()) {
      this.focusPendingAfterClick();
      return true;
    }
    const last = this.entries[this.entries.length - 1];
    this.insertPendingAt(this.entries.length, last?.unit ?? last?.after ?? null);
    this.focusPendingAfterClick();
    return true;
  }

  /**
   * Focuses the editor content DOM and puts the caret in the pending node.
   * editor.commands.focus() must not be used here: Tiptap resolves a numeric
   * position argument against the selection it captured when the command
   * chain was built, which predates the pending node just inserted.
   */
  private focusEditorDom(): void {
    this.focusPendingCaret();
  }

  /**
   * Clicks below the last block (React pointerdown on the preview shell).
   * A click below the last node lands on the .ProseMirror element itself or
   * its padding, so targets inside the editor are NOT excluded here; only
   * clicks on buttons, links, task boxes or the lost banner keep their own
   * behaviour. The pending node is inserted synchronously, but the focus
   * and caret placement run in a microtask, after ProseMirror's own
   * pointerdown bookkeeping has finished.
   */
  clickBelow(event: { clientY: number; target: EventTarget | null }): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    // Only a press on empty space below the text adds a paragraph: never one
    // on a control under the note (the properties fold, the phone format
    // bar, a comment), which would shift the control away mid-tap.
    if (target.closest("button, a[href], input, select, textarea, label, details, [role=button], [role=dialog], [role=toolbar], .banner, .block-controls, .block-source, .format-stack, .comment-rail, .comment-markers")) return;
    const last = this.editor.view.dom.lastElementChild;
    if (!last) return;
    if (event.clientY <= last.getBoundingClientRect().bottom + 2) return;
    if (!this.env.canWrite) return;
    if (this.hasPending()) {
      this.focusPendingAfterClick();
      return;
    }
    const lastEntry = this.entries[this.entries.length - 1];
    this.insertPendingAt(this.entries.length, lastEntry?.unit ?? lastEntry?.after ?? null);
    this.focusPendingAfterClick();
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
   * A click's own default action (mousedown focusing the scroll container)
   * runs after the pointerdown handler and the microtask, and would take the
   * focus back from a synchronous focus. So the caret is placed in a
   * microtask and re-asserted on the next frame if the click stole the focus.
   */
  private focusPendingAfterClick(): void {
    queueMicrotask(() => this.focusPendingCaret());
    const generation = this.syncGeneration;
    requestAnimationFrame(() => {
      if (generation !== this.syncGeneration || this.editor.isDestroyed || this.editor.view.hasFocus() || !this.focusStillWanted()) return;
      this.focusPendingCaret();
    });
  }

  /**
   * Puts the caret in the pending node and focuses the editor view, both
   * synchronously. editor.commands.focus() must not be used here: Tiptap
   * focuses inside requestAnimationFrame, and every keystroke that arrives
   * before that frame (a note typed into the moment it opens, on a busy
   * machine) goes to no element and is lost -- CI's "created-empty" case saw
   * "sh first line", "resh first line" and no text at all. A retry on the
   * next frame (generation-guarded) covers a view that was not attached to
   * the page yet.
   */
  private focusPendingCaret(): void {
    const index = this.entries.findIndex((entry) => entry.kind === "pending");
    if (index < 0) return;
    const view = this.editor.view;
    const place = () => {
      const doc = view.state.doc;
      const target = Math.min(offsetOf(doc, index) + 1, doc.content.size);
      if (view.state.selection.from !== target || !view.state.selection.empty) {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, target))
          .setMeta("frostflake", "local").scrollIntoView());
      }
      view.focus();
    };
    place();
    if (view.hasFocus()) return;
    const generation = this.syncGeneration;
    requestAnimationFrame(() => {
      if (generation !== this.syncGeneration || this.editor.isDestroyed || view.hasFocus() || !this.focusStillWanted()) return;
      if (this.entries[index]?.kind === "pending") place();
    });
  }

  focusReopenedNote(revision: string): void {
    if (this.base?.revision === revision && isEmptyDocumentUnits(this.base.units)) this.ensureEmptyCaret();
  }

  /**
   * An empty document is one empty paragraph with the caret in it. sync()
   * builds that pending node into the document itself on every load (see the
   * empty-note case there), so by the time this runs the caret node already
   * exists and this only re-asserts it: it must never insert a second node
   * or defer the focus, or a keystroke typed in between is dropped (CI run
   * 48896262800 lost the first character of an empty note this way).
   */
  private ensureEmptyCaret(): void {
    if (!this.env.canWrite) return;
    if (this.hasPending()) {
      // The trailing pending sync() built for this load: focus is re-asserted
      // here, synchronously, so an immediate keystroke lands in it. A pending
      // paragraph the user was already editing (a non-trailing one, or one
      // with text) is left alone. The single-node document (an empty note)
      // focuses the VIEW directly and puts the caret at position 1: going
      // through commands.focus() there raced a just-mounted editor -- its
      // view was not yet in the layout, so the focus silently no-opped and
      // the WHOLE typed line was lost (run 48910028232: "" expected
      // "first line\n"). A deferred retry (generation-guarded, so a note
      // switch cannot resurrect it) covers the mount that lands a frame
      // later.
      const last = this.entries[this.entries.length - 1];
      if (last?.kind === "pending" && this.editor.state.doc.lastChild
        && this.editor.state.doc.child(this.entries.length - 1).content.size === 0) {
        if (this.entries.length === 1 && this.editor.state.doc.childCount === 1) {
          const view = this.editor.view;
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1))
            .setMeta("frostflake", "local"));
          if (this.focusStillWanted() && !this.readsFirst()) view.focus();
          const generation = this.syncGeneration;
          requestAnimationFrame(() => {
            if (generation !== this.syncGeneration || this.editor.isDestroyed || !this.focusStillWanted() || this.readsFirst()) return;
            if (!view.hasFocus()) {
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1))
                .setMeta("frostflake", "local"));
              view.focus();
            }
          });
        } else if (!this.editor.view.hasFocus() && this.focusStillWanted() && !this.readsFirst()) {
          this.focusPendingCaret();
        }
      }
      return;
    }
    const onlyBlank = isEmptyDocumentUnits(this.entries.map((entry) => entry.unit).filter((unit) => unit !== null));
    if (this.entries.length > 0 && !onlyBlank) return;
    this.entries = [];
    this.insertPendingAt(0, null);
    if (this.focusStillWanted()) this.focusPendingCaret();
  }

  /** Kept for tests that drive the pending path directly. */
  addAtEnd(): void {
    if (!this.env.canWrite || this.hasPending()) return;
    const last = this.entries[this.entries.length - 1];
    this.insertPendingAt(this.entries.length, last?.unit ?? null);
    this.editor.view.focus();
  }

  private removePending(index: number): void {
    const { state } = this.editor;
    const pos = offsetOf(state.doc, index);
    const size = state.doc.child(index).nodeSize;
    this.entries.splice(index, 1);
    const tr = state.tr.delete(pos, pos + size).setMeta("frostflake", "local");
    const at = Math.min(index > 0 ? pos - 1 : pos, tr.doc.content.size);
    tr.setSelection(Selection.near(tr.doc.resolve(at)));
    this.editor.view.dispatch(tr);
    this.env.changed();
  }

  /** Enter on an empty list item: the item's prefix goes, and a paragraph follows the unit before it. */
  private exitList(index: number): void {
    const unit = this.entries[index]?.unit;
    if (!unit) return;
    const { hash, start } = unit;
    void this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base) return;
      const current = findUnit(base.units, hash, start);
      if (!current) return;
      const step: Step = {
        unitHash: current.hash,
        startUtf16: utf16At(base.bytes, current.start),
        endUtf16: utf16At(base.bytes, current.content_start),
        text: "",
      };
      if (!(await this.commit([step], CONFLICT_SAVE))) return;
      const previous = this.entries[index - 1]?.unit;
      if (previous) this.insertPendingAt(index, previous);
      this.editor.view.focus();
    });
  }

  // ---- Undo/redo (slice 5) ---------------------------------------------------

  /**
   * Undoes the last saved edit (or redo stack top for redo), as one atomic
   * byte-patch edit. The open edits are saved first. When an outside change
   * altered the bytes the step would replace, the undo REFUSES with a status
   * message and the step stays on the stack: nothing is overwritten. An
   * outside change after every patch keeps the positions valid and applies.
   */
  undo(): boolean {
    if (!this.editor.isEditable || this.composing || this.editor.view.composing) return false;
    void this.enqueue(async () => {
      await this.save();
      const base = this.base;
      const entry = this.history.peekUndo();
      if (!base || !entry) {
        this.env.onStatus(this.history.canUndo() ? "Nothing to undo." : "Nothing to undo yet.");
        return;
      }
      if (!this.history.checkUndo(base.source).ok) {
        this.env.onStatus("The note changed elsewhere, so undo was refused. Your text is unchanged.");
        return;
      }
      try {
        const saved = await this.env.host.editNote({ path: base.path, revision: base.revision, patches: entry.inverse });
        this.history.popUndo();
        this.history.pushRedo(entry);
        await this.adopt(saved);
        this.env.onStatus("Undone.");
      } catch (error) {
        const result = error as { kind?: string } | null;
        if (result?.kind === "conflict" || result?.kind === "recovery_required") {
          this.env.onStatus("The note changed elsewhere, so undo was refused. Your text is unchanged.");
          return;
        }
        this.env.onStatus(errorMessage(error));
      }
    });
    return true;
  }

  /** Redoes the last undone edit; same refusal rule as undo. */
  redo(): boolean {
    if (!this.editor.isEditable || this.composing || this.editor.view.composing) return false;
    void this.enqueue(async () => {
      await this.save();
      const base = this.base;
      const entry = this.history.peekRedo();
      if (!base || !entry) {
        this.env.onStatus("Nothing to redo yet.");
        return;
      }
      if (!this.history.checkRedo(base.source).ok) {
        this.env.onStatus("The note changed elsewhere, so redo was refused. Your text is unchanged.");
        return;
      }
      try {
        const saved = await this.env.host.editNote({ path: base.path, revision: base.revision, patches: entry.forward });
        this.history.popRedo();
        this.history.pushUndo(entry);
        await this.adopt(saved);
        this.env.onStatus("Redone.");
      } catch (error) {
        const result = error as { kind?: string } | null;
        if (result?.kind === "conflict" || result?.kind === "recovery_required") {
          this.env.onStatus("The note changed elsewhere, so redo was refused. Your text is unchanged.");
          return;
        }
        this.env.onStatus(errorMessage(error));
      }
    });
    return true;
  }

  // ---- Keys -----------------------------------------------------------------

  private selectionAt(edge: "start" | "end" | "any"): { index: number; kind: string; unit: Unit | null } | null {
    const sel = this.editor.state.selection;
    if (!(sel instanceof TextSelection) || !sel.empty) return null;
    const { $from } = sel;
    if ($from.depth !== 1 || $from.parent.type.name !== "textUnit") return null;
    const size = $from.parent.content.size;
    if (edge === "start" && $from.parentOffset !== 0) return null;
    if (edge === "end" && $from.parentOffset !== size) return null;
    const index = $from.index(0);
    return { index, kind: String($from.parent.attrs.kind), unit: this.entries[index]?.unit ?? null };
  }

  enter(): boolean {
    if (!this.editor.isEditable) return false;
    const { state } = this.editor;
    const sel = state.selection;
    if (!(sel instanceof TextSelection) || !sel.empty) return false;
    const { $from } = sel;
    if ($from.depth !== 1) return false;
    const type = $from.parent.type.name;
    if (type === "codeUnit") {
      this.editor.view.dispatch(state.tr.insert(sel.from, state.schema.text("\n")));
      return true;
    }
    if (type !== "textUnit") return false;
    const index = $from.index(0);
    const entry = this.entries[index];
    if (!entry) return false;
    const kind = String($from.parent.attrs.kind);
    const p = $from.parentOffset;
    const n = $from.parent.content.size;
    const unit = entry.unit;
    if (kind === "list_item" && n === 0 && unit) {
      this.exitList(index);
      return true;
    }
    if (p === n && kind !== "list_item") {
      this.insertPendingAt(index + 1, unit ?? entry.after ?? null);
      return true;
    }
    if (p === 0) {
      // The new line belongs above this one. Keep its text untouched: a
      // leading Markdown break would be lost on the reparse and move the caret.
      let after: Unit | null = null;
      for (let i = index - 1; i >= 0; i -= 1) {
        const previous = this.entries[i];
        if (previous?.unit) { after = previous.unit; break; }
      }
      this.insertPendingBefore(index, unit ?? entry.after ?? null, after);
      return true;
    }
    // One Enter function for the editor's text and the bytes it writes; the
    // break's mark delimiters are written by planUnit from the same map.
    const { typed } = enterBreak(this.base?.bytes ?? new Uint8Array(0), unit, entry.map, p);
    this.editor.view.dispatch(state.tr.insert(sel.from, state.schema.text(typed)));
    void this.flush({ restore: { entry, position: p + typed.length } });
    return true;
  }

  backspace(): boolean {
    if (!this.editor.isEditable) return false;
    const cross = this.crossRange(this.editor.state.selection);
    if (cross) {
      this.replaceCrossUnit(cross, "");
      return true;
    }
    const found = this.selectionAt("start");
    if (!found) return false;
    const entry = this.entries[found.index];
    if (entry?.kind === "pending" && this.editor.state.doc.child(found.index).content.size === 0) {
      this.removePending(found.index);
      return true;
    }
    void this.flush().then(() => this.join("start"));
    return true;
  }

  deleteForward(): boolean {
    if (!this.editor.isEditable) return false;
    const cross = this.crossRange(this.editor.state.selection);
    if (cross) {
      this.replaceCrossUnit(cross, "");
      return true;
    }
    const found = this.selectionAt("end");
    if (!found) return false;
    const entry = this.entries[found.index];
    if (entry?.kind === "pending" && this.editor.state.doc.child(found.index).content.size === 0) return true;
    void this.flush().then(() => this.join("end"));
    return true;
  }

  /** Joins the unit under the cursor with its neighbour (or drops its prefix), once the open edit is saved. */
  private join(edge: "start" | "end"): void {
    const found = this.selectionAt(edge);
    const unit = found?.unit;
    if (!found || !unit) return;
    const { hash, start } = unit;
    void this.enqueue(async () => {
      await this.save();
      const base = this.base;
      if (!base) return;
      const current = findUnit(base.units, hash, start);
      if (!current) return;
      const index = base.units.indexOf(current);
      const isText = (u: { kind: string }) => TEXT_KINDS.has(u.kind);
      if (edge === "start") {
        const steps = joinSteps(base.bytes, base.units, index, isText);
        if (!steps || steps.length === 0) return;
        let prev = index - 1;
        while (prev >= 0 && base.units[prev].kind === "blank") prev -= 1;
        const restoreByte = prev >= 0 && isText(base.units[prev]) ? base.units[prev].content_end : current.start;
        await this.commit(steps, CONFLICT_SAVE, restoreByte);
      } else {
        const steps = joinNextSteps(base.bytes, base.units, index, isText);
        if (!steps || steps.length === 0) return;
        await this.commit(steps, CONFLICT_SAVE, current.content_end);
      }
    });
  }

  escape(): boolean {
    // Flush first, blur only after the save settles: blurring synchronously
    // fires onBlur, which flushes again while the first save is queued, and
    // the second save re-captures the still-unsaved pending node.
    void this.flush({ group: true }).finally(() => {
      this.blurredByEscape = true;
      this.editor.view.dom.blur();
      queueMicrotask(() => { this.blurredByEscape = false; });
    });
    return true;
  }

  // ---- Slash menu -----------------------------------------------------------

  /** Reads "/query" at the caret, or closes the card when it is not there. */
  updateMenu(): void {
    if (this.menu?.kind === "languages" || this.menu?.kind === "templates") return;
    const { state } = this.editor;
    const sel = state.selection;
    if (!this.editor.isEditable || !(sel instanceof TextSelection) || !sel.empty
      || sel.$from.depth !== 1 || sel.$from.parent.type.name !== "textUnit") {
      this.closeMenu();
      return;
    }
    const before = sel.$from.parent.textBetween(0, sel.$from.parentOffset, "", ATOM);
    const found = slashQuery(before);
    const mention = found ? null : mentionQuery(before);
    if (!found && !mention) {
      this.closeMenu();
      return;
    }
    if (mention) {
      if (!this.mentionPaths) {
        this.mentionPaths = [];
        void this.env.host.listPaths().then((paths) => {
          this.mentionPaths = paths.filter((path) => /\.md$/i.test(path));
          if (this.menu?.kind === "mentions") this.menu = { ...this.menu, paths: this.mentionPaths };
          this.env.changed();
        }, () => { /* leave the menu empty */ });
      }
      const from = sel.from - before.length + mention.from;
      const coords = this.editor.view.coordsAtPos(sel.from);
      const previous = this.menu;
      const same = previous?.kind === "mentions" && previous.from === from && previous.query === mention.query;
      this.menu = {
        kind: "mentions", paths: this.mentionPaths, from, to: sel.from, query: mention.query,
        selected: same ? previous.selected : 0, x: coords.left, y: coords.bottom + 6,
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
    if (!this.menu && host.aiFiles && !host.cardOnly) void refreshAgents(host).then(() => {
      if (setAgentItems(agentsView(host).cards) && this.menu?.kind === "items") this.env.changed();
    });
    const previous = this.menu;
    if (previous && previous.from === from && previous.query === found.query
      && previous.to === sel.from && previous.x === x && previous.y === y) return;
    const choices = filterItems(found.query, !this.env.host.cardOnly);
    const length = choices.length;
    const sameQuery = previous?.from === from && previous.query === found.query;
    this.menu = {
      kind: "items", from, to: sel.from, query: found.query, cardOnly: !!this.env.host.cardOnly,
      selected: sameQuery ? Math.min(previous!.selected, Math.max(0, length - 1)) : 0, x, y,
    };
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
    const length = menu.kind === "items" ? filterItems(menu.query, !this.env.host.cardOnly).length
      : menu.kind === "templates" ? (menu.templates ?? []).length
      : menu.kind === "bases" ? (menu.bases ?? []).length
      : menu.kind === "mentions" ? filterMentions(menu.paths ?? [], menu.query).length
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

  pickMenu(index: number): void {
    if (!this.menu) return;
    this.menu = { ...this.menu, selected: index };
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
    const menu = this.menu;
    if (!menu || !this.editor.isEditable) return false;
    const { state } = this.editor;
    const sel = state.selection;
    if (!(sel instanceof TextSelection) || !sel.empty || sel.$from.depth !== 1
      || sel.$from.parent.type.name !== "textUnit") return false;
    if (menu.kind === "templates") {
      if (this.env.host.cardOnly) { this.closeMenu(); return true; }
      const template = (menu.templates ?? [])[menu.selected];
      this.menu = null;
      if (template) void this.insertTemplateAtCaret(template.path);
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
      if (language && code) this.insertMarkdown(insertFor(code, language));
      else this.closeMenu();
      return true;
    }
    if (menu.kind === "mentions") {
      const path = filterMentions(menu.paths ?? [], menu.query)[menu.selected];
      this.menu = null;
      if (!path) { this.env.changed(); return true; }
      const label = path.replace(/\.md$/i, "");
      let tr = state.tr.insertText(`[[${label}]]`, menu.from, menu.to);
      const at = tr.mapping.map(menu.to);
      tr = tr.setSelection(Selection.near(tr.doc.resolve(at)));
      this.editor.view.dispatch(tr);
      void this.flush();
      return true;
    }
    const item = filterItems(menu.query, !this.env.host.cardOnly)[menu.selected];
    if (this.env.host.cardOnly && item && CARD_WRITE_ITEMS.has(item.id)) { this.closeMenu(); return true; }
    if (!item) {
      this.closeMenu();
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
    if (item.group === "Agents") {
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
      void this.env.host.listPaths().catch(() => [] as string[]).then((paths) => {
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
    this.insertMarkdown(insertFor(item));
    if (item.id === "mermaid") this.env.onMermaidInserted?.(at);
    return true;
  }

  /** How many diagrams the note holds above its `index`th block. */
  private mermaidIndexAt(index: number): number {
    const above = this.entries.slice(0, index).filter((entry) => entry.unit).at(-1)?.unit;
    return above ? mermaidFenceIndex(this.base?.source ?? "", above.end) : 0;
  }

  /** Replaces exactly "/query" with the Markdown and saves through the one write queue. */
  private insertMarkdown(markdown: string): void {
    const { state } = this.editor;
    const sel = state.selection;
    const before = sel.$from.parent.textBetween(0, sel.$from.parentOffset, "", ATOM);
    const found = slashQuery(before);
    this.menu = null;
    if (!found) {
      this.env.changed();
      return;
    }
    this.insertMarkdownAt(markdown, sel.from - before.length + found.from, sel.from);
  }

  /** Inserts Markdown at captured document positions (used after an async asset creation). */
  private insertMarkdownAt(markdown: string, from: number, to: number): void {
    const { doc, tr } = this.editor.state;
    if (from < 0 || to < from || to > doc.content.size) {
      this.env.changed();
      return;
    }
    this.menu = null;
    let next = tr.insertText(markdown, from, to);
    const at = next.mapping.map(to);
    next = next.setSelection(Selection.near(next.doc.resolve(at)));
    this.editor.view.dispatch(next);
    this.editor.view.focus();
    this.env.changed();
    void this.flush();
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
    void this.flush().then(() => this.editor.destroy());
  }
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
      .find((block) => block.dataset.unit === "heading"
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
/** A quiet 2 px caret that glides between positions instead of blinking harshly. */
function SmoothCaret({ editor, root }: { editor: Editor; root: React.RefObject<HTMLDivElement | null> }) {
  const [at, setAt] = useState<{ left: number; top: number; height: number } | null>(null);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const view = editor.view;
      const box = root.current?.getBoundingClientRect();
      if (!box || !view.hasFocus() || !editor.state.selection.empty) { setAt(null); return; }
      const coords = view.coordsAtPos(editor.state.selection.head);
      setAt({ left: coords.left - box.left, top: coords.top - box.top, height: Math.max(1, coords.bottom - coords.top) });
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
    // Something above the caret grew, such as an image or an agent's line.
    const grown = new ResizeObserver(schedule);
    grown.observe(editor.view.dom);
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
  return <span className="smooth-caret" aria-hidden="true"
    style={{ transform: `translate(${at.left}px, ${at.top}px)`, height: at.height }} />;
}

export default function RichEditor(props: PreviewProps) {
  const { settings } = useSettings();
  const phone = useIsMobile();
  const { host, note, canWrite, vaultKey, onNote, onStatus, onRecovery, openPath, anchor, activation, onFilesImported, onAbandonedBlockDraft, taskRefresh, onOpenWorkbook } = props;
  const aiHere = useSyncExternalStore(subscribeChat, () => chatState().conversations.length > 0, () => false);
  const [version, setVersion] = useState(0);
  const blockMounted = useCallback(() => setVersion((value) => value + 1), []);
  /** Lost text belongs to one note; a different note must not inherit the banner. */
  const [lost, setLost] = useState<{ path: string; text: string } | null>(null);
  /** Both versions of a persistent conflict (WEX-01): mine held here, theirs on disk. */
  const [conflict, setConflict] = useState<{ mine: string; theirs: string } | null>(null);
  useEffect(() => {
    setLost(null);
    setConflict(null);
  }, [note.path]);
  const [properties, setProperties] = useState<Properties | null>(null);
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
  const declaredObjectType = typeof noteTypeValue === "string"
    ? objectTypes.find((type) => type.name === noteTypeValue) : undefined;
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
  const [blockDraft, setBlockDraft] = useState<{ unit: Unit; raw: string; value: string } | null>(null);
  const pendingBlockSource = useRef(blockDraft);
  pendingBlockSource.current = blockDraft;
  const [blockSaving, setBlockSaving] = useState(false);
  const [blockProblem, setBlockProblem] = useState(false);
  const [mermaidVisual, setMermaidVisual] = useState<{ index: number; before: number; pending: boolean } | null>(null);
  const blockWrite = useRef<Promise<boolean> | null>(null);
  const sourceTrigger = useRef<HTMLElement | null>(null);
  const draggedBlock = useRef<Unit | null>(null);
  const [blockDropAt, setBlockDropAt] = useState<Unit | null>(null);
  const [blockDropBefore, setBlockDropBefore] = useState(true);
  const root = useRef<HTMLDivElement>(null);
  /** The last jump shown, so later redraws (after edits) do not jump again. */
  const jumped = useRef<number | null>(null);

  const store = useTaskStore();
  const templateType = props.objects?.types.find((type) => type.template === note.path || type.templates?.includes(note.path));
  const env: Env = {
    blanks: templateType && {
      title: t("objects.blankTitle", "The name of the new {type} goes here", { type: typeWord(templateType) }),
      date: t("objects.blankDate", "the day it is made"),
    },
    host, tasks: store, canWrite, vaultKey, onNote, onStatus, onRecovery, onFilesImported,
    onMermaidInserted: (index) => {
      // The save is async; wait for the fence to land before opening the
      // editor, so it reads the diagram the user just inserted.
      setMermaidVisual({ index, before: mermaidFenceIndex(base?.source ?? "", Infinity), pending: true });
    },
    onDrawingInserted: (path) => openPath(path),
    createEmbedAsset: async (kind) => {
      if (!canWrite) return null;
      if (kind === "drawing") {
        if (!host.createDrawing) throw { kind: "failed", code: "read_only", message: t("insert.drawingUnavailable", "This app cannot create drawings.") };
        const made = await createDrawing(host, settings.excalidrawFolder, drawingNameFor(note.path));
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
    conflict: (mine, theirs) => setConflict({ mine, theirs }),
    clearConflict: () => setConflict(null),
    changed: () => setVersion((value) => value + 1),
  };
  const [controller] = useState(() => new NoteController(env));
  controller.env = env;
  // The vault's settings are read after the first note opens; what a task is may then change.
  const taskTag = store?.filter;
  const drawnTag = useRef(taskTag);
  useEffect(() => {
    if (drawnTag.current === taskTag) return;
    drawnTag.current = taskTag;
    controller.refreshTasks();
  }, [controller, taskTag]);
  const taskActions = useMemo(() => (taskTag === undefined ? null : new TaskActions(host, controller.taskWriter, taskTag)), [host, controller, taskTag]);
  // The types can arrive after the text: draw the template's words then.
  const isTemplate = !!templateType;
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
    const write = controller.editBlockSource(blockDraft.unit, blockDraft.raw, blockDraft.value);
    blockWrite.current = write;
    void write.then((ok) => {
      blockWrite.current = null;
      setBlockSaving(false);
      if (ok) { pendingBlockSource.current = null; setBlockDraft(null); }
      else setBlockProblem(true);
    });
  }

  /** Follows a wikilink as the core resolves it: by name, path, heading, or block. */
  async function follow(target: string) {
    try {
      const found = await host.resolveLink(note.path, target);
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
    if (!controller.menu) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest(".slash-menu")) controller.closeMenu();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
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
    host.properties(note.source).then((next) => live && setProperties(next), (error) => onStatus(errorMessage(error)));
    return () => { live = false; };
  }, [host, note.source, onStatus]);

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
      if (controller.hasUnsavedDraft() && !controller.hasStoredDraft()) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener("beforeunload", save);
    window.addEventListener("beforeunload", guard);
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("beforeunload", save);
      window.removeEventListener("beforeunload", guard);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", hidden);
      const draft = pendingBlockSource.current;
      if (draft && draft.value !== visible(draft.raw)) {
        const write = blockWrite.current ?? controller.editBlockSource(draft.unit, draft.raw, draft.value);
        void write.then((ok) => { if (!ok) onAbandonedBlockDraft?.(note.path, draft.value); });
      }
      controller.dispose();
    };
  }, [controller]);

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
    target.scrollIntoView({ block: "start" });
    target.classList.add("anchored");
    const timer = window.setTimeout(() => target.classList.remove("anchored"), 1600);
    return () => {
      window.clearTimeout(timer);
      target.classList.remove("anchored");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor?.nonce, version, controller.base]);

  const base = controller.base;
  const openBlockSource = (unit: Unit) => {
    const current = controller.base;
    if (!current) return;
    const raw = visibleRaw(current.bytes, unit.start, unit.end);
    sourceTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBlockProblem(false);
    setBlockDraft({ unit, raw, value: visible(raw) });
  };
  const view = useMemo<ViewState>(() => ({
    units: base?.units ?? [],
    bytes: base?.bytes ?? new Uint8Array(),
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
        return controller.editBlockSource(unit, raw, value + /(?:\n[ \t]*)*$/.exec(visible(raw))![0]);
      } : undefined,
      editBaseProperty: canWrite ? async (path, edit) => {
        if (path === note.path) {
          if (!(await controller.editProperties(edit))) throw new Error(t("bases.cellRefused", "The cell could not be saved."));
        } else {
          await writeProperty(host, path, edit);
        }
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
    unitAt: (pos) => controller.unitAt(pos),
    onConverted: (saved: Snapshot) => { controller.adoptExternal(saved); },
    editCell: (unit, row, column, value) => controller.editCell(unit, row, column, value),
    editCells: (unit, cells) => controller.editCells(unit, cells),
    waitForTableWrites: () => controller.waitForTableWrites(),
    structure: (unit, op) => controller.structure(unit, op),
    planTable: (unit, edit) => controller.planTable(unit, edit),
    mermaid: undefined,
    undo: () => { controller.undo(); },
    redo: () => { controller.redo(); },
    blockMounted,
    changeEmbed: (getPos, spot, change, drawn) => controller.changeEmbed(getPos, spot, change, drawn),
    openSource: openBlockSource,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [base, version, canWrite, host, note.path, settings.relativeDates, settings.loadRemote, openPath, taskRefresh, onOpenWorkbook, taskActions, store]);

  useEffect(() => {
    if (!mermaidVisual?.pending) return;
    if (mermaidFenceIndex(base?.source ?? "", Infinity) > mermaidVisual.before) setMermaidVisual({ ...mermaidVisual, pending: false });
  }, [base?.source, mermaidVisual]);

  const hasFrontmatter = base?.units.some((unit) => unit.kind === "frontmatter") ?? false;
  // The properties card stays outside the document, keyed the same whether or not the note has frontmatter.
  const showCard = base !== null && (hasFrontmatter || (properties !== null && !properties.present && canWrite));
  // An object's page: its type's properties, in place, and what links to it.
  const objectType = props.objects && typeof noteTypeValue === "string" ? props.objects.types.find((type) => type.name === noteTypeValue) : undefined;
  const objectPage = objectType && !host.cardOnly && properties ? <ObjectProperties host={host} type={objectType} types={props.objects!.types} properties={properties}
    propertyTypes={propertyTypes} canWrite={canWrite} relativeDates={settings.relativeDates} onEdit={(edit) => controller.editProperties(edit)}
    onOpen={(path) => openPath(path)} onTypeChanged={props.objects!.onTypeChanged && ((said) => void controller.flush().then(() => props.objects!.onTypeChanged!(said)))} /> : null;
  const placement = props.objects ? settings.objectProperties : settings.propertyPlacement;
  const propertiesInSide = placement === "side" && props.propertiesTarget !== undefined;
  const propertyCard = showCard && placement !== "hidden" && (objectPage ? <div className="unit k-frontmatter" data-unit="frontmatter">{objectPage}</div> :
    <div className="unit k-frontmatter" data-unit={hasFrontmatter ? "frontmatter" : undefined}>
      {properties && <PropertiesCard properties={properties} canWrite={canWrite && !host.cardOnly} relativeDates={settings.relativeDates}
        declaredType={declaredObjectType} types={objectTypes}
        loadPaths={() => host.listPaths()} unknownType={unknownObjectType}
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
  const propertyCount = properties?.properties?.length ?? 0;
  // A note whose first shown block is a level-1 heading reads that heading as
  // its title: the in-note properties go right under it.
  const firstEntry = controller.entries.findIndex((entry) => entry.unit !== null);
  const firstDom = firstEntry === 0 ? controller.domAt(0) : null;
  const titleBlock = firstDom && controller.entries[0]?.unit?.kind === "heading" && controller.entries[0].unit.level === 1
    ? (firstDom.matches(".unit") ? firstDom : firstDom.querySelector<HTMLElement>(".unit")) : null;
  const phoneType = phone ? declaredObjectType : null;
  const phoneChips = phone && !objectPage && !host.cardOnly && base !== null ? <PhoneNoteChips count={propertyCount} card={propertyCard || null}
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
  const shownComments = comments?.revision === note.revision ? comments.items : null;
  const jumpTo = (comment: Comment) => {
    const position = comment.anchor_start_byte ?? comment.block_start_byte;
    const element = controller.domAt(controller.indexAtByte(position));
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

  const blocks = controller.entries.flatMap((entry, index) => {
    const node = controller.domAt(index);
    const element = node?.matches(".unit") ? node : node?.querySelector<HTMLElement>(".unit");
    if (!entry.unit || !element) return [];
    const pm = controller.editor.state.doc.maybeChild(index);
    const nodeKind = String(pm?.attrs.kind ?? "");
    const info = entry.unit.kind === "fence" && base ? fenceBody(base.bytes, entry.unit).info : undefined;
    const heading = entry.unit.kind === "heading" ? (pm?.textContent ?? "").trim() : "";
    const facts: BlockFacts = {
      unitKind: entry.unit.kind, entryKind: entry.kind, info, callout: nodeKind === "callout",
      hasUp: index > 0, hasDown: index + 1 < controller.entries.length,
      marked: pm?.type.name === "textUnit" && textAndMarks(pm).marks.some((key) => key !== "" && key !== ATOM_KEY),
      linkTarget: heading ? `${noteTitle(note.path)}#${heading}` : null,
      task: nodeKind === "task", canBeTask: !!store && !entry.unit.vaultTask && !!entry.unit.task && !host.cardOnly,
    };
    let current: string | undefined;
    if (pm?.type.name === "textUnit") {
      current = nodeKind === "heading" ? `heading:${Number(pm.attrs.level) || 1}`
        : nodeKind === "list_item" ? (pm.attrs.checked !== null ? "task" : pm.attrs.ordered ? "numberedList" : "bulletList")
          : nodeKind === "quote" ? "quote" : "paragraph";
    } else if (entry.kind === "code") current = "codeFence";
    return [{ unit: entry.unit, element, facts, current, info }];
  });
  const agentBlocks = !base || !host.aiFiles || host.cardOnly ? [] : blocks.flatMap(({ unit, element, current }) => {
    if (current !== "paragraph") return [];
    const text = visibleRaw(base.bytes, unit.start, unit.end).trim();
    return text.startsWith("/") ? [{ element, key: `${unit.start}:${unit.hash}`, text }] : [];
  });
  const draftBlock = blockDraft && blocks.find(({ unit }) =>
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
    <textarea aria-label={t("block.sourceMarkdown", "Block Markdown")} autoFocus value={blockDraft.value}
      readOnly={!canWrite || blockSaving} spellCheck={false} rows={Math.min(14, Math.max(3, blockDraft.value.split("\n").length))}
      onChange={(event) => setBlockDraft({ ...blockDraft, value: event.currentTarget.value })} />
    {blockProblem && <p role="alert">{t("block.keepSource", "The source could not be saved. You can copy or keep editing your draft.")}</p>}
    <div className="actions">
      <button type="submit" disabled={!canWrite || blockSaving}>{blockSaving ? t("block.saving", "Saving…") : t("block.done", "Done")}</button>
      <button type="button" className="secondary" disabled={blockSaving} onClick={() => {
        setBlockDraft(null);
        setBlockProblem(false);
        requestAnimationFrame(() => { if (sourceTrigger.current?.isConnected) sourceTrigger.current.focus(); });
      }}>{t("common.cancel", "Cancel")}</button>
    </div>
  </form>;
  const visibleLost = lost?.path === note.path ? lost.text : null;
  const formatActions = {
    mark: (name: FormatMark) => controller.formatMark(name),
    transform: (kind: BlockKindTarget) => controller.formatBlock(kind),
    insertBlock: (source: string) => controller.insertFormatted(source, true),
    applyLink: (url: string, embed: boolean) => controller.insertLink(url, embed),
    suggest: host.listPaths ? () => host.listPaths() : undefined,
    current: controller.currentBlockKind(), active: controller.marksAtSelection(),
    canUndo: controller.canUndo(), canRedo: controller.canRedo(),
    undo: () => { controller.undo(); }, redo: () => { controller.redo(); },
    openBlockMenu: () => controller.openBlockMenu(),
    attach: host.importAttachment ? (files: File[]) => controller.attach(files) : undefined,
    photo: phoneNative() && host.importAttachment ? () => void controller.takePhoto() : undefined,
    comment: canComment ? () => {
      const selection = controller.commentSelection();
      if (!selection) {
        onStatus(t("comments.selectText", "Select text within a block to add a comment."));
        return;
      }
      setCommentSelection(selection);
    } : undefined,
  };
  const formatting = canWrite && base && <FormatBar {...formatActions} clearMarks={() => controller.clearMarks()} />;
  // The block the caret is in, for the phone's block actions.
  const caretUnit = phone ? controller.entries[controller.editor.state.selection.$from.index(0)]?.unit : null;
  const caretBlock = caretUnit ? blocks.findIndex(({ unit }) => unit.start === caretUnit.start && unit.hash === caretUnit.hash) : -1;

  return (
    <div className={hasComments && !phone ? "preview has-comments" : "preview"} ref={root} onPointerDown={(event) => controller.clickBelow(event)}
      onDragOver={(event) => {
        if (!draggedBlock.current) {
          if (event.dataTransfer.types.includes("application/x-frostflake-path")) event.preventDefault();
          return;
        }
        if (!(event.target instanceof globalThis.Node)) return;
        const target = blocks.find(({ element }) => element.contains(event.target as globalThis.Node));
        if (!target || target.unit === draggedBlock.current) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const rect = target.element.getBoundingClientRect();
        setBlockDropBefore(event.clientY < rect.top + rect.height / 2);
        setBlockDropAt(target.unit);
      }} onDrop={(event) => {
        const unit = draggedBlock.current;
        draggedBlock.current = null;
        setBlockDropAt(null);
        if (!unit) {
          const path = event.dataTransfer.getData("application/x-frostflake-path");
          if (path) {
            event.preventDefault();
            controller.insertFormatted(`![[${path}]]`, true);
          }
          return;
        }
        if (!(event.target instanceof globalThis.Node)) return;
        const target = blocks.find(({ element }) => element.contains(event.target as globalThis.Node));
        if (!target || target.unit === unit) return;
        event.preventDefault();
        const rect = target.element.getBoundingClientRect();
        const index = blocks.indexOf(target);
        const before = event.clientY < rect.top + rect.height / 2 ? target.unit : blocks[index + 1]?.unit ?? null;
        if (before !== unit) controller.editBlockStructure({ op: "move", units: [unit], before });
      }}>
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
      {!phone && formatting}
      {propertiesInSide ? (props.propertiesTarget && base !== null ? createPortal(<>
        {properties?.properties?.length === 0 && <p className="ctx-empty">{t("panel.noProperties", "No properties.")}</p>}
        {propertyCard}
      </>, props.propertiesTarget) : null)
        : (phone && !objectPage) || !propertyCard || titleBlock ? null : objectPage ? propertyCard : <PropertiesFold count={propertyCount}>{propertyCard}</PropertiesFold>}
      {!titleBlock && phoneChips}
      {!titleBlock && taskBar}
      <ViewContext.Provider value={view}>
        <EditorContent editor={controller.editor} />
        <SmoothCaret editor={controller.editor} root={root} />
        {!host.cardOnly && aiHere && base && <Suspense fallback={null}>
          <AiInNote editor={controller.editor} root={root} base={() => controller.base} revision={base.revision}
            rangeOf={(start, end) => controller.base && rangeOfBytes(controller.editor.state.doc, controller.entries, start, end, controller.base.bytes)}
            onChanged={(path) => { void host.readNote(path).then((saved) => { if (saved.path === note.path) onNote(saved); }, () => {}); }} />
        </Suspense>}
        {objectType && !host.cardOnly && <ObjectLinks host={host} path={note.path} type={objectType} types={props.objects!.types} refresh={taskRefresh} canWrite={canWrite} onOpen={(path) => openPath(path)} onStatus={onStatus} />}
      </ViewContext.Provider>
      {/* The note's title (its first # heading) stays above the properties. */}
      {titleBlock && propertyCard && !propertiesInSide && (!phone || objectPage) && createPortal(
        <div className="block-controls props-after-title" contentEditable={false}>
          {objectPage ? propertyCard : <PropertiesFold count={propertyCount}>{propertyCard}</PropertiesFold>}
        </div>, titleBlock)}
      {titleBlock && phoneChips && createPortal(phoneChips, titleBlock)}
      {titleBlock && taskBar && createPortal(taskBar, titleBlock)}
      {canWrite && base && agentBlocks.length > 0 && <Suspense fallback={null}>
        <AgentLines host={host} path={note.path} blocks={agentBlocks} flush={() => controller.flush()} onStatus={onStatus} />
      </Suspense>}
      {canWrite && blocks.map(({ element, unit, facts, current, info }, index) => {
        const active = draftBlock?.element === element;
        return createPortal(<div className="block-controls" contentEditable={false}>
          {unit === blockDropAt && <span className={blockDropBefore ? "block-drop-indicator" : "block-drop-indicator after"} aria-hidden="true" />}
          {active ? sourceInput : <BlockControls unit={unit} up={blocks[index - 1]?.unit}
            down={index + 1 < blocks.length ? blocks[index + 2]?.unit ?? null : undefined}
            facts={{ ...facts, hasUp: index > 0, hasDown: index + 1 < blocks.length }} current={current}
            onStep={(plan) => controller.editBlockStructure(plan)}
            onClearFormatting={facts.marked ? () => controller.clearBlockMarks(unit) : undefined}
            onMakeTask={facts.canBeTask ? () => controller.makeTask(unit) : undefined}
            onCopyLink={facts.linkTarget ? () => {
              void navigator.clipboard?.writeText(`[[${facts.linkTarget}]]`)
                .then(() => onStatus(t("block.linkCopied", "Link copied.")), () => onStatus(t("block.linkNotCopied", "The link could not be copied.")));
            } : undefined}
            onHeight={info !== undefined && base ? (height) => {
              const raw = visibleRaw(base.bytes, unit.start, unit.end);
              const next = withFenceInfo(raw, info, infoWithHeight(info, height));
              if (next !== raw) void controller.editBlockSource(unit, raw, visible(next));
            } : undefined}
            onSource={!blockDraft && base ? () => {
              const raw = visibleRaw(base.bytes, unit.start, unit.end);
              sourceTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
              setBlockProblem(false);
              setBlockDraft({ unit, raw, value: visible(raw) });
            } : undefined}
            onDrag={(event) => {
              draggedBlock.current = unit;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("application/x-frostflake-block", unit.hash);
            }} onDragEnd={() => {
              draggedBlock.current = null;
              setBlockDropAt(null);
            }} />}
        </div>, element, `${unit.start}:${unit.hash}`);
      })}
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
      {phone && (host.cardOnly ? formatting : canWrite && base && <PhoneFormatBar root={root} {...formatActions} clearMarks={() => controller.clearMarks()}
        insertText={(text) => controller.insertFormatted(text)} linkNote={(path) => controller.insertNoteLink(path.replace(/\.md$/i, ""))}
        indent={(direction) => { controller.tab(direction); }} canMove={{ up: caretBlock > 0, down: caretBlock >= 0 && caretBlock + 1 < blocks.length }}
        blockAction={(action) => {
          const unit = blocks[caretBlock]?.unit;
          if (!unit) return;
          if (action === "duplicate" || action === "delete") controller.editBlockStructure({ op: action, units: [unit] });
          else if (action === "moveUp" && caretBlock > 0) controller.editBlockStructure({ op: "move", units: [unit], before: blocks[caretBlock - 1].unit });
          else if (action === "moveDown" && caretBlock + 1 < blocks.length) controller.editBlockStructure({ op: "move", units: [unit], before: blocks[caretBlock + 2]?.unit ?? null });
        }} />)}
      {canWrite && controller.menu && (
        <SlashMenuView state={controller.menu} onHover={(index) => controller.hoverMenu(index)}
          onPick={(index) => controller.pickMenu(index)} />
      )}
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
