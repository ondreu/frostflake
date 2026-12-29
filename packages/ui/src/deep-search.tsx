import { useApart } from "./file-icon";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { NoteHost, SearchChoice, SearchChoices } from "./host";
import type { Anchor } from "./preview";
import { FoundNote, groupLabel, readingText } from "./search-results";
import { SearchModelCard } from "./search-model-card";
import { criteriaOf, folderOf, hitPlace, NO_FILTERS, type DateChoice, type Filters, type HitGroup } from "./search-view.ts";
import { Icon } from "./icons";
import { useTaskStore } from "./task-parts";
import { GLOBAL_FILTER, localDate } from "./tasks-model.ts";
import { t } from "./i18n";
import { useSearch, type SearchMode } from "./use-search.ts";
import { shownPath } from "./note-names.ts";

const title = t("workspace.deepSearch", "Deep search");
const DATES: [DateChoice, string][] = [
  ["", t("search.anyTime", "Any time")], ["today", t("search.today", "Today")], ["week", t("search.week", "Last 7 days")],
  ["month", t("search.month", "Last 30 days")], ["year", t("search.year", "This year")], ["own", t("search.ownDates", "From … to …")],
];
const EXAMPLES = [
  ["\"exact words\"", t("search.example.phrase", "words next to each other")],
  ["status:done", t("search.example.property", "a property and its value")],
  ["#project", t("search.example.tag", "a tag and those under it")],
] as const;

/** What the groups say about how a note was found, in full. */
function explained(by: HitGroup["by"], count: number): string {
  const values = { count: count.toLocaleString("en-US") };
  if (by === "meaning") return count === 1 ? t("search.meaningOne", "1 note is near in meaning. It may not contain your words.")
    : t("search.meaningCount", "{count} notes are near in meaning, nearest first. They may not contain your words.", values);
  if (by === "some") return count === 1 ? t("search.someOne", "No note has every word. 1 note has some of them.")
    : t("search.someCount", "No note has every word. {count} notes have some of them.", values);
  return count === 1 ? t("search.wordsOne", "1 note has your words") : t("search.wordsCount", "{count} notes have your words", values);
}

function Pick({ label, any, value, choices, onChange }: {
  label: string; any: string; value: string; choices: SearchChoice[]; onChange: (value: string) => void;
}) {
  return <label className="deep-pick" data-on={!!value || undefined}><span>{label}</span>
    <select aria-label={label} value={value} onChange={(event) => onChange(event.currentTarget.value)}>
      <option value="">{any}</option>
      {value && !choices.some(({ name }) => name === value) && <option value={value}>{value}</option>}
      {choices.map(({ name, notes }) => <option key={name} value={name}>{`${name} (${notes})`}</option>)}
    </select>
  </label>;
}

/**
 * The search with everything: the same notes as every other field finds,
 * narrowed by type, tag, folder and date, and split by how they were found.
 * It answers while you type.
 */
export function DeepSearch({ host, open, initialQuery = "", active = true, recent = [], typeOf, refresh = 0 }: {
  host: NoteHost; open: (path: string, at?: Anchor) => void; initialQuery?: string;
  /** Whether it is on screen; hidden, it asks nothing. */
  active?: boolean;
  recent?: string[];
  /** An object notebook names each path's type; null hides the path (a template). */
  typeOf?: (path: string) => string | null;
  refresh?: number;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [mode, setMode] = useState<SearchMode>("all");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [choices, setChoices] = useState<SearchChoices>({ types: [], tags: [], folders: [] });
  const field = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const taskTag = (useTaskStore()?.filter ?? GLOBAL_FILTER).replace(/^#/, "").toLowerCase();
  const criteria = useMemo(() => criteriaOf(filters, localDate(new Date())), [filters]);
  const wrongDates = filters.date === "own" && !!filters.from && !!filters.to && filters.from > filters.to;
  const found = useSearch(host, wrongDates ? "" : query, { criteria: wrongDates ? null : criteria, recent, mode, active });
  const reading = found.reading !== null;

  useEffect(() => { if (active) field.current?.focus({ preventScroll: true }); }, [active]);
  // The filters offer what the vault has now; while it is being read, that grows.
  useEffect(() => {
    if (!active) return;
    let live = true;
    const ask = () => void host.searchChoices().then((next) => { if (live) setChoices(next); }, () => undefined);
    ask();
    const timer = reading ? window.setInterval(ask, 2_000) : window.setTimeout(ask, 1_500);
    return () => { live = false; window.clearTimeout(timer); };
  }, [host, active, refresh, reading]);

  const set = (change: Partial<Filters>) => setFilters((now) => ({ ...now, ...change }));
  const groups = found.groups.map(({ by, hits }) => ({ by, hits: hits.filter(({ path }) => !typeOf || typeOf(path) !== null) })).filter(({ hits }) => hits.length);
  const apart = useApart(groups.flatMap(({ hits }) => hits.map(({ path }) => path)));
  const asked = !!query.trim() || (criteria !== null && mode !== "meaning");
  const canMean = !!host.searchModel;

  /** The arrows walk from the field through the results. */
  function walk(event: KeyboardEvent) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (event.target instanceof HTMLSelectElement || (event.target instanceof HTMLInputElement && event.target !== field.current)) return;
    const rows = Array.from(results.current?.querySelectorAll<HTMLButtonElement>(".deep-hit") ?? []);
    const at = rows.indexOf(document.activeElement as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : -1);
    if (at < -1 || at >= rows.length) return;
    event.preventDefault();
    (rows[at] ?? field.current)?.focus();
  }

  return (
    <section className="deep-search" aria-label={title} onKeyDown={walk}>
      <h1>{title}</h1>
      <form role="search" onSubmit={(event) => { event.preventDefault(); results.current?.querySelector<HTMLButtonElement>(".deep-hit")?.focus(); }}>
        <div className="deep-search-field">
          <Icon name="search" />
          <input ref={field} name="text" type="text" role="searchbox" autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="search"
            aria-label={t("search.notes", "Search notes")} value={query} onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder={t("search.deepPlaceholder", "Words, a title, #tag or key:value")} />
          {query && <button type="button" className="icobtn" aria-label={t("search.clear", "Clear search")}
            onClick={() => { setQuery(""); field.current?.focus(); }}><Icon name="x" /></button>}
        </div>
        <div className="deep-search-tools">
          <div className="seg" role="group" aria-label={t("search.how", "How to search")}>
            {([["all", t("search.both", "Words and meaning")], ["words", t("search.words", "Words")], ["meaning", t("search.meaning", "Meaning")]] as const)
              .map(([id, label]) => <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}>{label}</button>)}
          </div>
          <div className="deep-search-filters" role="group" aria-label={t("search.filters", "Filters")}>
            <Pick label={t("search.typeFilter", "Type")} any={t("search.anyType", "Any type")} value={filters.type} choices={choices.types} onChange={(type) => set({ type })} />
            <Pick label={t("search.tagFilter", "Tag")} any={t("search.anyTag", "Any tag")} value={filters.tag}
              choices={choices.tags.filter(({ name }) => name.toLowerCase() !== taskTag)} onChange={(tag) => set({ tag })} />
            <Pick label={t("search.folder", "Folder")} any={t("search.anyFolder", "Any folder")} value={filters.folder} choices={choices.folders} onChange={(folder) => set({ folder })} />
            <label className="deep-pick" data-on={!!filters.date || undefined}><span>{t("search.date", "Date")}</span>
              <select aria-label={t("search.date", "Date")} value={filters.date} onChange={(event) => set({ date: event.currentTarget.value as DateChoice })}>
                {DATES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            {filters.date && <label className="deep-pick" data-on><span>{t("search.dateOf", "Which date")}</span>
              <select aria-label={t("search.dateOf", "Which date")} value={filters.of} onChange={(event) => set({ of: event.currentTarget.value as Filters["of"] })}>
                <option value="updated">{t("search.changed", "Changed")}</option>
                <option value="created">{t("search.created", "Created")}</option>
              </select>
            </label>}
            {filters.date === "own" && <>
              <label className="deep-pick" data-on={!!filters.from || undefined}><span>{t("search.from", "From")}</span>
                <input type="date" value={filters.from} onChange={(event) => set({ from: event.currentTarget.value })} /></label>
              <label className="deep-pick" data-on={!!filters.to || undefined}><span>{t("search.through", "Through")}</span>
                <input type="date" value={filters.to} onChange={(event) => set({ to: event.currentTarget.value })} /></label>
            </>}
            {criteria && <button type="button" className="deep-clear" onClick={() => setFilters(NO_FILTERS)}><Icon name="x" />{t("search.clearFilters", "Clear filters")}</button>}
          </div>
        </div>
      </form>
      {active && <SearchModelCard host={host} wanted={mode === "meaning"} />}
      <div ref={results} className="deep-search-results" aria-busy={found.pending}>
        {wrongDates && <p role="alert" className="notice">{t("search.dateOrder", "The start date must be on or before the end date.")}</p>}
        {found.error && <p role="alert" className="notice">{found.error}</p>}
        {found.reading && <p className="instruction" role="status">{readingText(found.reading)}</p>}
        {asked && groups.map(({ by, hits }) => <section key={by} data-by={by} aria-label={groupLabel(by)}>
          <header><h2><Icon name={by === "meaning" ? "spark" : "search"} />{groupLabel(by)}</h2>
            <p>{explained(by, by === "meaning" ? hits.length : Math.max(found.total, hits.length))}</p></header>
          <ul>{hits.map((hit) => {
            const place = apart(hit.path) ?? (typeOf ? typeOf(hit.path) : folderOf(hit.path));
            return <li key={hit.path}>
              <button type="button" className="deep-hit" data-note-path={hit.path} title={shownPath(hit.path)} onClick={() => open(hit.path, hitPlace(hit))}>
                <FoundNote hit={hit} query={query} where={[place, !typeOf && hit.note_type, hit.updated].filter(Boolean).join(" · ")} />
              </button>
            </li>;
          })}</ul>
          {by !== "meaning" && found.more && <button type="button" className="secondary" onClick={found.more}>{t("search.more", "Show more")}</button>}
        </section>)}
        {asked && !groups.length && !found.error && !wrongDates && (found.pending ? <p role="status" className="instruction">{t("search.pending", "Searching notes…")}</p>
          : !reading && <div className="deep-empty" role="status">
            <b>{t("search.empty", "No notes match.")}</b>
            <span>{criteria ? t("search.emptyFilters", "The filters leave out the rest. Clear them to search every note.")
              : mode === "meaning" && !canMean ? t("search.emptyNoModel", "Search by words instead.")
                : t("search.emptyWords", "Try fewer or other words.")}</span>
          </div>)}
        {!asked && !wrongDates && <div className="deep-start">
          <p>{t("search.start", "Searches the text, titles, tags and properties of every note.")}</p>
          <dl>{EXAMPLES.map(([text, meaning]) => <div key={text}><dt><code>{text}</code></dt><dd>{meaning}</dd></div>)}</dl>
        </div>}
      </div>
    </section>
  );
}
