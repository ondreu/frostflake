import { useEffect, useState } from "react";
import { errorMessage, type NoteHost, type SearchHit } from "./host";
import { useNoteWords } from "./task-parts";
import { t } from "./i18n";
import { Icon } from "./icons";
import { markParts, phoneHits } from "./phone-search-model.ts";
import { matchCommands, type SwitcherCommand } from "./switcher";

export function noteLabel(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.excalidraw\.md$|\.artifact\.html$|\.(md|csv|base|canvas|excalidraw)$/i, "");
}
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
const kindIcon = (path: string) => /\.(base|csv)$/i.test(path) ? "table" as const : "file" as const;

function Marked({ text, query }: { text: string; query: string }) {
  return <>{markParts(text, query).map((part, at) => part.hit ? <mark key={at}>{part.text}</mark> : part.text)}</>;
}

/**
 * The phone's search: the field sits on the keyboard and the best result right
 * above it. Notes come first, one row each, then the matching commands; "/"
 * lists every command, and an empty field the notes opened last.
 */
export function MobileSearch({ host, open, back, recent = [], commands = [], typeOf }: {
  host: NoteHost; open: (path: string) => void | Promise<void>; back?: () => void; recent?: string[]; commands?: SwitcherCommand[];
  /** An object notebook names each note's type instead of its folder; null hides the path (a template). */
  typeOf?: (path: string) => string | null;
}) {
  const [query, setQuery] = useState("");
  const words = useNoteWords();
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [paths, setPaths] = useState<string[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void host.listPaths().then((next) => { if (live) setPaths(next); }, () => { if (live) setPaths([]); });
    return () => { live = false; };
  }, [host]);
  const command = query.startsWith("/");
  const term = command ? "" : query.trim();
  useEffect(() => {
    setError("");
    if (!term) { setHits([]); setPending(false); return; }
    let live = true;
    setPending(true);
    const timer = window.setTimeout(() => {
      void host.search(term).then((page) => { if (live) setHits(page.hits); }, (reason) => {
        if (!live) return;
        setHits([]);
        setError(errorMessage(reason));
      }).finally(() => { if (live) setPending(false); });
    }, 150);
    return () => { live = false; window.clearTimeout(timer); };
  }, [host, term]);
  const shown = (path: string) => !typeOf || typeOf(path) !== null;
  const found = term ? phoneHits(paths ?? [], hits, term, recent).filter(({ path }) => shown(path)) : [];
  const last = !query ? recent.filter((path) => paths?.includes(path) && shown(path)).slice(0, 8) : [];
  const actions = command ? matchCommands(commands, query.slice(1)) : term ? matchCommands(commands, term).slice(0, 4) : [];
  const where = (path: string) => typeOf ? typeOf(path) : folderOf(path);
  const first = found[0] ? () => void open(found[0].path) : actions[0] ? actions[0].run : undefined;
  return (
    <div className="mobile-search">
      {/* Drawn from the bottom up: the first row in the document is the one nearest the field. */}
      <div className="phone-hits">
        <div className="phone-hits-list">
          {found.length > 0 && <ul className="mobile-search-hits" aria-label={t("quick.results", "Results")}>
            {found.map((hit, at) => <li key={hit.path}>
              <button type="button" className="mobile-search-hit" data-best={at === 0 || undefined} title={hit.path} onClick={() => void open(hit.path)}>
                <span className="mobile-search-title"><Marked text={noteLabel(hit.path)} query={term} /></span>
                <small>{where(hit.path)}</small>
                {hit.excerpt && <span className="mobile-search-excerpt"><Marked text={words(hit.excerpt)} query={term} />
                  {hit.more > 0 && <i>{hit.more === 1 ? t("search.onceMore", " and 1 more place") : t("search.moreTimes", " and {count} more places", { count: hit.more })}</i>}</span>}
              </button>
            </li>)}
          </ul>}
          {actions.length > 0 && <ul className="mobile-search-hits" aria-label={t("quick.commands", "Commands")}>
            {actions.map((action) => <li key={action.id}>
              <button type="button" className="mobile-search-hit is-command" data-command={action.id} onClick={action.run}>
                <Icon name={action.icon} /><span className="mobile-search-title">{action.label}</span></button>
            </li>)}
          </ul>}
          {last.length > 0 && <>
            <ul className="mobile-search-hits" aria-label={t("quick.recent", "Recent")}>
              {last.map((path) => <li key={path}>
                <button type="button" className="mobile-search-hit is-command" title={path} onClick={() => void open(path)}>
                  <Icon name={kindIcon(path)} /><span className="mobile-search-title">{noteLabel(path)}</span><small>{where(path)}</small></button>
              </li>)}
            </ul>
            <h2>{t("quick.recent", "Recent")}</h2>
          </>}
          {!query && !last.length && <p className="instruction">{t("search.hint", "Search names and text. Type / for commands.")}</p>}
          {pending && !found.length && <p className="instruction" role="status">{t("search.pending", "Searching notes…")}</p>}
          {!pending && query && !found.length && !actions.length && !error && <p className="instruction" role="status">{t("search.none", "Nothing matches.")}</p>}
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
      <form className="phone-find-field" role="search" onSubmit={(event) => { event.preventDefault(); first?.(); }}>
        {back && <button type="button" className="phone-icon" aria-label={t("workspace.back", "Back")} onClick={back}><Icon name="chevron" className="back-icon" /></button>}
        <input autoFocus value={query} onChange={(event) => setQuery(event.currentTarget.value)} enterKeyHint="go" autoCapitalize="off"
          aria-label={t("search.field", "Search notes")} placeholder={t("search.field", "Search notes")} spellCheck={false} />
        {query && <button type="button" className="phone-icon" aria-label={t("search.clear", "Clear search")}
          onClick={(event) => { setQuery(""); event.currentTarget.form?.querySelector("input")?.focus(); }}><Icon name="x" /></button>}
      </form>
    </div>
  );
}
