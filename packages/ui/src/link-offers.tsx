import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { NoteHost, PathAsk } from "./host";
import { typedLink, withLink } from "./link-typing.ts";
import { useIsMobile } from "./mobile";
import SlashMenuView from "./slash-menu-view";
import { firstMention, linkable, mentionRows, type MentionRow } from "./slash-menu";
import { usePaths } from "./use-paths.ts";
import { noteLink } from "./vault-paths.ts";

const InsertCards = lazy(() => import("./insert-cards"));
/** Everything "@" links to. */
const ANYTHING: PathAsk = { endings: [".md", ".canvas", ".artifact.html", ".excalidraw"] };

const NO_SHAPES: ReadonlySet<string> = new Set();

/** What can be linked for these words, as "@" in a note offers it. Null asks for nothing. */
export function useMentions(host: NoteHost | undefined, query: string | null, { ask = ANYTHING, creates = true }: { ask?: PathAsk; creates?: boolean } = {}): { paths: string[]; rows: MentionRow[]; first: number; /** These answer to what is typed now: a name that is not among them is new. */ ready: boolean } {
  const asks = !!host && query !== null;
  const answer = usePaths(host!, asks ? ask : null, query ?? "");
  const found = answer.paths;
  // Templates lie in a folder of their own.
  const mixed = !ask.folder;
  const [shapes, setShapes] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!asks || shapes || !mixed) return;
    let live = true;
    void Promise.resolve(host!.listTemplates?.()).then((list) => new Set(list?.templates.map((template) => template.path)), () => new Set<string>())
      .then((next) => { if (live) setShapes(next); });
    return () => { live = false; };
  }, [host, asks, shapes, mixed]);
  const known = mixed ? shapes : NO_SHAPES;
  const paths = asks && found && known ? linkable(found, known) : [];
  const rows = asks ? mentionRows(paths, query ?? "", creates) : [];
  return { paths, rows, first: firstMention(rows, query ?? ""), ready: !!known && !!found && (answer.all || answer.words === query) };
}

/** The window of "New object…", opened at `at` with what was typed. */
export function NewLinked({ host, name, at, onDone }: { host: NoteHost; name: string; at: DOMRect; onDone: (link: string | null) => void }) {
  const phone = useIsMobile();
  return <Suspense fallback={null}><InsertCards card={{ kind: "object", name, x: at.left, y: at.bottom }} host={host} note="" sheet={phone} onDone={(link) => onDone(link)} /></Suspense>;
}

/** The menu of "@" for a text field, and the keys that go through it. */
export function useLinkOffers(host: NoteHost | undefined, field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>, text: string, onText: (text: string) => void) {
  const [caret, setCaret] = useState<number | null>(null);
  const [row, setRow] = useState<number | null>(null);
  const [making, setMaking] = useState<string | null>(null);
  const typed = host && caret !== null && caret <= text.length ? typedLink(text, caret) : null;
  const { paths, rows, first } = useMentions(host, typed && making === null ? typed.query : null, { creates: !!host?.createNote });
  const at = Math.min(row ?? first, rows.length - 1);
  const now = useRef({ text, caret });
  now.current = { text, caret };
  const asking = useRef(false);
  const put = (link: string) => {
    const next = withLink(now.current.text, now.current.caret ?? now.current.text.length, link);
    onText(next.text);
    setCaret(null);
    requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(next.caret, next.caret); });
  };
  const pick = (index: number) => {
    const chosen = rows[index];
    if (!chosen) return;
    if (chosen.path !== null) { void noteLink(host!, chosen.path).then(put); return; }
    asking.current = true;
    setMaking(chosen.name);
  };
  // The window the field is in may still be finding its place while the first letters come.
  const [, placed] = useState(0);
  const offers = !!typed;
  useEffect(() => {
    if (!offers) return;
    const again = () => placed((count) => count + 1);
    const frame = requestAnimationFrame(again);
    window.addEventListener("resize", again);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("resize", again); };
  }, [offers, text]);
  const box = typed || making !== null ? field.current?.getBoundingClientRect() : undefined;
  return {
    /** Tells where the caret is, after what was typed. */
    typed: (element: HTMLInputElement | HTMLTextAreaElement) => { setCaret(element.selectionStart); setRow(null); },
    close: () => setCaret(null),
    /** The field lost the focus to the window of a new object: what was typed is not finished. */
    asking: () => asking.current,
    /** Whether the key was for the menu. */
    key: (event: KeyboardEvent): boolean => {
      if (!typed || !rows.length || making !== null) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") setRow((at + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length);
      else if (event.key === "Enter" || event.key === "Tab") pick(at);
      else if (event.key === "Escape") setCaret(null);
      else return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    open: !!typed,
    list: <>
      {typed && making === null && box && <SlashMenuView into={field.current?.closest("dialog")} onHover={setRow} onPick={pick} onClose={() => setCaret(null)}
        state={{ kind: "mentions", query: typed.query, paths, canCreate: !!host?.createNote, selected: at, x: box.left, y: box.bottom + 6, lineTop: box.top }} />}
      {making !== null && box && <NewLinked host={host!} name={making} at={box} onDone={(link) => {
        asking.current = false;
        setMaking(null);
        if (link) put(link); else { setCaret(null); field.current?.focus(); }
      }} />}
    </>,
  };
}
