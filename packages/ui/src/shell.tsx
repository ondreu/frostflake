import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { AgentDock, aiLabel } from "./agent-dock";
import { AppContextMenu } from "./context-menu";
import { Icon, type IconName } from "./icons";
import { t } from "./i18n";
import { MobileShell, useIsMobile, type MobileDockItem, type MobileMenuItem, type MobilePanel } from "./mobile";
import { SettingsProvider, SettingsWorkspace, useSettings, type SettingsSection } from "./settings";

const LAYOUT_KEY = "pkm-layout";
const LIMITS = { side: [180, 380], ctx: [200, 420], ai: [20, 80] } as const;
type Size = keyof typeof LIMITS;
type Layout = { side: number; ctx: number; ai: number; rail: boolean; context: boolean; aiOpen: boolean; ctxManual?: boolean };
const defaults: Layout = { side: 270, ctx: 300, ai: 47, rail: false, context: true, aiOpen: false, ctxManual: false };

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
  sidebarTop?: ReactNode;
  /** Anchored sidebar content (Pinned, Bases) above the scrolling tree. */
  sidebarTop2?: ReactNode;
  sidebarBottom?: ReactNode;
  titleBar?: ReactNode;
  tabs?: (settingsOpen: boolean, closeSettings: () => void) => ReactNode;
  tabPanelId?: string;
  tabLabel?: string;
  activeTab?: string;
  docHead?: ReactNode;
  children: ReactNode;
  context?: ReactNode;
  contextTitle?: string;
  contextHidden?: boolean;
  contextRequest?: number;
  /** Increment to give the context panel its maximum width, unless resized by hand. */
  contextExpand?: number;
  onOpenAi?: () => void;
  /** An agent can answer. Until then the AI dock is not shown at all (user, December 21). */
  aiAvailable?: boolean;
  mobileTitle?: string;
  /** The phone's list tab: "Objects" in an object notebook, else Explorer. */
  explorerLabel?: string;
  mobileDocPath?: string | null;
  mobilePanels?: MobilePanel[];
  mobileDock?: MobileDockItem[];
  mobileHome?: MobileDockItem["render"];
  mobileDocumentBack?: () => boolean;
  mobileDocumentForward?: () => void;
  mobileHomeView?: "hearth" | "quick";
  mobileMenu?: MobileMenuItem[];
  mobileStatus?: string;
  mobileFab?: ReactNode;
  settingsSections?: SettingsSection[];
  /** Lets an ancestor use the real close callback from inside SettingsProvider. */
  settingsBridge?: { current: { close?: () => void } };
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
          sidebar={<>{props.sidebarTop2}{props.sidebar}{props.sidebarBottom}</>} vault={props.top} topRight={props.topRight}
          home={props.mobileHome} homeView={props.mobileHomeView} onDocumentBack={props.mobileDocumentBack}
          onDocumentForward={props.mobileDocumentForward} panels={props.mobilePanels ?? []} dock={props.mobileDock} menu={props.mobileMenu}
          status={props.mobileStatus} fab={props.mobileFab} explorerLabel={props.explorerLabel}>
          {props.children}
        </MobileShell>
      ) : <Frame {...props} />}
      {props.probe}
    </SettingsProvider>
  );
}

/** Inside the provider: publish the real close callback for an ancestor. */
function SettingsBridgePublisher({ settingsBridge }: { settingsBridge?: { current: { close?: () => void } } }) {
  const { close: closeSettings } = useSettings();
  useEffect(() => {
    if (settingsBridge) settingsBridge.current.close = closeSettings;
  }, [settingsBridge, closeSettings]);
  return null;
}

function ShellButton({ icon, label, onClick, expanded }: {
  icon: IconName; label: string; onClick: () => void; expanded?: boolean;
}) {
  return <button type="button" className="icobtn" aria-label={label} title={label} aria-expanded={expanded} onClick={onClick}><Icon name={icon} /></button>;
}

function Frame({ top, topRight, sidebar, sidebarTop, sidebarTop2, sidebarBottom, railActions, tabs, activeTab, tabPanelId,
  tabLabel, docHead, children, context, contextHidden, contextTitle = t("workspace.context", "Context"), contextRequest,
  contextExpand, onOpenAi, aiAvailable = false, settingsSections = [] }: ShellProps) {
  const { open: openSettings, close: closeSettings, shown } = useSettings();
  const [layout, setLayout] = useState(loadLayout);
  const [width, setWidth] = useState(window.innerWidth);
  const [narrowOpen, setNarrowOpen] = useState<"side" | "ctx" | null>(null);
  const [dragging, setDragging] = useState<Size | null>(null);
  const drag = useRef<{ pointer: number; position: number; initial: number; height: number } | null>(null);
  const side = useRef<HTMLElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const offsets = useRef(new Map<string, number>());
  const offsetFrame = useRef(0);
  const settingsTrigger = useRef<HTMLElement | null>(null);
  const documentArea = useRef<HTMLElement>(null);
  const expanded = useRef(0);
  const sideWidth = Math.min(layout.side, width <= 1050 ? 220 : LIMITS.side[1]);
  const rightWidth = Math.min(layout.ctx, width <= 1050 ? 240 : LIMITS.ctx[1]);
  const narrowContext = width < (layout.rail ? 64 : sideWidth) + rightWidth + 465;
  const narrowSide = width < sideWidth + 48 + 560;
  const showSide = narrowSide ? narrowOpen === "side" : !layout.rail;
  const showContext = narrowContext ? narrowOpen === "ctx" : layout.context;

  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* Device storage unavailable. */ }
  }, [layout]);
  useEffect(() => {
    if (!contextRequest) return;
    setLayout((current) => ({ ...current, context: true }));
    if (narrowContext) setNarrowOpen("ctx");
  }, [contextRequest]);
  useEffect(() => {
    if (!contextExpand || contextExpand === expanded.current) return;
    expanded.current = contextExpand;
    // A width the user chose with the grip wins over an automatic expansion.
    setLayout((current) => current.ctxManual ? current : { ...current, ctx: LIMITS.ctx[1] });
  }, [contextExpand]);
  useLayoutEffect(() => {
    // A read still pending belongs to the tab being left: drop it.
    cancelAnimationFrame(offsetFrame.current);
    offsetFrame.current = 0;
    if (activeTab && scroll.current) scroll.current.scrollTop = offsets.current.get(activeTab) ?? 0;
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
    if (narrowSide) setNarrowOpen(showSide ? null : "side");
    else setLayout((current) => ({ ...current, rail: !current.rail }));
    // Focus the visible control synchronously. A requestAnimationFrame here
    // moves focus a frame later, which can swallow a resize key sent to
    // another separator in the same frame (web_shell CI flake, Dec 13).
    side.current?.querySelector<HTMLElement>(".side-control")?.focus();
  }
  function toggleContext(openAi = false) {
    if (narrowContext) setNarrowOpen(!showContext || openAi ? "ctx" : null);
    else setLayout((current) => ({ ...current, context: openAi || !current.context }));
    if (openAi) setLayout((current) => ({ ...current, aiOpen: true }));
    requestAnimationFrame(() => right.current?.querySelector<HTMLElement>(".ctx:not([hidden]) .context-control button, .right-rail .context-control button")?.focus());
  }

  function size(which: Size, value: number) {
    setLayout((current) => ({ ...current, [which]: clamp(Math.round(value), LIMITS[which]),
      ...(which === "ai" ? { aiOpen: true } : {}),
      ...(which === "ctx" ? { ctxManual: true } : {}) }));
  }

  function nudge(which: Size, event: KeyboardEvent, current: number) {
    const step = which === "ai" ? 5 : event.shiftKey ? 40 : 10;
    const grow = which === "side" ? "ArrowRight" : which === "ctx" ? "ArrowLeft" : "ArrowUp";
    const shrink = which === "side" ? "ArrowLeft" : which === "ctx" ? "ArrowRight" : "ArrowDown";
    const value = event.key === grow ? current + step : event.key === shrink ? current - step
      : event.key === "Home" ? LIMITS[which][0] : event.key === "End" ? LIMITS[which][1] : undefined;
    if (value === undefined) return;
    event.preventDefault();
    size(which, value);
  }

  function grip(which: Size, label: string, value: number) {
    const horizontal = which === "ai";
    const position = (event: PointerEvent) => horizontal ? event.clientY : event.clientX;
    const finish = (event: PointerEvent) => {
      if (drag.current?.pointer !== event.pointerId) return;
      drag.current = null;
      setDragging(null);
    };
    return <div role="separator" tabIndex={0} className={horizontal ? "ai-grip" : "panel-grip"}
      aria-orientation={horizontal ? "horizontal" : "vertical"} aria-label={label}
      aria-valuemin={LIMITS[which][0]} aria-valuemax={LIMITS[which][1]} aria-valuenow={value}
      onKeyDown={(event) => nudge(which, event, value)} onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, initial: value, position: position(event), height: right.current?.clientHeight || 1 };
        setDragging(which);
        if (horizontal) size(which, value);
      }} onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointer !== event.pointerId) return;
        const delta = position(event) - start.position;
        size(which, start.initial + (horizontal ? -100 * delta / start.height : which === "side" ? delta : -delta));
      }} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />;
  }

  const sidebarAction = showSide ? t("workspace.collapseSidebar", "Collapse sidebar") : t("workspace.expandSidebar", "Expand sidebar");
  const contextAction = showContext ? t("workspace.closeContext", "Close context") : t("workspace.showContext", "Show context");
  const settingsLabel = t("settings.title", "Settings");
  const style = { "--side-w": `${sideWidth}px`, "--ctx-w": `${rightWidth}px`, "--ai-height": `${layout.ai}%` } as CSSProperties;
  return (
    <div className="app glacier-shell" data-resizing={dragging ?? undefined} style={style}>
      <nav ref={side} className={`side panel${showSide ? "" : " rail"}`} aria-label={t("workspace.vaultNavigation", "Vault")}>
        <header className="vault-row">
          {top}
          <button type="button" className="icobtn side-control" aria-expanded={showSide}
            title={sidebarAction} aria-label={sidebarAction} onClick={toggleSide}><Icon name="panel" /></button>
        </header>
        <div className="side-top" hidden={!showSide}>{sidebarTop}</div>
        <div className="side-pinned" hidden={!showSide || !sidebarTop2}>{sidebarTop2}</div>
        <div className="side-scroll" hidden={!showSide}>{sidebar}</div>
        <div className="side-bottom" hidden={!showSide}>{sidebarBottom}</div>
        {!showSide && <div className="side-rail-actions">{railActions}</div>}
        {!showSide && <button type="button" className="rail-space" aria-label={sidebarAction} onClick={toggleSide} />}
        <div className="side-foot">
          <ShellButton icon="gear" label={settingsLabel} onClick={() => openSettings()} />
          <span className="grow" />{topRight}
        </div>
        {showSide && !narrowSide && grip("side", t("workspace.resizeSidebar", "Resize sidebar"), sideWidth)}
      </nav>
      <main className="doc panel" ref={documentArea} onKeyDown={(event) => {
        if (shown && event.key === "Escape" && !event.defaultPrevented) closeSettings();
      }}>
        <div className="doc-head">{tabs?.(!!shown, closeSettings)}{!shown && docHead}</div>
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
        {shown && <div className="settings-tabpanel" id={`${tabPanelId}-settings`} role="tabpanel" aria-label={settingsLabel}>
          <SettingsWorkspace key={shown} initial={shown} extra={settingsSections} />
        </div>}
      </main>
      {context !== undefined && (
        <div ref={right} hidden={contextHidden || !!shown} className={`right-col${showContext ? "" : " right-collapsed"}`}>
          {showContext && !narrowContext && grip("ctx", t("workspace.resizeContext", "Resize context panel"), rightWidth)}
          <aside className="ctx panel" aria-label={contextTitle} hidden={!showContext}>
            <div className="ctx-head"><h2>{contextTitle}</h2><div className="context-control">
              <ShellButton icon="sidebar" label={contextAction} onClick={() => toggleContext()} expanded />
            </div></div>
            <div className="ctx-scroll">{context}</div>
          </aside>
          {showContext ? aiAvailable && <>
            {grip("ai", t("workspace.resizeAi", "Resize AI panel"), layout.ai)}
            <AgentDock open={layout.aiOpen} onToggle={() => setLayout((current) => ({ ...current, aiOpen: !current.aiOpen }))}
              onExpand={() => onOpenAi?.()} />
          </> : <aside className="right-rail panel" aria-label={contextTitle}>
            <div className="context-control"><ShellButton icon="sidebar" label={contextAction} onClick={() => toggleContext()} expanded={false} /></div>
            {aiAvailable && <ShellButton icon="chat" label={aiLabel} onClick={() => toggleContext(true)} />}
            <button type="button" className="rail-space" aria-label={contextAction} onClick={() => toggleContext()} />
          </aside>}
        </div>
      )}
      <AppContextMenu />
    </div>
  );
}

/** A labelled status pill: ok (synced), busy, trouble, or neutral. */
/**
 * Sync at a glance in the top bar: fine, working, or trouble, with the
 * error in words when there is one. Opens Settings → Sync for the rest.
 */
export function SyncPill({ tone, label, detail, state }: {
  tone: "ok" | "busy" | "trouble"; label: string; detail?: string; state?: string;
}) {
  const { open } = useSettings();
  return (
    <button type="button" className="pill-status sync-state" data-tone={tone} data-state={state}
      title={detail ? `${label}. ${detail}` : label} onClick={() => open("sync")}>
      <i aria-hidden="true" />{label}
    </button>
  );
}

export function StatusPill({ tone, children }: { tone?: "ok" | "busy" | "trouble"; children: ReactNode }) {
  return <span className="pill-status" data-tone={tone}><i aria-hidden="true" />{children}</span>;
}
