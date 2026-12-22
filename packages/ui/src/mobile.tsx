import { useEffect, useRef, useState, type ReactNode } from "react";
import { AgentSheetBody, AgentWorkspace, aiLabel, useAiAnswers, type AgentProps } from "./agent-dock";
import { onOpenAi, onOpenAiBeside } from "./ai-open";
import { useAiVisible } from "./ai-view";
import { onHearthCard } from "./hearth-pending";
import { AppContextMenu } from "./context-menu";
import { activeDock, splitDock } from "./dock";
import { writePhoneHome, type HomeView } from "./home-choice";
import { SIDE_ITEMS, useGlideList } from "./use-glide-list";
import { t } from "./i18n";
import { Icon, type IconName } from "./icons";
import { noteBackTarget, type MobileScreen } from "./mobile-back-target.ts";
import { phoneHistory } from "./phone-history.ts";
import { PhoneTiles, type HomeParts } from "./phone-home";
import { PhoneSheet, SheetMenu, type SheetItem } from "./phone-sheet";
import { PhoneTools, hideKeyboard, useFieldFocus, useKeyboardInset, type PhoneTool } from "./phone-tools";
import { useSettings } from "./settings";
import { listEdit, wrapEdit, type TextEdit } from "./source-tools-model.ts";

export { MobileSearch } from "./phone-search";

/** A full-screen context view in the phone shell. */
export type MobilePanel = { id: string; label: string; render: (showNote: () => void, back: () => void) => ReactNode };

/**
 * One top-level screen. Home, the explorer and AI are built in; the app adds the
 * others (Tasks, Daily, Inbox, Graph). dock.ts decides which are in the dock and
 * which are tiles on Home. An item with `visible: false` is not shown, so a
 * host without the feature simply leaves it out.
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

/** One entry of the note screen's "more" sheet. `checked` makes it a radio choice (Preview, Source). */
export type MobileMenuItem = SheetItem;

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
const saved = (nav: Nav): SavedView => ({ pkmMobile: nav });

/** What the app hands the phone shell for its one-hand controls. */
export type PhoneApp = {
  /** The dock's add button: quick capture, or the things to create; absent in a read-only vault. */
  add?: () => void;
  /** The home page shown, and whether Hearth can be chosen at all. */
  home: HomeView;
  hearthAvailable: boolean;
  /** Pinned notes: on Quick access, or above the explorer while Hearth is home. */
  pinned?: ReactNode;
  /** The open file's "Links & info", with the number of notes linking here. */
  links?: { open: () => void; count: ReactNode };
  /** The page shows its own title, so the top line names it only once that title has scrolled away. */
  ownTitle?: boolean;
  /** What the explorer's menu can add, besides Settings. */
  explorerMenu?: SheetItem[];
  /** Opens the camera for the Source view and hands its photo to `insert`; absent without a native camera. */
  sourcePhoto?: (insert: (text: string) => Promise<boolean>) => void;
  /** On a type's list: creates one more of that type. */
  create?: { label: string; run: () => void };
};

type MobileShellProps = {
  title: string;
  /** The list tab's name: "Objects" in an object notebook, else Explorer. */
  explorerLabel?: string;
  docPath?: string | null;
  home: (parts: HomeParts) => ReactNode;
  phone: PhoneApp;
  /** Steps back in the open tab's own history; false when it has none. */
  onDocumentBack?: () => boolean;
  onDocumentForward?: () => void;
  /** The explorer. */
  sidebar: ReactNode;
  children: ReactNode;
  /** Sync state, shown in the note's top line. */
  topRight?: ReactNode;
  panels?: MobilePanel[];
  /** The chat's view of the app; without it the AI screen explains that it is not connected. */
  agent?: AgentProps;
  /** Screens besides Home, the explorer and AI. */
  dock?: MobileDockItem[];
  /** The actions of the open note. */
  menu?: MobileMenuItem[];
  /** The note screen's status line (saved, conflict, errors). */
  status?: string;
};

type OpenSheet = "home" | "homePage" | "explorer" | "note" | "ai" | null;

/**
 * The phone shell, made for one hand: a bottom dock (Home, Explorer, add,
 * Tasks, Daily) under the top-level screens, a bottom bar on the note, and
 * bottom sheets for every menu. Each screen has a history entry, so Android's
 * back closes the keyboard, then a sheet, then goes to the previous note, the
 * screen the note was opened from, Home, and out of the app.
 */
export function MobileShell({ title, docPath, sidebar, children, topRight, home, phone, onDocumentBack, onDocumentForward,
  panels = [], dock = [], menu = [], status, explorerLabel, agent }: MobileShellProps) {
  const glide = useGlideList(SIDE_ITEMS);
  const { open: openSettings } = useSettings();
  const aiReady = useAiAnswers(agent?.host);
  const aiVisible = useAiVisible(agent?.host);
  const listLabel = explorerLabel ?? t("workspace.explorer", "Explorer");
  const [nav, setNav] = useState<Nav>(HOME);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [scrolled, setScrolled] = useState(false);
  useKeyboardInset();
  // The latest nav, readable in the same tick as a change (opening a note
  // from a tab fires both the document effect and the tab's own showNote).
  const navRef = useRef<Nav>(HOME);
  const documentBack = useRef(onDocumentBack);
  documentBack.current = onDocumentBack;
  const seenDoc = useRef<string | null>(null);
  // Where an open note came from; Back leads there whatever entry is under it.
  const noteOrigin = useRef<MobileScreen | null>(null);
  // The panel was opened over a note, so choosing a note in it goes back to that screen.
  const overNote = useRef(false);

  function apply(next: Nav) {
    navRef.current = next;
    setNav(next);
  }
  function push(next: Nav) {
    phoneHistory().push(saved(next));
    apply(next);
  }

  useEffect(() => {
    const detach = phoneHistory().attach(saved(HOME));
    const onPop = (event: PopStateEvent) => {
      // A bottom sheet closes first, and leaves the screen as it is.
      if (phoneHistory().handled()) return;
      const state = (event.state as SavedView | null)?.pkmMobile;
      const target: Nav = { view: state?.view ?? "list", panel: state?.panel ?? null, tab: state?.tab ?? "home" };
      if (navRef.current.view === "note" && documentBack.current?.()) {
        phoneHistory().push(saved(navRef.current));
        return;
      }
      const origin = noteOrigin.current;
      if (navRef.current.view === "note" && origin) {
        noteOrigin.current = null;
        phoneHistory().replace(saved(origin));
        apply(origin);
        return;
      }
      if (target.view !== "note") noteOrigin.current = null;
      phoneHistory().replace(saved(target));
      apply(target);
    };
    window.addEventListener("popstate", onPop);
    return () => { window.removeEventListener("popstate", onPop); detach(); };
  }, []);

  function toNote() {
    const current = navRef.current;
    if (current.view === "note") return;
    const next: Nav = { view: "note", panel: null, tab: current.tab };
    if (current.view === "panel" && overNote.current) {
      // The note's own entry is right under the panel.
      phoneHistory().drop(saved(next));
      apply(next);
      return;
    }
    noteOrigin.current = noteBackTarget(current);
    // A panel gives its entry to the note, so back returns to the list that hosted it.
    if (current.view === "panel") { phoneHistory().replace(saved(next)); apply(next); }
    else push(next);
  }
  useEffect(() => {
    if (!docPath || docPath === seenDoc.current) return;
    seenDoc.current = docPath;
    toNote();
  }, [docPath]);
  useEffect(() => setScrolled(false), [docPath, nav.view]);
  // A sheet belongs to the screen it was opened on.
  useEffect(() => setSheet(null), [docPath, nav.view, nav.tab, nav.panel]);

  const { dock: docked, tiles } = splitDock<MobileDockItem>([
    { id: "home", label: t("workspace.home", "Home"), icon: "home", render: () => null },
    { id: "files", label: listLabel, icon: explorerLabel ? "objects" : "folder", render: () => null },
    ...dock,
    ...(aiVisible || nav.tab === "agent" ? [{ id: "agent", label: aiLabel, icon: "chat" as const, render: () => <AgentScreen agent={agent} /> }] : []),
  ]);
  const items = [...docked, ...tiles];
  const tab = activeDock(items, nav.tab);
  // A screen opened from a tile belongs to Home.
  const dockTab = docked.some((item) => item.id === tab) ? tab : "home";

  function showPanel(id: string) {
    const current = navRef.current;
    if (current.view === "panel" && current.panel === id) return;
    overNote.current = current.view === "note";
    push({ view: "panel", panel: id, tab: current.tab });
  }
  function chooseTab(id: string) {
    items.find((item) => item.id === id)?.onSelect?.();
    const current = navRef.current;
    if (current.view === "list" && current.tab === id) return;
    const next: Nav = { view: "list", panel: null, tab: id };
    if (id === "home") {
      // Home is the entry under every other tab: step back to it.
      phoneHistory().drop(saved(next));
      phoneHistory().replace(saved(next));
      apply(next);
    } else if (current.view === "list" && current.tab !== "home") {
      // Tabs are siblings: back from any of them leads Home, not through all of them.
      phoneHistory().replace(saved(next));
      apply(next);
    } else push(next);
  }
  const go = useRef(chooseTab);
  go.current = chooseTab;
  useEffect(() => {
    const stops = [
      onOpenAi((target) => { if (!target.skill) { setSheet(null); go.current("agent"); } }),
      onOpenAiBeside(() => { if (navRef.current.view === "note") setSheet("ai"); else go.current("agent"); }),
      onHearthCard(() => { setSheet(null); go.current("home"); }),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);
  const back = () => {
    if (navRef.current.view === "note" && onDocumentBack?.()) return;
    window.history.back();
  };

  const current = items.find((item) => item.id === tab) ?? items[0];
  const activePanel = panels.find((item) => item.id === nav.panel);
  const closeSheet = () => setSheet(null);
  const settingsItem: SheetItem = { id: "settings", label: t("settings.title", "Settings"), icon: "gear",
    // After the sheet has closed, so closing Settings gives focus back to the More button.
    onSelect: () => { window.setTimeout(() => openSettings(), 0); } };
  const homeSheet: SheetItem[] = [
    settingsItem,
    ...(phone.hearthAvailable ? [{ id: "home-page", label: t("hearth.settings.home", "Home page"), icon: "home" as const,
      hint: phone.home === "hearth" ? t("workspace.hearth", "Hearth") : t("workspace.quick", "Quick access"),
      onSelect: () => { window.setTimeout(() => setSheet("homePage"), 0); } }] : []),
    ...panels.filter(({ id }) => id !== "search").map((panel): SheetItem => ({
      id: `panel:${panel.id}`, label: panel.label, icon: panel.id === "sync" ? "sync" : panel.id === "trash" ? "trash" : "sidebar",
      onSelect: () => showPanel(panel.id),
    })),
  ];
  const explorerSheet: SheetItem[] = [
    // The tree does the adding, so these need it on screen (not Tags or Databases).
    ...(sheet === "explorer" && document.querySelector("[data-explorer-caps]") ? phone.explorerMenu ?? [] : []),
    ...(explorerLabel ? [{ id: "types", label: t("objects.manageTypes", "Manage types"), icon: "objects" as const, onSelect: () => openSettings("objects") }] : []),
    settingsItem,
  ];
  const noteSheet: SheetItem[] = [
    ...menu.filter(({ id }) => id !== "links-info"),
    { id: "search", label: t("search.submit", "Search"), icon: "search", onSelect: () => showPanel("search") },
    ...(onDocumentForward ? [{ id: "forward", label: t("workspace.forward", "Forward"), icon: "chevron" as const, onSelect: onDocumentForward }] : []),
  ];
  const more = (which: Exclude<OpenSheet, null>) => (
    <button type="button" className="phone-icon" aria-label={t("common.more", "More")} aria-haspopup="menu" aria-expanded={sheet === which}
      onClick={() => setSheet(which)}><Icon name="dots" className="dots-icon" /></button>
  );
  const parts: HomeParts = {
    showNote: toNote, menu: more("home"), pinned: phone.pinned,
    tiles: <PhoneTiles tiles={tiles} onChoose={chooseTab} />,
  };
  const find = <button type="button" className="phone-find" onClick={() => showPanel("search")}>
    <Icon name="search" />{t("phone.find", "Find a note")}</button>;
  const addButton = <button type="button" className="phone-add" aria-label={t("phone.add", "Add")} aria-haspopup="dialog" disabled={!phone.add} onClick={phone.add}>
    <Icon name="plus" /></button>;

  return (
    <div className="app phone-shell" data-view={nav.view}>
      {nav.view === "panel" && nav.panel !== "search" && (
        <header className="phone-top">
          <button type="button" className="phone-icon" aria-label={t("workspace.back", "Back")} onClick={back}>
            <Icon name="chevron" className="back-icon" />
          </button>
          <div className="phone-title" title={activePanel?.label}>{activePanel?.label ?? t("app.name", "Frostflake")}</div>
        </header>
      )}
      <div className="phone-main">
        {nav.view === "list" && tab === "files" && (
          <nav className="phone-list" ref={glide} aria-label={t("phone.notes", "Notes")}
            onClick={(event) => {
              const opened = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-open-path]");
              if (opened?.dataset.openPath === docPath) toNote();
            }}>
            <header className="phone-home">
              <h1>{listLabel}</h1>
              <div className="phone-actions">
                <button type="button" className="phone-icon" aria-label={t("search.submit", "Search")} onClick={() => showPanel("search")}>
                  <Icon name="search" />
                </button>
                {more("explorer")}
              </div>
            </header>
            {phone.home === "hearth" && phone.pinned}
            {sidebar}
          </nav>
        )}
        {nav.view === "list" && tab !== "files" && (
          <section className="phone-tab" ref={glide} data-tab={tab} aria-label={current.label}>
            {tab === "home" ? home(parts) : current.render({ showNote: toNote })}
          </section>
        )}
        {nav.view === "note" && (
          <main className="phone-doc">
            <div className="phone-line" data-title={!phone.ownTitle || scrolled || undefined}>
              <div className="phone-title" title={title}>{title}</div>
              {status && <p className="status phone-status" role="status">{status}</p>}
              {topRight}
            </div>
            <div className="doc-scroll" onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 56)}><div className="doc-inner">{children}</div></div>
            <MarkdownToolbar onPhoto={phone.sourcePhoto} />
            {phone.create && <div className="phone-above"><button type="button" className="phone-find phone-create" onClick={phone.create.run}>
              <Icon name="plus" />{phone.create.label}</button></div>}
            <div className="phone-pill phone-bar" role="group" aria-label={t("phone.noteBar", "Note")}>
              <button type="button" className="phone-icon" aria-label={t("workspace.back", "Back")} onClick={back}>
                <Icon name="chevron" className="back-icon" /><span>{t("workspace.back", "Back")}</span></button>
              {aiReady
                ? <button type="button" className="phone-icon" aria-label={aiLabel} aria-haspopup="dialog" onClick={() => setSheet("ai")}>
                  <Icon name="chat" /><span>{aiLabel}</span></button>
                : <button type="button" className="phone-icon" aria-label={t("search.submit", "Search")} onClick={() => showPanel("search")}>
                  <Icon name="search" /><span>{t("search.submit", "Search")}</span></button>}
              {addButton}
              <button type="button" className="phone-icon" aria-label={t("phone.links", "Links")} aria-haspopup="dialog" disabled={!phone.links} onClick={phone.links?.open}>
                <Icon name="link" /><span>{t("phone.links", "Links")}{phone.links?.count}</span></button>
              <button type="button" className="phone-icon" aria-label={t("common.more", "More")} aria-haspopup="menu" aria-expanded={sheet === "note"}
                onClick={() => setSheet("note")}><Icon name="dots" className="dots-icon" /><span>{t("common.more", "More")}</span></button>
            </div>
          </main>
        )}
        {nav.view === "panel" && (
          <section className={nav.panel === "search" ? "phone-panel phone-search" : "phone-panel"} aria-label={activePanel?.label ?? t("phone.panel", "Panel")}>
            {activePanel ? activePanel.render(toNote, back) : <p className="instruction">{t("phone.noPanel", "No panel is open.")}</p>}
          </section>
        )}
      </div>
      {nav.view === "list" && <div className="phone-foot">
        {tab === "home" && find}
        <nav className="phone-dock" aria-label={t("phone.main", "Main")}>
          {docked.map((item, at) => [
            at === 2 && <span key="add" className="phone-add-slot">{addButton}</span>,
            <button key={item.id} type="button" aria-current={item.id === dockTab ? "page" : undefined} onClick={() => chooseTab(item.id)}>
              <Icon name={item.icon} />
              <span>{item.label}</span>
              {!!item.badge && <em className="badge" aria-label={t("phone.badge", "{count} new", { count: item.badge })}>{item.badge}</em>}
            </button>,
          ])}
        </nav>
      </div>}
      {sheet === "home" && <SheetMenu label={t("common.more", "More")} items={homeSheet} onClose={closeSheet} />}
      {sheet === "homePage" && <SheetMenu title={t("phone.homePage", "Home page on the phone")} onClose={closeSheet} items={[
        { id: "quick", label: t("workspace.quick", "Quick access"), icon: "spark", checked: phone.home === "quick", onSelect: () => writePhoneHome("quick") },
        { id: "hearth", label: t("workspace.hearth", "Hearth"), icon: "home", checked: phone.home === "hearth", onSelect: () => writePhoneHome("hearth") },
      ]} />}
      {sheet === "explorer" && <SheetMenu label={t("common.more", "More")} items={explorerSheet} onClose={closeSheet} />}
      {sheet === "note" && <SheetMenu title={title} label={t("common.more", "More")} items={noteSheet} onClose={closeSheet} />}
      {sheet === "ai" && agent && <PhoneSheet title={aiLabel} className="agent-dock-sheet" onClose={closeSheet} actions={
        <button type="button" className="link" onClick={() => { closeSheet(); chooseTab("agent"); }}>{t("ai.fullScreen", "Full screen")}</button>}>
        <AgentSheetBody {...agent} onOpen={(path) => { closeSheet(); agent.onOpen(path); }} />
      </PhoneSheet>}
      <AppContextMenu agent={agent} />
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

const sourceField = () => document.querySelector<HTMLTextAreaElement>("textarea[data-markdown-source]");

/** Writes one change through the browser's own editing, so Undo takes it back; React sees it as typing. */
function writeSource(plan: (value: string, start: number, end: number) => TextEdit) {
  const field = sourceField();
  if (!field || field.readOnly) return;
  const edit = plan(field.value, field.selectionStart, field.selectionEnd);
  field.focus();
  field.setSelectionRange(edit.from, edit.to);
  if (!document.execCommand(edit.text ? "insertText" : "delete", false, edit.text)) {
    field.setRangeText(edit.text, edit.from, edit.to, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  field.setSelectionRange(edit.start, edit.end);
}
const wrap = (before: string, after = before) => () => writeSource((value, start, end) => wrapEdit(value, start, end, before, after));
const list = (kind: Parameters<typeof listEdit>[3]) => () => writeSource((value, start, end) => listEdit(value, start, end, kind));
const history = (command: "undo" | "redo") => () => { sourceField()?.focus(); document.execCommand(command); };
/** Remembers the field and the caret now, for text that comes later. Answers whether the text is in the saved note. */
function insertIntoSource(): (text: string) => Promise<boolean> {
  const field = sourceField();
  const [from, to] = [field?.selectionStart ?? 0, field?.selectionEnd ?? 0];
  return async (text) => {
    if (!field?.isConnected || field.readOnly || sourceField() !== field) return false;
    writeSource(() => ({ from, to, text, start: from + text.length, end: from + text.length }));
    // The field says "clean" once the note with this text is written.
    for (let waited = 0; waited < 10_000 && field.isConnected; waited += 100) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
      if (field.dataset.state === "clean") return field.value.includes(text);
    }
    return false;
  };
}
const glyph = (name: IconName, className?: string) => <Icon name={name} className={className} />;

const SOURCE_TOOLS: readonly (readonly PhoneTool[])[] = [
  [
    { id: "heading", name: t("block.heading1", "Heading 1"), label: "H1", run: list("heading") },
    { id: "strong", name: t("format.bold", "Bold"), label: glyph("bold"), run: wrap("**") },
    { id: "task", name: t("block.task", "Task"), label: glyph("tasks"), run: list("task") },
    { id: "list", name: t("block.bullets", "Bulleted list"), label: glyph("list"), run: list("bullet") },
    { id: "link", name: t("format.link", "Link"), label: glyph("link"), run: wrap("[", "](https://)") },
    { id: "undo", name: t("format.undo", "Undo"), label: glyph("undo"), run: history("undo") },
    { id: "keyboard", name: t("tools.hideKeyboard", "Hide keyboard"), label: glyph("keyboard"), run: hideKeyboard },
  ],
  [
    { id: "em", name: t("format.italic", "Italic"), label: glyph("italic"), run: wrap("*") },
    { id: "del", name: t("format.strike", "Strikethrough"), label: glyph("strike"), run: wrap("~~") },
    { id: "code", name: t("format.inlineCode", "Inline code"), label: glyph("code"), run: wrap("`") },
    { id: "quote", name: t("block.quote", "Quote"), label: glyph("panel"), run: list("quote") },
    { id: "outdent", name: t("format.outdent", "Outdent"), label: glyph("chevron", "back-icon"), run: list("outdent") },
    { id: "indent", name: t("format.indent", "Indent"), label: glyph("chevron"), run: list("indent") },
    { id: "redo", name: t("format.redo", "Redo"), label: glyph("redo"), run: history("redo") },
  ],
];

/** The same toolbar for the Source view: Markdown actions for the source field, on the keyboard. */
export function MarkdownToolbar({ onPhoto }: { onPhoto?: (insert: (text: string) => Promise<boolean>) => void }) {
  const visible = useFieldFocus((element) => element.matches("textarea[data-markdown-source]:not([readonly])"));
  return visible ? <PhoneTools source label={t("tools.markdown", "Markdown actions")} rows={!onPhoto ? SOURCE_TOOLS : [SOURCE_TOOLS[0], [...SOURCE_TOOLS[1],
    { id: "photo", name: t("format.photo", "Take a photo"), label: glyph("camera"), run: () => onPhoto(insertIntoSource()) }]]} /> : null;
}
