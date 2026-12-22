import { useEffect, useState, type DragEvent } from "react";
import "./object-shell.css";
import { errorMessage, type NoteHost, type ObjectType } from "./host";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { NewBaseDialog } from "./base-new";
import { useIsMobile } from "./mobile";
import { databaseRows, objectFileTitle, objectRows, type DatabaseRow, type ObjectRow } from "./object-shell-model.ts";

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

/** Objects of an object notebook. A type row opens its view; a file kind lists its files here. */
export function ObjectsPanel({ host, types, current, open, refresh, canWrite, onImported, onNew, onNewType }: {
  host: NoteHost;
  types: ObjectType[];
  current?: string;
  open: (path: string) => void;
  refresh: number;
  canWrite: boolean;
  /** Makes an object of the type; makes a type. */
  onNew?: (type: string) => void;
  onNewType?: () => void;
  /** A file was imported by a drop: the shell refreshes and says so. */
  onImported?: (message: string) => void;
}) {
  const { paths, error } = usePaths(host, refresh);
  const [drilled, setDrilled] = useState<string | null>(null);
  const [missing, setMissing] = useState<ObjectType | null>(null);
  const [problem, setProblem] = useState("");
  const [creating, setCreating] = useState(false);
  const [dropping, setDropping] = useState(false);
  const rows = objectRows(types, paths ?? [], t);
  const opened = rows.find((row) => row.id === drilled);
  const here = (row: ObjectRow) => row.kind === "type" && row.type.base === current;
  const typeRows = rows.filter((row) => row.kind === "type");
  // A type without an object waits in a fold, unless it is open or nothing else would show.
  const waiting = (row: ObjectRow) => !!paths && row.count === 0 && !here(row);
  const filled = typeRows.every(waiting) ? typeRows : typeRows.filter((row) => !waiting(row));
  const empty = typeRows.filter((row) => !filled.includes(row));
  // Tables, drawings and files stand apart from what a person makes; a kind without any waits with the empty types.
  const files = rows.filter((row) => row.kind === "files" && !waiting(row));
  const emptyFiles = rows.filter((row) => row.kind === "files" && waiting(row));

  const list = (items: ObjectRow[]) => <ul className="tree">{items.map((row) => {
    const target = row.type?.base;
    const on = target !== undefined && target === current;
    return <li key={row.id} className="object-item" data-kind={row.kind}>
      <button type="button" className="row tree-row object-row" data-object-row={row.id} data-row-kind={row.kind}
        data-base={target} data-open-path={target} aria-current={on} style={{ paddingLeft: 10 }} onClick={() => choose(row)}>
        <Icon name={iconFor(row.icon)} /><span>{row.label}</span>
        {paths && <em className="count" aria-label={t("objects.count", "{count} items", { count: row.count })}>{row.count}</em>}
      </button>
      {on && row.kind === "type" && onNew && canWrite && <button type="button" className="icobtn object-add" data-object-add={row.type.name}
        aria-label={t("objects.newType", "New {type}", { type: row.type.name })} title={t("objects.newType", "New {type}", { type: row.type.name })} onClick={() => onNew(row.type.name)}><Icon name="plus" /></button>}
    </li>;
  })}</ul>;
  const fold = (id: string, label: string, count: number, items: ObjectRow[], more: ObjectRow[] = []) => items.length + more.length > 0 && <details className="objects-fold" data-fold={id} open={isOpen(id)}
    onToggle={(event) => { try { localStorage.setItem(`pkm-objects-${id}`, event.currentTarget.open ? "open" : ""); } catch { /* not kept */ } }}>
    <summary><Icon name="chevron" /><span>{label}</span>{!!count && <em className="count">{count}</em>}</summary>{items.length > 0 && list(items)}{more.length > 0 && list(more)}</details>;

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
    if (row.kind === "type") { void openType(row.type); return; }
    if (row.type) { void openType(row.type); return; }
    setMissing(null);
    setDrilled(row.id);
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
      data-objects-panel
      onDragOver={(event) => {
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => void drop(event)}>
      {!opened && <>
        <h2 className="cap object-kind-head">{t("objects.title", "Objects")}</h2>
        {list(filled)}
        {onNewType && canWrite && <button type="button" className="row object-new-type" data-new-type onClick={onNewType}><Icon name="plus" /><span>{t("objects.newTypeTitle", "New type")}</span></button>}
        {fold("files", t("objects.tablesAndFiles", "Tables and files"), files.reduce((sum, row) => sum + row.count, 0), files)}
        {fold("empty", t("objects.empty", "Empty · {count}", { count: empty.length + emptyFiles.length }), 0, empty, emptyFiles)}
      </>}
      {opened && opened.kind === "files" && <section aria-label={opened.label}>
        <button type="button" className="row tree-row object-back" onClick={() => setDrilled(null)}>
          <Icon name="chevron" className="back-icon" /><span>{t("objects.allObjects", "All objects")}</span>
        </button>
        <h3 className="cap object-kind-head">{opened.label}</h3>
        {opened.paths.length === 0 && <p className="tree-note">{t("objects.noneOfKind", "Nothing here yet.")}</p>}
        <ul className="tree">
          {opened.paths.map((path) => <li key={path}>
            <button type="button" className="row tree-row" data-open-path={path} title={objectFileTitle(path)}
              aria-current={path === current} style={{ paddingLeft: 10 }} onClick={() => open(path)}>
              <Icon name={iconFor(opened.icon)} /><span>{objectFileTitle(path)}</span>
            </button>
          </li>)}
        </ul>
      </section>}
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
            title={row.path} aria-current={row.path === current} style={{ paddingLeft: 10 }} onClick={() => open(row.path)}>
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
