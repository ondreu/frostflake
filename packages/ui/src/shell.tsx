import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { AgentDock } from "./agent-dock";
import { Icon } from "./icons";
import { MobileShell, useIsMobile, type MobileDockItem, type MobileMenuItem, type MobilePanel } from "./mobile";
import { SettingsProvider, useSettings, type SettingsSection } from "./settings";
import { t } from "./i18n.js";

const LAYOUT_KEY = "pkm-layout";

function stored<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? { ...fallback, ...JSON.parse(value) } : fallback;
  } catch {
    return fallback;
  }
}

type Layout = { side: number; ctx: number; rail: boolean; context: boolean };
const LIMITS = { side: [200, 360], ctx: [240, 440] } as const;

const clamp = (value: number, [low, high]: readonly [number, number]) => Math.min(high, Math.max(low, value));

export type ShellProps = {
  /** The sidebar header: the vault's mark, name, and state. */
  top: ReactNode;
  /** The sidebar footer, before theme and settings: sync at a glance. */
  topRight?: ReactNode;
  sidebar: ReactNode;
  /** The document panel's header row (tabs, actions). */
  docHead?: ReactNode;
  /** The document. */
  children: ReactNode;
  /** The context panel; none hides it. */
  context?: ReactNode;
  contextTitle?: string;
  /** The phone shell's title; the desktop shell uses `top` instead. */
  mobileTitle?: string;
  /** What the phone shell shows in the note view; null keeps the list. */
  mobileDocPath?: string | null;
  /** Full-screen context views in the phone shell. */
  mobilePanels?: MobilePanel[];
  /** Phone dock items besides Home and Agent (Inbox, Tasks, Daily); an item with `visible: false` is hidden. */
  mobileDock?: MobileDockItem[];
  /** Entries for the phone note screen's more menu (Preview and Source, reload). */
  mobileMenu?: MobileMenuItem[];
  /** The phone note screen's status line. */
  mobileStatus?: string;
  /** A floating action on the phone's Home (New object). */
  mobileFab?: ReactNode;
  /** Settings sections the app adds (Sync, ...). */
  settingsSections?: SettingsSection[];
  /** Renders nothing visible; mounted inside the settings provider so it can read the settings (counts for the dock). */
  probe?: ReactNode;
};

/**
 * The shell of docs/ui-spec.md: sidebar (with the vault header), document,
 * and context with the agent dock under it, as separate rounded panels with
 * gaps and no top bar. The gaps resize the side panels (mouse
 * or arrow keys), the sidebar collapses to a rail, and the context panel
 * closes and reopens. The layout is kept on this device; the theme and
 * other settings live in the settings dialog (see settings.tsx).
 *
 * Below 820 px the phone shell replaces it: a bottom dock, a note screen
 * with a floating top pill and a toolbar, and history-backed navigation,
 * while this desktop layout stays exactly as it was above that width.
 */
export function Shell(props: ShellProps) {
  const mobile = useIsMobile();
  return (
    <SettingsProvider sections={props.settingsSections}>
      {mobile ? (
        <MobileShell title={props.mobileTitle ?? t("app.name")} docPath={props.mobileDocPath}
          sidebar={props.sidebar} topRight={props.topRight}
          panels={props.mobilePanels ?? []} dock={props.mobileDock} menu={props.mobileMenu}
          status={props.mobileStatus} fab={props.mobileFab}>
          {props.children}
        </MobileShell>
      ) : <Frame {...props} />}
      {props.probe}
    </SettingsProvider>
  );
}

function Frame({ top, topRight, sidebar, docHead, children, context, contextTitle = t("shell.context.default") }: ShellProps) {
  const { open: openSettings, update, settings } = useSettings();
  const [layout, setLayout] = useState<Layout>(() =>
    stored<Layout>(LAYOUT_KEY, { side: 246, ctx: 320, rail: false, context: true }));
  const main = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* not kept */ }
  }, [layout]);

  function drag(which: "side" | "ctx", event: PointerEvent<HTMLButtonElement>) {
    const box = main.current?.getBoundingClientRect();
    if (!box) return;
    event.preventDefault();
    document.body.classList.add("col-resize");
    const move = (moved: globalThis.PointerEvent) => {
      const width = which === "side" ? moved.clientX - box.left : box.right - moved.clientX;
      setLayout((current) => ({ ...current, [which]: clamp(Math.round(width), LIMITS[which]) }));
    };
    const stop = () => {
      document.body.classList.remove("col-resize");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  }

  function nudge(which: "side" | "ctx", event: KeyboardEvent<HTMLButtonElement>) {
    const step = event.shiftKey ? 40 : 10;
    const grow = which === "side" ? "ArrowRight" : "ArrowLeft";
    const shrink = which === "side" ? "ArrowLeft" : "ArrowRight";
    if (event.key !== grow && event.key !== shrink) return;
    event.preventDefault();
    const delta = event.key === grow ? step : -step;
    setLayout((current) => ({ ...current, [which]: clamp(current[which] + delta, LIMITS[which]) }));
  }

  const showContext = context !== undefined && layout.context;
  const dark = settings.mode === "dark" ||
    (settings.mode === "system" && typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches);
  return (
    <div className="app" style={{ ["--side-w" as string]: `${layout.side}px`, ["--ctx-w" as string]: `${layout.ctx}px` }}>
      <nav className={layout.rail ? "side panel rail" : "side panel"} aria-label={t("shell.nav.vault")}>
        <header className="vault-row">
          {top}
          <button type="button" className="icobtn" aria-label={layout.rail ? t("shell.sidebar.expand") : t("shell.sidebar.collapse")}
            aria-pressed={layout.rail} onClick={() => setLayout({ ...layout, rail: !layout.rail })}>
            <Icon name="panel" />
          </button>
        </header>
        <div className="side-scroll">{sidebar}</div>
        <div className="side-foot">
          {topRight}
          <span className="grow" />
          <button type="button" className="icobtn" aria-label={dark ? t("shell.theme.light") : t("shell.theme.dark")}
            title={dark ? t("shell.theme.light") : t("shell.theme.dark")} onClick={() => update({ mode: dark ? "light" : "dark" })}>
            <Icon name={dark ? "sun" : "moon"} />
          </button>
          <button type="button" className="icobtn" aria-label={t("shell.settings")} title={t("shell.settings")} onClick={() => openSettings()}>
            <Icon name="gear" />
          </button>
        </div>
        <button type="button" className="grip" aria-label={t("shell.resize.sidebar")}
          onPointerDown={(event) => drag("side", event)} onKeyDown={(event) => nudge("side", event)} />
      </nav>
      <main className="doc panel">
        <div className="doc-head">
          {docHead}
          {context !== undefined && !layout.context && (
            <button type="button" className="icobtn ctx-open" aria-label={t("shell.context.show", { title: contextTitle.toLowerCase() })}
              title={contextTitle} onClick={() => setLayout({ ...layout, context: true })}>
              <Icon name="sidebar" />
            </button>
          )}
        </div>
        <div className="doc-scroll"><div className="doc-inner">{children}</div></div>
      </main>
      {showContext && (
        <div className="right-col">
          <aside className="ctx panel" aria-label={contextTitle}>
            <div className="ctx-head">
              <h2>{contextTitle}</h2>
              <button type="button" className="icobtn" aria-label={t("shell.context.close", { title: contextTitle.toLowerCase() })}
                onClick={() => setLayout({ ...layout, context: false })}>
                <Icon name="chevron" />
              </button>
            </div>
            <div className="ctx-scroll">{context}</div>
            <button type="button" className="grip" aria-label={t("shell.resize.context")}
              onPointerDown={(event) => drag("ctx", event)} onKeyDown={(event) => nudge("ctx", event)} />
          </aside>
          <AgentDock />
        </div>
      )}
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
