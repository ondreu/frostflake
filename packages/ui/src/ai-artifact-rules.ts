// What the model is told about building an artifact here, and the test run its
// work gets before anyone sees it. The run itself is loaded only when needed.

/** What the sandbox gives a script, and how a page looks native in it. Shared by the chat and by Hearth's "Create with AI". */
export const ARTIFACT_RULES = `- Write one HTML document: <!doctype html><meta charset="utf-8"><title>Short title</title>, then <main id="app">…</main>, then one inline <script>. No external files, no src, no import, no iframe, no <canvas>.
- <style> blocks and CSS classes have no effect. The app styles elements by data-ui: list, row, stack, title, meta, lead, empty, actions, chips, chip (button, with aria-pressed), check (button, round tick), link (button), primary (button), field (input or textarea with an id), big, nav, week, day, habit, streak, entry, date, dot, tick, note (button), spacer. data-tone may be done, due, late, on or today. Plain h2, p, table, button, input, select and ul are styled too.
- For layout use inline style: flex and grid, gap, padding, margin, width, border, border-radius, background, color, font-size, font-weight, text-align, overflow, position relative or absolute, transform, transition. No url().
- Colors: use currentColor, var(--color-text), var(--color-text-muted), var(--color-surface-2), var(--color-border), var(--color-accent), var(--color-accent-soft), var(--color-danger), var(--color-success), so that light and dark both work. A fixed background needs a fixed text color with it.
- Draw charts, icons and games with inline <svg> (g, path, rect, circle, ellipse, line, polyline, polygon, text, tspan) or with elements.
- The script has the usual DOM: querySelector, createElement, innerHTML, append, classList, dataset, style, addEventListener (click, input, change, submit, and keydown for Enter in a field), forms with FormData, setTimeout, setInterval and requestAnimationFrame (at most every 50 ms, 50 at a time). It has no fetch, localStorage, alert, element sizes, Intl or keyboard events outside fields. Write dates and numbers by hand.
- It must fit from 340 to 900 px wide without scrolling sideways: use flex-wrap, or grid-template-columns: repeat(auto-fit, minmax(…, 1fr)). Give every button and field a name.
- Keep the artifact's own small data with frostflake.state.get() -> [records] and frostflake.state.append(record).`;

/** Reading and changing the vault from inside an artifact; the app asks the user before the first use of each. */
export const DATA_RULES = `- Read vault data only with these functions; each returns a promise and the user is asked before the first use:
  frostflake.query.tasks({ query }) -> [{ token, text, status: "open"|"done"|…, due: "YYYY-MM-DD"|null, priority, note: { token, title } }]; query lines such as "not done", "due before 2026-01-31", "due on or before today", "due after today", "sort by due asc", joined with \\n
  frostflake.query.recentNotes() / pinnedNotes() / frequentNotes() -> [{ token, title }]
  frostflake.query.search({ text }) -> [{ token, title, excerpt }]
  frostflake.query.dailyNote() -> { exists, day, token, title, preview }
  frostflake.query.dailyNotes({ from, to }) -> [{ day, token }] with YYYY-MM-DD days
  frostflake.query.notePreview({ token }) -> { title, text }
  frostflake.query.base({ name, view }) -> { columns: [{ id, name }], rows: [{ name, cells }] }
- Change data only from a click or submit handler: frostflake.action.toggleTask({ token }), openNote({ token }), openDaily(), openTasks(), appendDaily({ line }), captureInbox({ text }).
- Wrap these calls in try/catch and show the error text.`;

export type ArtifactReport = {
  /** What is wrong, in words the model can act on; empty when the test run was clean. */
  problems: string[];
  /** What the script wrote to its console. */
  logs: string[];
  /** Measured, not a picture: the size, and the texts with their places. */
  look: string;
};
export type ArtifactChecker = (source: string, signal?: AbortSignal) => Promise<ArtifactReport>;

let checker: ArtifactChecker | null = null;
/** The app gives the test run; without one (tests, no page to draw in) artifacts are shown as they come. */
export function setArtifactChecker(next: ArtifactChecker | null) { checker = next; }

/** The test run's report, or null where none can run or the check itself failed. */
export async function checkArtifact(source: string, signal?: AbortSignal): Promise<ArtifactReport | null> {
  if (!checker) return null;
  try { return await checker(source, signal); } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

/** How often a model may repair one piece of work before the user sees it as it is. */
export const REPAIRS = 3;

export function reportText({ problems, logs, look }: ArtifactReport): string {
  return [...problems.map((problem) => `- ${problem}`), ...logs.length ? [`Console:\n${logs.join("\n")}`] : [], ...look ? [`Measured layout:\n${look}`] : []].join("\n").slice(0, 6000);
}
