/**
 * Sources of the built-in cards that are not seeded into a new vault. The four
 * starters live in `crates/pkm-core/src/hearth_templates`, which also seeds
 * them. Own module, so tests need no Vite `?raw` imports.
 */
const DATA_SECTION = `\n<script type="application/json" data-frostflake-state="ndjson">\n</script>\n`;
/** The same helpers the starters carry; a card is one self-contained file. */
export const CARD_HEAD = String.raw`
const $ = id => document.getElementById(id);
const make = (tag, part, text, attrs = {}) => {
  const node = document.createElement(tag);
  if (part) node.setAttribute("data-ui", part);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
};
const add = (parent, ...nodes) => { for (const node of nodes) parent.appendChild(node); return parent; };
const button = (part, text, run, attrs) => { const node = make("button", part, text, attrs); node.addEventListener("click", run); return node; };
const show = (node, yes) => { if (yes) node.removeAttribute("hidden"); else node.setAttribute("hidden", ""); };
const say = text => { $("status").textContent = text; show($("status"), Boolean(text)); };
const problem = error => say(error && error.message ? error.message : "This card could not load.");
const open = token => () => { frostflake.action.openNote({ token }).catch(problem); };
const ready = () => $("card").setAttribute("aria-busy", "false");
let turn = 0;
`;
const DAYS = String.raw`const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const at = day => { const [year, month, date] = day.split("-").map(Number); return new Date(year, month - 1, date, 12); };
const iso = date => date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
const today = () => iso(new Date());
const plus = (day, days) => { const date = at(day); date.setDate(date.getDate() + days); return iso(date); };
`;
const TASK_ROW = String.raw`const due = day => {
  const now = today();
  if (day === now) return "Today";
  if (day === plus(now, 1)) return "Tomorrow";
  if (day === plus(now, -1)) return "Yesterday";
  const date = at(day);
  if (day > now && day < plus(now, 7)) return DAYS[date.getDay()];
  return MONTHS[date.getMonth()].slice(0, 3) + " " + date.getDate() + (date.getFullYear() === new Date().getFullYear() ? "" : ", " + date.getFullYear());
};
const taskRow = (task, dated) => {
  const finished = task.status === "done" || task.status === "cancelled";
  const row = make("div", "row", undefined, finished ? { "data-tone": "done" } : {});
  const check = button("check", "", async () => {
    check.setAttribute("disabled", "");
    row.setAttribute("data-tone", finished ? "on" : "done");
    try { await frostflake.action.toggleTask({ token: task.token }); await load(); }
    catch (error) { await load(); problem(error); }
  }, { "aria-label": (finished ? "Reopen " : "Complete ") + task.text });
  const text = make("span", "stack");
  add(text, make("span", "title", task.text));
  const meta = make("span", "meta");
  if (dated && task.due) add(meta, make("span", undefined, due(task.due), !finished && task.due < today() ? { "data-tone": "late" } : {}));
  if (task.note) add(meta, button("link", task.note.title, open(task.note.token), { "aria-label": "Open " + task.note.title }));
  if (meta.childNodes.length) add(text, meta);
  return add(row, check, text);
};
`;
const NOTE_ROW = String.raw`const noteRow = note => button("note", note.title, open(note.token));
`;

function artifact(markup: string, app: string): string {
  return `<!doctype html><meta charset="utf-8"><main id="card" aria-busy="true">${markup}<p id="status" role="status" data-ui="empty" hidden></p></main><script>${CARD_HEAD}${app}</script>${DATA_SECTION}`;
}

export const pinnedNotes = artifact(
  '<h2>Pinned notes</h2><div id="rows" data-ui="list"></div>',
  NOTE_ROW + String.raw`async function load() {
  const mine = ++turn;
  try {
    const notes = await frostflake.query.pinnedNotes({});
    if (mine !== turn) return;
    $("rows").textContent = "";
    for (const note of notes) add($("rows"), noteRow(note));
    say(notes.length ? "" : "Pin a note from its menu to keep it here.");
  } catch (error) { if (mine === turn) problem(error); }
  ready();
}
document.addEventListener("refresh", load);
void load();
`,
);

export const selectedNote = artifact(
  '<h2>Note</h2><p id="preview" data-ui="lead" hidden></p><div id="actions" data-ui="actions"></div>',
  String.raw`async function load() {
  const mine = ++turn;
  try {
    const note = await frostflake.query.selectedNote({});
    const text = note ? (await frostflake.query.notePreview({ token: note.token })).text : "";
    if (mine !== turn) return;
    $("actions").textContent = "";
    $("preview").textContent = text || "This note is still empty.";
    show($("preview"), Boolean(note));
    if (note) add($("actions"), button("link", "Open " + note.title, open(note.token)));
    say(note ? "" : "Pick a note with Choose note in this card’s menu.");
  } catch (error) { if (mine === turn) problem(error); }
  ready();
}
document.addEventListener("refresh", load);
void load();
`,
);

export const thisWeek = artifact(
  '<h2>This week</h2><input id="view" value="" hidden><div data-ui="nav"><span id="range" data-ui="title"></span><span data-ui="spacer"></span><button id="now" data-ui="link" hidden>Today</button><button id="before" data-ui="chip" aria-label="Previous week">‹</button><button id="after" data-ui="chip" aria-label="Next week">›</button></div><div id="days" data-ui="week"></div><div id="rows" data-ui="list"></div>',
  DAYS + TASK_ROW + NOTE_ROW + String.raw`let chosen = today(), followed = today();
const monday = day => plus(day, -((at(day).getDay() + 6) % 7));
const short = day => MONTHS[at(day).getMonth()].slice(0, 3) + " " + at(day).getDate();
const choose = day => { chosen = day; $("view").value = day === today() ? "" : day; void load(); };
async function load() {
  const mine = ++turn, now = today();
  if (chosen === followed) chosen = now;
  followed = now;
  const first = monday(chosen), days = [0, 1, 2, 3, 4, 5, 6].map(step => plus(first, step));
  try {
    const [notes, tasks] = await Promise.all([
      frostflake.query.dailyNotes({ from: first, to: days[6] }),
      frostflake.query.tasks({ query: "not done\ndue on or after " + first + "\ndue on or before " + days[6] + "\nsort by due asc" }),
    ]);
    if (mine !== turn) return;
    $("range").textContent = short(first) + " – " + short(days[6]);
    show($("now"), chosen !== now);
    $("days").textContent = "";
    for (const day of days) {
      const date = at(day), count = tasks.filter(task => task.due === day).length, note = notes.some(entry => entry.day === day);
      const cell = button("day", undefined, () => choose(day), {
        "aria-pressed": String(day === chosen),
        "aria-label": DAYS[date.getDay()] + ", " + MONTHS[date.getMonth()] + " " + date.getDate()
          + (count ? ", " + count + (count === 1 ? " task" : " tasks") : "") + (note ? ", daily note" : ""),
      });
      if (day === now) cell.setAttribute("aria-current", "date");
      const marks = make("span", "dot");
      if (note) add(marks, make("span", undefined, "", { "data-tone": "on" }));
      if (count) add(marks, make("span", undefined, "", { "data-tone": day < now ? "late" : "due" }));
      add($("days"), add(cell, make("span", "meta", DAYS[date.getDay()].slice(0, 2)), make("span", "title", String(date.getDate())), marks));
    }
    const rows = $("rows"), entry = notes.find(note => note.day === chosen), listed = tasks.filter(task => task.due === chosen);
    rows.textContent = "";
    if (entry) add(rows, noteRow({ title: "Daily note", token: entry.token }));
    for (const task of listed) add(rows, taskRow(task, false));
    say(entry || listed.length ? "" : "Nothing on " + (chosen === now ? "today" : DAYS[at(chosen).getDay()] + ", " + short(chosen)) + ".");
  } catch (error) { if (mine === turn) problem(error); }
  ready();
}
$("before").addEventListener("click", () => choose(plus(chosen, -7)));
$("after").addEventListener("click", () => choose(plus(chosen, 7)));
$("now").addEventListener("click", () => choose(today()));
$("view").addEventListener("input", () => choose($("view").value));
document.addEventListener("refresh", load);
void load();
`,
);

export const lookBack = artifact(
  '<h2>Look back</h2><input id="view" value="" hidden><p data-ui="meta" id="reason"></p><p id="title" data-ui="title"></p><p id="preview" data-ui="lead" hidden></p><div id="actions" data-ui="actions" hidden><button id="open" data-ui="link">Open note</button><button id="another" data-ui="link">Show another</button></div>',
  String.raw`const WHY = { year: "A year ago today", month: "A month ago", week: "A week ago" };
let token = "";
async function load() {
  const mine = ++turn;
  try {
    const note = await frostflake.query.resurfaceNote({ skip: Number($("view").value) || 0 });
    const text = note ? (await frostflake.query.notePreview({ token: note.token })).text : "";
    if (mine !== turn) return;
    token = note ? note.token : "";
    $("reason").textContent = note ? WHY[note.reason] || "From your notes" : "";
    $("title").textContent = note ? note.title : "";
    $("preview").textContent = text; show($("preview"), Boolean(text));
    show($("actions"), Boolean(note)); show($("another"), Boolean(note && note.total > 1));
    say(note ? "" : "Older notes show up here once you have a few.");
  } catch (error) { if (mine === turn) problem(error); }
  ready();
}
$("open").addEventListener("click", () => open(token)());
$("another").addEventListener("click", () => { $("view").value = String((Number($("view").value) || 0) + 1); void load(); });
$("view").addEventListener("input", load);
document.addEventListener("refresh", load);
void load();
`,
);
