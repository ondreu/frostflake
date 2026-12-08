import { useEffect, useRef, useState, type ReactNode } from "react";
import { errorMessage, type NoteHost, type SearchHit } from "./host";
import { Icon } from "./icons";
import { useSettings } from "./settings";

/** A full-screen context view in the phone shell. */
export type MobilePanel = { id: string; label: string; render: () => ReactNode };

/** True below the one-column breakpoint; the desktop shell stays unchanged. */
export function useIsMobile(): boolean {
  const query = "(max-width: 820px)";
  const [mobile, setMobile] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMobile(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return mobile;
}

type View = "list" | "note" | "panel";
type SavedView = { pkmMobile?: { view: View; panel?: string | null } };

type MobileShellProps = {
  title: string;
  docPath?: string | null;
  sidebar: ReactNode;
  docHead?: ReactNode;
  children: ReactNode;
  topRight?: ReactNode;
  panels?: MobilePanel[];
};

/**
 * The phone shell: one main view at a time, a compact top bar, and history
 * entries for the list, the note, and each context panel. Android's back
 * button and the browser's history use the same entries, so back goes from a
 * panel to the note, then to the list.
 */
export function MobileShell({ title, docPath, sidebar, docHead, children, topRight, panels = [] }: MobileShellProps) {
  const { open: openSettings } = useSettings();
  const [view, setView] = useState<View>("list");
  const [panel, setPanel] = useState<string | null>(null);
  const seenDoc = useRef<string | null>(null);

  useEffect(() => {
    history.replaceState({ pkmMobile: { view: "list" } } satisfies SavedView, "");
    const onPop = (event: PopStateEvent) => {
      const saved = (event.state as SavedView | null)?.pkmMobile;
      setView(saved?.view ?? "list");
      setPanel(saved?.panel ?? null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (!docPath || docPath === seenDoc.current) return;
    seenDoc.current = docPath;
    // Opening a note from a panel replaces that panel with the note, so back
    // from the note returns to wherever the panel was opened from.
    if (view === "panel") history.replaceState({ pkmMobile: { view: "note" } } satisfies SavedView, "");
    else if (view === "list") history.pushState({ pkmMobile: { view: "note" } } satisfies SavedView, "");
    setView("note");
    setPanel(null);
  }, [docPath, view]);

  function show(next: View, nextPanel: string | null = null) {
    if (next === view && nextPanel === panel) return;
    history.pushState({ pkmMobile: { view: next, panel: nextPanel } } satisfies SavedView, "");
    setView(next);
    setPanel(nextPanel);
  }

  const active = panels.find((item) => item.id === panel);
  const inNote = view === "note";
  const heading = inNote ? title : view === "panel" ? (panel === "__menu" ? "Panels" : active?.label ?? "Frostflake") : "Frostflake";
  const back = () => history.back();

  return (
    <div className="app phone-shell">
      <header className="phone-top">
        {view !== "list" && (
          <button type="button" className="phone-icon" aria-label="Back" onClick={back}>
            <Icon name="chevron" className="back-icon" />
          </button>
        )}
        <div className="phone-title" title={heading}>{heading}</div>
        <div className="phone-actions">
          {topRight}
          {panels.length > 0 && (
            <button type="button" className="phone-icon" aria-label="Search" onClick={() => show("panel", "search")}>
              <Icon name="search" />
            </button>
          )}
          {panels.length > 1 && (
            <button type="button" className="phone-icon" aria-label="Panels" onClick={() => show("panel", "__menu")}>
              <Icon name="sidebar" />
            </button>
          )}
        </div>
      </header>
      <div className="phone-main">
        {view === "list" && (
          <nav className="phone-list" aria-label="Notes"
            onClick={(event) => {
              const target = event.target as HTMLElement;
              const opened = target.closest("button[title]");
              if (opened && !opened.hasAttribute("aria-expanded")) show("note");
            }}>
            {sidebar}
            <div className="side-foot">
              <button type="button" className="row" onClick={() => openSettings()}>
                <Icon name="gear" /><span>Settings</span>
              </button>
            </div>
          </nav>
        )}
        {inNote && (
          <main className="phone-doc">
            {docHead && <div className="doc-head">{docHead}</div>}
            <div className="doc-scroll"><div className="doc-inner">{children}</div></div>
            <MarkdownToolbar />
          </main>
        )}
        {view === "panel" && (
          <section className="phone-panel" aria-label={active?.label ?? "Panels"}>
            {panel === "__menu" ? (
              <div className="phone-panel-menu">
                <h2>Panels</h2>
                {panels.map((item) => (
                  <button key={item.id} type="button" className="row" onClick={() => show("panel", item.id)}>
                    <Icon name="file" /><span>{item.label}</span>
                  </button>
                ))}
              </div>
            ) : active ? active.render() : <p className="instruction">No panel is open.</p>}
          </section>
        )}
      </div>
    </div>
  );
}

/** Full-text search in the phone panel; paths filter instantly while results load. */
export function MobileSearch({ host, open }: { host: NoteHost; open: (path: string) => void | Promise<void> }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [paths, setPaths] = useState<string[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void host.listPaths().then(setPaths, () => setPaths([]));
  }, [host]);
  useEffect(() => {
    const term = query.trim();
    if (!term) { setHits([]); setPending(false); return; }
    setPending(true);
    setError("");
    const timer = window.setTimeout(() => {
      void host.search(term).then((page) => setHits(page.hits), (reason) => {
        setHits([]);
        setError(errorMessage(reason));
      }).finally(() => setPending(false));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [host, query]);
  const wanted = query.trim().toLowerCase();
  const fallback = pending && wanted
    ? (paths ?? []).filter((path) => path.toLowerCase().includes(wanted)).slice(0, 20)
    : [];
  return (
    <div className="mobile-search">
      <h2>Search</h2>
      <label>
        Search notes
        <input autoFocus value={query} onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="Text or note name" spellCheck={false} />
      </label>
      {error && <p role="alert">{error}</p>}
      {pending && <p className="instruction">Searching notes…</p>}
      {fallback.length > 0 && (
        <ul className="mobile-search-hits mobile-search-fallback">
          {fallback.map((path) => (
            <li key={path}>
              <button type="button" className="row" onClick={() => void open(path)}>
                <Icon name="file" />
                <span>{path.split("/").pop()?.replace(/\.(md|csv|canvas)$/i, "") ?? path}</span>
                <small>{path.split("/").slice(0, -1).join("/")}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {hits !== null && hits.length > 0 && (
        <ul className="mobile-search-hits">
          {hits.map((hit) => (
            <li key={`${hit.path}:${hit.excerpt}`}>
              <button type="button" className="row mobile-search-hit" onClick={() => void open(hit.path)}>
                <Icon name="file" />
                <span className="mobile-search-title">{hit.title}</span>
                <small>{hit.path}</small>
                <span className="mobile-search-excerpt">{hit.excerpt}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!pending && query.trim() && hits !== null && hits.length === 0 && !error && <p className="instruction">No notes match.</p>}
    </div>
  );
}

type Action = { label: string; name: string; before: string; after?: string; prefix?: boolean };

const ACTIONS: Action[] = [
  { label: "B", name: "Bold", before: "**", after: "**" },
  { label: "I", name: "Italic", before: "*", after: "*" },
  { label: "H1", name: "Heading 1", before: "# ", prefix: true },
  { label: "•", name: "Bullet list", before: "- ", prefix: true },
  { label: "❝", name: "Quote", before: "> ", prefix: true },
  { label: "☐", name: "Task", before: "- [ ] ", prefix: true },
  { label: "</>", name: "Code", before: "`", after: "`" },
  { label: "↗", name: "Link", before: "[", after: "](https://)" },
];

/**
 * Markdown actions for the focused textarea, fixed above the on-screen
 * keyboard. visualViewport moves it with the keyboard without resizing the
 * document, so the layout does not jump.
 */
export function MarkdownToolbar() {
  const [visible, setVisible] = useState(false);
  const toolbar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      if ((event.target as HTMLElement | null)?.tagName === "TEXTAREA") setVisible(true);
    };
    const onBlur = () => {
      // Keep the toolbar while a toolbar button takes the pointer; the
      // button prevents its own focus change.
      window.setTimeout(() => {
        if ((document.activeElement as HTMLElement | null)?.tagName !== "TEXTAREA") setVisible(false);
      }, 0);
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    return () => {
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
    };
  }, []);

  useEffect(() => {
    const viewport = window.visualViewport;
    const update = () => {
      const inset = viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
      document.documentElement.style.setProperty("--keyboard-inset", `${inset}px`);
    };
    update();
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    window.addEventListener("resize", update);
    return () => {
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    const field = document.querySelector<HTMLTextAreaElement>("textarea[data-markdown-replacement]");
    field?.scrollIntoView({ block: "nearest" });
  }, [visible]);

  function apply(action: Action) {
    const field = document.querySelector<HTMLTextAreaElement>("textarea[data-markdown-replacement]");
    if (!field) return;
    const start = field.selectionStart;
    const end = field.selectionEnd;
    if (action.prefix) {
      const line = field.value.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
      field.setRangeText(action.before, line, line, "end");
    } else {
      const text = field.value.slice(start, end) || "text";
      field.setRangeText(`${action.before}${text}${action.after ?? ""}`, start, end, "select");
    }
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
  }

  if (!visible) return null;
  return (
    <div className="markdown-toolbar" data-markdown-toolbar role="toolbar" aria-label="Markdown actions" ref={toolbar}>
      {ACTIONS.map((action) => (
        <button key={action.name} type="button" aria-label={action.name} title={action.name}
          onPointerDown={(event) => event.preventDefault()} onClick={() => apply(action)}>
          {action.label}
        </button>
      ))}
    </div>
  );
}
