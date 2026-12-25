import { typeColor } from "./type-color.ts";
import { useContext, useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import "./object-shell.css";
import { errorMessage, type NoteHost, type ObjectType } from "./host";
import { t } from "./i18n";
import { SideSection } from "./side-section";
import { Icon, iconFor } from "./icons";
import { NewBaseDialog } from "./base-new";
import { useIsMobile } from "./mobile";
import { KnownObjects } from "./file-icon";
import { inOrder, kindLook, movedRow, PLAIN } from "./object-look.ts";
import { useReorder } from "./reorder.ts";
import { savedFileBase } from "./file-bases.ts";
import { databaseRows, objectFileTitle, objectRows, type DatabaseRow, type FileKind, type ObjectRow } from "./object-shell-model.ts";
import { shownPath } from "./note-names.ts";

// The left panel of an object notebook (Objects: one row per type, then the
// file kinds) and of a folder notebook's Databases mode. Loaded on demand:
// a folder notebook's Files mode never pulls it in.

/** Reads the vault's paths again whenever `refresh` changes. */
function usePaths(host: NoteHost, refresh: number): { paths: string[] | null; error: string } {
  const [state, setState] = useState<{ paths: string[] | null; error: string }>({ paths: null, error: "" });
  useEffect(() => {
    let live = true;
    host.listPaths().then((paths) => { if (live) setState({ paths, error: "" }); },
      (failure) => { if (live) setState((current) => ({ paths: current.paths, error: errorMessage(failure) })); });
    return () => { live = false; };
  }, [host, refresh]);
  return state;
}

const isOpen = (id: string) => { try { return localStorage.getItem(`pkm-objects-${id}`) === "open"; } catch { return false; } };

/** Objects of an object notebook. A type row opens its view; so does a file kind. */
export function ObjectsPanel({ host, types, current, open, files: shown, onFiles, refresh, canWrite, onImported, onNew, onNewFile, onNewType }: {
  host: NoteHost;
  types: ObjectType[];
  current?: string;
  open: (path: string) => void;
  /** The list of files that is open, and opens one. */
  files?: FileKind; onFiles: (kind: FileKind) => void;
  refresh: number;
  canWrite: boolean;
  /** Makes an object of the type; makes a type. */
  onNew?: (type: string) => void;
  /** What makes a file of the kind, where one can be made. */
  onNewFile?: (kind: FileKind) => { label: string; run: () => void } | undefined;
  onNewType?: () => void;
  /** A file was imported by a drop: the shell refreshes and says so. */
  onImported?: (message: string) => void;
}) {
  const { paths, error } = usePaths(host, refresh);
  const [missing, setMissing] = useState<ObjectType | null>(null);
  const [problem, setProblem] = useState("");
  const [creating, setCreating] = useState(false);
  const [dropping, setDropping] = useState(false);
  const { arrangement = PLAIN, arrange } = useContext(KnownObjects);
  const rows = inOrder(objectRows(types, paths ?? [], t), (row) => row.id, arrangement.order);
  /** A base a person saved for a kind of file; without one the app's own list opens. */
  const saved = (row: ObjectRow) => row.type?.base ?? (row.kind === "files" ? savedFileBase(row.id, paths ?? [], types.map((type) => type.base)) : undefined);
  const here = (row: ObjectRow) => (row.kind === "files" && row.id === shown) || (current !== undefined && saved(row) === current);
  // A type without an object waits in a fold, unless it is open or nothing else would show.
  const waiting = (row: ObjectRow) => !!paths && row.count === 0 && !here(row);
  const bare = rows.every((row) => row.kind === "files" || waiting(row));
  const filled = rows.filter((row) => !waiting(row) || (bare && row.kind === "type"));
  const empty = rows.filter((row) => !filled.includes(row));

  /** The row that was just moved with a key: it keeps the focus in its new place. */
  const moved = useRef<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  const [told, setTold] = useState("");
  const canArrange = canWrite && !!arrange;
  function move(from: number, to: number) {
    const [row, at] = [filled[from], filled[to]];
    if (!row || !at || !arrange) return;
    moved.current = row.id;
    const order = movedRow(rows, row.id, at.id);
    arrange((now) => ({ ...now, order }));
    setTold(t("objects.movedRow", "{name} is now {place} of {count}.", { name: row.label, place: to + 1, count: filled.length }));
  }
  const drags = useReorder(filled.length, move);
  useEffect(() => {
    const row = moved.current && panel.current?.querySelector<HTMLElement>(`[data-object-row="${CSS.escape(moved.current)}"]`);
    moved.current = null;
    if (row && row !== document.activeElement) row.focus({ preventScroll: true });
  }, [arrangement.order]);
  // The right-click menu moves a row too: there is no dragging with a finger.
  const makes = (row: ObjectRow) => !canWrite ? undefined : row.kind === "type"
    ? onNew && { label: t("objects.newType", "New {type}", { type: row.type.name }), run: () => onNew(row.type.name) } : onNewFile?.(row.id);
  const live = useRef({ move, makes, filled, rows });
  live.current = { move, makes, filled, rows };
  useEffect(() => {
    const run = (event: Event) => {
      const { id, by, create } = (event as CustomEvent<{ id: string; by?: number; create?: boolean }>).detail;
      const { move, makes, filled, rows } = live.current;
      const row = rows.find((each) => each.id === id);
      if (row && create) makes(row)?.run();
      const at = filled.findIndex((each) => each.id === id);
      if (at >= 0 && by) move(at, at + by);
    };
    window.addEventListener("pkm-object-row", run);
    return () => window.removeEventListener("pkm-object-row", run);
  }, []);
  /** Up and down go from row to row; with Alt they take the row along. */
  function onKey(event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || !["ArrowDown", "ArrowUp"].includes(event.key) || !(event.target as Element).matches("[data-object-row]")) return;
    event.preventDefault();
    const all = Array.from(panel.current!.querySelectorAll<HTMLElement>("[data-object-row]")).filter((row) => row.offsetParent);
    all[all.indexOf(event.target as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  }

  const list = (items: ObjectRow[]) => <ul className="tree">{items.map((row) => {
    const target = saved(row);
    const on = here(row);
    const look = row.kind === "files" ? kindLook(row.id, arrangement.looks) : { icon: row.icon, color: typeColor(row.type) };
    const make = makes(row);
    const at = items === filled ? filled.indexOf(row) : -1;
    return <li key={row.id} className="object-item" data-kind={row.kind} {...(at >= 0 && canArrange ? drags(at) : {})}>
      <button type="button" className="row tree-row object-row" data-object-row={row.id} data-row-kind={row.kind} data-object-type={row.kind === "type" ? row.type.name : undefined}
        data-object-name={row.kind === "type" ? row.type.name : row.label} data-object-create={make?.label}
        data-object-place={at >= 0 && canArrange ? `${at}/${filled.length}` : undefined} aria-keyshortcuts={at >= 0 && canArrange ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
        data-base={target} data-open-path={target} data-open-list={target || row.kind !== "files" ? undefined : `files:${row.id}`} aria-current={on} onClick={() => choose(row)}>
        <Icon name={iconFor(look.icon)} color={look.color} /><span>{row.label}</span>
        {paths && <em className="count" aria-label={t("objects.count", "{count} items", { count: row.count })}>{row.count}</em>}
      </button>
      {on && make && <button type="button" className="icobtn object-add" data-object-add={row.type?.name ?? row.id}
        aria-label={make.label} title={make.label} onClick={make.run}><Icon name="plus" /></button>}
    </li>;
  })}</ul>;
  const fold = (id: string, label: string, items: ObjectRow[]) => items.length > 0 && <details className="objects-fold" data-fold={id} open={isOpen(id)}
    onToggle={(event) => { try { localStorage.setItem(`pkm-objects-${id}`, event.currentTarget.open ? "open" : ""); } catch { /* not kept */ } }}>
    <summary><Icon name="chevron" /><span>{label}</span></summary>{list(items)}</details>;

  useEffect(() => { setMissing(null); setProblem(""); }, [refresh]);

  async function openType(type: ObjectType) {
    setProblem("");
    if (paths && !paths.includes(type.base)) { setMissing(type); return; }
    setMissing(null);
    open(type.base);
  }

  async function createList(type: ObjectType) {
    if (!host.ensureObjectBase || creating) return;
    setCreating(true);
    setProblem("");
    try {
      const base = await host.ensureObjectBase(type.name);
      if (base.status === "failed") {
        setProblem(base.message ?? t("objects.baseFailed", "The list could not be created."));
        return;
      }
      setMissing(null);
      open(type.base);
    } catch (failure) {
      setProblem(errorMessage(failure));
    } finally {
      setCreating(false);
    }
  }

  function choose(row: ObjectRow) {
    if (row.type) { void openType(row.type); return; }
    setMissing(null);
    const base = saved(row);
    if (base) open(base); else onFiles(row.id as FileKind);
  }

  async function drop(event: DragEvent<HTMLElement>) {
    setDropping(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) return;
    event.preventDefault();
    if (!canWrite || !host.importAttachment) {
      setProblem(t("objects.dropReadOnly", "Files cannot be added to this notebook."));
      return;
    }
    setProblem("");
    let last = "";
    let count = 0;
    for (const file of files) {
      try {
        const imported = await host.importAttachment({ bytes: new Uint8Array(await file.arrayBuffer()), name: file.name });
        last = (await host.findFileWrapper?.(imported.path).catch(() => null)) ?? imported.path;
        count += 1;
      } catch (failure) {
        setProblem(errorMessage(failure));
      }
    }
    if (!count) return;
    onImported?.(count === 1
      ? t("objects.fileAdded", "Added {name}.", { name: objectFileTitle(last) })
      : t("objects.filesAdded", "Added {count} files.", { count }));
    if (count === 1) open(last);
  }

  return (
    <nav aria-label={t("objects.title", "Objects")} className={dropping ? "objects-panel dropping" : "objects-panel"}
      data-objects-panel ref={panel} onKeyDown={onKey}
      onDragOver={(event) => {
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => void drop(event)}>
      <SideSection id="objects" title={t("objects.title", "Objects")}>
        {list(filled)}
        <p className="visually-hidden" role="status">{told}</p>
        {onNewType && canWrite && <button type="button" className="row object-new-type" data-new-type onClick={onNewType}><Icon name="plus" /><span>{t("objects.newTypeTitle", "New type")}</span></button>}
        {fold("empty", t("objects.empty", "Empty · {count}", { count: empty.length }), empty)}
      {missing && <p className="tree-note" role="status">
        {t("objects.noBaseYet", "{name} has no list yet.", { name: missing.name })}
        {host.ensureObjectBase && canWrite && <> <button type="button" className="secondary" disabled={creating}
          onClick={() => void createList(missing)}>
          {creating ? t("objects.creatingList", "Creating…") : t("objects.createList", "Create the {name} list", { name: missing.name })}
        </button></>}
      </p>}
      {(problem || error) && <p className="tree-note" role="alert">{problem || error}</p>}
      {canWrite && host.importAttachment && <p className="tree-note object-drop-hint">
        {t("objects.dropHint", "Drop a file here to add it as a File.")}</p>}
      </SideSection>
    </nav>
  );
}

/** Databases of a folder notebook: every `.base` file, with its folder when names repeat. */
export function DatabasesList({ host, current, open, refresh, canWrite }: {
  host: NoteHost; current?: string; open: (path: string) => void; refresh: number; canWrite: boolean;
}) {
  const { paths, error } = usePaths(host, refresh);
  const mobile = useIsMobile();
  const [creating, setCreating] = useState(false);
  const rows: DatabaseRow[] = databaseRows(paths ?? []);
  return (
    <nav aria-label={t("explorer.databases", "Databases")} data-databases>
      {paths && rows.length === 0 && <p className="tree-note">{t("explorer.noDatabases", "No databases yet. A database is a .base file that lists notes by their properties.")}</p>}
      <ul className="tree">
        {rows.map((row) => <li key={row.path}>
          <button type="button" className="row tree-row" data-open-path={row.path} data-base={row.path}
            title={shownPath(row.path)} aria-current={row.path === current} onClick={() => open(row.path)}>
            <Icon name="table" /><span>{row.label}</span>{row.detail && <small>{row.detail}</small>}
          </button>
        </li>)}
      </ul>
      {canWrite && host.createBaseFile && <button type="button" className="secondary new-database"
        onClick={() => setCreating(true)}><Icon name="plus" />{t("bases.new", "New base")}</button>}
      {error && <p className="tree-note" role="alert">{error}</p>}
      {creating && <NewBaseDialog host={host} folder="" mobile={mobile} onClose={() => setCreating(false)}
        onCreated={(path) => { setCreating(false); open(path); }} />}
    </nav>
  );
}
