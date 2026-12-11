import { useEffect, useRef, useState } from "react";
import { errorMessage, type NoteHost, type SearchHit } from "./host";
import { Icon, type IconName } from "./icons";
import { mergeBodyHits, rankPaths, type BodyHit } from "./switch";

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

export function QuickSwitcher({ host, recent, commands = [], onOpen, onClose }: {
  host: NoteHost;
  recent: string[];
  commands?: SwitcherCommand[];
  onOpen: (path: string) => void;
  onClose: () => void;
}) {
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
  }, [host]);

  useEffect(() => {
    const term = query.trim();
    if (!term) { setBodyHits([]); return; }
    let live = true;
    const timer = window.setTimeout(() => {
      void host.search(term).then((page) => { if (live) setBodyHits(page.hits); }, () => { if (live) setBodyHits([]); });
    }, 150);
    return () => { live = false; window.clearTimeout(timer); };
  }, [host, query]);

  const merged = paths ? mergeBodyHits(rankPaths(paths, query, recent), bodyHits as BodyHit[]) : [];
  const files: Item[] = merged.map((entry) => ({ kind: "file", path: entry.path, excerpt: entry.excerpt }));
  const found: Item[] = matchCommands(commands, query).map((command) => ({ kind: "command", command }));
  // Typing "new ..." asks for a command; otherwise files come first.
  const items = /^new\b/i.test(query.trim()) ? [...found, ...files] : [...files, ...found];
  const index = Math.min(active, items.length - 1);
  const chosen = items[index];

  function run(item: Item | undefined) {
    if (!item) return;
    onClose();
    if (item.kind === "file") onOpen(item.path);
    else item.command.run();
  }

  return (
    <dialog ref={dialog} className="switcher" aria-label="Go to file" onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="switcher-box">
        <label className="switcher-field">
          <Icon name="search" />
          <input autoFocus role="combobox" aria-label="File name" aria-expanded="true"
            aria-controls="switcher-list" aria-activedescendant={chosen ? `switch-${index}` : undefined}
            placeholder="Type a file name" value={query}
            onChange={(event) => { setQuery(event.currentTarget.value); setActive(0); }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); setActive((at) => Math.min(at + 1, items.length - 1)); }
              if (event.key === "ArrowUp") { event.preventDefault(); setActive((at) => Math.max(at - 1, 0)); }
              if (event.key === "Enter") { event.preventDefault(); run(chosen); }
            }} />
        </label>
        {error && <p className="notice" role="alert">{error}</p>}
        <ul id="switcher-list" role="listbox" aria-label="Files" className="switcher-list">
          {items.map((item, at) => {
            if (item.kind === "command") {
              return (
                <li key={`command:${item.command.id}`} id={`switch-${at}`} role="option" aria-selected={item === chosen}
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
              <li key={path} id={`switch-${at}`} role="option" aria-selected={item === chosen} title={path}
                onMouseMove={() => setActive(at)} onClick={() => run(item)}>
                <Icon name={kindIcon(path)} />
                <span className="switcher-name">{path.slice(slash + 1).replace(/\.excalidraw\.md$|\.(md|csv|base|canvas|excalidraw)$/i, "")}</span>
                {item.excerpt && <span className="switcher-folder">{item.excerpt}</span>}
                {slash > 0 && !item.excerpt && <span className="switcher-folder">{path.slice(0, slash)}</span>}
              </li>
            );
          })}
        </ul>
        {paths && !items.length && <p className="instruction">No file matches “{query.trim()}”.</p>}
        {!paths && !error && <p className="instruction">Loading…</p>}
      </div>
    </dialog>
  );
}
