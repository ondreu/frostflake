import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Icon } from "./icons";

export type Theme = "light" | "dark";

const THEME_KEY = "pkm-theme";
const LAYOUT_KEY = "pkm-layout";

function stored<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? { ...fallback, ...JSON.parse(value) } : fallback;
  } catch {
    return fallback;
  }
}

/** The theme, saved on this device (app settings, never the vault). */
export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = (() => {
      try { return localStorage.getItem(THEME_KEY); } catch { return null; }
    })();
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* private mode: not kept */ }
  }, [theme]);
  return [theme, setTheme];
}

type Layout = { side: number; ctx: number; rail: boolean; context: boolean };
const LIMITS = { side: [200, 360], ctx: [240, 440] } as const;

const clamp = (value: number, [low, high]: readonly [number, number]) => Math.min(high, Math.max(low, value));

export type ShellProps = {
  /** The top bar after the brand mark: the vault's name and state. */
  top: ReactNode;
  topRight?: ReactNode;
  sidebar: ReactNode;
  /** The document panel's header row (tabs, actions). */
  docHead?: ReactNode;
  /** The document. */
  children: ReactNode;
  /** The context panel; none hides it. */
  context?: ReactNode;
  contextTitle?: string;
};

/**
 * The four-panel shell: top bar, sidebar, document, and context, as
 * separate rounded panels with gaps. The gaps resize the side panels (mouse
 * or arrow keys), the sidebar collapses to a rail, and the context panel
 * closes and reopens. The layout and theme are kept on this device.
 */
export function Shell({ top, topRight, sidebar, docHead, children, context, contextTitle = "Context" }: ShellProps) {
  const [theme, setTheme] = useTheme();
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
  return (
    <div className="app" style={{ ["--side-w" as string]: `${layout.side}px`, ["--ctx-w" as string]: `${layout.ctx}px` }}>
      <header className="topbar panel">
        <div className="mark" aria-hidden="true">R</div>
        <button type="button" className="icobtn" aria-label={layout.rail ? "Expand sidebar" : "Collapse sidebar"}
          aria-pressed={layout.rail} onClick={() => setLayout({ ...layout, rail: !layout.rail })}>
          <Icon name="panel" />
        </button>
        {top}
        <div className="top-right">
          {topRight}
          {context !== undefined && !layout.context && (
            <button type="button" className="secondary" onClick={() => setLayout({ ...layout, context: true })}>
              <Icon name="sidebar" />{contextTitle}
            </button>
          )}
        </div>
      </header>
      <div className="main" ref={main}>
        <nav className={layout.rail ? "side panel rail" : "side panel"} aria-label="Vault">
          <div className="side-scroll">{sidebar}</div>
          <div className="side-foot">
            <div className="seg theme-switch" role="group" aria-label="Theme">
              <button type="button" aria-pressed={theme === "light"} onClick={() => setTheme("light")}>
                <Icon name="sun" />Light
              </button>
              <button type="button" aria-pressed={theme === "dark"} onClick={() => setTheme("dark")}>
                <Icon name="moon" />Dark
              </button>
            </div>
          </div>
          <button type="button" className="grip" aria-label="Resize sidebar"
            onPointerDown={(event) => drag("side", event)} onKeyDown={(event) => nudge("side", event)} />
        </nav>
        <main className="doc panel">
          {docHead && <div className="doc-head">{docHead}</div>}
          <div className="doc-scroll"><div className="doc-inner">{children}</div></div>
        </main>
        {showContext && (
          <aside className="ctx panel" aria-label={contextTitle}>
            <div className="ctx-head">
              <h2>{contextTitle}</h2>
              <button type="button" className="icobtn" aria-label={`Close ${contextTitle.toLowerCase()}`}
                onClick={() => setLayout({ ...layout, context: false })}>
                <Icon name="x" />
              </button>
            </div>
            <div className="ctx-scroll">{context}</div>
            <button type="button" className="grip" aria-label="Resize context panel"
              onPointerDown={(event) => drag("ctx", event)} onKeyDown={(event) => nudge("ctx", event)} />
          </aside>
        )}
      </div>
    </div>
  );
}

/** A labelled status pill: ok (synced), busy, trouble, or neutral. */
export function StatusPill({ tone, children }: { tone?: "ok" | "busy" | "trouble"; children: ReactNode }) {
  return <span className="pill-status" data-tone={tone}><i aria-hidden="true" />{children}</span>;
}
