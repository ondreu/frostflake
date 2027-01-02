/**
 * Sources of the built-in cards that are pictures first. They load when the
 * library opens or such a card is on the page (hearth-templates.ts). What
 * moves is named with data-motion and run by the app; the code here draws once
 * and then waits. They are drawn on the card as it is, with the theme's text,
 * surface and accent and no colour of their own.
 */
import { artifact, DAYS, DUE, TITLED } from "./hearth-card-sources.ts";

const scene = (title: string) => `<h2>${title}</h2><div id="scene" data-ui="scene"></div><div id="words" data-ui="row"></div>`;

/** Helpers for a picture: numbers that stay the same for the same words, drawings, snow and the words in front. */
const PICTURE = String.raw`const seeded = text => {
  let hash = 2166136261;
  for (const letter of text) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
  const next = () => { hash ^= hash << 13; hash ^= hash >>> 17; hash ^= hash << 5; return (hash >>> 0) / 4294967296; };
  for (let skip = 0; skip < 4; skip++) next();
  return next;
};
const one = number => Math.round(number * 10) / 10;
const draw = (box, style, attrs, ...shapes) => {
  const svg = make("svg", undefined, undefined, { viewBox: box, "aria-hidden": "true", style, ...attrs });
  for (const [tag, values] of shapes) add(svg, make(tag, undefined, undefined, values));
  return svg;
};
const block = (style, attrs) => make("div", undefined, undefined, { style, ...attrs });
// The theme's ink and accent, as strong as asked, on the card's own surface.
const ink = part => "color-mix(in srgb, var(--color-text) " + part + "%, var(--color-surface))";
const warm = part => "color-mix(in srgb, var(--color-accent) " + part + "%, var(--color-surface))";
const snow = (count, next) => {
  const layer = block("position: absolute; top: 0; left: 0; width: 100%; height: 100%", { "aria-hidden": "true" });
  for (let at = 0; at < count; at++) {
    const size = 2 + Math.round(next() * 3), time = 9 + next() * 9;
    add(layer, block("position: absolute; left: " + one((at + next()) / count * 100) + "%; top: " + one(12 + next() * 70) + "%; width: " + size + "px; height: " + size
      + "px; border-radius: 50%; background: " + ink(38) + "; opacity: " + one(.5 + next() * .5) + "; --motion-time: " + one(time) + "s; --motion-delay: -" + one(next() * time)
      + "s; --motion-x: " + one(next() * 20 - 10) + "px; --motion-y: 30cqh", { "data-motion": "fall" }));
  }
  return layer;
};
const text = (title, meta) => add(make("span", "stack"), make("span", "title", title), make("span", "meta", meta));
const tell = (title, meta, ...buttons) => { $("words").textContent = ""; add($("words"), text(title, meta), ...buttons); };
const many = (count, name) => count + " " + name + (count === 1 ? "" : "s");
`;

export const snowflake = artifact(scene("Snowflake"), DAYS + PICTURE + String.raw`const turned = (along, aside, arm) => {
  const angle = arm * Math.PI / 3 - Math.PI / 2;
  return one(along * Math.cos(angle) - aside * Math.sin(angle)) + " " + one(along * Math.sin(angle) + aside * Math.cos(angle));
};
// The date gives the crystal; every finished task adds a pair of branches to each arm, in the accent, a daily note the star inside.
const crystal = (day, done, note, style, width) => {
  const next = seeded(day), lines = [], earned = [], plates = [];
  const near = 32 + next() * 12, far = 60 + next() * 10, tip = Math.floor(next() * 3), ring = 11 + next() * 8, web = next() > .5;
  const branches = [[near, 15 + next() * 11], [far, 11 + next() * 9]];
  for (const at of [48, 78, 24, 70, 40, 85].slice(0, done)) branches.push([at + next() * 4, 7 + next() * (at > 60 ? 7 : 12)]);
  for (let arm = 0; arm < 6; arm++) {
    const to = (along, aside) => turned(along, aside, arm);
    lines.push("M0 0L" + to(92, 0));
    branches.forEach(([at, long], index) => (index < 2 ? lines : earned).push("M" + to(at + long / 2, -long * .866) + "L" + to(at, 0) + "L" + to(at + long / 2, long * .866)));
    if (tip === 0) plates.push("M" + to(84, 0) + "L" + to(91, -4) + "L" + to(98, 0) + "L" + to(91, 4) + "Z");
    if (tip === 1) lines.push("M" + to(96, -7) + "L" + to(86, 0) + "L" + to(96, 7));
    if (tip === 2) plates.push("M" + to(94, -3.5) + "L" + to(97.5, 0) + "L" + to(94, 3.5) + "L" + to(90.5, 0) + "Z");
    if (note) plates.push("M0 0L" + to(ring, -ring * .5) + "L" + to(ring * 2.3, 0) + "L" + to(ring, ring * .5) + "Z");
    lines.push("M" + to(ring, 0) + "L" + turned(ring, 0, arm + 1));
    if (web) lines.push("M" + to(near, 0) + "L" + turned(near, 0, arm + 1));
  }
  return draw("-100 -100 200 200", style, {}, ["path", { d: plates.join("") || "M0 0", fill: warm(45) }],
    ...[[lines, ink(62)], [earned, "var(--color-accent)"]].map(([paths, stroke]) => ["path", { d: paths.join("") || "M0 0", fill: "none", stroke, "stroke-width": String(width), "stroke-linecap": "round", "stroke-linejoin": "round" }]));
};
let chosen = today(), followed = chosen, shown = "", stood = "";
const name = day => day === today() ? "Today" : DAYS[at(day).getDay()] + ", " + MONTHS[at(day).getMonth()].slice(0, 3) + " " + at(day).getDate();
const sky = $("scene"), big = block("position: absolute; left: 50%; top: max(calc(50cqh - 22px), calc(min(90cqw, max(calc(100cqh - 44px), min(100cqh, 106px))) / 2)); width: min(90cqw, max(calc(100cqh - 44px), min(100cqh, 106px))); height: min(90cqw, max(calc(100cqh - 44px), min(100cqh, 106px))); transform: translate(-50%, -50%)");
const shelf = make("div", "shelf", undefined, { style: "left: 0; right: 0; bottom: 0" });
add(sky, snow(8, seeded("snow")), big, shelf);
async function load() {
  const mine = ++turn, now = today();
  if (chosen === followed) chosen = now;
  followed = now;
  const days = [-6, -5, -4, -3, -2, -1, 0].map(step => plus(now, step));
  if (!days.includes(chosen)) chosen = now;
  try {
    const range = { from: days[0], to: now };
    const [counts, notes] = await Promise.all([frostflake.query.doneDays(range), frostflake.query.dailyNotes(range)]);
    if (mine !== turn) return;
    const of = day => ({ done: (counts.find(entry => entry.day === day) || { count: 0 }).count, note: notes.find(entry => entry.day === day) });
    const show = () => {
      const { done, note } = of(chosen), key = chosen + "/" + Math.min(done, 6) + "/" + Boolean(note);
      if (key !== shown) {
        shown = key;
        big.textContent = "";
        add(big, crystal(chosen, Math.min(done, 6), Boolean(note), "display: block; width: 100%; height: 100%; --motion-time: 1.1s", 2.6));
        big.childNodes[0].setAttribute("data-motion", "grow");
      }
      // The small ones stay as they are while one is pressed: the keyboard keeps its place.
      const week = JSON.stringify(days.map(day => [day, of(day).done, Boolean(of(day).note)]));
      if (week !== stood) { stood = week; fill(); }
      shelf.childNodes.forEach((spot, at) => spot.setAttribute("aria-pressed", String(days[at] === chosen)));
      tell(name(chosen), done || note ? [done && many(done, "task") + " finished", note && "daily note"].filter(Boolean).join(" · ")
        : chosen === now ? "Finish a task and it grows" : "A plain crystal", ...(note ? [button("link", "Open", open(note.token), { "aria-label": "Open daily note" })] : []));
    };
    const fill = () => {
      shelf.textContent = "";
      for (const day of days) {
        const { done: count, note: written } = of(day);
        add(shelf, add(button("spot", undefined, () => { chosen = day; void load(); }, {
          "aria-label": name(day) + ", " + many(count, "task") + " finished" + (written ? ", daily note" : "") }),
        crystal(day, Math.min(count, 2), Boolean(written), "width: 24px; height: 24px", 7)));
      }
    };
    show();
    say("");
  } catch (error) { if (mine === turn) problem(error); }
  ready();
}
document.addEventListener("refresh", load);
void load();
`);

export const valley = artifact(scene("Valley"), DAYS + DUE + TITLED + PICTURE + String.raw`const sky = $("scene"), HOMES = [[34, 88, 1], [90, 80, 1.15], [146, 88, .95], [200, 78, 1.3], [256, 87, 1], [312, 80, 1.15], [366, 88, .95]];
const UNIT = "min(.25cqw, .8cqh)";
let tasks = [], homes = HOMES.map(() => ""), chosen = "", later;
const back = block("position: absolute; top: 0; left: 0; width: 100%; height: 100%", { "aria-hidden": "true" }), village = block("position: absolute; left: 50%; bottom: 0; width: calc(" + UNIT + " * 400); height: calc(" + UNIT + " * 100); transform: translateX(-50%)");
const walls = block("", { "aria-hidden": "true" }), windows = block("");
add(sky, back, add(village, walls, windows), snow(9, seeded("valley")));
const key = task => task.text + "/" + (task.note ? task.note.title : "");
// How far the day is: no place is known, so the sun follows the season of the north.
const light = now => {
  const time = now.getHours() + now.getMinutes() / 60, season = Math.cos((now.getMonth() + now.getDate() / 30 + .3) / 12 * 2 * Math.PI);
  const rise = 6.5 + 1.3 * season, set = 18.5 - 2.2 * season, up = time > rise && time < set, near = Math.min(Math.abs(time - rise), Math.abs(time - set));
  return { up, way: up ? (time - rise) / (set - rise) : ((time - set + 24) % 24) / (24 - set + rise), low: Math.max(0, 1 - near / 1.5), dark: up ? 0 : Math.min(1, near),
    name: near < 1 ? time < 12 ? "at sunrise" : "at sunset" : up ? "by day" : "at night" };
};
const moon = now => {
  const age = (((now.getTime() / 86400000 - 10962.76) / 29.530589) % 1 + 1) % 1, wide = one(10 * Math.abs(Math.cos(2 * Math.PI * age)));
  const inner = age < .25 || age > .5 && age < .75 ? 0 : 1;
  return draw("-11 -11 22 22", "display: block; width: 100%; height: 100%", {}, ["circle", { r: "10", fill: ink(10) }],
    ["path", { d: "M0 -10A10 10 0 0 " + (age < .5 ? 1 : 0) + " 0 10A" + wide + " 10 0 0 " + inner + " 0 -10Z", fill: ink(66) }]);
};
const home = ([x, y, size]) => {
  const wide = 15 * size, high = 17 * size, roof = 13 * size;
  return [["rect", { x: one(x - wide), y: one(y - high), width: one(wide * 2), height: one(high), fill: ink(30) }],
    ["polygon", { points: [[-wide - 4, -high + 1], [0, -high - roof], [wide + 4, -high + 1]].map(([a, b]) => one(x + a) + "," + one(y + b)).join(" "), fill: ink(58) }]];
};
const tree = (x, y, size) => [0, 1, 2].map(row => ["polygon", { points: [[-9 + row * 2, -6 - row * 8], [0, -22 - row * 7], [9 - row * 2, -6 - row * 8]].map(([a, b]) => one(x + a * size) + "," + one(y + b * size)).join(" "), fill: ink(44 - row * 5) }]);
function paint() {
  clearTimeout(later);
  const now = new Date(), { up, way, low, dark, name } = light(now), next = seeded("stars");
  back.textContent = ""; walls.textContent = "";
  if (dark > .2) for (let at = 0; at < 16; at++) {
    add(back, block("position: absolute; left: " + one(next() * 98 + 1) + "%; top: " + one(next() * 40 + 2) + "%; width: 2px; height: 2px; border-radius: 50%; background: " + ink(60) + "; --motion-time: " + one(3 + next() * 4)
      + "s; --motion-delay: -" + one(next() * 6) + "s; opacity: " + one(dark * .9), at % 3 ? {} : { "data-motion": "twinkle" }));
  }
  // The sun glows wider the lower it stands.
  const orb = block("position: absolute; left: " + one(10 + way * 80) + "%; top: " + one(46 - 32 * Math.sin(Math.PI * way)) + "%; width: min(28px, 18cqh); height: min(28px, 18cqh); transform: translate(-50%, -50%); border-radius: 50%;"
    + (up ? "background: " + warm(50 + low * 30) + "; box-shadow: 0 0 " + Math.round(18 + low * 40) + "px " + Math.round(6 + low * 22) + "px color-mix(in srgb, var(--color-accent) " + Math.round(14 + low * 12) + "%, transparent)" : ""));
  add(back, up ? orb : add(orb, moon(now)));
  // Hills that end in the card, each nearer one a little stronger.
  const hill = (strength, high, d) => add(back, draw("0 0 100 100", "position: absolute; left: 0; bottom: 0; width: 100%; height: min(" + high + "%, " + Math.round(high * .9) + "cqw)", { preserveAspectRatio: "none" }, ["path", { d, fill: ink(strength) }]));
  hill(5, 66, "M4 100C12 60 17 16 27 14C37 12 41 58 51 50C59 44 63 4 73 6C84 8 88 60 97 100Z");
  hill(8, 50, "M0 100C8 40 22 20 36 36C48 50 58 30 72 20C86 10 94 50 100 100Z");
  hill(13, 30, "M0 100C1 40 14 20 34 24C54 28 72 10 88 20C98 26 99 60 100 100Z");
  add(walls, draw("0 0 400 100", "position: absolute; top: 0; left: 0; width: 100%; height: 100%; overflow: visible", {},
    ...[[62, 78, 1.05], [118, 80, .9], [172, 82, .8], [229, 78, 1], [284, 80, 1.1], [341, 80, .9]].flatMap(place => tree(...place)),
    ...HOMES.flatMap(home), ...[[64, 100, 1.1], [283, 100, 1.2], [174, 99, .9]].flatMap(place => tree(...place))));
  for (const at of [1, 3, 5]) add(walls, block("position: absolute; left: " + one((HOMES[at][0] + 9) / 4) + "%; top: " + one(HOMES[at][1] - 33 * HOMES[at][2]) + "%; width: 7px; height: 7px; border-radius: 50%; background: " + ink(30)
    + "; opacity: .6; --motion-time: " + (6 + at) + "s; --motion-delay: -" + at + "s; --motion-y: 16cqh", { "data-motion": "rise" }));
  sky.setAttribute("aria-label", "A winter valley, " + name);
  lights();
  if (!document.hidden) later = setTimeout(paint, 600000);
}
const glow = name => "background: var(--color-accent); box-shadow: 0 0 10px 2px color-mix(in srgb, var(--color-accent) 45%, transparent)" + (name === chosen ? ", 0 0 0 2px var(--color-surface), 0 0 0 4px var(--color-accent)" : "");
let panes = [], stood = "";
// The windows and the words alone: a press leaves sky, snow and smoke as they are.
function lights() {
  const now = JSON.stringify(homes);
  if (now !== stood) { stood = now; build(); }
  for (const [spot, pane, size, name] of panes) {
    spot.setAttribute("aria-pressed", String(name === chosen));
    pane.setAttribute("style", size + glow(name));
  }
  const task = tasks.find(entry => key(entry) === chosen);
  if (!task) { tell(tasks.length ? many(tasks.length, "task") + " for today" : "All quiet", tasks.length > 1 ? "Press a lit window" : tasks.length ? "Press the lit window" : "Nothing is due today"); return; }
  tell(said(task), [task.due && due(task.due), task.note && task.note.title].filter(Boolean).join(" · "),
    button("link", "Done", async () => {
      try { await frostflake.action.toggleTask({ token: task.token }); chosen = ""; await load(); }
      catch (error) { await load(); problem(error); }
    }, { "aria-label": "Complete " + said(task) }), ...(task.note ? [button("link", "Open", open(task.note.token), { "aria-label": "Open " + task.note.title })] : []));
}
function build() {
  windows.textContent = "";
  panes = [];
  HOMES.forEach(([x, y, size], at) => {
    const name = homes[at], place = "left: " + one(x / 4) + "%; top: " + one(y - 9 * size) + "%";
    const wide = "display: block; width: calc(" + UNIT + " * " + one(10 * size) + "); height: calc(" + UNIT + " * " + one(9 * size) + "); border-radius: 1px; ", pane = make("span", undefined, undefined, { style: wide + "background: " + ink(16) });
    if (!name) { add(windows, add(block("position: absolute; transform: translate(-50%, -50%); " + place, { "aria-hidden": "true" }), pane)); return; }
    const spot = button("spot", undefined, () => { chosen = chosen === name ? "" : name; lights(); }, { style: place, "aria-label": said(tasks.find(entry => key(entry) === name)) });
    panes.push([spot, pane, wide, name]);
    add(windows, add(spot, pane));
  });
}
async function load() {
  const mine = ++turn;
  try {
    const found = await frostflake.query.tasks({ query: "not done\ndue on or before today\nsort by due asc" });
    if (mine !== turn) return;
    tasks = found;
    // A task stays in its house; a new one moves into the middle first.
    const keys = tasks.map(key);
    homes = homes.map(name => keys.includes(name) ? name : "");
    for (const at of [3, 1, 5, 2, 4, 0, 6]) if (!homes[at]) homes[at] = keys.find(name => !homes.includes(name)) || "";
    if (!homes.includes(chosen)) chosen = "";
    say("");
  } catch (error) { if (mine === turn) problem(error); }
  if (mine === turn) paint();
  ready();
}
sky.setAttribute("role", "group");
document.addEventListener("refresh", load);
document.addEventListener("visibilitychange", () => { if (document.hidden) clearTimeout(later); else paint(); });
void load();
`);

export const constellation = artifact(scene("Constellation"), PICTURE + String.raw`const MOST = 40, PLOUGH = [[14, 34], [30, 26], [43, 36], [57, 44], [61, 70], [82, 73], [85, 42]];
const sky = $("scene"), whole = "position: absolute; top: 0; left: 0; width: 100%; height: 100%";
const line = (d, color, width, opacity) => ["path", { d: d || "M0 0", fill: "none", stroke: color, "stroke-width": String(width), "stroke-opacity": String(opacity), "stroke-linecap": "round", "vector-effect": "non-scaling-stroke" }];
const dust = seeded("dust"), far = Array.from({ length: 40 }, () => "M" + one(dust() * 100) + " " + one(dust() * 100) + "h.01").join("");
const star = (size, strong) => "display: block; width: " + one(size) + "px; height: " + one(size) + "px; border-radius: 50%; background: " + (strong ? "var(--color-accent)" : ink(72))
  + "; box-shadow: 0 0 " + one(size * 1.6) + "px " + one(size / 4) + "px color-mix(in srgb, var(--color-accent) 30%, transparent)";
let notes = [], links = [], places = [], stars = [], near = null, lines = null, chosen = -1, drawn = "";
// Linked notes pull each other near, all push each other away: the same notes give the same sky.
const settle = () => {
  const spots = notes.map(note => { const next = seeded(note.title); return [next() * 160, next() * 100]; });
  for (let round = 0; round < 90; round++) {
    const heat = 5 * (1 - round / 90), moves = spots.map(() => [0, 0]);
    for (let a = 0; a < spots.length; a++) for (let b = a + 1; b < spots.length; b++) {
      const x = spots[a][0] - spots[b][0] || .1, y = spots[a][1] - spots[b][1] || .1, push = 260 / (x * x + y * y);
      moves[a][0] += x * push; moves[a][1] += y * push; moves[b][0] -= x * push; moves[b][1] -= y * push;
    }
    for (const [a, b] of links) {
      const x = spots[a][0] - spots[b][0], y = spots[a][1] - spots[b][1], pull = .12;
      moves[a][0] -= x * pull; moves[a][1] -= y * pull; moves[b][0] += x * pull; moves[b][1] += y * pull;
    }
    spots.forEach((spot, at) => {
      const x = moves[at][0] + (80 - spot[0]) * .03, y = moves[at][1] + (50 - spot[1]) * .05, long = Math.hypot(x, y) || 1, step = Math.min(long, heat);
      spot[0] += x / long * step; spot[1] += y / long * step;
    });
  }
  const fit = (axis, from, to) => {
    const all = spots.map(spot => spot[axis]), low = Math.min(...all), high = Math.max(...all);
    return spots.map(spot => high - low < 1 ? (from + to) / 2 : one(from + (spot[axis] - low) / (high - low) * (to - from)));
  };
  const across = fit(0, 7, 93), down = fit(1, 8, 92);
  return across.map((x, at) => [x, down[at]]);
};
function paint() {
  const first = !sky.childNodes.length;
  sky.textContent = "";
  const field = block(whole + "; --motion-time: 1s", first ? { "data-motion": "appear" } : {});
  const path = list => list.map(([a, b]) => "M" + places[a].join(" ") + "L" + places[b].join(" ")).join("");
  const pairs = notes.length ? links : PLOUGH.slice(1).map((_, at) => [at, at + 1]).concat([[3, 6]]);
  add(sky, field);
  const lined = draw("0 0 100 100", whole, { preserveAspectRatio: "none" }, line(far, ink(30), 1.4, 1), line(path(pairs), ink(45), 1, 1), line("", "var(--color-accent)", 1.6, 1));
  lines = lined.childNodes[1]; near = lined.childNodes[2];
  add(field, lined);
  stars = [];
  places.forEach(([x, y], at) => {
    const note = notes[at], count = pairs.filter(link => link.includes(at)).length, place = "left: " + x + "%; top: " + y + "%";
    const light = make("span", undefined, undefined, { style: star(5 + Math.min(count, 7), note && note.pinned) + "; --motion-time: " + (4 + at % 5) + "s; --motion-delay: -" + at % 7 + "s", ...(at % 3 ? {} : { "data-motion": "twinkle" }) });
    if (!note) { add(field, add(block("position: absolute; transform: translate(-50%, -50%); " + place, { "aria-hidden": "true" }), light)); return; }
    const spot = button("spot", undefined, () => { chosen = chosen === at ? -1 : at; mark(path); }, { "aria-label": note.title + (count ? ", " + many(count, "link") : ""), style: place });
    stars.push([spot, place]);
    add(field, add(spot, light));
  });
  mark(path);
}
// What a press changes: the chosen star, its links and the words.
function mark(path) {
  const own = links.filter(link => link.includes(chosen)), joined = new Set(own.flat()), note = notes[chosen];
  near.setAttribute("d", path(own) || "M0 0");
  lines.setAttribute("stroke-opacity", chosen < 0 ? "1" : ".4");
  stars.forEach(([spot, place], at) => {
    spot.setAttribute("aria-pressed", String(at === chosen));
    spot.setAttribute("style", place + (at === chosen ? "; box-shadow: inset 0 0 0 1.5px var(--color-accent)" : chosen < 0 || joined.has(at) ? "" : "; opacity: .4"));
  });
  if (note) tell(note.title, joined.size ? "Linked to " + many(joined.size - 1, "star") : "No links to the others", button("link", "Open", () => open(notes[chosen].token)(), { "aria-label": "Open " + note.title }));
  else if (notes.length) tell(many(notes.length, "note") + (links.length ? " · " + many(links.length, "link") : ""), "Press a star");
  else tell("Your own night sky", "Notes you open or pin become stars");
}
async function load() {
  const mine = ++turn;
  try {
    const [pinned, recent, often] = await Promise.all([frostflake.query.pinnedNotes({}), frostflake.query.recentNotes({}), frostflake.query.frequentNotes({})]);
    const found = [];
    for (const note of [...pinned.map(pin => ({ ...pin, pinned: true })), ...recent, ...often]) if (found.length < MOST && !found.some(({ title }) => title === note.title)) found.push(note);
    const pairs = found.length > 1 ? await frostflake.query.noteLinks({ tokens: found.map(note => note.token) }) : [];
    if (mine !== turn) return;
    const was = notes[chosen] && notes[chosen].title, at = token => found.findIndex(note => note.token === token);
    notes = found; links = pairs.map(({ from, to }) => [at(from), at(to)]);
    chosen = notes.findIndex(note => note.title === was);
    const now = JSON.stringify([notes.map(note => note.title), links]);
    if (now !== drawn) { places = notes.length ? settle() : PLOUGH; drawn = now; paint(); }
    say("");
  } catch (error) { if (mine === turn) problem(error); }
  ready();
}
document.addEventListener("refresh", load);
void load();
`);

export const snowGlobe = artifact(scene("Snow globe"), PICTURE + String.raw`const WHY = { year: "A year ago today", month: "A month ago", week: "A week ago" };
const sky = $("scene"), SIZE = "min(84cqw, 86cqh)";
const centre = "position: absolute; left: 50%; top: 45%; width: calc(" + SIZE + "); height: calc(" + SIZE + "); margin-left: calc(" + SIZE + " / -2); margin-top: calc(" + SIZE + " / -2)";
let skip = -1, shakes = 0, later, globe = null;
function paint(shaken) {
  if (globe) globe.remove();
  const next = seeded("globe" + shakes), tree = ink(50);
  globe = block(centre + "; transform-origin: 50% 110%; --motion-time: .8s", { "aria-hidden": "true", ...(shaken ? { "data-motion": "shake" } : {}) });
  const fir = (x, y, size) => [0, 1, 2].map(row => ["polygon", { points: [[-9 + row * 2, -row * 7], [0, -14 - row * 6], [9 - row * 2, -row * 7]].map(([a, b]) => one(x + a * size) + "," + one(y + b * size)).join(" "), fill: tree, "fill-opacity": "." + (7 + row) }]);
  add(globe, draw("0 0 100 100", "position: absolute; top: 0; left: 0; width: 100%; height: 100%; overflow: visible", {},
    ["path", { d: "M22 90L16 108Q50 116 84 108L78 90Z", fill: warm(38) }], ["path", { d: "M19 99Q50 107 81 99", fill: "none", stroke: warm(62), "stroke-width": "1.4" }],
    ["circle", { cx: "50", cy: "50", r: "49", fill: ink(3) }],
    ["path", { d: "M4 67Q26 57 50 64T96 66A49 49 0 0 1 4 67Z", fill: ink(9) }],
    ...fir(25, 68, 1.25), ...fir(79, 70, 1), ...fir(69, 66, .75),
    ["rect", { x: "39", y: "53", width: "21", height: "16", fill: ink(34) }], ["rect", { x: "46.5", y: "58", width: "6", height: "6", fill: "var(--color-accent)" }], ["polygon", { points: "35,54 49.5,40 64,54", fill: ink(62) }],
    ["path", { d: "M6.7 73Q28 64 52 70T93.3 73A49 49 0 0 1 6.7 73Z", fill: ink(16) }]));
  const inside = block("position: absolute; top: 1%; left: 1%; width: 98%; height: 98%; border-radius: 50%; overflow: hidden");
  for (let at = 0; at < 34; at++) {
    const x = 8 + next() * 84, size = one(1.6 + next() * 1.8), time = 2.6 + next() * 1.8;
    add(inside, block("position: absolute; left: " + one(x) + "%; top: " + one(69 + next() * 10) + "%; width: " + size + "%; height: " + size + "%; border-radius: 50%; background: " + ink(at % 2 ? 40 : 58) + "; --motion-time: " + one(time)
      + "s; --motion-delay: " + one(next() * .3) + "s; --motion-x: " + one(next() * 44 - 22) + "cqh; --motion-y: " + one(16 + next() * 34) + "cqh", shaken ? { "data-motion": "swirl" } : {}));
  }
  if (!shaken) add(inside, snow(6, next));
  add(globe, inside, draw("0 0 100 100", "position: absolute; top: 0; left: 0; width: 100%; height: 100%", {}, ["circle", { cx: "50", cy: "50", r: "48.5", fill: "none", stroke: ink(46), "stroke-width": "1.3" }],
    ["path", { d: "M14 36Q20 18 37 11", fill: "none", stroke: ink(18), "stroke-width": "3", "stroke-linecap": "round" }]));
  ground.appendChild(globe);
}
async function shake() {
  const mine = ++turn;
  clearTimeout(later);
  shakes++; skip++;
  paint(true);
  tell("Snow everywhere…", "");
  say("");
  try {
    const note = await frostflake.query.resurfaceNote({ skip });
    later = setTimeout(() => {
      if (mine !== turn) return;
      if (note) tell(note.title, WHY[note.reason] || "Found in the snow", button("link", "Open", open(note.token), { "aria-label": "Open " + note.title }));
      else tell("Only snow this time", "Older notes turn up once you have a few");
      $("words").childNodes[0].setAttribute("data-motion", "appear");
    }, 2200);
  } catch (error) { if (mine === turn) { tell("Shake it", ""); problem(error); } }
}
const ground = block("position: absolute; top: 0; left: 0; width: 100%; height: 100%");
add(sky, ground, button("spot", undefined, shake, { style: centre + "; transform: none; background: none", "aria-label": "Shake the snow globe" }));
paint(false);
tell("Shake it", "An old note is in the snow");
ready();
`);

export const breathe = artifact(scene("Breathe"), PICTURE + String.raw`const IN = 4, OUT = 6, TIMES = 6, sky = $("scene");
const SIZE = "min(94cqw, 98cqh)", centre = "position: absolute; left: 50%; top: 50%; width: calc(" + SIZE + "); height: calc(" + SIZE + "); margin-left: calc(" + SIZE + " / -2); margin-top: calc(" + SIZE + " / -2)";
let step = -1, later;
const petals = (turn, size, color) => {
  const ring = block("position: absolute; top: 0; left: 0; width: 100%; height: 100%", { "aria-hidden": "true" });
  for (let at = 0; at < 6; at++) add(ring, block("position: absolute; left: " + (50 - size / 2) + "%; top: " + (50 - size) + "%; width: " + size + "%; height: " + size + "%; border-radius: 50% 50% 50% 50%; transform-origin: 50% 100%; transform: rotate("
    + (at * 60 + turn) + "deg); background: color-mix(in srgb, " + color + ", transparent); border: 1px solid color-mix(in srgb, var(--color-accent) 34%, transparent)"));
  return ring;
};
const flower = block(centre), slow = block("position: absolute; top: 0; left: 0; width: 100%; height: 100%; --motion-time: 180s", { "data-motion": "turn" });
const outer = petals(0, 50, "var(--color-accent) 12%"), inner = petals(30, 34, "var(--color-accent) 15%");
const voice = make("span", "title", "Start", { "aria-live": "polite" });
const press = button("link", "Start", () => { if (step < 0) start(); else stop(); });
tell("", "", press);
const move = (name, seconds) => { [outer, inner].forEach((ring, at) => {
  const style = "position: absolute; top: 0; left: 0; width: 100%; height: 100%; --motion-time: " + (seconds - at * .4) + "s";
  ring.setAttribute("style", style);
  if (name) ring.setAttribute("data-motion", name); else ring.removeAttribute("data-motion");
}); };
function speak(title, meta) {
  // The words change and the button stays, so that the keyboard keeps its place.
  const running = step >= 0, lines = text(title, meta);
  press.textContent = running ? "Stop" : title === "One calm minute" ? "Start" : "Again";
  if (running) {
    const dots = make("span", "meta", undefined, { style: "display: flex; height: 17px", "aria-label": "Breath " + (Math.floor(step / 2) + 1) + " of " + TIMES });
    for (let at = 0; at < TIMES; at++) add(dots, make("span", undefined, undefined, { style: "width: 7px; height: 7px; margin-right: -2px; border-radius: 50%; background: " + (at <= Math.floor(step / 2) ? "var(--color-accent)" : ink(24)) }));
    lines.replaceChild(dots, lines.childNodes[1]);
  }
  $("words").replaceChild(lines, $("words").childNodes[0]);
  heart.setAttribute("aria-label", running ? "Stop" : "Start one calm minute");
}
function go() {
  const into = step % 2 === 0;
  voice.textContent = into ? "Breathe in" : "Breathe out";
  move(into ? "open" : "close", into ? IN : OUT);
  speak("Follow the flower", "");
  later = setTimeout(() => { step++; if (step < TIMES * 2) go(); else stop("That was a minute"); }, (into ? IN : OUT) * 1000);
}
function start() { clearTimeout(later); step = 0; go(); }
function stop(title) {
  clearTimeout(later); step = -1;
  move("", 1);
  voice.textContent = "Start";
  speak(title || "One calm minute", title ? "Six slow breaths" : "In for 4, out for 6");
}
const heart = button("spot", undefined, () => { if (step < 0) start(); else stop(); }, { style: centre + "; transform: none; background: none" });
add(sky, add(flower, add(slow, outer, inner)), add(heart, voice));
stop();
document.addEventListener("visibilitychange", () => { if (document.hidden && step >= 0) stop(); });
ready();
`);

export const SHOWCASE_SOURCES: Readonly<Record<string, string>> = { snowflake, valley, constellation, "snow-globe": snowGlobe, breathe };
