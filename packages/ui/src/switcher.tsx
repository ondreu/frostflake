import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { errorMessage, type NoteHost, type SearchHit } from "./host";
import { useNoteWords } from "./task-parts";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { mergeBodyHits, rankPaths, type BodyHit } from "./switch";
import {
  isComposingEvent, switcherDeepSearchItem, switcherSearchState,
} from "./switcher-search";
import { Snowfall } from "./snow";

export {
  QUICK_SWITCHER_SHORTCUT, isComposingEvent, isQuickSwitcherShortcut,
  quickSwitcherShortcutLabel, switcherDeepSearchItem, switcherSearchState,
} from "./switcher-search";
export type { DeepSearchItem, SwitcherSearchState } from "./switcher-search";

// The quick switcher: type part of a file's name or path, pick it with the
// arrow keys, open it with Enter. Notes, sheets, and bases. The app can add
// commands (such as New object…); they list after the files, and before them
// when the query starts with "new".

function kindIcon(path: string) {
  return /\.(base|csv)$/i.test(path) ? "table" : "file";
}

/** An action the switcher offers besides files, such as "New object…". */
export type SwitcherCommand = { id: string; label: string; icon: IconName; run: () => void };

type Item = { kind: "file"; path: string; excerpt?: string } | { kind: "command"; command: SwitcherCommand }
  | { kind: "deep-search"; query: string };

/** The commands whose label contains every word typed. */
export function matchCommands(commands: SwitcherCommand[], query: string): SwitcherCommand[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return commands.filter((command) => words.every((word) => command.label.toLowerCase().includes(word)));
}

export function QuickSwitcher({ host, recent, commands = [], onOpen, onClose, actions, refresh = 0, anchored = false,
  onDeepSearch, shortcutLabel, typeOf }: {
  host: NoteHost;
  /** An object notebook names each path's type instead of its folder; null hides the path (a template). */
  typeOf?: (path: string) => string | null;
  recent: string[];
  commands?: SwitcherCommand[];
  onOpen: (path: string) => void;
  onClose?: () => void;
  actions?: ReactNode;
  refresh?: number;
  anchored?: boolean;
  /** Opens the existing Deep search with the typed query (anchored results footer). */
  onDeepSearch?: (query: string) => void;
  /** The configured quick-switcher shortcut, read where the editor reads it. */
  shortcutLabel?: string;
}) {
  const words = useNoteWords();
  const id = useId();
  const mark = new URL("../../../assets/brand/frostflake.svg", import.meta.url).href;
  const dialog = useRef<HTMLDialogElement>(null);
  const [paths, setPaths] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const showResults = !anchored || expanded;
  const [active, setActive] = useState(0);
  const [bodyHits, setBodyHits] = useState<SearchHit[]>([]);
  const [bodyError, setBodyError] = useState("");
  const [bodyPending, setBodyPending] = useState(false);
  // True between compositionstart and compositionend on the field. Some
  // browsers report isComposing unreliably on the confirming keydown, so
  // the composition window itself blocks submit/navigation keys; the
  // first Enter after compositionend runs normally.
  const composing = useRef(false);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal?.();
    return () => element?.close?.();
  }, []);

  useEffect(() => {
    let live = true;
    host.listPaths().then(
      (next) => { if (live) setPaths(typeOf ? next.filter((path) => typeOf(path) !== null) : next); },
      (problem) => { if (live) setError(errorMessage(problem)); },
    );
    return () => { live = false; };
  }, [host, refresh]);

  useEffect(() => {
    const term = query.trim();
    setBodyError("");
    if (!term) { setBodyHits([]); setBodyPending(false); return; }
    let live = true;
    setBodyPending(true);
    const timer = window.setTimeout(() => {
      void host.search(term).then((page) => { if (live) setBodyHits(page.hits); }, (failure) => {
        if (!live) return;
        setBodyHits([]);
        setBodyError(errorMessage(failure) || t("quick.searchFailed", "Could not search note contents."));
      }).finally(() => { if (live) setBodyPending(false); });
    }, 150);
    return () => { live = false; window.clearTimeout(timer); };
  }, [host, query]);

  const names = !onClose && !query.trim() ? recent.filter((path) => paths?.includes(path)) : paths;
  const merged = names ? mergeBodyHits(rankPaths(names, query, recent), bodyHits as BodyHit[]) : [];
  const files: Item[] = merged.filter((entry) => !typeOf || typeOf(entry.path) !== null)
    .map((entry) => ({ kind: "file", path: entry.path, excerpt: entry.excerpt }));
  const commandMode = query.startsWith("/");
  const found: Item[] = (!onClose && !anchored && !query ? [] : matchCommands(commands, commandMode ? query.slice(1) : query)).map((command) => ({ kind: "command", command }));
  // Typing "new ..." asks for a command; otherwise files come first.
  const items = commandMode ? found : /^new\b/i.test(query.trim()) ? [...found, ...files] : [...files, ...found];
  const deep = anchored && onDeepSearch ? switcherDeepSearchItem(query) : null;
  const index = Math.min(Math.max(0, active), items.length - 1);
  const chosen = items[index];
  const state = switcherSearchState({
    pathsReady: paths !== null, bodyPending, hasError: Boolean(error || bodyError),
    query, itemCount: items.length,
  });

  function step(delta: number) {
    const next = Math.max(0, Math.min(index + delta, items.length - 1));
    setActive(next);
    document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
  }

  function run(item: Item | undefined) {
    if (!item) return;
    onClose?.();
    if (anchored) setExpanded(false);
    if (!onClose) { setQuery(""); setActive(0); }
    if (item.kind === "file") onOpen(item.path);
    else if (item.kind === "command") item.command.run();
    else onDeepSearch?.(item.query);
  }

  const content = (
      <div className={anchored ? "switcher-box switcher-anchored" : "switcher-box"}
        onBlur={(event) => { if (anchored && !event.currentTarget.contains(event.relatedTarget)) setExpanded(false); }}>
        {!onClose && !anchored && <><img className="quick-mark" src={mark} alt="" /><h1>{t("workspace.quick", "Quick access")}</h1></>}
        <label className="switcher-field">
          <Icon name="search" />
          <input autoFocus={!!onClose} role="combobox" aria-label={onClose ? "File name" : t("quick.field", "Find a note or command")} aria-expanded={showResults}
            aria-controls={id} aria-activedescendant={showResults && chosen ? `${id}-${index}` : undefined}
            placeholder={onClose ? "Type a file name" : anchored ? t("hearth.search.placeholder", "Find a note…") : t("quick.placeholder", "Find a note… (type / for commands)")} value={query}
            onFocus={() => { if (anchored) setExpanded(true); }}
            onChange={(event) => { if (anchored) setExpanded(true); setQuery(event.currentTarget.value); setActive(0); }}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={(event) => {
              composing.current = false;
              // The committed text lands here; adopt it so the first Enter
              // after the composition searches the finished query.
              setQuery(event.currentTarget.value); setActive(0);
            }}
            onKeyDown={(event) => {
              // While an IME is composing, the input method owns Enter and
              // the arrows: never submit or navigate on a composing key.
              if (composing.current || isComposingEvent(event.nativeEvent)) return;
              if (anchored && event.key === "Escape" && expanded) { event.stopPropagation(); setExpanded(false); return; }
              if (anchored && !expanded && (event.key === "ArrowDown" || event.key === "Enter")) {
                event.preventDefault(); setExpanded(true); return;
              }
              if (event.key === "ArrowDown") { event.preventDefault(); step(1); }
              if (event.key === "ArrowUp") { event.preventDefault(); step(-1); }
              if (event.key === "Enter") { event.preventDefault(); run(chosen); }
            }} />
          {shortcutLabel && <kbd className="switcher-shortcut">{shortcutLabel}</kbd>}
        </label>
        {actions}
        {!onClose && !anchored && <h2>{query ? t("quick.results", "Results") : t("quick.recent", "Recent")}</h2>}
        <div className="switcher-results" hidden={!showResults} onMouseDown={(event) => { if (anchored) event.preventDefault(); }}
          onTouchStart={() => { /* Touch taps land as clicks on the rows below. */ }}>
        <ul id={id} role="listbox" aria-label="Files" className="switcher-list">
          {items.map((item, at) => {
            if (item.kind === "command") {
              return (
                <li key={`command:${item.command.id}`} id={`${id}-${at}`} role="option" aria-selected={item === chosen}
                  data-command={item.command.id} onMouseMove={() => setActive(at)} onClick={() => run(item)}>
                  <Icon name={item.command.icon} />
                  <span className="switcher-name">{item.command.label}</span>
                  <span className="switcher-folder">Command</span>
                </li>
              );
            }
            if (item.kind === "deep-search") return null;
            const path = item.path;
            const slash = path.lastIndexOf("/");
            return (
              <li key={path} id={`${id}-${at}`} role="option" aria-selected={item === chosen} title={path}
                onMouseMove={() => setActive(at)} onClick={() => run(item)}>
                <Icon name={kindIcon(path)} />
                <span className="switcher-name">{path.slice(slash + 1).replace(/\.excalidraw\.md$|\.artifact\.html$|\.(md|csv|base|canvas|excalidraw)$/i, "")}</span>
                {typeOf ? <span className="switcher-folder" data-object-type>{typeOf(path)}</span>
                  : slash > 0 && <span className="switcher-folder">{path.slice(0, slash)}</span>}
                {item.excerpt && <span className="switcher-folder">{words(item.excerpt)}</span>}
              </li>
            );
          })}
        </ul>
        {state === "loading" && <p className="instruction switcher-state" role="status">{t("quick.loading", "Loading…")}</p>}
        {state === "error" && <p className="notice switcher-state" role="alert">{error || bodyError}</p>}
        {state === "no-matches" && <p className="instruction switcher-state">
          {t("quick.noMatch", "No file matches “{query}”.", { query: query.trim() })}</p>}
        {state === "empty" && <p className="instruction switcher-state">
          {t("quick.empty", "Type to search notes and commands.")}</p>}
        {deep && <button type="button" className="switcher-deep" onClick={() => onDeepSearch?.(deep.query)}>
          <Icon name="search" />
          <span>{t("quick.deepSearch", "Deep search for “{query}”", { query: deep.query })}</span>
        </button>}
        </div>
      </div>
  );
  if (anchored) return content;
  return onClose ? <dialog ref={dialog} className="switcher" aria-label="Go to file" onClose={onClose}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>{content}</dialog>
    : <section className="quick-access" aria-label={t("workspace.quick", "Quick access")}><Snowfall />{content}</section>;
}
