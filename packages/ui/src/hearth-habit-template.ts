/**
 * The Habits card. Its source is generated from the habits the person names and
 * the place they pick, so it can be checked again later: a source counts as the
 * built-in card only when generating it from its own setup gives the same bytes.
 */
import { CARD_HEAD } from "./hearth-card-sources.ts";

export type Habit = { key: string; label: string };
export type HabitSetup = { target: "daily"; habits: Habit[] } | { target: "csv"; path: string; habits: Habit[] };

export const MAX_HABITS = 7;
const MAX_LABEL = 40;
const KEY = /^[A-Za-z][\w:.-]{0,99}$/;
/** Property names the app and Obsidian already use for something else. */
const RESERVED = new Set(["date", "title", "type", "tags", "tag", "aliases", "alias", "created", "updated", "modified", "status", "inbox", "processed", "cssclasses", "publish"]);
const MAX_DAYS = 90;
/** The names importAttachment gives a habits file: habits.csv or `habits N.csv`. */
const CSV_PATH = /^Attachments\/habits(?: [1-9]\d*)?\.csv$/;

/** The property or column name for a habit: plain letters, unique in its card. */
export function habitKeys(labels: readonly string[]): Habit[] {
  const taken = new Set<string>();
  const habits: Habit[] = [];
  for (const raw of labels) {
    const label = raw.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL);
    if (!label || habits.length >= MAX_HABITS || habits.some((habit) => habit.label.toLowerCase() === label.toLowerCase())) continue;
    const plain = label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    const base = /^[a-z]/.test(plain) && !RESERVED.has(plain) ? plain : `habit${plain ? `-${plain}` : ""}`;
    let key = base;
    for (let next = 2; taken.has(key); next++) key = `${base}-${next}`;
    taken.add(key);
    habits.push({ key, label });
  }
  return habits;
}

function manifest(setup: HabitSetup): string {
  const keys = setup.habits.map(({ key }) => key);
  const scope = setup.target === "daily" ? { type: "daily-notes", keys, maxDays: MAX_DAYS }
    : { type: "csv-file", path: setup.path, columns: ["date", ...keys], keyColumn: "date", maxDays: MAX_DAYS };
  const names = setup.target === "daily"
    ? ["vault:query:daily-properties", "vault:action:set-daily-property"]
    : ["vault:query:csv-rows", "vault:action:upsert-csv-row"];
  return json({ version: 1, capabilities: names.map((name) => ({ name, scope })) });
}
const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

const APP = String.raw`const DAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const SPAN = 90;
const iso = date => date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
const ago = days => { const date = new Date(); date.setHours(12, 0, 0, 0); date.setDate(date.getDate() - days); return iso(date); };
const ticked = (rows, day, key) => { const value = rows[day] && rows[day][key]; return value === true || value === "true"; };
const streak = (rows, key) => {
  let days = 0;
  // Today still counts as open: a streak ends only when a whole day was missed.
  for (let step = ticked(rows, ago(0), key) ? 0 : 1; step < SPAN && ticked(rows, ago(step), key); step++) days++;
  return days;
};
async function load() {
  const mine = ++turn, keys = habits.map(habit => habit.key), from = ago(SPAN - 1), to = ago(0);
  try {
    const writable = await frostflake.host.canWrite();
    const rows = target === "daily"
      ? await frostflake.query.dailyProperties({ from, to, keys })
      : await frostflake.query.csvRows({ from, to, columns: ["date", ...keys] });
    if (mine !== turn) return;
    const list = $("rows");
    list.textContent = "";
    for (const habit of habits) {
      const days = streak(rows, habit.key), week = make("div", "week");
      for (let step = 6; step >= 0; step--) {
        const day = ago(step), done = ticked(rows, day, habit.key);
        const cell = button("tick", DAYS[new Date(day + "T12:00:00").getDay()], () => tick(habit, day, !done), {
          "aria-label": (writable ? done ? "Untick " : "Tick " : done ? "Done: " : "Not done: ") + habit.label + ", " + day,
          "aria-pressed": String(done),
        });
        if (!step) cell.setAttribute("aria-current", "date");
        if (!writable) cell.setAttribute("disabled", "");
        add(week, cell);
      }
      const name = make("div", "stack");
      add(name, make("span", "title", habit.label), make("span", "streak", days ? "Streak: " + days + (days === 1 ? " day" : " days") : "No streak yet"));
      add(list, add(make("div", "habit"), name, week));
    }
    say(writable ? "" : "This vault is read-only");
  } catch (error) { if (mine === turn) problem(error); }
  ready();
}
async function tick(habit, day, done) {
  try {
    if (target === "daily") await frostflake.action.setDailyProperty({ day, key: habit.key, value: done });
    else await frostflake.action.upsertCsvRow({ key: day, cells: { [habit.key]: done ? "true" : "false" } });
    await load();
  } catch (error) { await load(); problem(error); }
}
document.addEventListener("refresh", load);
void load();
`;

export function habitSource(setup: HabitSetup): string {
  return `<!doctype html><meta charset="utf-8"><script type="application/frostflake-manifest+json">${manifest(setup)}</script>\n`
    + `<main id="card" aria-busy="true"><h2>Habits</h2><div id="rows" data-ui="list"></div><p id="status" role="status" data-ui="empty" hidden></p></main>`
    + `<script>${CARD_HEAD}const target = ${json(setup.target)};\nconst habits = ${json(setup.habits)};\n${APP}</script>`;
}

/** The setup a Habits source was generated from, or null when any byte differs. */
export function readHabitSetup(source: string): HabitSetup | null {
  try {
    const habits = JSON.parse(/\nconst habits = (\[.*\]);\n/.exec(source)?.[1] ?? "null") as Habit[] | null;
    const scope = JSON.parse(/<script type="application\/frostflake-manifest\+json">(.*)<\/script>/.exec(source)?.[1] ?? "null")?.capabilities?.[0]?.scope;
    if (!Array.isArray(habits) || !habits.length || habits.length > MAX_HABITS || !scope) return null;
    if (!habits.every(({ key, label }) => typeof key === "string" && KEY.test(key) && typeof label === "string"
      && label.length > 0 && label.length <= MAX_LABEL)) return null;
    const list = habits.map(({ key, label }) => ({ key, label }));
    const made = habitKeys(list.map(({ label }) => label));
    const same = (other: Habit[]) => list.length === other.length
      && list.every((habit, at) => habit.key === other[at].key && habit.label === other[at].label);
    const keys = list.map(({ key }) => key);
    if (new Set(keys).size !== keys.length || keys.some((key) => RESERVED.has(key))
      || (!same(made) && !same(FIRST_HABITS))) return null;
    if (scope.type === "csv-file" && (typeof scope.path !== "string" || !CSV_PATH.test(scope.path))) return null;
    const setup: HabitSetup = scope.type === "csv-file" ? { target: "csv", path: scope.path, habits: list } : { target: "daily", habits: list };
    return habitSource(setup) === source ? setup : null;
  } catch { return null; }
}

/** The first line of a new habits file. */
export function habitCsvHeader(habits: readonly Habit[]): string {
  return `${["date", ...habits.map(({ key }) => key)].join(",")}\n`;
}

/** What a card holds before its setup, and what the first Habits cards kept. */
export const FIRST_HABITS: Habit[] = [{ key: "run:read", label: "Read" }];
export const habit = habitSource({ target: "daily", habits: FIRST_HABITS });
export const habitCsv = habitSource({ target: "csv", path: "Attachments/habits.csv", habits: FIRST_HABITS });
