/** Habit tracker starter sources. Kept in their own module so tests need no Vite ?raw imports. */
const HABIT_SCRIPT_HEAD = String.raw`
const $ = id => document.getElementById(id);
const make = (tag, text, attrs = {}) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
};
const button = (parent, text, handler, attrs = {}) => {
  const node = make("button", text, attrs);
  parent.appendChild(node);
  if (handler) node.addEventListener("click", handler);
  return node;
};
const clear = node => { node.textContent = ""; };
const fail = (node, error) => { node.textContent = error && error.message ? error.message : "Unable to load this card."; };
`;
function habitArtifactSource(markup: string, app: string): string {
  return `<!doctype html><meta charset="utf-8"><main>${markup}</main><script>${HABIT_SCRIPT_HEAD}\n${app}</script>`;
}
/** The habit data lives in the vault: daily-note frontmatter or one declared CSV attachment. */
const HABIT_KEY = "run:read";
const HABIT_CSV_PATH = "Attachments/habits.csv";

function habitManifest(target: "daily" | "csv"): string {
  const capabilities = target === "daily"
    ? [
      { name: "vault:query:daily-properties", scope: { type: "daily-notes", keys: [HABIT_KEY], maxDays: 400 } },
      { name: "vault:action:set-daily-property", scope: { type: "daily-notes", keys: [HABIT_KEY], maxDays: 400 } },
    ]
    : [
      { name: "vault:query:csv-rows", scope: { type: "csv-file", path: HABIT_CSV_PATH, columns: ["date", HABIT_KEY], keyColumn: "date", maxDays: 400 } },
      { name: "vault:action:upsert-csv-row", scope: { type: "csv-file", path: HABIT_CSV_PATH, columns: ["date", HABIT_KEY], keyColumn: "date", maxDays: 400 } },
    ];
  return `<script type="application/frostflake-manifest+json">${JSON.stringify({ version: 1, capabilities })}</script>\n`;
}

function habitArtifact(target: "daily" | "csv"): string {
  const markup = `<h2>Habit tracker</h2><p id="status">Loading habits…</p><div id="strip" style="display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px"></div><p id="streak"></p>`;
  const app = String.raw`
const status = $("status"), strip = $("strip"), streak = $("streak");
const target = "__TARGET__", key = "run:read";
let writable = true;
const iso = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
function daysAgo(n) { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return iso(d); }
function isDone(row) { if (!row) return false; const value = row[key]; return value === true || value === "true"; }
async function load() {
  clear(strip); status.textContent = "Loading habits…";
  try {
    writable = await frostflake.host.canWrite();
    if (!writable) { streak.textContent = ""; status.textContent = "This vault is read-only"; return; }
    const from = daysAgo(399), to = daysAgo(0);
    const data = target === "daily"
      ? await frostflake.query.dailyProperties({ from, to, keys: [key] })
      : await frostflake.query.csvRows({ from, to, columns: ["date", key] });
    for (let i = 6; i >= 0; i--) {
      const day = daysAgo(i), done = isDone(data[day]);
      const label = (writable ? (done ? "Untick " : "Tick ") : "Read-only ") + day;
      button(strip, day.slice(5) + (done ? " ✓" : " ·"), () => tick(day, !done),
        writable ? { "aria-label": label } : { "aria-label": label, disabled: "disabled" });
    }
    let count = 0;
    for (let i = 0; i < 400 && isDone(data[daysAgo(i)]); i++) count++;
    streak.textContent = "Streak: " + count + " day" + (count === 1 ? "" : "s");
    status.textContent = writable
      ? (target === "daily" ? "Ticks live in your daily notes." : "Ticks live in Attachments/habits.csv.")
      : "This vault is read-only";
  } catch (error) { fail(status, error); }
}
async function tick(day, done) {
  if (!writable) { status.textContent = "This vault is read-only"; return; }
  try {
    if (target === "daily") await frostflake.action.setDailyProperty({ day, key, value: done });
    else await frostflake.action.upsertCsvRow({ key: day, cells: { [key]: done ? "true" : "false" } });
    await load();
  } catch (error) { fail(status, error); }
}
void load();
`.replaceAll("__TARGET__", target);
  const base = habitArtifactSource(markup, app);
  return base.replace("<main>", habitManifest(target) + "<main>");
}

export const habit = habitArtifact("daily");
export const habitCsv = habitArtifact("csv");


export function getHabitTemplate(id: string | undefined): { source: string; title: string; description: string } | undefined {
  if (id === "habit") return { title: "Habit tracker · Daily notes",
    description: "Setup choice: keep ticks in daily-note frontmatter, portable to Obsidian and Bases.", source: habit };
  if (id === "habit-csv") return { title: "Habit tracker · CSV file",
    description: "Setup choice: keep ticks in Attachments/habits.csv (create the file with a date,run:read header first).", source: habitCsv };
  return undefined;
}