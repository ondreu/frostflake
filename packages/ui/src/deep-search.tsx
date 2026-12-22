import { useRef, useState, type FormEvent } from "react";
import { errorMessage, type NoteHost, type SearchCriteria, type SearchHit } from "./host";
import { Icon } from "./icons";
import { useNoteWords } from "./task-parts";
import { t } from "./i18n";
import { semanticFallback } from "./tag-actions";

const title = t("workspace.deepSearch", "Deep search");
const dates = [
  ["updatedFrom", t("search.updatedFrom", "Updated from")],
  ["updatedTo", t("search.updatedTo", "Updated through")],
  ["createdFrom", t("search.createdFrom", "Created from")],
  ["createdTo", t("search.createdTo", "Created through")],
] as const;

type Query = { text: string; criteria: SearchCriteria };

export function DeepSearch({ host, open, initialQuery }: { host: NoteHost; open: (path: string) => void; initialQuery?: string }) {
  const words = useNoteWords();
  const [mode, setMode] = useState<"bm25" | "hybrid">("bm25");
  const [query, setQuery] = useState<Query | null>(null);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [ranking, setRanking] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);

  async function search(next: Query, after?: string) {
    const id = ++request.current;
    setBusy(true);
    setError("");
    if (!after) { setHits(null); setCursor(null); }
    try {
      const page = await host.search(next.text, next.criteria, after);
      if (id !== request.current) return;
      setRanking(page.ranking);
      setHits((current) => after ? [...(current ?? []), ...page.hits] : page.hits);
      setCursor(page.next_cursor ?? null);
    } catch (problem) {
      if (id === request.current) setError(errorMessage(problem));
    } finally {
      if (id === request.current) setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? "").trim();
    const key = value("property");
    const next = { text: value("text"), criteria: {
      mode, folder: value("folder") || null, noteType: value("noteType") || null,
      tags: value("tags").split(",").map((tag) => tag.trim()).filter(Boolean),
      properties: key ? [{ key, value: value("propertyValue") }] : [],
      ...Object.fromEntries(dates.map(([field]) => [field, value(field) || null])),
    } };
    const ordered = ([from, through]: [string, string]) => !value(from) || !value(through) || value(from) <= value(through);
    if (!ordered(["updatedFrom", "updatedTo"]) || !ordered(["createdFrom", "createdTo"])) {
      request.current++;
      setBusy(false);
      setHits(null);
      setCursor(null);
      setError(t("search.dateOrder", "The start date must be on or before the end date."));
      return;
    }
    setQuery(next);
    void search(next);
  }

  return (
    <section className="deep-search" aria-label={title}>
      <h1>{title}</h1>
      <p className="instruction">{t("search.deepPlain", "Search everywhere in your notes (deep search)." )}</p>
      <form onSubmit={submit}>
        <div className="deep-search-field">
          <input name="text" type="search" aria-label={t("search.notes", "Search notes")} defaultValue={initialQuery}
            placeholder={t("search.placeholder", "Search notes…")} />
          <button type="submit"><Icon name="search" />{t("search.submit", "Search")}</button>
        </div>
        <div className="deep-search-mode">
          <div className="seg" role="group" aria-label={t("search.mode", "Search mode")}>
            <button type="button" aria-pressed={mode === "bm25"} onClick={() => setMode("bm25")}>{t("search.text", "Text")}</button>
            <button type="button" aria-pressed={mode === "hybrid"} onClick={() => setMode("hybrid")}>
              {t("search.semantic", "Semantic")}
            </button>
          </div>
          <small role="status">{mode === "hybrid" && (semanticFallback(ranking, "hybrid")
            ? t("search.semanticFallback", "No local model here. Showing keyword results instead.")
            : t("search.semanticHint", "Uses the local model when available."))}</small>
        </div>
        <details>
          <summary>{t("search.filters", "Filters")}</summary>
          <div className="deep-search-filters">
            <label>{t("search.folder", "Folder")}<input name="folder" /></label>
            <label>{t("search.tags", "Tags")}<input name="tags" placeholder={t("search.tagsPlaceholder", "Separate tags with commas")} /></label>
            <label>{t("search.type", "Object type")}<input name="noteType" /></label>
            <label>{t("search.property", "Property")}<input name="property" /></label>
            <label>{t("search.propertyValue", "Property value")}<input name="propertyValue" /></label>
            {dates.map(([name, text]) => <label key={name}>{text}<input name={name} type="date" /></label>)}
          </div>
        </details>
      </form>
      {busy && <p role="status">{t("search.pending", "Searching notes…")}</p>}
      {error && <p role="alert" className="notice">{error}</p>}
      {!busy && hits?.length === 0 && <p role="status">{t("search.empty", "No notes match. Check the spelling, or try Quick access (Ctrl+K) to find it by name.")}</p>}
      {!!hits?.length && <ul className="deep-search-results">
        {hits.map((hit, index) => <li key={`${hit.path}:${index}`}>
          <button type="button" className="row" onClick={() => open(hit.path)}>
            <span><b>{hit.title}</b><small>{hit.path}</small><span>{words(hit.excerpt)}</span></span>
          </button>
        </li>)}
      </ul>}
      {query && cursor && <button type="button" className="secondary" disabled={busy}
        onClick={() => void search(query, cursor)}>{t("search.more", "Show more")}</button>}
    </section>
  );
}
