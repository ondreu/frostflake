import { invoke } from "@tauri-apps/api/core";
import { useState, type FormEvent } from "react";
import { item, requestId, type DraftItem, type LinkUpdate } from "../../../packages/ui/src/batch-item";
import { errorMessage, type Snapshot } from "../../../packages/ui/src/host";

type Citation = { path: string; revision: string; start_byte: number; end_byte: number };
type Hit = {
  citation: Citation; excerpt: string; score: number; title: string; heading_path: string[];
  note_updated: string | null; note_archived: boolean;
};
type SearchPage = { ranking: string; hits: Hit[]; next_cursor: string | null };

/** Names the ranking for people; the full tag stays in the tooltip. */
export function rankingLabel(ranking: string): string {
  return ranking.startsWith("hybrid-") ? "Keyword and meaning (local model)" : "Keyword only";
}
type CitationResult = { status: "current" | "stale" | "invalid" };

export function SearchPanel({ open, busy }: { open: (path: string) => Promise<void>; busy: boolean }) {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [page, setPage] = useState<SearchPage>();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState("");

  async function search(cursor?: string) {
    setPending(true);
    setStatus("");
    try {
      const term = cursor ? submitted : query.trim();
      const result = await invoke<SearchPage>("search", { query: term, criteria: null, cursor });
      setSubmitted(term);
      setPage(result);
      if (!result.hits.length) setStatus("No results.");
    } catch (error) {
      setPage(undefined);
      setStatus(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  async function openHit(citation: Citation) {
    setPending(true);
    setStatus("");
    try {
      const result = await invoke<CitationResult>("resolve_citation", { citation });
      if (result.status === "current") await open(citation.path);
      else setStatus("The citation no longer matches the note. Search again.");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="vault-panel">
      <form className="open-note" onSubmit={(event) => {
        event.preventDefault();
        void search();
      }}>
        <label>
          Search the vault
          <input required value={query} onChange={(event) => setQuery(event.currentTarget.value)}
            disabled={pending || busy} />
        </label>
        <button disabled={pending || busy || !query.trim()}>Search</button>
      </form>
      {status && <p role="status">{status}</p>}
      {page?.hits.length ? (
        <>
          <p className="search-ranking" title={page.ranking}>Ranking: {rankingLabel(page.ranking)}</p>
          <ol className="search-results">
            {page.hits.map(({ citation, excerpt, title, heading_path, note_updated, note_archived }) => (
              <li key={JSON.stringify([citation.path, citation.start_byte])}>
                <button type="button" className="secondary" disabled={pending || busy}
                  onClick={() => void openHit(citation)}>{citation.path}</button>
                <p className="search-context">
                  {[title, ...heading_path].join(" › ")}
                  {note_updated && <> · Note updated {note_updated}</>}
                  {note_archived && <> · <strong>Archived</strong></>}
                </p>
                <p>{excerpt}</p>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {page?.next_cursor && query.trim() === submitted && (
        <button type="button" className="secondary" disabled={pending || busy}
          onClick={() => void search(page.next_cursor ?? undefined)}>Next page</button>
      )}
    </section>
  );
}

type BatchRequest = { batch_id: string; items: DraftItem[] };
type Outcome = { item_id: string; path: string; status: "applied" | "skipped" | "rejected";
  reason?: string; related_path?: string; current_revision?: string; recovery_id?: string };
type BatchResult = { batch_id: string; items: Outcome[] };

const outcomeLabel = { applied: "Saved", skipped: "Skipped", rejected: "Rejected" };
const reasonLabel: Record<string, string> = {
  conflict: "The note has changed. Reload the latest version.",
  recovery_required: "Review the saved versions.",
  equivalent_exists: "A file of this kind with the same name already exists.",
  equivalent_candidate: "A file of this kind with a similar name and different accents already exists.",
  task_exists: "The note already contains this task.",
  unchanged: "The content is unchanged.",
  exists: "A file already exists at that path.",
  folder_not_found: "The target folder does not exist.",
  links_changed: "Links changed since the preview. Preview the move again.",
  link_problems: "Some links cannot be kept pointing at this file.",
  move_not_alone: "A move must be the only change in its batch.",
  move_unavailable: "Moves are not available in test-recovery mode.",
  out_of_scope: "The path is outside the folders this client may change.",
};

type LinkProblem = { path: string; reason: string };
type MovePreview = {
  status: "would_apply" | "would_skip" | "rejected";
  reason?: string; new_path?: string; link_updates?: LinkUpdate[]; link_problems?: LinkProblem[];
  related_path?: string;
};

/** Previews a move of the open note, sheet, or canvas, lists every link
 * update (links in notes and canvas file cards), and applies exactly that
 * plan after confirmation. */
function MoveNote({ note, busy, setBusy }: {
  note: Snapshot; busy: boolean; setBusy: (busy: boolean) => void;
}) {
  const [target, setTarget] = useState("");
  const [plan, setPlan] = useState<MovePreview>();
  const [status, setStatus] = useState("");

  function request(link_updates: LinkUpdate[]): BatchRequest {
    return { batch_id: requestId(), items: [item(note.path, {
      kind: "move", expected_revision: note.revision, new_path: target.trim(), link_updates,
    })] };
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setStatus("");
    try {
      const result = await invoke<{ items: MovePreview[] }>("preview_batch", { request: request([]) });
      setPlan(result.items[0]);
    } catch (error) {
      setPlan(undefined);
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (plan?.status !== "would_apply") return;
    setBusy(true);
    try {
      const result = await invoke<BatchResult>("apply_batch", { request: request(plan.link_updates ?? []) });
      const [outcome] = result.items;
      setPlan(undefined);
      setStatus(outcome.status === "applied"
        ? `Moved to ${target.trim()}. Open it at its new path.`
        : `Not moved: ${reasonLabel[outcome.reason ?? ""] ?? outcome.reason}`);
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="batch-form move-note" onSubmit={preview}>
      <label>
        Move or rename {note.path} to
        <input required value={target} disabled={busy}
          onChange={(event) => { setTarget(event.currentTarget.value); setPlan(undefined); }} />
      </label>
      <button className="secondary" disabled={busy || !target.trim()}>Preview move</button>
      {plan?.status === "would_apply" && (
        <div className="move-plan">
          <p>{plan.link_updates?.length
            ? `${plan.link_updates.length} link${plan.link_updates.length === 1 ? "" : "s"} will be updated:`
            : "No links need updating."}</p>
          <ul className="batch-items" aria-label="Link updates">
            {plan.link_updates?.map((update) => (
              <li key={`${update.path}:${update.start_byte}`}>{update.path} → <code>{update.replacement}</code></li>
            ))}
          </ul>
          <button type="button" disabled={busy} onClick={() => void confirm()}>Confirm move</button>
        </div>
      )}
      {plan && plan.status !== "would_apply" && (
        <div className="move-plan" role="status">
          <p>{reasonLabel[plan.reason ?? ""] ?? plan.reason}{plan.related_path && ` (${plan.related_path})`}</p>
          {plan.link_problems?.length ? (
            <ul className="batch-items" aria-label="Link problems">
              {plan.link_problems.map((problem, index) => (
                <li key={index}>{problem.path || "A file you cannot read"} · {problem.reason}</li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
      {status && <p role="status">{status}</p>}
    </form>
  );
}

export function BatchPanel({
  queue, setQueue, note, busy, setBusy, review,
}: {
  queue: DraftItem[];
  setQueue: (next: DraftItem[]) => void;
  note?: Snapshot;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  review: (id: string) => void;
}) {
  const [kind, setKind] = useState<"create" | "append_task">("create");
  const [path, setPath] = useState("");
  const [content, setContent] = useState("");
  const [requestSource, setRequestSource] = useState("");
  const [last, setLast] = useState<BatchRequest>();
  const [result, setResult] = useState<BatchResult>();
  const [status, setStatus] = useState("");

  function enqueue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || queue.length >= 6) return;
    if (kind === "create") {
      setQueue([...queue, item(path, { kind, source: content })]);
      setPath("");
    } else if (note && content.trim()) {
      setQueue([...queue, item(note.path, {
        kind, expected_revision: note.revision, line: "- [ ] " + content.trim(),
      })]);
    }
    setContent("");
  }

  async function apply(request: BatchRequest, replay = false) {
    setLast(request);
    setBusy(true);
    setStatus("");
    setResult(undefined);
    try {
      setResult(await invoke<BatchResult>("apply_batch", { request }));
      if (request.items === queue) setQueue([]);
      if (replay) setStatus("Batch results retrieved again.");
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function submitRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    let request: BatchRequest;
    try {
      request = JSON.parse(requestSource);
    } catch {
      setStatus("Enter a valid JSON batch request.");
      return;
    }
    if (!request || typeof request.batch_id !== "string" || !Array.isArray(request.items)) {
      setStatus("The batch request must include a batch_id and an items array.");
      return;
    }
    await apply(request);
  }

  return (
    <section className="vault-panel">
      <h2>Batch changes</h2>
      <form className="batch-form" onSubmit={enqueue}>
        <label>
          Action
          <select value={kind} disabled={busy} onChange={(event) => {
            setKind(event.currentTarget.value === "create" ? "create" : "append_task");
            setContent("");
          }}>
            <option value="create">New note</option>
            <option value="append_task" disabled={!note}>Add a task to the open note</option>
          </select>
        </label>
        {kind === "create" ? (
          <>
            <label>
              New note path
              <input required value={path} disabled={busy}
                onChange={(event) => setPath(event.currentTarget.value)} />
            </label>
            <label>
              New note Markdown
              <textarea value={content} disabled={busy}
                onChange={(event) => setContent(event.currentTarget.value)} />
            </label>
          </>
        ) : (
          <label>
            Task text for {note?.path}
            <input required value={content} disabled={busy}
              onChange={(event) => setContent(event.currentTarget.value)} />
          </label>
        )}
        <button className="secondary" disabled={busy || queue.length >= 6 || (kind === "append_task" && !note)}>
          Add to batch
        </button>
      </form>
      {queue.length > 0 && (
        <ul className="batch-items">
          {queue.map((entry) => (
            <li key={entry.item_id}>
              {entry.path} · {entry.operation.kind === "create" ? "new note" :
                entry.operation.kind === "edit" ? "edit selection" :
                entry.operation.kind === "move" ? "move" : "new task"}
              <button type="button" className="secondary" disabled={busy}
                onClick={() => setQueue(queue.filter((candidate) => candidate !== entry))}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {note && <MoveNote note={note} busy={busy} setBusy={setBusy} />}
      <div className="actions">
        <button type="button" disabled={busy || !queue.length || last?.items === queue}
          onClick={() => void apply({ batch_id: requestId(), items: queue })}>Apply batch</button>
        {last && (
          <button type="button" className="secondary" disabled={busy}
            onClick={() => void apply(last, true)}>Replay last batch</button>
        )}
      </div>
      <details>
        <summary>Submit a batch request from another client</summary>
        <form className="batch-form" onSubmit={submitRequest}>
          <label>
            Batch request JSON
            <textarea required value={requestSource} disabled={busy}
              onChange={(event) => setRequestSource(event.currentTarget.value)} />
          </label>
          <button type="submit" disabled={busy || !requestSource.trim()}>Submit batch request</button>
        </form>
      </details>
      {status && <p role="status">{status}</p>}
      {result && (
        <>
          <p>Batch ID <code>{result.batch_id}</code></p>
          <ul className="batch-items" aria-label="Batch results">
            {result.items.map((entry) => (
              <li key={entry.item_id}>
                {entry.path} · {outcomeLabel[entry.status]}
                {entry.reason && ` · ${reasonLabel[entry.reason] ?? entry.reason}`}
                {entry.related_path && ` (${entry.related_path})`}
                {entry.current_revision && <code>{entry.current_revision}</code>}
                {entry.recovery_id && <a href="#recovery" onClick={() => review(entry.recovery_id!)}>Review recovery</a>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
