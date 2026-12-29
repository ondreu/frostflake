import { FileIcon, useApart } from "./file-icon";
import { usePaths } from "./use-paths.ts";
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { type NoteHost, type SearchHit } from "./host";
import type { Anchor } from "./preview";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { recentFirst } from "./switch.ts";
import { FoundNote, groupLabel, kindIcon, named, readingText } from "./search-results";
import { shownPath } from "./note-names.ts";
import { folderOf, hitPlace, noteLabel, type HitGroup } from "./search-view.ts";
import { useSearch } from "./use-search.ts";
import {
  isComposingEvent, switcherDeepSearchItem, switcherSearchState,
} from "./switcher-search";
import { Snowfall } from "./snow";

export {
  QUICK_SWITCHER_SHORTCUT, isComposingEvent, isQuickSwitcherShortcut,
  quickSwitcherShortcutLabel, switcherDeepSearchItem, switcherSearchState,
} from "./switcher-search";
export type { DeepSearchItem, SwitcherSearchState } from "./switcher-search";

// The quick switcher: type words from a note, its name, a tag or a property,
// pick it with the arrow keys, open it at the passage with Enter. The search
// is the one of every surface (use-search.ts). The app can add commands (such
// as New object…); they list after the notes, and before them when the query
// starts with "new".

/** An action the switcher offers besides files, such as "New object…". */
export type SwitcherCommand = { id: string; label: string; icon: IconName; run: () => void };

type Item = { kind: "file"; path: string } | { kind: "note"; hit: SearchHit; by: HitGroup["by"] } | { kind: "command"; command: SwitcherCommand };
const keyOf = (item: Item) => item.kind === "command" ? `command:${item.command.id}` : item.kind === "file" ? item.path : item.hit.path;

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
  /** `at`: the passage that matched. */
  onOpen: (path: string, at?: Anchor) => void;
  onClose?: () => void;
  actions?: ReactNode;
  refresh?: number;
  anchored?: boolean;
  /** Opens Deep search with the typed query (under the results). */
  onDeepSearch?: (query: string) => void;
  /** The configured quick-switcher shortcut, read where the editor reads it. */
  shortcutLabel?: string;
}) {
  const id = useId();
  const mark = new URL("../../../assets/brand/frostflake.svg", import.meta.url).href;
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const showResults = !anchored || expanded;
  /** The row the arrows or the pointer chose; null is the first one. Kept by name: rows that arrive later must not move the choice. */
  const [active, setActive] = useState<string | null>(null);
  /** Enter came before the answer to what was typed. */
  const entered = useRef(false);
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

  // What is typed is searched for; the paths are only for what was open lately and what comes first.
  const { paths: read, error } = usePaths(host, {}, "", { keep: recent, refresh });
  const paths = useMemo(() => read && (typeOf ? read.filter((path) => typeOf(path) !== null) : read), [read]); // eslint-disable-line react-hooks/exhaustive-deps

  const commandMode = query.startsWith("/");
  const search = useSearch(host, commandMode ? "" : query, { recent, active: showResults });
  const typed = !!query.trim() && !commandMode;
  const shown = (path: string) => !typeOf || typeOf(path) !== null;
  const offered = typed || !paths ? [] : onClose ? paths : recent.filter((path) => paths.includes(path));
  const files: Item[] = typed ? search.groups.flatMap(({ by, hits }) => hits.filter(({ path }) => shown(path)).map((hit): Item => ({ kind: "note", hit, by })))
    : commandMode ? [] : recentFirst(offered.filter(shown), recent).map((path) => ({ kind: "file", path }));
  const found: Item[] = (!onClose && !anchored && !query ? [] : matchCommands(commands, commandMode ? query.slice(1) : query)).map((command) => ({ kind: "command", command }));
  // Typing "new ..." asks for a command; otherwise notes come first.
  const commandsFirst = commandMode || (/^new\b/i.test(query.trim()) && found.length > 0);
  const items = commandsFirst ? [...found, ...files] : [...files, ...found];
  const inList = items.flatMap((item) => item.kind === "command" ? [] : [keyOf(item)]);
  const apart = useApart(useMemo(() => [...inList, ...(paths ?? [])], [inList.join("\n"), paths])); // eslint-disable-line react-hooks/exhaustive-deps
  const deep = onDeepSearch ? switcherDeepSearchItem(query) : null;
  const index = Math.max(0, items.findIndex((item) => keyOf(item) === active));
  const chosen = items[index];
  const state = switcherSearchState({
    pathsReady: typed || paths !== null, bodyPending: search.pending || search.reading !== null, hasError: Boolean(error || search.error),
    query, itemCount: items.length,
  });

  useEffect(() => {
    if (!entered.current || search.pending) return;
    entered.current = false;
    run(chosen);
  });

  function step(delta: number) {
    const next = Math.max(0, Math.min(index + delta, items.length - 1));
    if (!items[next]) return;
    setActive(keyOf(items[next]));
    document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
  }

  function run(item: Item | undefined) {
    if (!item) return;
    onClose?.();
    if (anchored) setExpanded(false);
    if (!onClose) { setQuery(""); setActive(null); }
    if (item.kind === "file") onOpen(item.path);
    else if (item.kind === "note") onOpen(item.hit.path, hitPlace(item.hit));
    else item.command.run();
  }

  function type(text: string) {
    entered.current = false;
    setQuery(text);
    setActive(null);
  }

  const content = (
      <div className={anchored ? "switcher-box switcher-anchored" : "switcher-box"}
        onBlur={(event) => { if (anchored && !event.currentTarget.contains(event.relatedTarget)) setExpanded(false); }}>
        {!onClose && !anchored && <><img className="quick-mark" src={mark} alt="" /><h1>{t("workspace.quick", "Quick access")}</h1></>}
        <label className="switcher-field">
          <Icon name="search" />
          <input autoFocus={!!onClose} role="combobox" aria-label={onClose ? t("quick.dialogField", "Find a note") : t("quick.field", "Find a note or command")} aria-expanded={showResults}
            aria-controls={id} aria-activedescendant={showResults && chosen ? `${id}-${index}` : undefined}
            placeholder={onClose ? t("quick.dialogPlaceholder", "Search names, text, #tags, key:value") : anchored ? t("hearth.search.placeholder", "Find a note…") : t("quick.placeholder", "Find a note… (type / for commands)")} value={query}
            onFocus={() => { if (anchored) setExpanded(true); }}
            onChange={(event) => { if (anchored) setExpanded(true); type(event.currentTarget.value); }}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={(event) => {
              composing.current = false;
              // The committed text lands here; adopt it so the first Enter
              // after the composition searches the finished query.
              type(event.currentTarget.value);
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
              if (event.key === "Enter") {
                event.preventDefault();
                // The first row still answers what was typed before: open the one that comes.
                if (search.pending && active === null && !commandsFirst) entered.current = true;
                else run(chosen);
              }
            }} />
          {shortcutLabel && <kbd className="switcher-shortcut">{shortcutLabel}</kbd>}
        </label>
        {actions}
        {!onClose && !anchored && <h2>{query ? t("quick.results", "Results") : t("quick.recent", "Recent")}</h2>}
        <div className="switcher-results" hidden={!showResults} onMouseDown={(event) => { if (anchored) event.preventDefault(); }}
          onTouchStart={() => { /* Touch taps land as clicks on the rows below. */ }}>
        <ul id={id} role="listbox" aria-label={t("quick.results", "Results")} className="switcher-list">
          {items.map((item, at) => {
            if (item.kind === "command") {
              return (
                <li key={`command:${item.command.id}`} id={`${id}-${at}`} role="option" aria-selected={item === chosen}
                  data-command={item.command.id} onMouseMove={() => setActive(keyOf(item))} onClick={() => run(item)}>
                  <Icon name={item.command.icon} />
                  <span className="switcher-name">{item.command.label}</span>
                  <span className="switcher-folder">Command</span>
                </li>
              );
            }
            const path = keyOf(item);
            const before = items[at - 1];
            const heading = item.kind === "note" && named(search.groups) && !(before?.kind === "note" && before.by === item.by);
            const where = apart(path) ?? (typeOf ? typeOf(path) : folderOf(path));
            return <Fragment key={path}>
              {heading && item.kind === "note" && <li role="presentation" className="switcher-group">{groupLabel(item.by)}</li>}
              <li id={`${id}-${at}`} role="option" aria-selected={item === chosen} title={shownPath(path)}
                onMouseMove={() => setActive(path)} onClick={() => run(item)}>
                {item.kind === "note" ? <FoundNote hit={item.hit} query={query} where={where} /> : <>
                  <FileIcon path={path} name={kindIcon(path)} />
                  <span className="switcher-name">{noteLabel(path)}</span>
                  {where && <span className="switcher-folder" data-object-type={typeOf ? "" : undefined}>{where}</span>}
                </>}
              </li>
            </Fragment>;
          })}
        </ul>
        {state === "loading" && !search.reading && <p className="instruction switcher-state" role="status">{t("quick.loading", "Loading…")}</p>}
        {search.reading && <p className="instruction switcher-state" role="status">{readingText(search.reading)}</p>}
        {state === "error" && <p className="notice switcher-state" role="alert">{error || search.error}</p>}
        {state === "no-matches" && <p className="instruction switcher-state">
          {t("quick.noMatch", "Nothing matches “{query}”.", { query: query.trim() })}</p>}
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
