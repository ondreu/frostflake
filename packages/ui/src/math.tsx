import { useEffect, useState, type ReactNode } from "react";

// #27: KaTeX is bundled with the app, never fetched from a CDN. The library is
// loaded on first use so the initial bundle stays small. Its CSS is imported
// by each app's entry point.
type Katex = typeof import("katex");

let loading: Promise<Katex | null> | null = null;

function loadKatex(): Promise<Katex | null> {
  if (!loading) {
    loading = import("katex").then((mod) => (mod.default ?? mod) as Katex).catch(() => null);
  }
  return loading;
}

/** Renders tex with the bundled KaTeX, or null when it is unavailable or invalid. */
export async function renderMathHtml(tex: string, display: boolean): Promise<string | null> {
  const katex = await loadKatex();
  if (!katex) return null;
  try {
    return katex.renderToString(tex, {
      displayMode: display,
      throwOnError: false,
      strict: "ignore",
      trust: false,
      output: "html",
    });
  } catch {
    return null;
  }
}

/** Inline `$...$` or display `$$...$$`, rendered locally with bundled KaTeX. */
export function MathSpan({ tex, display = false }: { tex: string; display?: boolean }): ReactNode {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setHtml(null);
    void renderMathHtml(tex, display).then((next) => { if (live) setHtml(next); });
    return () => { live = false; };
  }, [tex, display]);
  if (html === null) return <code className="u-math-pending">{tex}</code>;
  return display
    ? <div className="u-math-display" dangerouslySetInnerHTML={{ __html: html }} />
    : <span className="u-math-inline" dangerouslySetInnerHTML={{ __html: html }} />;
}
