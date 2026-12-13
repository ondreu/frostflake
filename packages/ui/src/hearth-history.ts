const WINDOW = 30 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 600;
type NoteOpen = { path: string; at: number };

function historyKey(vaultKey: string): string {
  return `frostflake.hearth.note-opens.${vaultKey}`;
}

function localOpens(vaultKey: string, now: number): NoteOpen[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(historyKey(vaultKey)) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is NoteOpen => item && typeof item.path === "string"
      && typeof item.at === "number" && item.at > now - WINDOW && item.at <= now).slice(-MAX_ENTRIES);
  } catch { return []; }
}

export function recordNoteOpen(vaultKey: string | undefined, path: string, now = Date.now()) {
  if (!vaultKey || !/\.md$/i.test(path) || path.split("/").some((part) => part.startsWith("."))) return;
  try {
    const opens = localOpens(vaultKey, now);
    const last = opens.at(-1);
    if (last?.path === path && now - last.at < 1000) return;
    opens.push({ path, at: now });
    localStorage.setItem(historyKey(vaultKey), JSON.stringify(opens.slice(-MAX_ENTRIES)));
  } catch { /* Optional local history is unavailable. */ }
}

export function hearthUsage(vaultKey: string, now = Date.now()): { recent: string[]; frequent: string[] } {
  const opens = localOpens(vaultKey, now);
  const counts = new Map<string, { count: number; last: number }>();
  for (const { path, at } of opens) {
    const current = counts.get(path);
    counts.set(path, { count: (current?.count ?? 0) + 1, last: Math.max(at, current?.last ?? 0) });
  }
  const entries = [...counts];
  entries.sort((a, b) => b[1].last - a[1].last);
  const recent = entries.map(([path]) => path);
  entries.sort((a, b) => b[1].count - a[1].count || b[1].last - a[1].last);
  return { recent, frequent: entries.map(([path]) => path) };
}

export function initializeHearthOnDevice(vaultKey: string, seeded: boolean) {
  try {
    localStorage.setItem(`frostflake.hearth.new.${vaultKey}`, "true");
    if (seeded) localStorage.setItem(`frostflake.hearth.templates.${vaultKey}`,
      JSON.stringify(["tasks", "notes", "quick-capture", "daily-note"]));
  } catch { /* The vault can still open without device storage. */ }
}

export function startsInHearth(vaultKey: string): boolean {
  try { return localStorage.getItem(`frostflake.hearth.new.${vaultKey}`) === "true"; }
  catch { return false; }
}
