import { HEX } from "./theme.ts";

// The colours the next start paints before anything is loaded; read by the
// `/paint.js` of build/start-screen.ts, and by the desktop app for its window.

export const PAINT_KEY = "pkm-paint";
export type Paint = Record<"canvas" | "text" | "muted" | "line" | "accent", string>;
type Kept = { mode: "system" | "light" | "dark"; light?: Paint; dark?: Paint };

/** What is kept after a start in `mode`, showing its dark or light side with these colours. */
export function nextPaint(before: string | null, mode: Kept["mode"], dark: boolean, colors: Paint): string {
  let kept: Partial<Kept> = {};
  try { kept = (JSON.parse(before ?? "{}") as Partial<Kept> | null) ?? {}; } catch { /* damaged: written anew */ }
  return JSON.stringify({ light: kept.light, dark: kept.dark, mode, [dark ? "dark" : "light"]: colors });
}

/** Called once the theme is on the page. `keep`: this device is in use, so its next start may know the colours. */
export function keepPaint(mode: Kept["mode"], dark: boolean, keep: boolean): void {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) => style.getPropertyValue(name).trim();
  const colors: Paint = { canvas: color("--color-canvas"), text: color("--color-text"), muted: color("--color-text-muted"), line: color("--color-border"), accent: color("--color-accent-strong") };
  if (!HEX.test(colors.canvas)) return;
  if (keep) try { localStorage.setItem(PAINT_KEY, nextPaint(localStorage.getItem(PAINT_KEY), mode, dark, colors)); } catch { /* not kept: the usual colours next time */ }
  window.dispatchEvent(new CustomEvent("pkm-canvas", { detail: colors.canvas }));
}
