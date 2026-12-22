import { useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { AgentWorkspace, aiLabel, type AgentProps } from "./agent-dock";
import { AppContextMenu } from "./context-menu";
import { activeDock, dockItems } from "./dock";
import { errorMessage, type NoteHost, type SearchHit } from "./host";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { noteBackTarget, type MobileScreen } from "./mobile-back-target.ts";
import { useSettings } from "./settings";
import { SWIPE_THRESHOLD, sheetRows, stepSheet, tapSheet, type SheetState } from "./sheet-state";

/** A full-screen context view in the phone shell. */
export type MobilePanel = { id: string; label: string; render: (showNote: () => void) => ReactNode };

/**
 * One item of the bottom dock. Home and Agent are built in; the app adds the
 * others (Tasks, and later Inbox and Daily). An item with `visible: false` is
 * not shown, so a host without the feature simply leaves it out.
 */
export type MobileDockItem = {
  id: string;
  label: string;
  icon: IconName;
  visible?: boolean;
  /** A count shown on the item, when above zero. */
  badge?: number;
  /** The screen. `showNote` switches to the open note (after opening one from here). */
  render: (screen: { showNote: () => void }) => ReactNode;
  /** Runs when the item is chosen, for example to reload its data. */
  onSelect?: () => void;
};

/** One entry of the note screen's "more" menu. `checked` makes it a radio choice (Preview, Source). */
export type MobileMenuItem = {
  id: string;
  label: string;
  icon?: IconName;
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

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
/** Where the phone is: a dock tab (list), the open note, or a context panel; `tab` is where back leads from the note. */
type Nav = { view: View; panel: string | null; tab: string };
type SavedView = { pkmMobile?: Partial<Nav> };

const HOME: Nav = { view: "list", panel: null, tab: "home" };

type MobileShellProps = {
  title: string;
  /** The list tab's name: "Objects" in an object notebook, else Explorer. */
  explorerLabel?: string;
  docPath?: string | null;
  home?: MobileDockItem["render"];
  /** Which home surface the header icon opens; only one is shown at a time. */
  onDocumentBack?: () => boolean;
  onDocumentForward?: () => void;
  homeView?: "hearth" | "quick";
  /** Home's explorer. */
  sidebar: ReactNode;
  vault?: ReactNode;
  children: ReactNode;
  /** Sync state, shown on Home and in the note's top pill. */
  topRight?: ReactNode;
  panels?: MobilePanel[];
  /** The chat's view of the app; without it the AI tab explains that it is not connected. */
  agent?: AgentProps;
  /** Dock items besides Home and Agent. */
  dock?: MobileDockItem[];
  /** Entries for the note screen's more menu, before the panels. */
  menu?: MobileMenuItem[];
  /** The note screen's status line (saved, conflict, errors). */
  status?: string;
  /** A floating action on Home (New object); the app supplies the button. */
  fab?: ReactNode;
};

/**
 * The phone shell: a bottom dock (Home, Inbox, Tasks, Daily, Agent) over the
 * top-level screens, the note full screen with a floating top pill and a
 * Markdown toolbar, and context panels, with history entries for each so
 * Android's back button and the browser's history go back to the screen you
 * came from (a panel to its note, a note to the tab that opened it).
 */
export function MobileShell({ title, docPath, sidebar, vault, children, topRight, home, homeView = "hearth", onDocumentBack, onDocumentForward, panels = [], dock = [], menu = [], status, fab, explorerLabel, agent }: MobileShellProps) {
  const { open: openSettings } = useSettings();
  const listLabel = explorerLabel ?? t("workspace.explorer", "Explorer");
  const [nav, setNav] = useState<Nav>(HOME);
  // The latest nav, readable in the same tick as a change (opening a note
  // from a tab fires both the document effect and the tab's own showNote).
  const navRef = useRef<Nav>(HOME);
  const documentBack = useRef(onDocumentBack);
  documentBack.current = onDocumentBack;
  const seenDoc = useRef<string | null>(null);
  // Where an open note came from. A dock tab switch is a history replace, so
  // the entry under the note can be Home even when the note opened from
  // Explorer; the captured origin wins over that stale entry on Back.
  const noteOrigin = useRef<MobileScreen | null>(null);

  function apply(next: Nav) {
    navRef.current = next;
    setNav(next);
  }
  function push(next: Nav) {
    history.pushState({ pkmMobile: next } satisfies SavedView, "");
    apply(next);
  }

  useEffect(() => {
    history.replaceState({ pkmMobile: HOME } satisfies SavedView, "");
    const onPop = (event: PopStateEvent) => {
      const saved = (event.state as SavedView | null)?.pkmMobile;
      const target: Nav = { view: saved?.view ?? "list", panel: saved?.panel ?? null, tab: saved?.tab ?? "home" };
      if (navRef.current.view === "note" && documentBack.current?.()) {
        history.pushState({ pkmMobile: navRef.current } satisfies SavedView, "");
        return;
      }
      const origin = noteOrigin.current;
      if (navRef.current.view === "note" && origin) {
        // Browser and Android Back from a note use the same target as the
        // header button, even if the popped entry is an older Home state.
        noteOrigin.current = null;
        history.replaceState({ pkmMobile: origin } satisfies SavedView, "");
        apply(origin);
        return;
      }
      noteOrigin.current = null;
      apply(target);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (!docPath || docPath === seenDoc.current) return;
    seenDoc.current = docPath;
    const current = navRef.current;
    if (current.view === "note") return;
    noteOrigin.current = noteBackTarget(current);
    const next: Nav = { view: "note", panel: null, tab: current.tab };
    // Opening a note from a panel replaces that panel with the note, so back
    // from the note returns to the list that hosted the panel.
    if (current.view === "panel") {
      history.replaceState({ pkmMobile: next } satisfies SavedView, "");
      apply(next);
    } else if (current.view === "list") push(next);
  }, [docPath]);

  const items = dockItems<MobileDockItem>([
    // The dock's Home tab follows the same choice as the button beside Search:
    // it never names Hearth when Quick access is chosen, and the app still
    // opens the chosen home on load.
    homeView === "hearth"
      ? { id: "home", label: t("workspace.hearth", "Hearth"), icon: "home", render: () => null }
      : { id: "home", label: t("workspace.quick", "Quick access"), icon: "spark", render: () => null },
    ...(home ? [{ id: "files", label: listLabel, icon: explorerLabel ? "objects" as const : "folder" as const, render: () => null }] : []),
    ...dock,
    { id: "agent", label: aiLabel, icon: "chat", render: () => <AgentScreen agent={agent} /> },
  ]);
  const tab = activeDock(items, nav.tab);

  function showNote() {
    const current = navRef.current;
    const next: Nav = { view: "note", panel: null, tab: current.tab };
    if (current.view === "panel") {
      noteOrigin.current = noteBackTarget(current);
      history.replaceState({ pkmMobile: next } satisfies SavedView, "");
      apply(next);
    } else if (current.view !== "note") {
      noteOrigin.current = noteBackTarget(current);
      push(next);
    }
  }
  function showPanel(id: string) {
    const current = navRef.current;
    if (current.view === "panel" && current.panel === id) return;
    push({ view: "panel", panel: id, tab: current.tab });
  }
  function chooseTab(item: MobileDockItem) {
    item.onSelect?.();
    const current = navRef.current;
    if (current.view === "list" && current.tab === item.id) return;
    // Tabs are siblings: switching replaces the entry, so back leaves the
    // app (or the previous screen) instead of walking through every tab.
    const next: Nav = { view: "list", panel: null, tab: item.id };
    history.replaceState({ pkmMobile: next } satisfies SavedView, "");
    apply(next);
  }

  const explorer = tab === (home ? "files" : "home");
  const current = items.find((item) => item.id === tab) ?? items[0];
  const activePanel = panels.find((item) => item.id === nav.panel);
  const back = () => {
    if (navRef.current.view === "note" && onDocumentBack?.()) return;
    const origin = noteOrigin.current;
    if (navRef.current.view === "note" && origin) {
      // The header button and Android/browser Back agree: leave the note on
      // the screen it was opened from, never on the Home default. Replacing
      // the note entry keeps the next Back consistent with this one.
      noteOrigin.current = null;
      history.replaceState({ pkmMobile: origin } satisfies SavedView, "");
      apply(origin);
      return;
    }
    history.back();
  };

  return (
    <div className="app phone-shell">
      {nav.view === "panel" && (
        <header className="phone-top">
          <button type="button" className="phone-icon" aria-label="Back" onClick={back}>
            <Icon name="chevron" className="back-icon" />
          </button>
          <div className="phone-title" title={activePanel?.label}>{activePanel?.label ?? "Frostflake"}</div>
        </header>
      )}
      <div className="phone-main">
        {nav.view === "list" && explorer && (
          <nav className="phone-list" aria-label="Notes"
            onClick={(event) => {
              const target = event.target as HTMLElement;
              const opened = target.closest<HTMLButtonElement>("button[data-open-path]");
              if (opened?.dataset.openPath === docPath) showNote();
            }}>
            <header className="phone-home">
              <div className="phone-vault"><h1>{listLabel}</h1>{vault}</div>
              <div className="phone-actions">
                {homeView === "hearth" && panels.some(({ id }) => id === "hearth")
                  ? <button type="button" className="phone-icon"
                    aria-label={t("workspace.hearth", "Hearth")} onClick={() => showPanel("hearth")}><Icon name="home" /></button>
                  : homeView === "quick" && panels.some(({ id }) => id === "quick") && <button type="button" className="phone-icon"
                    aria-label={t("workspace.quick", "Quick access")} onClick={() => showPanel("quick")}><Icon name="spark" /></button>}
                <button type="button" className="phone-icon" aria-label={t("search.submit", "Search")} onClick={() => showPanel("search")}>
                  <Icon name="search" />
                </button>
                <button type="button" className="phone-icon" aria-label={t("settings.title", "Settings")} onClick={() => openSettings()}>
                  <Icon name="gear" />
                </button>
              </div>
            </header>
            {topRight && <div className="phone-sync">{topRight}</div>}
            {sidebar}
          </nav>
        )}
        {nav.view === "list" && !explorer && (
          <section className="phone-tab" aria-label={current.label}>
            {tab === "home" && home ? home({ showNote }) : current.render({ showNote })}
          </section>
        )}
        {nav.view === "note" && (
          <main className="phone-doc">
            <div className="phone-pill">
              <button type="button" className="phone-icon" aria-label="Back" onClick={back}>
                <Icon name="chevron" className="back-icon" />
              </button>
              {onDocumentForward && <button type="button" className="phone-icon" aria-label={t("workspace.forward", "Forward")}
                onClick={onDocumentForward}><Icon name="chevron" /></button>}
              <div className="phone-title" title={title}>{title}</div>
              {topRight}
              <PillMenu items={[
                ...menu,
                ...panels.map((panel): MobileMenuItem => ({
                  id: `panel:${panel.id}`, label: panel.label,
                  icon: panel.id === "search" ? "search" : panel.id === "sync" ? "sync" : "sidebar",
                  onSelect: () => showPanel(panel.id),
                })),
              ]} />
            </div>
            {status && <p className="status phone-status" role="status">{status}</p>}
            <div className="doc-scroll"><div className="doc-inner">{children}</div></div>
            <MarkdownToolbar />
          </main>
        )}
        {nav.view === "panel" && (
          <section className="phone-panel" aria-label={activePanel?.label ?? "Panel"}>
            {activePanel ? activePanel.render(showNote) : <p className="instruction">No panel is open.</p>}
          </section>
        )}
      </div>
      {nav.view === "list" && explorer && fab}
      {nav.view === "list" && items.length > 1 && (
        <nav className="phone-dock" aria-label="Main">
          {items.map((item) => (
            <button key={item.id} type="button" aria-current={item.id === tab ? "page" : undefined}
              onClick={() => chooseTab(item)}>
              <Icon name={item.icon} />
              <span>{item.label}</span>
              {!!item.badge && <em className="badge" aria-label={`${item.badge} new`}>{item.badge}</em>}
            </button>
          ))}
        </nav>
      )}
      <AppContextMenu />
    </div>
  );
}

function AgentScreen({ agent }: { agent?: AgentProps }) {
  return (
    <div className="phone-agent">
      {agent ? <AgentWorkspace phone {...agent} /> : <p className="ai-empty">{t("ai.notConnected", "Not connected")}</p>}
    </div>
  );
}

/** The more menu of the note's top pill: a popup of actions, closed by choosing, Escape, or a tap outside. */
function PillMenu({ items }: { items: MobileMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus();
    const outside = (event: globalThis.PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function keys(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const all = Array.from(box.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []);
    const at = all.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    event.preventDefault();
    all[(at + step + all.length) % all.length]?.focus();
  }

  return (
    <div className="phone-menu" ref={box} onKeyDown={keys}>
      <button type="button" ref={trigger} className="phone-icon" aria-label="More" aria-haspopup="menu"
        aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        <Icon name="dots" className="dots-icon" />
      </button>
      {open && (
        <div className="phone-menu-list" role="menu" id={id} aria-label="More">
          {items.map((item) => (
            <button key={item.id} type="button" role={item.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={item.checked} disabled={item.disabled}
              onClick={() => { setOpen(false); item.onSelect(); }}>
              {item.icon ? <Icon name={item.icon} /> : <span className="menu-gap" aria-hidden="true" />}
              <span>{item.label}</span>
              {item.checked && <Icon name="check" className="menu-check" />}
            </button>
          ))}
        </div>
      )}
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
                <small title={path}>{path.split("/").slice(0, -1).join("/")}</small>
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
                <small title={hit.path}>{hit.path}</small>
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

const BOLD: Action = { label: "B", name: "Bold", before: "**", after: "**" };
const ITALIC: Action = { label: "I", name: "Italic", before: "*", after: "*" };
const HEADING: Action = { label: "H1", name: "Heading 1", before: "# ", prefix: true };
const BULLET: Action = { label: "•", name: "Bullet list", before: "- ", prefix: true };
const QUOTE: Action = { label: "❝", name: "Quote", before: "> ", prefix: true };
const TASK: Action = { label: "☐", name: "Task", before: "- [ ] ", prefix: true };
const CODE: Action = { label: "</>", name: "Code", before: "`", after: "`" };
const LINK: Action = { label: "↗", name: "Link", before: "[", after: "](https://)" };

/**
 * The toolbar's actions in rows: the compact state shows the first row, the
 * half state adds the second, the full state shows every action in a grid
 * with its name. More tools go on the end of a row or in a new row.
 */
const TOOL_ROWS: readonly (readonly Action[])[] = [
  [BOLD, ITALIC, HEADING, BULLET, TASK],
  [QUOTE, CODE, LINK],
];

const HANDLE_LABEL: Record<SheetState, string> = {
  compact: "Show more tools",
  half: "Show all tools",
  full: "Show fewer tools",
};

/**
 * Markdown actions for the focused textarea, fixed above the on-screen
 * keyboard. visualViewport moves it with the keyboard without resizing the
 * document, so the layout does not jump. It has three states (see
 * sheet-state.ts): swipe up or press the handle to open it, swipe down to
 * step back.
 */
export function MarkdownToolbar() {
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<SheetState>("compact");
  const toolbar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number } | null>(null);
  const swiped = useRef(false);
  const rowsId = useId();

  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && event.target.matches("textarea[data-markdown-source]")) setVisible(true);
    };
    const onBlur = () => {
      // Keep the toolbar while a toolbar button takes the pointer (the
      // button prevents its own focus change) or the keyboard (the handle
      // and the tools are reachable with Tab).
      window.setTimeout(() => {
        const active = document.activeElement as HTMLElement | null;
        if (!active?.matches("textarea[data-markdown-source]") && !toolbar.current?.contains(active)) setVisible(false);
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

  // The toolbar's height, so the field above it can leave room as it grows.
  useLayoutEffect(() => {
    const node = toolbar.current;
    const root = document.documentElement;
    if (!visible || !node) {
      root.style.removeProperty("--toolbar-h");
      return;
    }
    const measure = () => root.style.setProperty("--toolbar-h", `${node.offsetHeight}px`);
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    return () => {
      observer?.disconnect();
      root.style.removeProperty("--toolbar-h");
    };
  }, [visible, state]);

  useEffect(() => {
    if (!visible) return;
    const field = document.querySelector<HTMLTextAreaElement>("textarea[data-markdown-source]");
    field?.scrollIntoView({ block: "nearest" });
  }, [visible]);

  function apply(action: Action) {
    const field = document.querySelector<HTMLTextAreaElement>("textarea[data-markdown-source]");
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

  // A vertical drag of at least the threshold moves one state; the click
  // that follows such a drag on a button is swallowed.
  function down(event: PointerEvent) {
    swiped.current = false;
    drag.current = { y: event.clientY };
  }
  function move(event: PointerEvent) {
    if (!drag.current) return;
    const delta = event.clientY - drag.current.y;
    if (Math.abs(delta) < SWIPE_THRESHOLD) return;
    drag.current = null;
    swiped.current = true;
    setState((now) => stepSheet(now, delta));
  }
  const end = () => { drag.current = null; };

  if (!visible) return null;
  const rows = sheetRows(state, TOOL_ROWS);
  return (
    <div className="markdown-toolbar" data-markdown-toolbar data-state={state} role="toolbar"
      aria-label="Markdown actions" ref={toolbar}
      onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
      onClickCapture={(event) => {
        if (!swiped.current) return;
        swiped.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}>
      <button type="button" className="tool-handle" aria-label={HANDLE_LABEL[state]} title={HANDLE_LABEL[state]}
        aria-expanded={state !== "compact"} aria-controls={rowsId}
        onPointerDown={(event) => event.preventDefault()} onClick={() => setState(tapSheet(state))}>
        <i aria-hidden="true" />
      </button>
      <div className="tool-rows" id={rowsId}>
        {rows.map((row, at) => (
          <div className="tool-row" key={at}>
            {row.map((action) => (
              <button key={action.name} type="button" aria-label={action.name} title={action.name}
                onPointerDown={(event) => event.preventDefault()} onClick={() => apply(action)}>
                <b aria-hidden="true">{action.label}</b>
                {state === "full" && <small aria-hidden="true">{action.name}</small>}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}