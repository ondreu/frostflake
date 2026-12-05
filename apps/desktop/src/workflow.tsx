import { invoke } from "@tauri-apps/api/core";
import { useState, type FormEvent } from "react";

type Citation = {
  path: string;
  revision: string;
  line: number;
  start_byte: number;
  end_byte: number;
  quote_sha256: string;
};
type SearchPage = {
  hits: { excerpt: string; score: number; citation: Citation }[];
  next_cursor: string | null;
};
type Query = { query: string; folder: string | null };
type ResolvedCitation = { status: "current"; excerpt: string } | { status: "stale" };

export function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return String(error);
}

export function Search({ open }: { open: (path: string) => Promise<void> }) {
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");
  const [submitted, setSubmitted] = useState<Query>();
  const [page, setPage] = useState<SearchPage>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function search(request: Query, cursor: string | null) {
    setBusy(true);
    setMessage("");
    try {
      const result = await invoke<SearchPage>("search", { request: { ...request, cursor } });
      setPage(result);
      setSubmitted(request);
    } catch (error) {
      setPage(undefined);
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function openCitation(citation: Citation) {
    setBusy(true);
    setMessage("");
    try {
      const result = await invoke<ResolvedCitation>("resolve_citation", { citation });
      if (result.status === "current") await open(citation.path);
      else setMessage("Citace je zastaralá. Spusťte hledání znovu.");
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void search({ query, folder: folder.trim() || null }, null);
  }

  return (
    <section className="workflow" aria-label="Vyhledávání">
      <h2>Vyhledávání</h2>
      <form className="search-form" onSubmit={submit}>
        <label>Hledaná fráze<input required value={query} onChange={(event) => setQuery(event.currentTarget.value)} /></label>
        <label>Složka (volitelné)<input value={folder} onChange={(event) => setFolder(event.currentTarget.value)} /></label>
        <button disabled={busy || !query.trim()}>Hledat</button>
      </form>
      {message && <p role="status">{message}</p>}
      {page?.hits.length === 0 && <p role="status">Žádné výsledky.</p>}
      {page && page.hits.length > 0 && (
        <ul className="search-hits">
          {page.hits.map(({ citation, excerpt }) => (
            <li key={`${citation.path}:${citation.line}`}>
              <button type="button" className="secondary" disabled={busy}
                onClick={() => void openCitation(citation)}>{citation.path} · řádek {citation.line}</button>
              <p>{excerpt}</p>
            </li>
          ))}
        </ul>
      )}
      {submitted && page?.next_cursor && query === submitted.query && (folder.trim() || null) === submitted.folder && (
        <button type="button" className="secondary" disabled={busy}
          onClick={() => void search(submitted, page.next_cursor)}>Další výsledky</button>
      )}
    </section>
  );
}

export function Batch() {
  const [source, setSource] = useState("");
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setResult("");
    try {
      const request: unknown = JSON.parse(source);
      const response = await invoke("apply_batch", { request });
      setResult(JSON.stringify(response, null, 2));
    } catch (error) {
      setResult(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="workflow">
      <summary>Dávkový zápis</summary>
      <form className="batch-form" onSubmit={submit}>
        <label>Dávka (JSON)
          <textarea required value={source} onChange={(event) => setSource(event.currentTarget.value)}
            disabled={busy} spellCheck={false} />
        </label>
        <button disabled={busy || !source.trim()}>Spustit dávku</button>
      </form>
      {result && <pre className="batch-result" role="status">{result}</pre>}
    </details>
  );
}
