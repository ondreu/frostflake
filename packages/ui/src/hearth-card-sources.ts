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
export const DAYS = String.raw`const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const at = day => { const [year, month, date] = day.split("-").map(Number); return new Date(year, month - 1, date, 12); };
const iso = date => date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
const today = () => iso(new Date());
const plus = (day, days) => { const date = at(day); date.setDate(date.getDate() + days); return iso(date); };
`;
/** A day as a reader says it. */
export const DUE = String.raw`const due = day => {
  const now = today();
  if (day === now) return "Today";
  if (day === plus(now, 1)) return "Tomorrow";
  if (day === plus(now, -1)) return "Yesterday";
  const date = at(day);
  if (day > now && day < plus(now, 7)) return DAYS[date.getDay()];
  return MONTHS[date.getMonth()].slice(0, 3) + " " + date.getDate() + (date.getFullYear() === new Date().getFullYear() ? "" : ", " + date.getFullYear());
};
`;
/** The words of a task or a checkbox: `said` for a name, `titled` with its links. */
export const TITLED = String.raw`const said = item => item.words ? item.words.map(word => word.text).join("") : item.text;
const titled = item => item.words ? add(make("span", "title"), ...item.words.map(({ text, token }) => token ? button("link", text, open(token), { "aria-label": "Open " + text }) : make("span", undefined, text))) : make("span", "title", item.text);
`;
const TASK_ROW = DUE + TITLED + String.raw`const taskRow = (task, dated) => {
  const finished = task.status === "done" || task.status === "cancelled";
  const row = make("div", "row", undefined, finished ? { "data-tone": "done" } : {});
  const check = button("check", "", async () => {
    check.setAttribute("disabled", "");
    row.setAttribute("data-tone", finished ? "on" : "done");
    try { await frostflake.action.toggleTask({ token: task.token }); await load(); }
    catch (error) { await load(); problem(error); }
  }, { "aria-label": (finished ? "Reopen " : "Complete ") + said(task) });
  const text = make("span", "stack");
  add(text, titled(task));
  const meta = make("span", "meta");
  if (dated && task.due) add(meta, make("span", undefined, due(task.due), !finished && task.due < today() ? { "data-tone": "late" } : {}));
  if (task.note) add(meta, button("link", task.note.title, open(task.note.token), { "aria-label": "Open " + task.note.title }));
  if (meta.childNodes.length) add(text, meta);
  return add(row, check, text);
};
`;
const NOTE_ROW = String.raw`const noteRow = note => button("note", note.title, open(note.token));
`;

export function artifact(markup: string, app: string): string {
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


export const month = artifact(
  '<h2>Month</h2><input id="view" value="" hidden><div data-ui="nav"><span id="range" data-ui="title"></span><span data-ui="spacer"></span><button id="now" data-ui="link" hidden>Today</button><button id="before" data-ui="chip" aria-label="Previous month">‹</button><button id="after" data-ui="chip" aria-label="Next month">›</button></div><div id="days" data-ui="month"></div><div id="rows" data-ui="list"></div>',
  DAYS + TASK_ROW + NOTE_ROW + String.raw`let chosen = today(), followed = today();
const short = day => MONTHS[at(day).getMonth()].slice(0, 3) + " " + at(day).getDate();
const choose = day => { chosen = day; $("view").value = day === today() ? "" : day; void load(); };
const move = step => {
  const date = at(chosen), first = new Date(date.getFullYear(), date.getMonth() + step, 1, 12), now = today();
  choose(iso(first).slice(0, 7) === now.slice(0, 7) ? now : iso(first));
};
async function load() {
  const mine = ++turn, now = today();
  if (chosen === followed) chosen = now;
  followed = now;
  const date = at(chosen), length = new Date(date.getFullYear(), date.getMonth() + 1, 0, 12).getDate();
  const first = chosen.slice(0, 8) + "01", last = chosen.slice(0, 8) + String(length).padStart(2, "0");
  try {
    const [notes, counts, listed] = await Promise.all([
      frostflake.query.dailyNotes({ from: first, to: last }),
      frostflake.query.dueDays({ from: first, to: last }),
      frostflake.query.tasks({ query: "not done\ndue on " + chosen }),
    ]);
    if (mine !== turn) return;
    $("range").textContent = MONTHS[date.getMonth()] + " " + date.getFullYear();
    show($("now"), chosen !== now);
    const grid = $("days");
    grid.textContent = "";
    for (const name of ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]) add(grid, make("span", "meta", name, { "aria-hidden": "true" }));
    for (let number = 1; number <= length; number++) {
      const day = chosen.slice(0, 8) + String(number).padStart(2, "0"), weekday = at(day).getDay();
      const due = counts.find(entry => entry.day === day), count = due ? due.count : 0, note = notes.some(entry => entry.day === day);
      const cell = button("day", undefined, () => choose(day), {
        "aria-pressed": String(day === chosen),
        "aria-label": DAYS[weekday] + ", " + MONTHS[date.getMonth()] + " " + number
          + (count ? ", " + count + (count === 1 ? " task" : " tasks") : "") + (note ? ", daily note" : ""),
      });
      if (number === 1) cell.setAttribute("style", "grid-column-start: " + ((weekday + 6) % 7 + 1));
      if (day === now) cell.setAttribute("aria-current", "date");
      const marks = make("span", "dot");
      if (note) add(marks, make("span", undefined, "", { "data-tone": "on" }));
      if (count) add(marks, make("span", undefined, "", { "data-tone": day < now ? "late" : "due" }));
      add(grid, add(cell, make("span", "title", String(number)), marks));
    }
    const rows = $("rows"), entry = notes.find(note => note.day === chosen);
    rows.textContent = "";
    if (entry) add(rows, noteRow({ title: "Daily note", token: entry.token }));
    for (const task of listed) add(rows, taskRow(task, false));
    say(entry || listed.length ? "" : "Nothing on " + (chosen === now ? "today" : DAYS[at(chosen).getDay()] + ", " + short(chosen)) + ".");
  } catch (error) { if (mine === turn) problem(error); }
  ready();
}
$("before").addEventListener("click", () => move(-1));
$("after").addEventListener("click", () => move(1));
$("now").addEventListener("click", () => choose(today()));
$("view").addEventListener("input", () => choose($("view").value));
document.addEventListener("refresh", load);
void load();
`,
);

export const list = artifact(
  '<h2>List</h2><div id="rows" data-ui="list"></div><div id="actions" data-ui="actions" hidden><button id="ticked" data-ui="link" hidden></button><button id="open" data-ui="link"></button></div><div id="entry" data-ui="entry" hidden><input id="line" data-ui="field" aria-label="Add to the list" placeholder="Add to the list" maxlength="400"><button id="add" data-ui="primary">Add</button></div>',
  TITLED + String.raw`let token = "", ticked = false, busy = false;
const itemRow = item => {
  const row = make("div", "row", undefined, item.done ? { "data-tone": "done" } : {});
  const check = button("check", "", async () => {
    check.setAttribute("disabled", "");
    row.setAttribute("data-tone", item.done ? "on" : "done");
    try { await frostflake.action.toggleTask({ token: item.token }); await load(); }
    catch (error) { await load(); problem(error); }
  }, { "aria-label": (item.done ? "Untick " : "Tick ") + said(item) });
  return add(row, check, add(make("span", "stack"), titled(item)));
};
async function load() {
  const mine = ++turn;
  try {
    const [list, canWrite] = await Promise.all([frostflake.query.checkboxes({}), frostflake.host.canWrite()]);
    if (mine !== turn) return;
    const items = list ? list.items : [], open = items.filter(item => !item.done), done = items.filter(item => item.done);
    token = list ? list.token : "";
    $("rows").textContent = "";
    for (const item of ticked ? [...open, ...done] : open) add($("rows"), itemRow(item));
    show($("actions"), Boolean(list));
    show($("ticked"), Boolean(list && list.done));
    $("ticked").textContent = list ? (ticked ? "Hide " : "Show ") + list.done + " ticked" : "";
    $("open").textContent = list && list.open > open.length ? "Open all " + list.open : "Open note";
    show($("entry"), Boolean(list) && canWrite);
    say(!list ? "Pick a note with Choose note in this card’s menu." : open.length ? "" : list.done ? "All ticked." : "No checkboxes in this note yet.");
  } catch (error) { if (mine === turn) problem(error); }
  ready();
}
async function save() {
  const line = $("line").value.trim();
  if (!line || busy) return;
  busy = true;
  try { await frostflake.action.appendNote({ token, line: "- [ ] " + line }); $("line").value = ""; await load(); }
  catch (error) { problem(error); }
  busy = false;
}
$("add").addEventListener("click", save);
$("line").addEventListener("submit", save);
$("ticked").addEventListener("click", () => { ticked = !ticked; void load(); });
$("open").addEventListener("click", () => open(token)());
document.addEventListener("refresh", load);
void load();
`,
);

/** One record of the card's own: read it, replace it on a press, and take a change from another window. */
const KEPT = String.raw`let kept = null;
const read = records => { kept = records.length ? records[records.length - 1] : null; return kept && kept.v && typeof kept.v === "object" ? kept.v : null; };
const keep = async value => {
  try { await frostflake.state.replace([kept ? { id: kept.id, v: value } : value]); say(""); }
  catch (error) { say(error && error.message === "state_conflict" ? "This card changed in another window. Try again." : "That could not be saved. Try again."); }
  return read(await frostflake.state.get());
};
`;

/**
 * The moment it ends is kept, not the seconds left: closing Hearth, scrolling
 * away or another device cannot make it late. It ticks only while it runs.
 */
export const focusTimer = artifact(
  '<h2>Focus timer</h2><p id="phase" data-ui="meta" role="status"></p><p id="left" data-ui="big" role="timer"></p><div data-ui="actions"><button id="go" data-ui="primary"></button><button id="stop" data-ui="chip" hidden></button></div><p id="count" data-ui="meta"></p>',
  DAYS + KEPT + String.raw`const LENGTH = { focus: 25 * 60000, break: 5 * 60000 }, FORGET = 60 * 60000;
let state = null, ticking = 0;
const whole = value => typeof value === "number" && Number.isFinite(value) ? value : 0;
const view = () => {
  const now = Date.now(), saved = state || {}, phase = saved.phase === "break" ? "break" : "focus";
  const ends = whole(saved.ends), left = Math.min(LENGTH[phase], Math.max(0, whole(saved.left)));
  let count = saved.day === today() ? Math.max(0, Math.floor(whole(saved.count))) : 0;
  if (ends > now) return { mode: "running", phase, left: Math.min(LENGTH[phase], ends - now), ends, count };
  if (ends) {
    if (phase === "focus" && iso(new Date(ends)) === today()) count++;
    return { mode: now - ends < FORGET ? "ended" : "idle", phase: now - ends < FORGET ? phase : "focus", left: 0, count };
  }
  return left ? { mode: "paused", phase, left, count } : { mode: "idle", phase, left: 0, count };
};
const clock = time => { const seconds = Math.ceil(time / 1000); return String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0"); };
const next = now => now.mode === "ended" ? (now.phase === "focus" ? "break" : "focus") : now.phase;
function draw() {
  clearTimeout(ticking);
  const now = view(), coming = next(now);
  $("phase").textContent = now.mode === "ended" ? (now.phase === "focus" ? "Well done. Time for a break." : "The break is over.")
    : now.mode === "paused" ? "Paused" : now.phase === "break" ? "Break" : "Focus";
  $("left").textContent = clock(now.mode === "running" || now.mode === "paused" ? now.left : LENGTH[coming]);
  $("go").textContent = now.mode === "running" ? "Pause" : now.mode === "paused" ? "Resume" : coming === "break" ? "Start the break" : "Start";
  $("stop").textContent = now.mode === "ended" ? "Not now" : now.phase === "break" ? "Skip the break" : "Stop";
  show($("stop"), now.mode !== "idle");
  $("count").textContent = now.count ? now.count + (now.count === 1 ? " session" : " sessions") + " finished today" : "";
  if (now.mode === "running") ticking = setTimeout(draw, now.left % 1000 || 1000);
  ready();
}
const set = async (phase, ends, left, count) => { state = await keep({ phase, ends, left, day: today(), count }); draw(); };
$("go").addEventListener("click", () => {
  const now = view(), phase = next(now);
  if (now.mode === "running") return set(phase, 0, now.left, now.count);
  return set(phase, Date.now() + (now.mode === "paused" ? now.left : LENGTH[phase]), 0, now.count);
});
$("stop").addEventListener("click", () => set("focus", 0, 0, view().count));
async function load() {
  try { state = read(await frostflake.state.get()); draw(); } catch (error) { problem(error); ready(); }
}
frostflake.state.onchange = records => { state = read(records); draw(); };
document.addEventListener("refresh", load);
void load();
`,
);

export const worldClock = artifact(
  '<h2>Clock</h2><div data-ui="date"><span id="time" data-ui="big"></span><span data-ui="stack"><span id="day" data-ui="title"></span><span id="week" data-ui="meta"></span></span></div><div id="rows" data-ui="list"></div><div id="find" data-ui="entry" hidden><input id="city" data-ui="field" aria-label="Find a city" placeholder="Find a city" maxlength="60"></div><div id="found" data-ui="list"></div><div data-ui="actions"><button id="edit" data-ui="link">Add a city</button></div>',
  DAYS + KEPT + String.raw`const MOST = 3;
let chosen = [], editing = false, ticking = 0;
const cities = value => (value && Array.isArray(value.cities) ? value.cities : [])
  .filter(city => city && typeof city.name === "string" && typeof city.zone === "string").slice(0, MOST);
const week = date => {
  const thursday = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 3 - (date.getDay() + 6) % 7, 12);
  const first = new Date(thursday.getFullYear(), 0, 4, 12);
  return 1 + Math.round(((thursday - first) / 86400000 - 3 + (first.getDay() + 6) % 7) / 7);
};
const two = number => String(number).padStart(2, "0");
const time = (hours, minutes, hour12) => hour12 ? (hours % 12 || 12) + ":" + two(minutes) + (hours < 12 ? " AM" : " PM") : two(hours) + ":" + two(minutes);
const apart = minutes => {
  if (!minutes) return "Same time";
  const size = Math.abs(minutes), hours = Math.floor(size / 60), rest = size % 60;
  return (hours ? hours + " h" : "") + (hours && rest ? " " : "") + (rest ? rest + " min" : "") + (minutes > 0 ? " ahead" : " behind");
};
async function draw() {
  clearTimeout(ticking);
  const mine = ++turn;
  try {
    const { hour12, offsets } = await frostflake.host.clock({ zones: chosen.map(city => city.zone) });
    if (mine !== turn) return;
    const now = new Date(), here = -now.getTimezoneOffset();
    $("time").textContent = time(now.getHours(), now.getMinutes(), hour12);
    $("day").textContent = DAYS[now.getDay()] + ", " + MONTHS[now.getMonth()] + " " + now.getDate();
    $("week").textContent = "Week " + week(now);
    $("rows").textContent = "";
    for (const city of chosen) {
      const ahead = offsets[city.zone], known = typeof ahead === "number", there = new Date(now.getTime() + (known ? ahead : 0) * 60000);
      const day = there.toISOString().slice(0, 10), row = make("div", "row"), text = make("span", "stack");
      add(text, make("span", "title", city.name), make("span", "meta", !known ? "This device does not know its time" : apart(ahead - here)
        + (day === today() ? "" : day > today() ? ", tomorrow" : ", yesterday")));
      add(row, text);
      if (known) add(row, make("span", "title", time(there.getUTCHours(), there.getUTCMinutes(), hour12)));
      if (editing) add(row, button("link", "Remove", () => change(chosen.filter(other => other !== city)), { "aria-label": "Remove " + city.name }));
      add($("rows"), row);
    }
    show($("find"), editing && chosen.length < MOST);
    if (!editing || chosen.length >= MOST) $("found").textContent = "";
    $("edit").textContent = editing ? "Done" : chosen.length ? "Change cities" : "Add a city";
    ticking = setTimeout(draw, 60000 - Date.now() % 60000 + 20);
  } catch (error) { if (mine === turn) problem(error); }
  ready();
}
const change = async next => {
  chosen = cities(await keep({ cities: next }));
  $("city").value = ""; $("found").textContent = "";
  await draw();
};
let asked = 0;
async function find() {
  const mine = ++asked, text = $("city").value.trim();
  try {
    const found = text ? await frostflake.host.cities({ text }) : [];
    if (mine !== asked) return;
    $("found").textContent = "";
    for (const city of found) add($("found"), button("note", city.name, () => change([...chosen.filter(other => other.name !== city.name), city])));
    say(text && !found.length ? "No city by that name. Try a bigger one nearby." : "");
  } catch (error) { if (mine === asked) problem(error); }
}
$("city").addEventListener("input", find);
$("edit").addEventListener("click", () => { editing = !editing; $("city").value = ""; say(""); void draw(); });
async function load() {
  try { chosen = cities(read(await frostflake.state.get())); } catch (error) { problem(error); }
  await draw();
}
frostflake.state.onchange = records => { chosen = cities(read(records)); void draw(); };
document.addEventListener("refresh", load);
void load();
`,
);
