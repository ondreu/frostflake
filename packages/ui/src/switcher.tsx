import { useEffect, useRef, useState } from "react";
import { errorMessage, type NoteHost } from "./host";
import { Icon } from "./icons";
import { rankPaths } from "./switch";

// The quick switcher: type part of a file's name or path, pick it with the
// arrow keys, open it with Enter. Notes, sheets, and bases.

function kindIcon(path: string) {
  return /\.(base|csv)$/i.test(path) ? "table" : "file";
}

export function QuickSwitcher({ host, recent, onOpen, onClose }: {
  host: NoteHost;
  recent: string[];
  onOpen: (path: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [paths, setPaths] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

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

  const matches = paths ? rankPaths(paths, query, recent) : [];
  const chosen = matches[Math.min(active, matches.length - 1)];

  function open(path: string | undefined) {
    if (!path) return;
    onClose();
    onOpen(path);
  }

  return (
    <dialog ref={dialog} className="switcher" aria-label="Go to file" onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="switcher-box">
        <label className="switcher-field">
          <Icon name="search" />
          <input autoFocus role="combobox" aria-label="File name" aria-expanded="true"
            aria-controls="switcher-list" aria-activedescendant={chosen ? `switch-${matches.indexOf(chosen)}` : undefined}
            placeholder="Type a file name" value={query}
            onChange={(event) => { setQuery(event.currentTarget.value); setActive(0); }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(index + 1, matches.length - 1)); }
              if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(index - 1, 0)); }
              if (event.key === "Enter") { event.preventDefault(); open(chosen); }
            }} />
        </label>
        {error && <p className="notice" role="alert">{error}</p>}
        <ul id="switcher-list" role="listbox" aria-label="Files" className="switcher-list">
          {matches.map((path, index) => {
            const slash = path.lastIndexOf("/");
            return (
              <li key={path} id={`switch-${index}`} role="option" aria-selected={path === chosen} title={path}
                onMouseMove={() => setActive(index)} onClick={() => open(path)}>
                <Icon name={kindIcon(path)} />
                <span className="switcher-name">{path.slice(slash + 1).replace(/\.(md|csv|base|canvas)$/i, "")}</span>
                {slash > 0 && <span className="switcher-folder">{path.slice(0, slash)}</span>}
              </li>
            );
          })}
        </ul>
        {paths && !matches.length && <p className="instruction">No file matches “{query.trim()}”.</p>}
        {!paths && !error && <p className="instruction">Loading…</p>}
      </div>
    </dialog>
  );
}
