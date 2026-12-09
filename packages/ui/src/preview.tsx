import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { MermaidDiagram } from "./mermaid-view";
import { ArtefactFrame } from "./artefact-view";
import { FullScreen } from "./fullscreen";
import { AttachmentImage } from "./attachments";
import { hasScheme, imageSrcToVaultPath, isImageName, isRemoteSource } from "./attachment-paths";
import { errorMessage, type FileKind, type NoteHost, type Properties, type PropertyEdit, type Snapshot } from "./host";
import { PropertiesCard } from "./properties";
import {
  applyPatch, dateLink, relativeDate, lineEnding, safeHref, sessionPatch, taskToggle, utf8Length, visible,
  type Cell, type Inline, type Patch, type Unit,
} from "./units";
import { useSettings } from "./settings";
import { markdownImageEmbed, safeWebUrl, iframeEmbed } from "./web-embed-url";
import { WebEmbed } from "./web-embed";

/**
 * The part of the note being edited: its original bytes (`base`, raw, at
 * byte `start`) and what the user typed. The textarea shows `draft`;
 * `lead` and `tail` are line endings around it that are part of the edit
 * but not shown (the unit's final line ending, or the blank line before an
 * appended paragraph).
 */
type Session = {
  start: number;
  base: string;
  lead: string;
  draft: string;
  tail: string;
  eol: "\n" | "\r\n";
  appended: boolean;
  /** Edited in monospace: code, tables, properties, HTML. */
  raw: boolean;
};

const RAW_KINDS = new Set(["fence", "indented_code", "table", "frontmatter", "html", "reference"]);

export type PreviewProps = {
  host: NoteHost;
  note: Snapshot;
  canWrite: boolean;
  /** A write went through, or the latest version was read. */
  onNote: (note: Snapshot) => void;
  onStatus: (text: string) => void;
  onRecovery: (id: string) => void;
  openPath: (path: string, anchor?: Anchor) => void;
  /** A heading or block to show once the note is drawn; `nonce` repeats a jump. */
  anchor?: Anchor & { nonce: number };
};

/** A place in a note: a heading, or a block (`^id`). */
/** Where to go in a note: a heading, a block id, or the unit that holds a byte offset (a task's start). */
export type Anchor = { heading?: string; block?: string; byte?: number };

/** Heading text compared as Obsidian does: case, spacing, and markup ignored. */
function headingKey(text: string) {
  return text.normalize("NFC").replace(/[*_`~=[\]#]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

const PROPERTY_ERRORS: Record<string, string> = {
  invalid_frontmatter: "The properties can't be read, so nothing was changed. Fix them in the Source view.",
  duplicate_key: "This property appears twice, so nothing was changed. Fix it in the Source view.",
  invalid_key: "A property name can't be empty, start or end with a space, or span lines.",
  unrepresentable: "This value can't be stored as a property, so nothing was changed.",
};

/** How long typing pauses before a draft is saved. */
const SAVE_AFTER_MS = 700;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** The visible blank line(s) an appended paragraph needs before it. */
function appendLead(source: string): string {
  const text = visible(source.replace(/^﻿/, ""));
  if (!text) return "";
  if (text.endsWith("\n\n")) return "";
  return text.endsWith("\n") ? "\n" : "\n\n";
}

/** The byte offset of the copy of `base` nearest `near`, or null. */
function locate(source: string, base: string, near: number): number | null {
  let best: number | null = null;
  for (let index = source.indexOf(base); index >= 0; index = source.indexOf(base, index + 1)) {
    const at = utf8Length(source.slice(0, index));
    if (best === null || Math.abs(at - near) < Math.abs(best - near)) best = at;
  }
  return best;
}

/** A vault image's file, confirmed by the core: its MIME type, or "missing" when it is not an image. */
function useImageFile(host: NoteHost, path: string | null): { mime: string } | "missing" | null {
  const [state, setState] = useState<{ mime: string } | "missing" | null>(null);
  useEffect(() => {
    let live = true;
    setState(null);
    if (!path) {
      setState("missing");
      return;
    }
    host.fileKind(path).then((kind: FileKind) => {
      if (live) setState(kind.kind === "image" ? { mime: kind.mime } : "missing");
    }, () => {
      if (live) setState("missing");
    });
    return () => { live = false; };
  }, [host, path]);
  return state;
}

/**
 * A Markdown image: a vault image shown inline, a web page Obsidian embeds (YouTube, X) as a
 * web embed, a remote image (shown only when remote content is on), or alt text.
 */
function MarkdownImage({ host, from, src, alt, open, loadRemote }: {
  host: NoteHost;
  /** The note's path; relative image paths start here. */
  from: string;
  src: string;
  alt: string;
  open: (path: string) => void;
  /** The "Load remote content" setting. */
  loadRemote: boolean;
}) {
  const path = isRemoteSource(src) || hasScheme(src) ? null : imageSrcToVaultPath(from, src);
  const image = useImageFile(host, path);
  const embed = markdownImageEmbed(src, location.origin);
  if (embed) {
    return <WebEmbed embed={embed} load={loadRemote} openUrl={(url) => void host.openUrl(url)} />;
  }
  if (isRemoteSource(src)) {
    const url = safeWebUrl(src, location.origin)?.href;
    if (loadRemote && url) {
      // Remote images load only when the setting is on; no referrer is sent to the site.
      return <img src={url} alt={alt} referrerPolicy="no-referrer" loading="lazy" className="att-markdown"
        data-remote-image="" />;
    }
    // Off: the link opens the address in a new tab, and the image is never fetched.
    const href = safeHref(src);
    return (
      <span className="att-remote">
        {alt}
        {href && <>{" "}<a href={href} target="_blank" rel="noreferrer noopener">{alt || href}</a></>}
      </span>
    );
  }
  if (hasScheme(src)) return <span className="link-local">{alt}</span>;
  if (!path) return <span className="att-missing">{alt || src}</span>;
  if (image === null) return <span className="att-pending">{alt}</span>;
  if (image === "missing") return <span className="att-missing">{alt || path}</span>;
  return <AttachmentImage host={host} path={path} mime={image.mime} alt={alt}
    className="att-markdown" onActivate={() => open(path)} />;
}

/** An embed (`![[target]]`): an image shown inline; anything else as the link it was before. */
function EmbedSpan({ host, from, target, label, width, height, follow, open }: {
  host: NoteHost;
  from: string;
  target: string;
  label: string;
  width?: number;
  height?: number;
  follow: (target: string) => void;
  open: (path: string) => void;
}) {
  const [found, setFound] = useState<{ path: string; mime: string } | "missing" | "other" | null>(null);
  useEffect(() => {
    let live = true;
    setFound(null);
    host.resolveLink(from, target).then(async (link) => {
      if (!live) return;
      if (!link) {
        setFound("missing");
        return;
      }
      if (!isImageName(link.path)) {
        setFound("other");
        return;
      }
      const kind = await host.fileKind(link.path).catch(() => null);
      if (live) setFound(kind?.kind === "image" ? { path: link.path, mime: kind.mime } : "other");
    }, () => {
      if (live) setFound("missing");
    });
    return () => { live = false; };
  }, [host, from, target]);
  if (found === null) return <span className="att-pending">{label}</span>;
  if (found === "missing") return <span className="att-missing">{target}</span>;
  if (found === "other") {
    return <>!<button type="button" className="wikilink" title={target} onClick={() => follow(target)}>{label}</button></>;
  }
  return <AttachmentImage host={host} path={found.path} mime={found.mime} alt={label} width={width} height={height}
    className="att-embed" onActivate={() => open(found.path)} />;
}

/**
 * A Markdown table's Full screen view: a scrollable grid with a sticky header
 * row, styled like the CSV grid (`sheet.tsx`). READ-ONLY for now: cells are
 * not editable here. Editing waits for the syntax tree, which will give each
 * cell's exact range for a cell patch.
 */
function FullScreenTable({ head, rows, align, render }: {
  head: Cell[];
  rows: Cell[][];
  align: ("center" | "right" | undefined)[];
  render: (cell: Cell) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="table-tools">
        <button type="button" className="secondary" onClick={() => setOpen(true)}>Full screen</button>
      </div>
      {open && (
        <FullScreen title="Table" onClose={() => setOpen(false)}>
          <div className="base-scroll fullscreen-table">
            <table className="base-grid" role="grid" aria-label="Table" aria-readonly="true">
              <thead>
                <tr>{head.map((cell, i) => <th key={i} scope="col" style={{ textAlign: align[i] }}>{render(cell)}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((row, r) => (
                  <tr key={r}>
                    {head.map((_, i) => <td key={i} style={{ textAlign: align[i] }}>{render(row[i] ?? "")}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </FullScreen>
      )}
    </>
  );
}

/**
 * The live-preview editor: the note's units (from the Rust core) render
 * formatted, and the unit being edited shows its own Markdown. Every save
 * is one byte patch against the original bytes: bytes outside it, and
 * line endings of lines the user kept, stay exactly as they were.
 */
export function Preview({ host, note, canWrite, onNote, onStatus, onRecovery, openPath, anchor }: PreviewProps) {
  const { settings } = useSettings();
  const [units, setUnits] = useState<Unit[] | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** The last jump shown, so later redraws (after edits) do not jump again. */
  const jumped = useRef<number | null>(null);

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

  // Shows the heading or block a link pointed at, once the note is drawn.
  useEffect(() => {
    if (!anchor || !units || !root.current || jumped.current === anchor.nonce) return;
    jumped.current = anchor.nonce;
    const blocks = Array.from(root.current.querySelectorAll<HTMLElement>(".unit"));
    const target = anchor.heading
      ? blocks.find((block) => block.dataset.unit === "heading"
        && headingKey(block.textContent ?? "") === headingKey(anchor.heading!))
      : anchor.block
        ? blocks.find((block) => new RegExp(`\\^${anchor.block!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`).test(block.textContent ?? ""))
        : anchor.byte !== undefined
          // The last unit that starts at or before the byte.
          ? blocks.filter((block) => Number(block.dataset.start) <= anchor.byte!).pop()
          : undefined;
    if (!target) {
      if (anchor.heading || anchor.block) {
        onStatus(anchor.heading ? `The heading “${anchor.heading}” is not in this note.` : "That block is not in this note.");
      }
      return;
    }
    target.scrollIntoView({ block: "start" });
    target.classList.add("anchored");
    const timer = window.setTimeout(() => target.classList.remove("anchored"), 1600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor?.nonce, units]);
  const [props, setProps] = useState<Properties | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [lost, setLost] = useState<string | null>(null);
  /** A table cell being edited in place: its table unit's start, row (0 is the header), and column. */
  const [cell, setCellState] = useState<{ start: number; row: number; column: number; draft: string } | null>(null);
  const cellOpen = useRef(false);
  const setCell = (next: typeof cell) => {
    cellOpen.current = next !== null;
    setCellState(next);
  };
  const sessionRef = useRef<Session | null>(null);
  const noteRef = useRef(note);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);
  noteRef.current = note;
  /** The revision this editor last wrote or saw; another one came from elsewhere. */
  const known = useRef(note.revision);

  // The note changed elsewhere (a reload after sync, an agent): keep an open
  // edit anchored to its original text, or keep the text aside if that
  // text changed too.
  useEffect(() => {
    if (note.revision === known.current) return;
    known.current = note.revision;
    const current = sessionRef.current;
    if (!current) return;
    const found = current.appended && current.base === ""
      ? utf8Length(note.source)
      : locate(note.source, current.base, current.start);
    if (found === null) {
      sessionRef.current = null;
      setSession(null);
      setLost(current.draft);
      onStatus("This part of the note changed elsewhere. The latest version is shown; your text is below.");
    } else if (found !== current.start) {
      sessionRef.current = { ...current, start: found,
        lead: current.appended && current.base === "" ? appendLead(note.source) : current.lead };
      setSession(sessionRef.current);
    }
  }, [note.revision, note.source, onStatus]);

  useEffect(() => {
    let live = true;
    host.blocks(note.source).then((next) => live && setUnits(next), (error) => onStatus(errorMessage(error)));
    host.properties(note.source).then((next) => live && setProps(next), (error) => onStatus(errorMessage(error)));
    return () => { live = false; };
  }, [host, note.source, onStatus]);

  const bytes = useMemo(() => encoder.encode(note.source), [note.source]);
  const text = useCallback((start: number, end: number) => decoder.decode(bytes.subarray(start, end)), [bytes]);

  /** One write of the session's draft; returns false when it was not saved. */
  const write = useCallback(async (current: Session): Promise<boolean> => {
    if (current.appended && current.draft.trim() === "" && current.base === "") return true;
    const edited = current.lead + current.draft + current.tail;
    let start = current.start;
    let patch = sessionPatch(start, current.base, edited, current.eol);
    if (!patch) return true;
    let latest = noteRef.current;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const saved = await host.editNote({ path: latest.path, revision: latest.revision, patches: [patch] });
        // The session now starts from what was written.
        const base = applyPatch(current.base, start, patch);
        const live = sessionRef.current;
        if (live && live.base === current.base && live.start === start) {
          sessionRef.current = { ...live, base };
          setSession(sessionRef.current);
        }
        noteRef.current = saved;
        known.current = saved.revision;
        onNote(saved);
        if (saved.recovery_id) onRecovery(saved.recovery_id);
        onStatus("Saved.");
        return true;
      } catch (error) {
        const result = error as { kind?: string; recovery_id?: string } | null;
        if (result?.kind === "recovery_required" && result.recovery_id) {
          onRecovery(result.recovery_id);
          onStatus("Review the saved recovery versions before editing again. Your text is kept below.");
          setLost(current.draft);
          return false;
        }
        if (result?.kind !== "conflict" || attempt > 0) {
          onStatus(errorMessage(error));
          setLost(current.draft);
          return false;
        }
        // Changed elsewhere: rebase when the edited part is unchanged.
        latest = await host.readNote(latest.path);
        noteRef.current = latest;
        known.current = latest.revision;
        const found = current.appended && current.base === ""
          ? utf8Length(latest.source)
          : locate(latest.source, current.base, current.start);
        if (found === null) {
          onNote(latest);
          onStatus("This part of the note changed elsewhere, so your edit was not saved. The latest version is shown; your text is below.");
          setLost(current.draft);
          sessionRef.current = null;
          setSession(null);
          return false;
        }
        start = found;
        const lead = current.appended && current.base === "" ? appendLead(latest.source) : current.lead;
        current = { ...current, start, lead };
        patch = sessionPatch(start, current.base, current.lead + current.draft + current.tail, current.eol);
        if (!patch) return true;
        if (sessionRef.current) {
          sessionRef.current = { ...sessionRef.current, start, lead };
          setSession(sessionRef.current);
        }
      }
    }
    return false;
  }, [host, onNote, onRecovery, onStatus]);

  /** Saves the current draft after earlier saves finished. */
  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const run = queue.current.then(() => {
      const current = sessionRef.current;
      return current ? write(current) : true;
    });
    queue.current = run.catch(() => false);
    return run;
  }, [write]);

  // Save on close, reload, or switching away.
  useEffect(() => {
    const save = () => { if (sessionRef.current) void flush(); };
    const hidden = () => { if (document.visibilityState === "hidden") save(); };
    window.addEventListener("beforeunload", save);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("beforeunload", save);
      document.removeEventListener("visibilitychange", hidden);
      save();
    };
  }, [flush]);

  function begin(next: Session) {
    sessionRef.current = next;
    setSession(next);
    setLost(null);
  }

  async function edit(unit: Unit) {
    if (!canWrite) return;
    if (sessionRef.current) await finish();
    const raw = text(unit.start, unit.end);
    const shown = visible(raw);
    const tail = shown.endsWith("\n") ? "\n" : "";
    begin({
      start: unit.start, base: raw, lead: "", draft: shown.slice(0, shown.length - tail.length), tail,
      eol: lineEnding(raw, lineEnding(noteRef.current.source)), appended: false, raw: RAW_KINDS.has(unit.kind),
    });
  }

  async function append() {
    if (sessionRef.current) await finish();
    const source = noteRef.current.source;
    begin({
      start: utf8Length(source), base: "", lead: appendLead(source), draft: "", tail: "\n",
      eol: lineEnding(source), appended: true, raw: false,
    });
  }

  async function finish() {
    await flush();
    sessionRef.current = null;
    setSession(null);
  }

  function change(draft: string) {
    if (!sessionRef.current) return;
    sessionRef.current = { ...sessionRef.current, draft };
    setSession(sessionRef.current);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), SAVE_AFTER_MS);
  }

  async function toggle(unit: Unit) {
    if (!canWrite || !unit.task) return;
    if (sessionRef.current) await finish();
    const patch: Patch = taskToggle(unit.task);
    const current = noteRef.current;
    try {
      const saved = await host.editNote({ path: current.path, revision: current.revision, patches: [patch] });
      noteRef.current = saved;
      known.current = saved.revision;
      onNote(saved);
      if (saved.recovery_id) onRecovery(saved.recovery_id);
      onStatus(unit.task.checked ? "Task reopened." : "Task done.");
    } catch (error) {
      const result = error as { kind?: string; recovery_id?: string } | null;
      if (result?.kind === "conflict") {
        const latest = await host.readNote(current.path);
        noteRef.current = latest;
        known.current = latest.revision;
        onNote(latest);
        onStatus("The note changed elsewhere. The latest version is shown; tick the task again if it still applies.");
      } else if (result?.kind === "recovery_required" && result.recovery_id) {
        onRecovery(result.recovery_id);
        onStatus("Review the saved recovery versions before editing again.");
      } else {
        onStatus(errorMessage(error));
      }
    }
  }

  /**
   * A property edit: the core plans the byte patch from the latest source,
   * written after any open text edit; a stale revision is planned again on
   * the latest version (a property edit says what to set, not where).
   */
  async function editProperties(edit: PropertyEdit): Promise<boolean> {
    if (!canWrite) return false;
    if (sessionRef.current) await finish();
    const run = queue.current.then(async () => {
      let latest = noteRef.current;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        let patch: Patch | null;
        try {
          patch = await host.planPropertyEdit(latest.source, edit);
        } catch (error) {
          onStatus(PROPERTY_ERRORS[(error as { code?: string })?.code ?? ""] ?? errorMessage(error));
          return false;
        }
        if (!patch) return true;
        try {
          const saved = await host.editNote({ path: latest.path, revision: latest.revision, patches: [patch] });
          noteRef.current = saved;
          known.current = saved.revision;
          onNote(saved);
          if (saved.recovery_id) onRecovery(saved.recovery_id);
          onStatus("Saved.");
          return true;
        } catch (error) {
          const result = error as { kind?: string; recovery_id?: string } | null;
          if (result?.kind === "conflict") {
            latest = await host.readNote(latest.path);
            noteRef.current = latest;
            known.current = latest.revision;
            onNote(latest);
            continue;
          }
          if (result?.kind === "recovery_required" && result.recovery_id) {
            onRecovery(result.recovery_id);
            onStatus("Review the saved recovery versions before editing again.");
          } else {
            onStatus(errorMessage(error));
          }
          return false;
        }
      }
      onStatus("The note kept changing elsewhere, so the property was not saved. Try again.");
      return false;
    });
    queue.current = run.catch(() => false);
    return run;
  }

  /**
   * A table cell edit: the core plans one byte patch inside the table (pipes
   * escaped, padding kept), written after any open text edit. A note changed
   * elsewhere is shown again instead, since the table may have moved.
   */
  async function editTableCell(unit: Unit, row: number, column: number, value: string): Promise<void> {
    if (!canWrite) return;
    if (sessionRef.current) await finish();
    const run = queue.current.then(async () => {
      const current = noteRef.current;
      if (current.revision !== known.current) return;
      let patch: Patch | null;
      try {
        patch = await host.planTableCellEdit(current.source, unit, row, column, value);
      } catch (error) {
        onStatus(errorMessage(error));
        return;
      }
      if (!patch) return;
      try {
        const saved = await host.editNote({ path: current.path, revision: current.revision, patches: [patch] });
        noteRef.current = saved;
        known.current = saved.revision;
        onNote(saved);
        if (saved.recovery_id) onRecovery(saved.recovery_id);
        onStatus("Saved.");
      } catch (error) {
        const result = error as { kind?: string; recovery_id?: string } | null;
        if (result?.kind === "conflict") {
          const latest = await host.readNote(current.path);
          noteRef.current = latest;
          known.current = latest.revision;
          onNote(latest);
          onStatus("The note changed elsewhere. The latest version is shown; change the cell again if it still applies.");
        } else if (result?.kind === "recovery_required" && result.recovery_id) {
          onRecovery(result.recovery_id);
          onStatus("Review the saved recovery versions before editing again.");
        } else {
          onStatus(errorMessage(error));
        }
      }
    });
    queue.current = run.catch(() => undefined);
    await run;
  }

  /** A table cell: shown formatted, edited in place on click, Enter, or F2. */
  function tableCell(unit: Unit, row: number, column: number, cellData: Cell, width: number, align?: "center" | "right") {
    const raw = text(cellData.start, cellData.end);
    const Tag = row === 0 ? "th" : "td";
    const editing = cell?.start === unit.start && cell.row === row && cell.column === column;
    const editableCell = canWrite && column < width;
    const name = `Row ${row === 0 ? "header" : row}, column ${column + 1}`;
    if (editing) {
      const next = (draft: string, step: number) => {
        setCell(null);
        void editTableCell(unit, row, column, draft);
        if (step) {
          const index = row * width + column + step;
          if (index >= 0) setCell({ start: unit.start, row: Math.floor(index / width), column: index % width, draft: "" });
        }
      };
      return (
        <Tag key={column} style={{ textAlign: align }}>
          <input className="cell-input" aria-label={name} autoFocus defaultValue={raw}
            onBlur={(event) => { if (cellOpen.current) next(event.currentTarget.value, 0); }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") { event.preventDefault(); setCell(null); }
              if (event.key === "Enter") { event.preventDefault(); next(event.currentTarget.value, 0); }
              if (event.key === "Tab") { event.preventDefault(); next(event.currentTarget.value, event.shiftKey ? -1 : 1); }
            }} />
        </Tag>
      );
    }
    return (
      <Tag key={column} style={{ textAlign: align }} data-cell={`${row}:${column}`}
        tabIndex={editableCell ? 0 : undefined} aria-label={editableCell ? `Edit ${name}` : undefined}
        onClick={editableCell ? (event) => {
          if ((event.target as HTMLElement).closest("a, button")) return;
          event.stopPropagation();
          setCell({ start: unit.start, row, column, draft: raw });
        } : undefined}
        onKeyDown={editableCell ? (event) => {
          if (event.key !== "Enter" && event.key !== "F2") return;
          event.preventDefault();
          event.stopPropagation();
          setCell({ start: unit.start, row, column, draft: raw });
        } : undefined}>
        {renderInline(cellData.inline)}
      </Tag>
    );
  }

  function clickUnit(unit: Unit, event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (target.closest("a, button, input")) return;
    if (window.getSelection()?.toString()) return; // selecting text to copy
    void edit(unit);
  }

  function keyUnit(unit: Unit, event: KeyboardEvent) {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void edit(unit);
    }
  }

  function renderInline(nodes: Inline[]): ReactNode[] {
    return nodes.map((node, index) => {
      switch (node.t) {
        case "text": return node.text;
        case "br": return <br key={index} />;
        case "code": return <code key={index}>{node.text}</code>;
        case "strong": return <strong key={index}>{renderInline(node.children)}</strong>;
        case "em": return <em key={index}>{renderInline(node.children)}</em>;
        case "del": return <del key={index}>{renderInline(node.children)}</del>;
        case "mark": return <mark key={index}>{renderInline(node.children)}</mark>;
        case "comment": return <span key={index} className="u-comment" title="Comment">%% {node.text} %%</span>;
        case "field": {
          const date = settings.relativeDates ? dateLink(node.value) : null;
          return (
            <span key={index} className="u-field" title={date ?? undefined}>
              <b>{node.key}</b> {date ? relativeDate(date, new Date()) : node.value}
            </span>
          );
        }
        case "tag": return <span key={index} className="u-tag">#{node.tag}</span>;
        case "wikilink": {
          const date = settings.relativeDates && node.label === node.target ? dateLink(node.target) : null;
          return (
            <button key={index} type="button" className={date ? "wikilink date" : "wikilink"} title={node.target}
              onClick={() => void follow(node.target)}>
              {date ? relativeDate(date, new Date()) : node.label}
            </button>
          );
        }
        case "embed": return (
          <EmbedSpan key={index} host={host} from={note.path} target={node.target} label={node.label}
            width={node.width} height={node.height} follow={(target) => void follow(target)}
            open={(path) => openPath(path)} />
        );
        case "image": return (
          <MarkdownImage key={index} host={host} from={note.path} src={node.src} alt={node.alt}
            open={(path) => openPath(path)} loadRemote={settings.loadRemote} />
        );
        case "link": {
          const href = safeHref(node.href);
          return href
            ? <a key={index} href={href} target="_blank" rel="noreferrer noopener">{renderInline(node.children)}</a>
            : <span key={index} className="link-local" title={node.href}>{renderInline(node.children)}</span>;
        }
      }
    });
  }

  function body(unit: Unit): ReactNode {
    const content = visible(text(unit.content_start, unit.content_end));
    switch (unit.kind) {
      case "heading": {
        const level = Math.min(6, Math.max(1, unit.level));
        const Tag = `h${level}` as "h1";
        return <Tag className="u-heading">{renderInline(unit.inline)}</Tag>;
      }
      case "paragraph":
      case "list_paragraph":
        return <p>{renderInline(unit.inline)}</p>;
      case "list_item": {
        const marker = /^\s*(\d+[.)]|[-*+])/.exec(visible(text(unit.start, unit.content_start)))?.[1] ?? "-";
        return (
          <div className="u-item">
            {unit.task
              ? <input type="checkbox" checked={unit.task.checked} disabled={!canWrite}
                  aria-label={unit.task.checked ? "Done; reopen the task" : "Mark the task done"}
                  onChange={() => void toggle(unit)} />
              : <span className="u-marker" aria-hidden="true">{unit.ordered ? marker : "•"}</span>}
            <span className={unit.task?.checked ? "u-text done" : "u-text"}>{renderInline(unit.inline)}</span>
          </div>
        );
      }
      case "quote": {
        return <blockquote>{renderInline(unit.inline)}</blockquote>;
      }
      case "table": {
        const rows = unit.cells;
        const head = rows[0] ?? [];
        const align = unit.aligns.map((value) =>
          value === "center" ? "center" as const : value === "right" ? "right" as const : undefined);
        return (
          <>
            <div className="u-table">
              <table>
                <thead><tr>{head.map((cell, i) => tableCell(unit, 0, i, cell, head.length, align[i]))}</tr></thead>
                <tbody>
                  {rows.slice(1).map((row, r) => (
                    <tr key={r}>{row.map((cell, i) => tableCell(unit, r + 1, i, cell, head.length, align[i]))}</tr>
                  ))}
                </tbody>
              </table>
            </div>
            <FullScreenTable head={head} rows={rows.slice(1)} align={align}
              render={(cell) => renderInline(cell.inline)} />
          </>
        );
      }
      case "fence": {
        const lines = content.split("\n");
        const info = lines[0].replace(/^\s*(`{3,}|~{3,})/, "").trim();
        const closed = lines.length > 1 && /^\s*(`{3,}|~{3,})\s*$/.test(lines[lines.length - 1]);
        const code = lines.slice(1, closed ? -1 : undefined).join("\n");
        if (/^mermaid\b/i.test(info)) return <MermaidDiagram code={code} id={String(unit.start)} />;
        if (/^artefact\b/i.test(info)) return <ArtefactFrame html={code} id={String(unit.start)} />;
        return (
          <figure className="u-code">
            {info && <figcaption>{info}</figcaption>}
            <pre><code>{code}</code></pre>
          </figure>
        );
      }
      case "indented_code":
        return <figure className="u-code"><pre><code>{content.replace(/^( {4}|\t)/gm, "")}</code></pre></figure>;
      case "frontmatter":
        return props && (
          <PropertiesCard properties={props} canWrite={canWrite} relativeDates={settings.relativeDates}
            onEdit={editProperties} />
        );
      case "rule":
        return <hr />;
      case "html": {
        // A raw HTML block that is exactly one iframe shows as a web embed; anything else stays text.
        const result = iframeEmbed(content, location.origin);
        if (result && "embed" in result) {
          return <WebEmbed embed={result.embed} load={settings.loadRemote}
            openUrl={(url) => void host.openUrl(url)} />;
        }
        if (result && "refused" in result) {
          return (
            <>
              <p className="diagram-note">This embed's address is not allowed: {result.refused}</p>
              <pre className="u-raw">{content}</pre>
            </>
          );
        }
        return <pre className="u-raw">{content}</pre>;
      }
      case "reference":
        return <pre className="u-raw">{content}</pre>;
      default:
        return null;
    }
  }

  if (!units) return <p className="instruction">Reading the note…</p>;
  const sessionEnd = session ? session.start + utf8Length(session.base) : 0;
  const before = session ? units.filter((unit) => unit.end <= session.start) : units;
  const after = session ? units.filter((unit) => unit.start >= sessionEnd && unit.end > sessionEnd) : [];
  // An empty unit list after the session (appending at the end) is fine.
  // Properties are never edited as YAML; their editor comes with typed fields.
  const editable = (unit: Unit) => canWrite && unit.kind !== "frontmatter";
  // A note without frontmatter shows the add form at the top, keyed like the card.
  const bareCard = props && !props.present && canWrite && !session ? [(
    <div key="frontmatter" className="unit k-frontmatter">
      <PropertiesCard properties={props} canWrite relativeDates={settings.relativeDates} onEdit={editProperties} />
    </div>
  )] : [];
  const shown = (list: Unit[]) => list
    .filter((unit) => unit.kind !== "bom" && unit.kind !== "blank")
    .map((unit) => (
      // A table and the properties card keep their keys when their content
      // changes: a save must not remount the open editor in them and drop its
      // text. The card has one frontmatter unit, at the start of the note.
      <div key={unit.kind === "table" ? String(unit.start)
        : unit.kind === "frontmatter" ? "frontmatter" : `${unit.start}:${unit.hash}`}
        className={`unit k-${unit.kind}`} data-unit={unit.kind}
        data-start={unit.start} tabIndex={editable(unit) ? 0 : undefined}
        title={editable(unit) ? "Click to edit" : undefined}
        onClick={editable(unit) ? (event) => clickUnit(unit, event) : undefined}
        onKeyDown={editable(unit) ? (event) => keyUnit(unit, event) : undefined}
        style={unit.kind === "list_item" || unit.kind === "list_paragraph"
          ? { paddingLeft: `calc(10px + ${Math.min(unit.level, 16) * 0.5 + (unit.kind === "list_paragraph" ? 1.6 : 0)}em)` }
          : undefined}>
        {body(unit)}
      </div>
    ));

  return (
    <div className="preview" ref={root}>
      {lost !== null && (
        <div className="banner" role="alert">
          <p>Your text was not saved:</p>
          <pre>{lost}</pre>
          <div className="actions">
            <button type="button" className="secondary"
              onClick={() => void navigator.clipboard?.writeText(lost).then(() => onStatus("Copied."))}>
              Copy my text
            </button>
            <button type="button" className="secondary" onClick={() => setLost(null)}>Dismiss</button>
          </div>
        </div>
      )}
      {/* Same list and key as the frontmatter unit: when the file gains frontmatter, the card keeps its open add form. */}
      {[...bareCard, ...shown(before)]}
      {session && (
        <div className={session.raw ? "unit editing raw" : "unit editing"}>
          <textarea aria-label="Edit Markdown" autoFocus spellCheck value={session.draft}
            rows={Math.max(1, session.draft.split("\n").length)}
            onChange={(event) => change(event.currentTarget.value)}
            onBlur={() => void finish()}
            onKeyDown={(event) => {
              if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }} />
          <p className="hint">Saved as you type. Esc to finish.</p>
        </div>
      )}
      {shown(after)}
      {units.every((unit) => unit.kind === "bom" || unit.kind === "blank") && !session && (
        <p className="instruction">This note is empty.</p>
      )}
      {canWrite && !session?.appended && (
        <button type="button" className="secondary add-text" onClick={() => void append()}>
          Add text
        </button>
      )}
    </div>
  );
}
