import { syncMark } from "./sync-view.ts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { focusLater } from "./focus-later";
import { AgentDock, aiLabel, Attention, useAiAnswers, type AgentProps } from "./agent-dock";
import { useAttention } from "./ai-view";
import { onOpenAiBeside } from "./ai-open";
import { AppContextMenu } from "./context-menu";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { keepScroll } from "./keep-scroll";
import { MobileShell, useIsMobile, type MobileDockItem, type MobileMenuItem, type MobilePanel, type PhoneApp } from "./mobile";
import { SettingsProvider, SettingsWorkspace, useSettings, type SettingsSection } from "./settings";
import { SIDE_ITEMS, useGlideList } from "./use-glide-list";
import { drawnParts, glideParts, holdDock, holdEdge } from "./motion.ts";
import "./panels.css";
import { DOCUMENT_ROOM, LAYOUT_KEY, layoutForStorage, rightColumn, shownWidth, WIDTH_DEFAULTS, widthLimits } from "./panel-layout";

const LIMITS = { side: [180, 380], ai: [20, 80] } as const;
/** The inspector's widths (normal and peek) have limits that follow the window; see panel-layout.ts. */
type Size = keyof typeof LIMITS | "ctx" | "peek";
type Layout = { side: number; ctx: number; peek: number; ai: number; rail: boolean; context: boolean; aiOpen: boolean };
const defaults: Layout = { side: 270, ctx: WIDTH_DEFAULTS.ctx, peek: WIDTH_DEFAULTS.peek, ai: 47, rail: false, context: true, aiOpen: false };

function loadLayout(): Layout {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null") }; }
  catch { return defaults; }
}

const clamp = (value: number, [low, high]: readonly [number, number]) => Math.min(high, Math.max(low, value));

export type ShellProps = {
  top: ReactNode;
  topRight?: ReactNode;
  sidebar: ReactNode;
  railActions?: ReactNode;
  /** Opens the command menu; `shortcut` is its key, for the button's title. */
  commandMenu?: { shortcut: string; open: () => void };
  sidebarTop?: ReactNode;
  /** Anchored sidebar content (Pinned, Bases) above the scrolling tree. */
  sidebarTop2?: ReactNode;
  sidebarBottom?: ReactNode;
  titleBar?: ReactNode;
  tabs?: (settings: SettingsTab) => ReactNode;
  /** A tab was dropped on the side panel. */
  onTabToSide?: (id: string) => void;
  tabPanelId?: string;
  tabLabel?: string;
  activeTab?: string;
  docHead?: ReactNode;
  children: ReactNode;
  context?: ReactNode;
  contextTitle?: string;
  contextHidden?: boolean;
  contextRequest?: number;
  /** A note is peeked in the panel: it takes the peek width, remembered apart from the normal one. */
  contextPeek?: boolean;
  /** The panel's customise list, offered from its header while it shows a note. */
  contextCustomise?: ReactNode;
  onOpenAi?: () => void;
  /** The chat's view of the app. The AI dock shows only while a model is set up (user, December 21). */
  agent?: AgentProps;
  mobileTitle?: string;
  /** The phone's list tab: "Objects" in an object notebook, else Explorer. */
  explorerLabel?: string;
  mobileDocPath?: string | null;
  mobilePanels?: MobilePanel[];
  mobileDock?: MobileDockItem[];
  mobileHome?: ComponentProps<typeof MobileShell>["home"];
  /** The phone's add button, home page, links and the like. */
  phone?: PhoneApp;
  mobileDocPlace?: string;
  mobileDocumentReturn?: (path: string) => boolean;
  mobileDocumentForward?: () => void;
  mobileMenu?: MobileMenuItem[];
  mobileStatus?: string;
  settingsSections?: SettingsSection[];
  /** Lets an ancestor use the real close callback from inside SettingsProvider. */
  settingsBridge?: { current: SettingsBridge };
  initialSettings?: string;
  vaultKey?: string;
  probe?: ReactNode;
};

export function Shell(props: ShellProps) {
  const mobile = useIsMobile();
  return (
    <SettingsProvider sections={props.settingsSections} workspace={!mobile} initialSection={props.initialSettings} vaultKey={props.vaultKey}>
      <SettingsBridgePublisher settingsBridge={props.settingsBridge} />
      {props.titleBar}
      {mobile ? (
        <MobileShell title={props.mobileTitle ?? t("app.name", "Frostflake")} docPath={props.mobileDocPath}
          sidebar={props.sidebar} topRight={props.topRight} home={props.mobileHome ?? (() => null)}
          phone={props.phone ?? { home: "quick", hearthAvailable: false }} docPlace={props.mobileDocPlace} onDocumentReturn={props.mobileDocumentReturn}
          onDocumentForward={props.mobileDocumentForward} panels={props.mobilePanels ?? []} dock={props.mobileDock} menu={props.mobileMenu}
          status={props.mobileStatus} explorerLabel={props.explorerLabel} agent={props.agent}>
          {props.children}
        </MobileShell>
      ) : <Frame {...props} />}
      {props.probe}
    </SettingsProvider>
  );
}

/** Inside the provider: publish the real close callback for an ancestor. */
function SettingsBridgePublisher({ settingsBridge }: { settingsBridge?: { current: SettingsBridge } }) {
  const { open: openSettings, leave } = useSettings();
  useEffect(() => {
    if (!settingsBridge) return;
    settingsBridge.current.open = (section) => openSettings(section);
    settingsBridge.current.leave = leave;
  }, [settingsBridge, openSettings, leave]);
  return null;
}

/** What a tab carries while it is dragged. */
export const TAB_DRAG = "application/x-frostflake-tab";
/** What the editor may ask of Settings from outside their provider. */
export type SettingsBridge = { open?: (section?: string) => void; leave?: () => void };
/** The Settings tab: open, and in front. */
export type SettingsTab = { open: boolean; shown: boolean; close: () => void; leave: () => void; back: () => void };

function ShellButton({ icon, label, onClick, expanded }: {
  icon: IconName; label: string; onClick: () => void; expanded?: boolean;
}) {
  return <button type="button" className="icobtn" aria-label={label} title={label} aria-expanded={expanded} onClick={onClick}><Icon name={icon} /></button>;
}

function Frame({ top, topRight, commandMenu, sidebar, sidebarTop, sidebarTop2, sidebarBottom, railActions, tabs, activeTab, tabPanelId,
  tabLabel, docHead, children, context, contextHidden, contextTitle = t("workspace.context", "Context"), contextRequest,
  contextPeek = false, contextCustomise, onTabToSide, onOpenAi, agent, settingsSections = [] }: ShellProps) {
  const aiAvailable = useAiAnswers(agent?.host);
  const aiAttention = useAttention(agent?.host);
  const { open: openSettings, close: closeSettings, leave: leaveSettings, back: backToSettings, shown, held, visit } = useSettings();
  const [layout, setLayout] = useState(loadLayout);
  const [width, setWidth] = useState(window.innerWidth);
  const [narrowOpen, setNarrowOpen] = useState<"side" | "ctx" | "ai" | null>(null);
  const [customising, setCustomising] = useState(false);
  const customiseButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!contextCustomise) setCustomising(false); }, [contextCustomise]);
  const [tabOver, setTabOver] = useState(false);
  const holdsTab = (event: DragEvent) => !!onTabToSide && event.dataTransfer.types.includes(TAB_DRAG);
  const drag = useRef<{ pointer: number; position: number; value: number; initial: number; height: number; frame: number; draw: () => void; end: () => void } | null>(null);
  const side = useRef<HTMLElement>(null);
  // Rows, folds and sections of both side panels glide when something above them comes or goes.
  const glideSide = useGlideList(SIDE_ITEMS);
  const glideContext = useGlideList(".panel-section, .ctx-card");
  const sidePanel = useCallback((node: HTMLElement | null) => {
    side.current = node;
    const stop = glideSide(node);
    return () => { side.current = null; stop?.(); };
  }, [glideSide]);
  const right = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const offsets = useRef(new Map<string, number>());
  const offsetFrame = useRef(0);
  const settingsTrigger = useRef<HTMLElement | null>(null);
  const documentArea = useRef<HTMLElement>(null);
  const sideWidth = Math.min(layout.side, width <= 1050 ? 220 : LIMITS.side[1]);
  const widthKind = contextPeek ? "peek" : "ctx";
  const leftWidth = layout.rail ? 64 : sideWidth;
  const rightWidth = shownWidth(widthKind, layout[widthKind], width, leftWidth);
  const narrowContext = width < leftWidth + rightWidth + DOCUMENT_ROOM;
  const narrowSide = width < sideWidth + 48 + 560;
  const showSide = narrowSide ? narrowOpen === "side" : !layout.rail;
  const showContext = narrowContext ? narrowOpen === "ctx" : layout.context;
  // The AI dock has its own open state: alone it takes the whole right column.
  // While nothing can answer there is no AI dock at all (user, December 21).
  const column = rightColumn(showContext, aiAvailable && (narrowContext ? narrowOpen === "ai" : layout.aiOpen));

  const app = useRef<HTMLDivElement>(null);
  // Read before the change is drawn, so that the way from there can be shown.
  const panels = `${showSide} ${column} ${widthKind}`;
  const glidedAt = useRef(width);
  const drawn = useRef({ panels, parts: null as ReturnType<typeof drawnParts> | null });
  if (drawn.current.panels !== panels && !drawn.current.parts && app.current) drawn.current.parts = drawnParts(app.current);
  useLayoutEffect(() => {
    const { parts } = drawn.current;
    drawn.current = { panels, parts: null };
    // A panel that goes because the window got narrow is simply gone: the page has to fit at once.
    const resized = glidedAt.current !== width;
    glidedAt.current = width;
    if (app.current && parts && !resized) glideParts(app.current, parts);
  }, [panels, width]);
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    try { localStorage.setItem(LAYOUT_KEY, layoutForStorage(layout, localStorage.getItem(LAYOUT_KEY))); } catch { /* Device storage unavailable. */ }
  }, [layout]);
  useEffect(() => {
    if (!contextRequest) return;
    setLayout((current) => ({ ...current, context: true }));
    if (narrowContext) setNarrowOpen("ctx");
  }, [contextRequest]);
  useLayoutEffect(() => {
    // A read still pending belongs to the tab being left: drop it.
    cancelAnimationFrame(offsetFrame.current);
    offsetFrame.current = 0;
    if (activeTab && scroll.current) return keepScroll(scroll.current, offsets.current.get(activeTab) ?? 0);
  }, [activeTab]);
  useLayoutEffect(() => {
    if (shown) {
      settingsTrigger.current ??= document.activeElement as HTMLElement | null;
      documentArea.current?.querySelector<HTMLElement>(".set-head h2")?.focus();
    } else if (settingsTrigger.current) {
      settingsTrigger.current.focus();
      settingsTrigger.current = null;
    }
  }, [shown]);

  function toggleSide() {
    // Drawn first: the focus asks for the layout, and a long note should be laid out once for both.
    flushSync(() => {
      if (narrowSide) setNarrowOpen(showSide ? null : "side");
      else setLayout((current) => ({ ...current, rail: !current.rail }));
    });
    // Focus the visible control synchronously. A requestAnimationFrame here
    // moves focus a frame later, which can swallow a resize key sent to
    // another separator in the same frame (web_shell CI flake, Dec 13).
    side.current?.querySelector<HTMLElement>(".side-control")?.focus({ preventScroll: true });
  }
  /** Shows or hides the inspector; the AI dock keeps its own state. */
  function toggleContext() {
    flushSync(() => {
      if (narrowContext) setNarrowOpen(showContext ? (layout.aiOpen ? "ai" : null) : "ctx");
      else setLayout((current) => ({ ...current, context: !current.context }));
    });
    right.current?.querySelector<HTMLElement>(".ctx:not([hidden]) .context-control button, .ai-alone-head button, .right-rail .context-control button")?.focus({ preventScroll: true });
  }
  /** Opens or closes the AI dock; the inspector keeps its own state. */
  function toggleAi(open = !layout.aiOpen) {
    setLayout((current) => ({ ...current, aiOpen: open }));
    if (narrowContext && !showContext) setNarrowOpen(open ? "ai" : null);
    if (open && !showContext) focusLater(() => right.current?.querySelector<HTMLElement>(".agent-toggle"), { preventScroll: true });
    if (!open && !showContext) focusLater(() => right.current?.querySelector<HTMLElement>(".right-rail .context-control button"), { preventScroll: true });
  }

  const showAi = useRef(() => {});
  showAi.current = () => toggleAi(true);
  useEffect(() => onOpenAiBeside(() => showAi.current()), []);

  function limits(which: Size): readonly [number, number] {
    return which === "ctx" || which === "peek" ? widthLimits(which, width, leftWidth) : LIMITS[which];
  }

  function size(which: Size, value: number) {
    setLayout((current) => ({ ...current, [which]: clamp(Math.round(value), limits(which)),
      ...(which === "ai" ? { aiOpen: true } : {}) }));
  }

  function nudge(which: Size, event: KeyboardEvent, current: number) {
    const step = which === "ai" ? 5 : event.shiftKey ? 40 : 10;
    const right = which === "ctx" || which === "peek";
    const grow = which === "side" ? "ArrowRight" : right ? "ArrowLeft" : "ArrowUp";
    const shrink = which === "side" ? "ArrowLeft" : right ? "ArrowRight" : "ArrowDown";
    const value = event.key === grow ? current + step : event.key === shrink ? current - step
      : event.key === "Home" ? limits(which)[0] : event.key === "End" ? limits(which)[1] : undefined;
    if (value === undefined) return;
    event.preventDefault();
    size(which, value);
  }

  function grip(which: Size, label: string, value: number) {
    const horizontal = which === "ai";
    const position = (event: PointerEvent) => horizontal ? event.clientY : event.clientX;
    const finish = (event: PointerEvent) => {
      const held = drag.current;
      if (held?.pointer !== event.pointerId) return;
      drag.current = null;
      cancelAnimationFrame(held.frame);
      held.draw();
      const before = app.current && drawnParts(app.current);
      if (held.value !== held.initial) flushSync(() => size(which, held.value));
      held.end();
      // The page has its lines anew, once, and goes to its place.
      if (app.current && before && !horizontal) glideParts(app.current, before);
    };
    return <div role="separator" tabIndex={0} className={horizontal ? "ai-grip" : "panel-grip"}
      aria-orientation={horizontal ? "horizontal" : "vertical"} aria-label={label}
      aria-valuemin={limits(which)[0]} aria-valuemax={limits(which)[1]} aria-valuenow={value}
      title={t("workspace.resizeHint", "Drag to resize; double-click to reset")}
      onDoubleClick={() => size(which, defaults[which])}
      onKeyDown={(event) => nudge(which, event, value)} onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        const separator = event.currentTarget;
        // A closed dock opens first.
        if (horizontal) flushSync(() => size(which, value));
        const edge = horizontal ? right.current && holdDock(right.current, limits(which)) : app.current && holdEdge(app.current, which === "side" ? "side" : "right", limits(which));
        // Drawn without React: the panel alone follows the hand, and the rest hears of it at the end.
        const held = { pointer: event.pointerId, initial: value, value, position: position(event), height: right.current?.clientHeight || 1, frame: 0,
          draw: () => {
            held.frame = 0;
            separator.setAttribute("aria-valuenow", String(held.value));
            edge?.to(held.value);
          }, end: () => edge?.end() };
        drag.current = held;
      }} onPointerMove={(event) => {
        const held = drag.current;
        if (held?.pointer !== event.pointerId) return;
        const delta = position(event) - held.position;
        held.value = clamp(Math.round(held.initial + (horizontal ? -100 * delta / held.height : which === "side" ? delta : -delta)), limits(which));
        held.frame ||= requestAnimationFrame(held.draw);
      }} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />;
  }

  const sidebarAction = showSide ? t("workspace.collapseSidebar", "Collapse sidebar") : t("workspace.expandSidebar", "Expand sidebar");
  const contextAction = showContext ? t("workspace.closeContext", "Close context") : t("workspace.showContext", "Show context");
  const settingsLabel = t("settings.title", "Settings");
  // On the panels themselves: on the window, each change would have the browser work out the style of the whole page.
  const sideStyle = { "--side-w": `${sideWidth}px` } as CSSProperties;
  const rightStyle = { "--ctx-w": `${rightWidth}px`, "--ai-height": `${layout.ai}%` } as CSSProperties;
  return (
    <div ref={app} onScroll={(event) => {
      // A focus in a panel that is on its way in would scroll the whole window to it; undone before it is painted.
      if (event.target === event.currentTarget) event.currentTarget.scrollTo(0, 0);
    }} className="app glacier-shell">
      <nav ref={sidePanel} style={sideStyle} className={`side panel${showSide ? "" : " rail"}`} aria-label={t("workspace.vaultNavigation", "Vault")}>
        <header className="vault-row">
          {top}
          <button type="button" className="icobtn side-control" aria-expanded={showSide}
            title={sidebarAction} aria-label={sidebarAction} onClick={toggleSide}><Icon name="panel" /></button>
        </header>
        <div className="side-open" hidden={!showSide} inert={!showSide}>
          <div className="side-top">{sidebarTop}</div>
          <div className="side-pinned" hidden={!sidebarTop2}>{sidebarTop2}</div>
          <div className="side-scroll">{sidebar}</div>
          <div className="side-bottom">{sidebarBottom}</div>
        </div>
        {!showSide && <div className="side-rail-actions">{railActions}</div>}
        {!showSide && <button type="button" className="rail-space" tabIndex={-1} aria-label={sidebarAction} onClick={toggleSide} />}
        <div className="side-foot">
          <ShellButton icon="gear" label={settingsLabel} onClick={() => openSettings()} />
          {topRight}<span className="grow" />
          {commandMenu && <ShellButton icon="command" label={t("workspace.commandMenu", "Command menu ({shortcut})", { shortcut: commandMenu.shortcut })} onClick={commandMenu.open} />}
        </div>
        {showSide && !narrowSide && grip("side", t("workspace.resizeSidebar", "Resize sidebar"), sideWidth)}
      </nav>
      <main className="doc panel" ref={documentArea} onKeyDown={(event) => {
        // A window over the settings takes its own Escape.
        if (shown && event.key === "Escape" && !event.defaultPrevented && !(event.target as Element).closest?.("dialog[open]")) closeSettings();
      }}>
        <div className="doc-head">{tabs?.({ open: !!held, shown: !!shown, close: closeSettings, leave: leaveSettings, back: backToSettings })}{!shown && docHead}</div>
        <div className="doc-scroll" ref={scroll} hidden={!!shown} id={tabPanelId} role={tabPanelId ? "tabpanel" : undefined}
          aria-label={tabLabel} tabIndex={tabPanelId ? 0 : undefined}
          onScroll={(event) => {
            // Read the offset once per frame, at its start, where layout is
            // clean: reading it in every scroll event forced a layout each time.
            if (!activeTab || shown || offsetFrame.current) return;
            const target = event.currentTarget;
            const tab = activeTab;
            offsetFrame.current = requestAnimationFrame(() => {
              offsetFrame.current = 0;
              offsets.current.set(tab, target.scrollTop);
            });
          }}>
          <div className="doc-inner">{children}</div>
        </div>
        {held && <div className="settings-tabpanel" hidden={!shown} id={`${tabPanelId}-settings`} role="tabpanel" aria-label={settingsLabel}>
          <SettingsWorkspace key={`${held}:${visit}`} initial={held} extra={settingsSections} />
        </div>}
      </main>
      {context !== undefined && (
        <div ref={right} style={rightStyle} data-tab-over={tabOver || undefined}
          onDragOver={(event) => { if (holdsTab(event)) { event.preventDefault(); setTabOver(true); } }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTabOver(false); }}
          onDrop={(event) => {
            setTabOver(false);
            if (!holdsTab(event)) return;
            event.preventDefault();
            onTabToSide!(event.dataTransfer.getData(TAB_DRAG));
          }}
          hidden={contextHidden || !!shown} className={`right-col${column === "rail" ? " right-collapsed" : ""}${column === "ai" ? " ai-alone" : ""}`}>
          {column !== "rail" && !narrowContext && grip(widthKind, t("workspace.resizeContext", "Resize context panel"), rightWidth)}
          <aside className="ctx panel" aria-label={contextTitle} hidden={!showContext} inert={!showContext}>
            <div className="ctx-head"><h2>{contextTitle}</h2><div className="context-control">
              {contextCustomise && <button type="button" ref={customiseButton} className="icobtn"
                aria-label={t("panel.customise", "Customise panel…")} title={t("panel.customise", "Customise panel…")}
                aria-expanded={customising} onClick={() => setCustomising(!customising)}><Icon name="dots" /></button>}
              <ShellButton icon="sidebar" label={contextAction} onClick={() => toggleContext()} expanded />
            </div></div>
            {contextCustomise && customising && <div className="panel-customise-pop" role="dialog"
              aria-label={t("panel.customiseTitle", "Customise panel")}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.stopPropagation();
                setCustomising(false);
                customiseButton.current?.focus();
              }}>
              <div className="panel-customise-head">
                <h3>{t("panel.customiseTitle", "Customise panel")}</h3>
                <button type="button" className="secondary"
                  onClick={() => { setCustomising(false); customiseButton.current?.focus(); }}>{t("common.done", "Done")}</button>
              </div>
              {contextCustomise}
            </div>}
            <div className="ctx-scroll" ref={glideContext}>{context}</div>
          </aside>
          {column === "inspector" ? aiAvailable && <>
            {grip("ai", t("workspace.resizeAi", "Resize AI panel"), layout.ai)}
            <AgentDock {...agent!} open={layout.aiOpen} onToggle={() => toggleAi()} onExpand={() => onOpenAi?.()} />
          </> : column === "ai" ? <>
            <div className="ai-alone-head panel">
              <span className="ai-alone-title">{contextTitle}</span>
              <ShellButton icon="sidebar" label={contextAction} onClick={() => toggleContext()} expanded={false} />
            </div>
            <AgentDock {...agent!} open onToggle={() => toggleAi(false)} onExpand={() => onOpenAi?.()} />
          </> : <aside className="right-rail panel" aria-label={contextTitle}>
            <div className="context-control"><ShellButton icon="sidebar" label={contextAction} onClick={() => toggleContext()} expanded={false} /></div>
            {aiAvailable && <span className="ai-rail"><ShellButton icon="chat" label={aiLabel} onClick={() => toggleAi(true)} /><Attention count={aiAttention} /></span>}
            <button type="button" className="rail-space" tabIndex={-1} aria-label={contextAction} onClick={() => toggleContext()} />
          </aside>}
        </div>
      )}
      <AppContextMenu agent={agent} />
    </div>
  );
}

/**
 * Sync at a glance, beside the settings: an icon, its colour and at most one
 * word. The whole sentence is its name for assistive tech and its tooltip.
 * Opens Settings → Sync for the rest.
 */
export function SyncPill({ tone, label, detail, state, review }: {
  tone: "ok" | "busy" | "trouble"; label: string; detail?: string; state?: string;
  /** Changes wait to be looked at. */
  review?: boolean;
}) {
  const { open } = useSettings();
  const { icon, word } = syncMark({ tone, state, review, label });
  return (
    <button type="button" className="sync-state" data-tone={tone} data-state={state} data-icon={icon} aria-label={label}
      title={detail ? `${label}. ${detail}` : label} onClick={() => open("sync")}>
      <Icon name={icon} />{word && <span>{word}</span>}
    </button>
  );
}

export function StatusPill({ tone, children }: { tone?: "ok" | "busy" | "trouble"; children: ReactNode }) {
  return <span className="pill-status" data-tone={tone}><i aria-hidden="true" />{children}</span>;
}
