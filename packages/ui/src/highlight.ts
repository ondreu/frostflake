export type HighlightToken = { from: number; to: number; className: string };

export type HighlightPart = { text: string; className: string | null };

/** Optional lowlight loader (tests inject a fake; default is a dynamic import). */
export type LowlightLoader = () => Promise<unknown>;

type HastNode =
  | { type: "text"; value: string }
  | { type: string; tagName?: string; properties?: { className?: unknown }; children?: HastNode[] }
  | { value?: unknown; children?: HastNode[] };

const CANONICAL = new Set([
  "javascript",
  "typescript",
  "python",
  "rust",
  "bash",
  "json",
  "css",
  "xml",
  "sql",
  "go", "java", "c", "cpp", "csharp", "ruby", "php", "swift", "kotlin", "yaml", "markdown", "diff", "ini", "lua", "makefile", "perl", "r", "scss", "less", "graphql", "objectivec", "vbnet",
]);

const ALIASES: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  javascript: "javascript",
  ts: "typescript",
  tsx: "typescript",
  typescript: "typescript",
  py: "python",
  python: "python",
  rs: "rust",
  rust: "rust",
  sh: "bash",
  shell: "bash",
  bash: "bash",
  json: "json",
  css: "css",
  html: "xml",
  xml: "xml",
  sql: "sql",
  go: "go", golang: "go", java: "java", c: "c", h: "c", cpp: "cpp", "c++": "cpp", cc: "cpp", hpp: "cpp",
  csharp: "csharp", "c#": "csharp", cs: "csharp", ruby: "ruby", rb: "ruby", php: "php", swift: "swift",
  kotlin: "kotlin", kt: "kotlin", yaml: "yaml", yml: "yaml", markdown: "markdown", md: "markdown",
  diff: "diff", patch: "diff", ini: "ini", toml: "ini", lua: "lua", makefile: "makefile", make: "makefile",
  perl: "perl", pl: "perl", r: "r", scss: "scss", less: "less", graphql: "graphql", gql: "graphql",
  objectivec: "objectivec", objc: "objectivec", vbnet: "vbnet", vb: "vbnet",
  mjs: "javascript", cjs: "javascript", zsh: "bash", svg: "xml",
};

function normalizeLang(lang: string): string | null {
  const key = lang.trim().toLowerCase();
  if (!key) return null;
  const canonical = ALIASES[key];
  if (!canonical || !CANONICAL.has(canonical)) return null;
  return canonical;
}

function classNameOf(raw: unknown): string | null {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/\s+/) : [];
  const names = (list as unknown[]).filter((c): c is string => typeof c === "string" && c.length > 0);
  if (names.length === 0 || !names.some((c) => c.startsWith("hljs-"))) return null;
  return names.join(".");
}

function resolveLowlight(mod: any): { lowlight: any; common: Record<string, unknown> } {
  if (mod && typeof mod.highlight === "function") return { lowlight: mod, common: mod.common ?? {} };
  if (mod?.default && typeof mod.default.highlight === "function") {
    return { lowlight: mod.default, common: mod.common ?? mod.default.common ?? {} };
  }
  if (mod?.lowlight && typeof mod.lowlight.highlight === "function") {
    return { lowlight: mod.lowlight, common: mod.common ?? {} };
  }
  const create = mod?.createLowlight ?? mod?.default?.createLowlight;
  if (typeof create === "function") {
    const common = (mod?.common ?? mod?.default?.common ?? {}) as Record<string, unknown>;
    return { lowlight: create(common), common };
  }
  return { lowlight: mod, common: mod?.common ?? {} };
}

function ensureRegistered(lowlight: any, common: Record<string, unknown>, lang: string): boolean {
  try {
    if (lowlight && typeof lowlight.listLanguages === "function") {
      if (lowlight.listLanguages().includes(lang)) return true;
      const def = common[lang];
      if (def && typeof lowlight.register === "function") {
        lowlight.register(lang, def);
        return lowlight.listLanguages().includes(lang);
      }
      return false;
    }
    if (lowlight && typeof lowlight.registered === "function") {
      if (lowlight.registered(lang)) return true;
      const def = common[lang];
      if (def && typeof lowlight.register === "function") {
        lowlight.register(lang, def);
        return lowlight.registered(lang);
      }
      return false;
    }
    // Fake loaders in tests (plain { highlight }) skip registration checks.
    if (lowlight && typeof lowlight.highlight === "function") return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Tokenize `code` with lowlight (lazy dynamic import). Returns [] for
 * unknown/empty languages or on any failure. Offsets are UTF-16 indices
 * into `code` (plain JS string slicing).
 */
export async function highlightTokens(
  code: string,
  lang: string,
  loader?: LowlightLoader,
): Promise<HighlightToken[]> {
  if (!code || !lang?.trim()) return [];
  const name = normalizeLang(lang);
  if (!name) return [];
  try {
    const mod = loader ? await loader() : await import("lowlight");
    const { lowlight, common } = resolveLowlight(mod);
    if (!lowlight || typeof lowlight.highlight !== "function") return [];
    if (!ensureRegistered(lowlight, common, name)) return [];
    let tree: HastNode;
    try {
      tree = lowlight.highlight(name, code) as HastNode;
    } catch {
      return [];
    }
    const tokens: HighlightToken[] = [];
    let offset = 0;
    const walk = (node: HastNode | undefined, active: string | null): void => {
      if (!node) return;
      if ((node as { type?: string }).type === "text") {
        const value = (node as { value?: unknown }).value;
        if (typeof value !== "string" || value.length === 0) return;
        const from = offset;
        offset += value.length;
        if (active) tokens.push({ from, to: offset, className: active });
        return;
      }
      const children = (node as { children?: HastNode[] }).children;
      if (!Array.isArray(children)) return;
      const props = (node as { properties?: { className?: unknown } }).properties;
      const cls = props ? classNameOf(props.className) : null;
      for (const child of children) walk(child, cls ?? active);
    };
    walk(tree, null);
    return tokens;
  } catch {
    return [];
  }
}

/**
 * Split `code` into non-overlapping segments covering it exactly.
 * Plain gaps get `className: null`; raw text is preserved untouched
 * (React escapes at render — never innerHTML).
 */
export function highlightedParts(code: string, tokens: HighlightToken[]): HighlightPart[] {
  if (!code) return [];
  const sorted = tokens
    .filter((t) => Number.isFinite(t.from) && Number.isFinite(t.to))
    .map((t) => ({
      from: Math.max(0, Math.min(code.length, Math.trunc(t.from))),
      to: Math.max(0, Math.min(code.length, Math.trunc(t.to))),
      className: t.className,
    }))
    .filter((t) => t.to > t.from && t.className)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const parts: HighlightPart[] = [];
  let cursor = 0;
  for (const t of sorted) {
    const from = Math.max(t.from, cursor);
    if (from >= t.to) continue;
    if (from > cursor) parts.push({ text: code.slice(cursor, from), className: null });
    parts.push({ text: code.slice(from, t.to), className: t.className });
    cursor = t.to;
  }
  if (cursor < code.length) parts.push({ text: code.slice(cursor), className: null });
  return parts;
}
