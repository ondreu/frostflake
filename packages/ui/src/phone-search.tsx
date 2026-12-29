import { FileIcon, useApart } from "./file-icon";
import { pathsThere } from "./vault-paths.ts";
import { Fragment, useEffect, useState } from "react";
import type { NoteHost } from "./host";
import type { Anchor } from "./preview";
import { t } from "./i18n";
import { Icon } from "./icons";
import { FoundNote, groupLabel, kindIcon, named, readingText } from "./search-results";
import { shownPath } from "./note-names.ts";
import { folderOf, hitPlace, noteLabel } from "./search-view.ts";
import { matchCommands, type SwitcherCommand } from "./switcher";
import { useSearch } from "./use-search.ts";

/**
 * The phone's search: the field sits on the keyboard and the best result right
 * above it. Notes come first, one row each, then the matching commands; "/"
 * lists every command, and an empty field the notes opened last.
 */
export function MobileSearch({ host, open, back, recent = [], commands = [], typeOf, onDeepSearch }: {
  host: NoteHost; open: (path: string, at?: Anchor) => void | Promise<void>; back?: () => void; recent?: string[]; commands?: SwitcherCommand[];
  /** An object notebook names each note's type instead of its folder; null hides the path (a template). */
  typeOf?: (path: string) => string | null;
  /** Opens Deep search, with its filters, for what is typed. */
  onDeepSearch?: (query: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [there, setThere] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    void pathsThere(host, recent).then((next) => { if (live) setThere(next); }, () => {});
    return () => { live = false; };
  }, [host]); // eslint-disable-line react-hooks/exhaustive-deps
  const command = query.startsWith("/");
  const term = command ? "" : query.trim();
  const { groups: all, pending, error, reading } = useSearch(host, term, { recent });
  const shown = (path: string) => !typeOf || typeOf(path) !== null;
  const groups = all.map(({ by, hits }) => ({ by, hits: hits.filter(({ path }) => shown(path)) })).filter(({ hits }) => hits.length);
  const best = groups[0]?.hits[0];
  const last = !query ? recent.filter((path) => there.has(path) && shown(path)).slice(0, 8) : [];
  const actions = command ? matchCommands(commands, query.slice(1)) : term ? matchCommands(commands, term).slice(0, 4) : [];
  const apart = useApart([...last, ...groups.flatMap(({ hits }) => hits.map(({ path }) => path))]);
  const where = (path: string) => apart(path) ?? (typeOf ? typeOf(path) : folderOf(path));
  const [entered, setEntered] = useState(false);
  const first = best ? () => void open(best.path, hitPlace(best)) : actions[0] ? actions[0].run : undefined;
  // Go pressed before the answer came opens the note that comes.
  useEffect(() => { if (entered && !pending) { setEntered(false); first?.(); } });
  return (
    <div className="mobile-search">
      {/* Drawn from the bottom up: the first row in the document is the one nearest the field. */}
      <div className="phone-hits">
        <div className="phone-hits-list">
          {groups.map(({ by, hits }, group) => <Fragment key={by}>
            <ul className="mobile-search-hits" aria-label={named(groups) ? groupLabel(by) : t("quick.results", "Results")}>
              {hits.map((hit, at) => <li key={hit.path}>
                <button type="button" className="mobile-search-hit" data-best={(group === 0 && at === 0) || undefined} title={shownPath(hit.path)}
                  onClick={() => void open(hit.path, hitPlace(hit))}><FoundNote hit={hit} query={term} where={where(hit.path)} /></button>
              </li>)}
            </ul>
            {named(groups) && <h2>{groupLabel(by)}</h2>}
          </Fragment>)}
          {actions.length > 0 && <ul className="mobile-search-hits" aria-label={t("quick.commands", "Commands")}>
            {actions.map((action) => <li key={action.id}>
              <button type="button" className="mobile-search-hit is-command" data-command={action.id} onClick={action.run}>
                <Icon name={action.icon} /><span className="mobile-search-title">{action.label}</span></button>
            </li>)}
          </ul>}
          {last.length > 0 && <>
            <ul className="mobile-search-hits" aria-label={t("quick.recent", "Recent")}>
              {last.map((path) => <li key={path}>
                <button type="button" className="mobile-search-hit is-command" title={shownPath(path)} onClick={() => void open(path)}>
                  <FileIcon path={path} name={kindIcon(path)} /><span className="mobile-search-title">{noteLabel(path)}</span><small>{where(path)}</small></button>
              </li>)}
            </ul>
            <h2>{t("quick.recent", "Recent")}</h2>
          </>}
          {!query && !last.length && <p className="instruction">{t("search.hint", "Search names, text, #tags and key:value. Type / for commands.")}</p>}
          {reading && <p className="instruction" role="status">{readingText(reading)}</p>}
          {pending && !reading && !groups.length && <p className="instruction" role="status">{t("search.pending", "Searching notes…")}</p>}
          {!pending && !reading && query && !groups.length && !actions.length && !error && <p className="instruction" role="status">{t("search.none", "Nothing matches.")}</p>}
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
      <form className="phone-find-field" role="search" onSubmit={(event) => { event.preventDefault(); if (pending) setEntered(true); else first?.(); }}>
        {back && <button type="button" className="phone-icon" aria-label={t("workspace.back", "Back")} onClick={back}><Icon name="chevron" className="back-icon" /></button>}
        <input autoFocus value={query} onChange={(event) => { setEntered(false); setQuery(event.currentTarget.value); }} enterKeyHint="go" autoCapitalize="off"
          aria-label={t("search.field", "Search notes")} placeholder={t("search.field", "Search notes")} spellCheck={false} />
        {onDeepSearch && !command && <button type="button" className="phone-icon" data-deep-search aria-label={t("workspace.deepSearch", "Deep search")}
          onClick={() => onDeepSearch(term)}><Icon name="filter" /></button>}
        {query && <button type="button" className="phone-icon" aria-label={t("search.clear", "Clear search")}
          onClick={(event) => { setQuery(""); event.currentTarget.form?.querySelector("input")?.focus(); }}><Icon name="x" /></button>}
      </form>
    </div>
  );
}
