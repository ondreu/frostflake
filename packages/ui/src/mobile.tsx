import { badgeText } from "./tasks-model.ts";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AgentSheetBody, AgentWorkspace, aiLabel, useAiAnswers, type AgentProps } from "./agent-dock";
import { onOpenAi, onOpenAiBeside } from "./ai-open";
import { useAiVisible, useAttention } from "./ai-view";
import { onHearthCard } from "./hearth-pending";
import { AppContextMenu } from "./context-menu";
import { activeDock, splitDock } from "./dock";
import { writePhoneHome, type HomeView } from "./home-choice";
import { SIDE_ITEMS, useGlideList } from "./use-glide-list";
import { t } from "./i18n";
import { keepScroll } from "./keep-scroll";
import { Icon, type IconName } from "./icons";
import { phoneHistory, screenOf } from "./phone-history.ts";
import { HOME, opened, toNote as noteMove, type MobileScreen, type Seen } from "./phone-way.ts";
import { PhoneTiles, type HomeParts } from "./phone-home";
import { PhoneSheet, SheetMenu, type SheetItem } from "./phone-sheet";
import { TabsButton, TabsSheet, type PhoneTabs } from "./phone-tabs";
import { openTabs } from "./phone-tabs-model.ts";
import { PhoneTools, hideKeyboard, useFieldFocus, useKeyboardInset, type PhoneTool } from "./phone-tools";
import { useSettings } from "./settings";
import { listEdit, wrapEdit, type TextEdit } from "./source-tools-model.ts";
import type { Tab } from "./workspace-navigation";

export { MobileSearch } from "./phone-search";

/** A full-screen context view in the phone shell. */
export type MobilePanel = { id: string; label: string; render: (showNote: (path?: string) => void, back: () => void) => ReactNode };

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
  /** What the number says to a screen reader; "{count} new" without it. */
  badgeLabel?: string;
  /** The screen. `showNote` switches to the open note; given the path that is being opened, only if it is open already. */
  render: (screen: { showNote: (path?: string) => void }) => ReactNode;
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

/** Where the phone is: a dock tab (list), the open note, or a context panel. */
type Nav = MobileScreen;
type SavedView = { pkmMobile?: Partial<Nav> };

const saved = (nav: Nav): SavedView => ({ pkmMobile: nav });

/** What the app hands the phone shell for its one-hand controls. */
export type PhoneApp = {
  /** The open notes; switching between them is the workspace's own. */
  tabs?: PhoneTabs;
  /** What was opened last, a new object each time: opening the note that is open already must show it too. */
  asked?: { path: string } | null;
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
  /** Offers the other vaults. */
  vaults?: () => void;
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
  /** The tab the open document is in and its step in that tab's history: a rename keeps both. */
  docPlace?: string;
  /** Opens a document the person has been on before; false when it cannot yet. */
  onDocumentReturn?: (path: string) => boolean;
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

type OpenSheet = "home" | "homePage" | "explorer" | "note" | "ai" | "tabs" | null;

/**
 * The phone shell, made for one hand: a bottom dock (Home, Explorer, add,
 * Tasks, Daily) under the top-level screens, a bottom bar on the note, and
 * bottom sheets for every menu. Each screen has a history entry, so Android's
 * back closes the keyboard, then a sheet, then goes through the screens the way
 * they came, to Home, and from there out of the app.
 */
export function MobileShell({ title, docPath, sidebar, children, topRight, home, phone, docPlace = "", onDocumentReturn, onDocumentForward,
  panels = [], dock = [], menu = [], status, explorerLabel, agent }: MobileShellProps) {
  const glide = useGlideList(SIDE_ITEMS);
  const { open: openSettings } = useSettings();
  const aiReady = useAiAnswers(agent?.host);
  const aiVisible = useAiVisible(agent?.host);
  const aiAttention = useAttention(agent?.host);
  const listLabel = explorerLabel ?? t("workspace.explorer", "Explorer");
  const [nav, setNav] = useState<Nav>(HOME);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [scrolled, setScrolled] = useState(false);
  useKeyboardInset();
  // The latest nav, readable in the same tick as a change (opening a note
  // from a tab fires both the document effect and the tab's own showNote).
  const navRef = useRef<Nav>(HOME);
  const seen = useRef<Seen>({ path: null, place: "", closed: false });
  const doc = useRef(docPath);
  doc.current = docPath;
  // The note Back is on its way to: it opens a moment after the screen has changed.
  const wanted = useRef<{ path: string; asked: boolean } | null>(null);
  const loading = useRef<string | null>(null);
  // Notes renamed since a screen was left, by the path that screen still has.
  const renamed = useRef(new Map<string, string>());
  // The note a panel was opened over; choosing that same note goes back to it.
  const under = useRef<string | undefined>(undefined);
  /** The note of each screen under this one, by depth. */
  const trail = useRef<(string | undefined)[]>([]);
  /** The document whose tab is being closed: the one that comes in its place is no step forward. */
  const closing = useRef<string | null>(null);
  const keepSheet = useRef(false);
  const answered = useRef(phone.asked);
  /** The note that is open already and was chosen in the list: it shows at once, and the editor says so a moment later. */
  const shown = useRef<{ path: string; at: number } | null>(null);

  const scroller = useRef<HTMLDivElement>(null);
  /** Where each document was left; Back returns there. */
  const offsets = useRef(new Map<string, number>());
  const inNote = nav.view === "note";
  const place = useRef({ path: docPath, inNote });
  useLayoutEffect(() => {
    const before = place.current;
    place.current = { path: docPath, inNote };
    const box = scroller.current;
    const returned = before.path === docPath ? inNote && !before.inNote : loading.current === docPath;
    if (!box || !docPath || !returned) return;
    return keepScroll(box, offsets.current.get(docPath) ?? 0);
  }, [docPath, inNote]);

  function apply(next: Nav) {
    navRef.current = next;
    trail.current.length = next.depth;
    trail.current[next.depth] = next.view === "note" ? next.doc : undefined;
    setNav(next);
  }
  function push(next: Omit<Nav, "depth">) {
    const nav = { ...next, depth: navRef.current.depth + 1 };
    phoneHistory().push(saved(nav));
    apply(nav);
  }

  useEffect(() => {
    const detach = phoneHistory().attach(saved(HOME));
    const onPop = (event: PopStateEvent) => {
      // A bottom sheet closes first, and leaves the screen as it is.
      if (phoneHistory().handled()) return;
      const target: Nav = { ...HOME, ...(screenOf(event.state) as SavedView | null)?.pkmMobile };
      phoneHistory().arrived(saved(target), target.depth);
      while (target.doc !== undefined && renamed.current.has(target.doc)) target.doc = renamed.current.get(target.doc);
      wanted.current = target.view === "note" && target.doc !== undefined ? { path: target.doc, asked: false } : null;
      apply(target);
    };
    window.addEventListener("popstate", onPop);
    return () => { window.removeEventListener("popstate", onPop); detach(); };
  }, []);

  // Opens the note that belongs to the screen Back has reached; again after
  // each render, because a note that is still loading lets no other in.
  useEffect(() => {
    const want = wanted.current;
    if (!want || navRef.current.view !== "note") return;
    if (want.path === docPath) { wanted.current = null; return; }
    if (!want.asked && onDocumentReturn?.(want.path)) { want.asked = true; loading.current = want.path; }
  });

  function toNote(path = doc.current) {
    // Another one is being opened: it makes the step itself once it is there.
    if (!path || path !== doc.current) return;
    const move = noteMove(navRef.current, doc.current, under.current);
    if (move.how === "stay") return;
    if (move.how === "push") phoneHistory().push(saved(move.screen));
    else if (move.how === "drop") phoneHistory().drop(saved(move.screen));
    else phoneHistory().replace(saved(move.screen));
    apply(move.screen);
  }
  useEffect(() => {
    const before = seen.current.path;
    const closed = docPath && closing.current !== null && closing.current === before && docPath !== before;
    if (closed) {
      closing.current = null;
      keepSheet.current = true;
      seen.current = { path: docPath, place: docPlace, closed: false };
      wanted.current = null;
      const now = navRef.current;
      if (now.view !== "note") return;
      // Back to the screen it is on already would do nothing.
      const twice = now.depth > 0 && trail.current[now.depth - 1] === docPath;
      const next = { ...now, doc: docPath, depth: now.depth - (twice ? 1 : 0) };
      if (twice) phoneHistory().drop(saved(next)); else phoneHistory().replace(saved(next));
      apply(next);
      return;
    }
    const now = opened(seen.current, docPath, docPlace);
    seen.current = now.seen;
    if (now.what === "renamed") {
      // The name may have been another note's before.
      renamed.current.delete(docPath!);
      renamed.current.set(before!, docPath!);
      if (navRef.current.view === "note") {
        const next = { ...navRef.current, doc: docPath! };
        phoneHistory().replace(saved(next));
        apply(next);
      }
    }
    if (now.what !== "opened") return;
    // Back asked for this one, even if the person has gone further since.
    const asked = loading.current === docPath;
    loading.current = null;
    if (asked) return;
    wanted.current = null;
    toNote();
  }, [docPath, docPlace]);
  // A note that is open already changes nothing above when it is opened again.
  useEffect(() => {
    if (!phone.asked || phone.asked === answered.current || phone.asked.path !== docPath) return;
    answered.current = phone.asked;
    // Someone who went back in that moment is not taken to the note again.
    const early = shown.current;
    shown.current = null;
    if (early?.path === docPath && performance.now() - early.at < 3000) return;
    toNote();
  }, [phone.asked, docPath]);
  useEffect(() => setScrolled(false), [docPath, nav.view]);
  // A sheet belongs to the screen it was opened on.
  useEffect(() => {
    if (closing.current === null && !keepSheet.current) setSheet(null);
    keepSheet.current = false;
  }, [docPath, nav.view, nav.tab, nav.panel]);

  const { dock: docked, tiles } = splitDock<MobileDockItem>([
    { id: "home", label: t("workspace.home", "Home"), icon: "home", render: () => null },
    { id: "files", label: listLabel, icon: explorerLabel ? "objects" : "folder", render: () => null },
    ...dock,
    ...(aiVisible || nav.tab === "agent" ? [{ id: "agent", label: aiLabel, icon: "chat" as const, badge: aiAttention || undefined, badgeLabel: t("agents.needYou", "{count} need you", { count: String(aiAttention) }), render: () => <AgentScreen agent={agent} /> }] : []),
  ]);
  const items = [...docked, ...tiles];
  const tab = activeDock(items, nav.tab);
  // A screen opened from a tile belongs to Home.
  const dockTab = docked.some((item) => item.id === tab) ? tab : "home";

  function showPanel(id: string) {
    const current = navRef.current;
    if (current.view === "panel" && current.panel === id) return;
    under.current = current.view === "note" ? current.doc : undefined;
    push({ view: "panel", panel: id, tab: current.tab });
  }
  function chooseTab(id: string) {
    items.find((item) => item.id === id)?.onSelect?.();
    const current = navRef.current;
    if (current.view === "list" && current.tab === id) return;
    if (id === "home") {
      // Home is where every way starts: nothing is left behind it to go back to.
      phoneHistory().home(saved(HOME));
      apply(HOME);
    } else push({ view: "list", panel: null, tab: id });
  }
  const go = useRef(chooseTab);
  go.current = chooseTab;
  useEffect(() => {
    const stops = [
      onOpenAi((target) => { if (!target.skill && !target.ask) { setSheet(null); go.current("agent"); } }),
      onOpenAiBeside(() => { if (navRef.current.view === "note") setSheet("ai"); else go.current("agent"); }),
      onHearthCard(() => { setSheet(null); go.current("home"); }),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);
  const back = () => window.history.back();
  const { tabs } = phone;
  const tabCount = tabs ? openTabs(tabs.workspace).length : 0;
  async function closeTab(tab: Tab) {
    const last = tabCount === 1;
    if (tab.id === tabs!.workspace.active) closing.current = docPath ?? null;
    const gone = await tabs!.close(tab);
    if (!gone || last) closing.current = null;
    if (!gone || !last) return;
    setSheet(null);
    if (navRef.current.view === "note") go.current("home");
  }
  /** All of them: like the last one, it ends at Home. */
  async function clearTabs() {
    const act = await tabs!.clear();
    return act && (() => {
      closing.current = docPath ?? null;
      act();
      setSheet(null);
      if (navRef.current.view === "note") go.current("home");
    });
  }
  async function addTab() {
    setSheet(null);
    if (await tabs!.add()) showPanel("search");
  }

  const current = items.find((item) => item.id === tab) ?? items[0];
  const activePanel = panels.find((item) => item.id === nav.panel);
  const closeSheet = () => setSheet(null);
  const settingsItem: SheetItem = { id: "settings", label: t("settings.title", "Settings"), icon: "gear",
    // After the sheet has closed, so closing Settings gives focus back to the More button.
    onSelect: () => { window.setTimeout(() => openSettings(), 0); } };
  const vaultsItem: SheetItem[] = phone.vaults ? [{ id: "vaults", label: t("vault.switch", "Switch vault"), icon: "book" as const, onSelect: () => { window.setTimeout(() => phone.vaults!(), 0); } }] : [];
  const homeSheet: SheetItem[] = [
    ...vaultsItem,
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
    ...vaultsItem,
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
  const find = <div className="phone-find-row"><button type="button" className="phone-find" onClick={() => showPanel("search")}>
    <Icon name="search" />{t("phone.find", "Find a note")}</button>
    {tabs && tabCount > 0 && <TabsButton tabs={tabs} open={sheet === "tabs"} onOpen={() => setSheet("tabs")} />}</div>;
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
              const opened = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-open-path], button[data-open-list]");
              if (opened && (opened.dataset.openPath ?? opened.dataset.openList) === docPath) {
                shown.current = { path: docPath!, at: performance.now() };
                toNote();
              }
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
            <div className="doc-scroll" ref={scroller} onScroll={(event) => {
              setScrolled(event.currentTarget.scrollTop > 56);
              if (doc.current) offsets.current.set(doc.current, event.currentTarget.scrollTop);
            }}><div className="doc-inner">{children}</div></div>
            <MarkdownToolbar onPhoto={phone.sourcePhoto} />
            {phone.create && <div className="phone-above"><button type="button" className="phone-find phone-create" onClick={phone.create.run}>
              <Icon name="plus" />{phone.create.label}</button></div>}
            <div className="phone-pill phone-bar" role="group" aria-label={t("phone.noteBar", "Note")}>
              <button type="button" className="phone-icon" aria-label={t("workspace.back", "Back")} onClick={back}>
                <Icon name="chevron" className="back-icon" /><span>{t("workspace.back", "Back")}</span></button>
              {tabs && <TabsButton label tabs={tabs} open={sheet === "tabs"} onOpen={() => setSheet("tabs")} />}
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
              {!!item.badge && <em className="badge" aria-label={item.badgeLabel ?? t("phone.badge", "{count} new", { count: item.badge })}>{badgeText(item.badge)}</em>}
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
      {sheet === "tabs" && tabs && <TabsSheet tabs={tabs} current={tabs.workspace.active} onClose={closeSheet}
        onChoose={(tab) => { closeSheet(); if (tab.id === tabs.workspace.active) toNote(); else tabs.choose(tab); }}
        onCloseTab={(tab) => void closeTab(tab)} onAdd={() => void addTab()} onClear={clearTabs} />}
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
