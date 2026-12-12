import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { errorMessage, type NoteHost, type SearchHit } from "./host";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { mergeBodyHits, rankPaths, type BodyHit } from "./switch";
import { Snowfall } from "./snow";

// The quick switcher: type part of a file's name or path, pick it with the
// arrow keys, open it with Enter. Notes, sheets, and bases. The app can add
// commands (such as New object…); they list after the files, and before them
// when the query starts with "new".

function kindIcon(path: string) {
  return /\.(base|csv)$/i.test(path) ? "table" : "file";
}

/** An action the switcher offers besides files, such as "New object…". */
export type SwitcherCommand = { id: string; label: string; icon: IconName; run: () => void };

type Item = { kind: "file"; path: string; excerpt?: string } | { kind: "command"; command: SwitcherCommand };

/** The commands whose label contains every word typed. */
export function matchCommands(commands: SwitcherCommand[], query: string): SwitcherCommand[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return commands.filter((command) => words.every((word) => command.label.toLowerCase().includes(word)));
}

export function QuickSwitcher({ host, recent, commands = [], onOpen, onClose, actions, refresh = 0 }: {
  host: NoteHost;
  recent: string[];
  commands?: SwitcherCommand[];
  onOpen: (path: string) => void;
  onClose?: () => void;
  actions?: ReactNode;
  refresh?: number;
}) {
  const id = useId();
  const mark = new URL("../../../assets/brand/frostflake.svg", import.meta.url).href;
  const dialog = useRef<HTMLDialogElement>(null);
  const [paths, setPaths] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [bodyHits, setBodyHits] = useState<SearchHit[]>([]);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal?.();
    return () => element?.close?.();
  }, []);

  useEffect(() => {
    let live = true;
    host.listPaths().then(
      (next) => { if (live) setPaths(next); },
      (problem) => { if (live) setError(errorMessage(problem)); },
    );
    return () => { live = false; };
  }, [host, refresh]);

  useEffect(() => {
    const term = query.trim();
    if (!term) { setBodyHits([]); return; }
    let live = true;
    const timer = window.setTimeout(() => {
      void host.search(term).then((page) => { if (live) setBodyHits(page.hits); }, () => { if (live) setBodyHits([]); });
    }, 150);
    return () => { live = false; window.clearTimeout(timer); };
  }, [host, query]);

  const names = !onClose && !query.trim() ? recent.filter((path) => paths?.includes(path)) : paths;
  const merged = names ? mergeBodyHits(rankPaths(names, query, recent), bodyHits as BodyHit[]) : [];
  const files: Item[] = merged.map((entry) => ({ kind: "file", path: entry.path, excerpt: entry.excerpt }));
  const commandMode = query.startsWith("/");
  const found: Item[] = (!onClose && !query ? [] : matchCommands(commands, commandMode ? query.slice(1) : query)).map((command) => ({ kind: "command", command }));
  // Typing "new ..." asks for a command; otherwise files come first.
  const items = commandMode ? found : /^new\b/i.test(query.trim()) ? [...found, ...files] : [...files, ...found];
  const index = Math.min(Math.max(0, active), items.length - 1);
  const chosen = items[index];

  function step(delta: number) {
    const next = Math.max(0, Math.min(index + delta, items.length - 1));
    setActive(next);
    document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
  }

  function run(item: Item | undefined) {
    if (!item) return;
    onClose?.();
    if (!onClose) { setQuery(""); setActive(0); }
    if (item.kind === "file") onOpen(item.path);
    else item.command.run();
  }

  const content = (
      <div className="switcher-box">
        {!onClose && <><img className="quick-mark" src={mark} alt="" /><h1>{t("workspace.quick", "Quick access")}</h1></>}
        <label className="switcher-field">
          <Icon name="search" />
          <input autoFocus={!!onClose} role="combobox" aria-label={onClose ? "File name" : t("quick.field", "Find a note or command")} aria-expanded="true"
            aria-controls={id} aria-activedescendant={chosen ? `${id}-${index}` : undefined}
            placeholder={onClose ? "Type a file name" : t("quick.placeholder", "Find a note or type / for commands…")} value={query}
            onChange={(event) => { setQuery(event.currentTarget.value); setActive(0); }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); step(1); }
              if (event.key === "ArrowUp") { event.preventDefault(); step(-1); }
              if (event.key === "Enter") { event.preventDefault(); run(chosen); }
            }} />
          {!onClose && <kbd>Ctrl K</kbd>}
        </label>
        {actions}
        {!onClose && <h2>{query ? t("quick.results", "Results") : t("quick.recent", "Recent")}</h2>}
        <div className="switcher-results">
        {error && <p className="notice" role="alert">{error}</p>}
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
            const path = item.path;
            const slash = path.lastIndexOf("/");
            return (
              <li key={path} id={`${id}-${at}`} role="option" aria-selected={item === chosen} title={path}
                onMouseMove={() => setActive(at)} onClick={() => run(item)}>
                <Icon name={kindIcon(path)} />
                <span className="switcher-name">{path.slice(slash + 1).replace(/\.excalidraw\.md$|\.(md|csv|base|canvas|excalidraw)$/i, "")}</span>
                {slash > 0 && <span className="switcher-folder">{path.slice(0, slash)}</span>}
                {item.excerpt && <span className="switcher-folder">{item.excerpt}</span>}
              </li>
            );
          })}
        </ul>
        {paths && !items.length && <p className="instruction">{!onClose && !query
          ? t("quick.noRecent", "No recent notes")
          : t("quick.noMatch", "No file matches “{query}”.", { query: query.trim() })}</p>}
        {!paths && !error && <p className="instruction" role="status">{t("quick.loading", "Loading…")}</p>}
        </div>
      </div>
  );
  return onClose ? <dialog ref={dialog} className="switcher" aria-label="Go to file" onClose={onClose}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>{content}</dialog>
    : <section className="quick-access" aria-label={t("workspace.quick", "Quick access")}><Snowfall />{content}</section>;
}
