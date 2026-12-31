/** The person, or their system, asked for no movement. */
export const stillness = () => document.documentElement.dataset.motion === "reduce"
  || matchMedia("(prefers-reduced-motion: reduce)").matches;

type Place = { left: number; top: number };
/** More rows than this are a new list, not a change in one. */
const MANY = 400;

/** A CSS time in milliseconds: the built style sheet says `.18s` where the source says `180ms`. */
export const milliseconds = (time: string) => (parseFloat(time) || 0) * (/[\d.]s\s*$/.test(time) ? 1000 : 1);
const duration = (token: string) => milliseconds(getComputedStyle(document.documentElement).getPropertyValue(token));

/**
 * Makes the items of a list glide to their new places when one is added,
 * removed or moved, and lets a new one fade in. It only watches: the list is
 * already right when the glide starts, so nothing waits for it and a click
 * lands where the item is drawn. `selector` names the items; one may hold
 * others. With `placed`, items also glide when their own style gives them
 * another place; one with `data-held` is moved by a hand and left alone.
 * Returns the end of the watch.
 */
export function glideList(root: HTMLElement, selector: string, placed = false): () => void {
  let places = new Map<HTMLElement, Place>();
  const running = new WeakMap<HTMLElement, Animation>();

  /** Where each item belongs, whatever glides or scrolls right now. */
  function measure(): Map<HTMLElement, Place> {
    const found = new Map<HTMLElement, Place>();
    const items = Array.from(root.querySelectorAll<HTMLElement>(selector));
    if (items.length > MANY) return found;
    const origin = root.getBoundingClientRect();
    const scrolled = new Map<HTMLElement, Place>([[root, { left: root.scrollLeft, top: root.scrollTop }]]);
    const scrollOf = (element: HTMLElement): Place => {
      const known = scrolled.get(element);
      if (known) return known;
      const above = scrollOf(element.parentElement!);
      const sum = { left: above.left + element.scrollLeft, top: above.top + element.scrollTop };
      scrolled.set(element, sum);
      return sum;
    };
    const shifts = new Map<HTMLElement, Place>();
    for (const item of items) {
      const box = item.getBoundingClientRect();
      const scroll = scrollOf(item.parentElement!);
      const outer = item.parentElement!.closest<HTMLElement>(selector);
      const around = (outer && shifts.get(outer)) ?? { left: 0, top: 0 };
      const own = running.has(item) ? new DOMMatrix(getComputedStyle(item).transform) : null;
      const [x = 0, y = 0] = item.dataset.held === undefined ? [] : getComputedStyle(item).translate.split(" ").map((part) => parseFloat(part) || 0);
      const shift = { left: around.left + (own?.m41 ?? 0) + x, top: around.top + (own?.m42 ?? 0) + y };
      shifts.set(item, shift);
      found.set(item, { left: box.left - origin.left + scroll.left - shift.left, top: box.top - origin.top + scroll.top - shift.top });
    }
    return found;
  }

  function play(item: HTMLElement, from: Keyframe) {
    running.get(item)?.cancel();
    const animation = holdStart(item.animate([from, {}], { duration: duration("--motion-normal"), easing: EASE }));
    running.set(item, animation);
    animation.finished.then(() => { if (running.get(item) === animation) running.delete(item); }, () => {});
  }

  function changed() {
    const before = places;
    places = measure();
    if (!before.size || stillness() || ![...places.keys()].some((item) => before.has(item))) return;
    const moves = new Map<HTMLElement, Place>();
    for (const [item, now] of places) {
      if (item.dataset.held !== undefined) continue;
      const was = before.get(item);
      const outer = item.parentElement!.closest<HTMLElement>(selector);
      const around = (outer && moves.get(outer)) ?? { left: 0, top: 0 };
      if (!was) { if (!outer || before.has(outer)) play(item, { opacity: 0 }); continue; }
      const total = { left: was.left - now.left, top: was.top - now.top };
      moves.set(item, total);
      const own = running.has(item) ? new DOMMatrix(getComputedStyle(item).transform) : null;
      const left = total.left - around.left + (own?.m41 ?? 0);
      const top = total.top - around.top + (own?.m42 ?? 0);
      if (Math.abs(left) >= 1 || Math.abs(top) >= 1) play(item, { transform: `translate(${left}px, ${top}px)` });
    }
  }

  places = measure();
  // A side panel on its way measures nothing of its own: it is measured anew once it stands.
  let resting = 0;
  const later = () => {
    window.clearTimeout(resting);
    if (root.closest("[data-moving]")) resting = window.setTimeout(later, duration("--motion-slow") + 100); else places = measure();
  };
  const added = new MutationObserver((records) => {
    if (root.closest("[data-moving]")) { later(); return; }
    const own = records.filter(({ type, target }) => type === "childList" || (target as Element).matches(selector));
    // The held item follows the hand; when it is let go, it already has its place.
    if (own.some(({ type, attributeName, target }) => type === "childList" || attributeName === "style" && (target as HTMLElement).dataset.held === undefined)) changed();
    else if (own.some(({ attributeName }) => attributeName === "data-held")) places = measure();
  });
  added.observe(root, { childList: true, subtree: true, ...(placed ? { attributes: true, attributeFilter: ["style", "data-held"] } : {}) });
  // A wider panel or a row that grew: the next change starts from here.
  const resized = new ResizeObserver(later);
  resized.observe(root);
  return () => { window.clearTimeout(resting); added.disconnect(); resized.disconnect(); };
}

/** Where the parts of the window are: the edges of its panels and the text between them. */
type Drawn = { side?: number; right?: number; text?: number; page?: HTMLElement; open: (HTMLElement | undefined)[] };
/** What stands in the window from its left edge, so more room to its right moves nothing in it. */
const BOARDS = ["canvas-view", "glacier-graph", "drawing-canvas"];
const EASE = "cubic-bezier(.2,.8,.2,1)";
/** Ends the movement that runs in a window. */
const running = new WeakMap<HTMLElement, () => void>();

const seen = (element: HTMLElement | undefined) => element && element.offsetWidth ? element.getBoundingClientRect() : undefined;
/** A child by its class. Never a query from the window: that goes through each element of a long note. */
const part = (root: Element | null | undefined, name: string) => Array.from(root?.children ?? []).find((child) => child.classList.contains(name)) as HTMLElement | undefined;
/** The page of the note, or of whatever is open. */
const paper = (root: HTMLElement) => part(root, "doc");
const openScroll = (root: HTMLElement) => {
  const scroll = part(paper(root), "doc-scroll");
  return scroll?.hidden ? undefined : scroll;
};

/** What a panel shows when it is open. */
const insides = (root: HTMLElement) => [part(part(root, "side"), "side-open"), part(part(root, "right-col"), "ctx")];

export function drawnParts(root: HTMLElement): Drawn {
  const text = part(openScroll(root), "doc-inner");
  return { side: seen(part(root, "side"))?.right, right: seen(part(root, "right-col"))?.left, text: seen(text)?.left, page: text,
    open: insides(root).filter((inside) => inside && !inside.hidden) };
}

/** One element on its way, from its first keyframe to its last. */
export type Move = { on: Element; way: Keyframe[] };
/** Longer than any page takes to be painted. A movement of ours stands at its start for this long at most. */
export const HOLD = 5000;
const FRAME = 1000 / 60;

/** Calls back once the first picture from now on is out, with how much of the movement that frame was at most. */
function pictured(then: (gone: number) => void): () => void {
  let frame = requestAnimationFrame((from) => {
    frame = requestAnimationFrame((now) => then(Math.min(FRAME, now - from)));
  });
  return () => cancelAnimationFrame(frame);
}

/**
 * Has a movement wait at its start for its first picture, as `playTogether`
 * does: a menu or a dialog comes in 180 ms, and a slow computer needs longer
 * than that to paint it for the first time. Call it before that.
 */
export function holdStart(animation: Animation): Animation {
  const effect = animation.effect;
  if (!(effect instanceof KeyframeEffect)) return animation;
  const { duration, delay, iterations, easing, fill } = effect.getTiming();
  if (typeof duration !== "number" || !duration || duration > 1000 || delay || iterations !== 1 || fill === "forwards" || fill === "both") return animation;
  const all = HOLD + duration;
  const frames = effect.getKeyframes(), whole = easing && easing !== "linear" ? easing : null;
  // An easing of the whole way is one of its only step.
  if (frames.length < 2 || whole && frames.length > 2) return animation;
  const way = frames.map(({ computedOffset, offset, composite, ...look }): Keyframe => ({ ...look, ...(whole ? { easing: whole } : {}), offset: (HOLD + computedOffset * duration) / all }));
  const { offset, ...start } = way[0]!;
  effect.setKeyframes([{ ...start, offset: 0 }, ...way]);
  effect.updateTiming({ duration: all, easing: "linear" });
  pictured((gone) => { if (animation.playState !== "idle") animation.currentTime = HOLD + gone; });
  return animation;
}

/**
 * Plays all of it on one clock, which starts when the first picture is out: a
 * long note takes a while to be laid out and painted, and that must not cost
 * the beginning of the way. Until then each thing stands at its start, as a
 * part of the same animation. Then only the clock is set: nothing is styled or
 * painted again, and the browser goes on without the page.
 */
export function playTogether(moves: Move[], timing: { duration: number; easing: string }, done: () => void): () => void {
  const duration = HOLD + timing.duration;
  const playing = moves.map(({ on, way: [from, to] }) => on.animate([from!, { ...from, offset: HOLD / duration, easing: timing.easing }, to!], duration));
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    forget();
    done();
    for (const animation of playing) animation.cancel();
  };
  const forget = pictured((gone) => {
    for (const animation of playing) animation.currentTime = HOLD + gone;
    if (playing[0]) playing[0].onfinish = end; else end();
  });
  return end;
}

/** Which parts keep how much of their old room while things move (panels.css). */
const ROOM = {
  "--side-more": ["side"], "--right-more": ["right-col", "right-rail", "ctx", "agent-dock"],
  "--page-left": ["doc", "doc-head", "doc-scroll", "settings-tabpanel"], "--page-right": ["doc", "doc-head", "doc-scroll", "settings-tabpanel"],
};
function roomKept(root: HTMLElement) {
  return (name: keyof typeof ROOM, by: number) => {
    const [first, ...inner] = ROOM[name], around = part(root, first!);
    for (const element of [around, ...inner.map((kind) => part(around, kind))]) {
      if (by > 0) element?.style.setProperty(name, `${by}px`); else element?.style.removeProperty(name);
    }
  };
}

/** The page's own edge beside a panel that moves. */
function pageEdge(edge: "start" | "end" | "bottom", at: number): HTMLElement {
  const line = document.createElement("i");
  line.className = "panel-seam";
  line.dataset.edge = edge;
  line.setAttribute("aria-hidden", "true");
  line.style[edge === "bottom" ? "top" : "left"] = `${at}px`;
  return line;
}

/** What is in the panel at the left, which moves against it and so stays where it is. */
const inSide = (side: HTMLElement) => Array.from(side.children).filter((child): child is HTMLElement => child instanceof HTMLElement && child.getAttribute("role") !== "separator");

/**
 * A panel's edge in the hand. The panel is as wide as it can get and only its
 * picture moves, over the page or away from it. The panel and the page are laid
 * out once, when the edge is let go. `least` and `most` are the widths the panel
 * may have.
 */
export function holdEdge(root: HTMLElement, which: "side" | "right", [least, most]: readonly [number, number]): { to: (width: number) => void; end: () => void } | undefined {
  running.get(root)?.();
  const left = which === "side", panel = part(root, left ? "side" : "right-col"), head = part(paper(root), "doc-head");
  if (!panel || !head) return;
  const box = panel.getBoundingClientRect(), from = root.getBoundingClientRect();
  const page = left ? "--page-left" : "--page-right", more = left ? "--side-more" : "--right-more";
  const line = pageEdge(left ? "start" : "end", (left ? box.right : box.left) - from.left);
  const keep = roomKept(root), wide = Math.max(0, most - box.width);
  const inside = left ? inSide(panel) : [], tools = part(head, left ? "workspace-tabs" : "document-actions");
  const moved = [panel, line, ...inside, ...tools ? [tools] : []];
  root.dataset.moving = "";
  keep(page, Math.max(0, box.width - least));
  keep(more, wide);
  // The panel's outer edge stays at the window's while its box goes past it.
  const rim = pageEdge(left ? "start" : "end", left ? 0 : from.width);
  root.append(rim, line);
  // WebKit paints what is moved by a style anew each time, unless it is told.
  for (const element of moved) element.style.willChange = "transform";
  const end = () => {
    if (running.get(root) !== end) return;
    running.delete(root);
    delete root.dataset.moving;
    keep(page, 0);
    keep(more, 0);
    for (const element of moved) element.style.transform = element.style.willChange = "";
    rim.remove();
    line.remove();
  };
  running.set(root, end);
  const to = (width: number) => {
    const by = left ? width - box.width : box.width - width;
    const move = (element: HTMLElement, x: number) => { element.style.transform = `translateX(${x}px)`; };
    move(panel, left ? by - wide : by);
    for (const child of inside) move(child, wide - by);
    move(line, by);
    if (tools) move(tools, by);
  };
  to(box.width);
  return { end, to };
}

/**
 * The edge between the inspector and the AI dock under it, in the hand. Both
 * are as high as they can get, one under the other, and only pictures move.
 * What is under the messages stays at the bottom of the window. `least` and
 * `most` are the heights the dock may have, as percents of the column.
 */
export function holdDock(column: HTMLElement, [least, most]: readonly [number, number]): { to: (percent: number) => void; end: () => void } | undefined {
  const dock = part(column, "agent-dock"), inspector = part(column, "ctx"), grip = part(column, "ai-grip");
  const scroll = part(inspector, "ctx-scroll"), talk = part(dock, "ai-empty") ?? part(dock, "ai-messages");
  if (!dock || !inspector || !grip || !scroll || !talk) return;
  const all = column.clientHeight, high = dock.offsetHeight, top = inspector.offsetTop + inspector.offsetHeight;
  const more = Math.max(0, all * most / 100 - high), less = Math.max(0, high - all * least / 100);
  const under = Array.from(dock.children).slice(Array.from(dock.children).indexOf(talk) + 1) as HTMLElement[];
  const empty = talk.classList.contains("ai-empty");
  // At its end a chat goes along with the line to write in; otherwise what is read stays under the dock's head.
  const atEnd = !empty && talk.scrollTop + talk.clientHeight > talk.scrollHeight - 4;
  const read = scroll.scrollTop;
  const line = pageEdge("bottom", top), rim = pageEdge("bottom", all), moved = [dock, grip, line, talk, ...under];
  column.dataset.dock = "";
  Object.assign(dock.style, { flexBasis: `${high + more}px`, marginBlockEnd: `${-more}px` });
  inspector.style.marginBlockEnd = `${-less}px`;
  scroll.style.paddingBlockEnd = `calc(var(--space-4) + ${less}px)`;
  if (!empty && !atEnd) talk.style.paddingBlockEnd = `calc(var(--space-2) + ${more}px)`;
  // Behind the corners of the dock.
  line.style.zIndex = "1";
  column.append(line, rim);
  for (const element of moved) element.style.willChange = "transform";
  const to = (percent: number) => {
    const by = Math.round(high - all * percent / 100);
    const move = (element: HTMLElement, y: number) => { element.style.transform = `translateY(${y}px)`; };
    for (const element of [dock, grip, line]) move(element, by);
    for (const element of under) move(element, -by - more);
    if (empty || atEnd) move(talk, (-by - more) / (empty ? 2 : 1));
  };
  to(100 * high / all);
  return { to, end: () => {
    delete column.dataset.dock;
    for (const element of moved) element.style.transform = element.style.willChange = "";
    dock.style.flexBasis = dock.style.marginBlockEnd = inspector.style.marginBlockEnd = scroll.style.paddingBlockEnd = talk.style.paddingBlockEnd = "";
    line.remove();
    rim.remove();
    if (atEnd) talk.scrollTop = talk.scrollHeight;
    // A list that was at its end has less under it now, and glides to where that puts it.
    const by = scroll.scrollTop - read;
    if (Math.abs(by) >= 1 && !stillness()) for (const item of scroll.children) holdStart(item.animate({ translate: [`0 ${by}px`, "0 0"] }, { duration: duration("--motion-normal"), easing: EASE }));
  } };
}

/**
 * Shows the way from `before` to how things are now, after a panel opened or
 * closed. Everything has its new size and place from the first picture on, so
 * the lines of a long note are broken once; then only pictures move. A panel
 * lies over the page with its edge where it was and slides to where it is, and
 * the page's own edge (`.panel-seam`) goes along. What gets smaller keeps its
 * old room until the end, under or beside what covers it (panels.css).
 */
export function glideParts(root: HTMLElement, before: Drawn): void {
  running.get(root)?.();
  if (stillness()) return;
  const side = part(root, "side"), page = paper(root), right = part(root, "right-col");
  const scroll = openScroll(root), head = part(page, "doc-head");
  const after = drawnParts(root);
  // How far each edge has to go: to the left of its new place is less than nothing.
  const left = side && before.side !== undefined && after.side !== undefined ? before.side - after.side : 0;
  const far = right && before.right !== undefined && after.right !== undefined ? before.right - after.right : 0;
  if (!page) return;
  const timing = { duration: duration("--motion-slow"), easing: EASE };
  const moves: Move[] = [];
  const go = (element: Element | null | undefined, by: number) => {
    if (element && Math.abs(by) >= 1) moves.push({ on: element, way: [{ transform: `translateX(${by}px)` }, { transform: "none" }] });
  };
  const seams: HTMLElement[] = [];
  const window = root.getBoundingClientRect();
  const seam = (edge: "start" | "end", at: number) => {
    const line = pageEdge(edge, at - window.left);
    seams.push(line);
    return line;
  };
  // All of it is measured before anything is written.
  const inside = side ? inSide(side) : [];
  const shift = before.page === after.page && before.text !== undefined && after.text !== undefined ? before.text - after.text : 0;
  const board = BOARDS.some((kind) => scroll?.getElementsByClassName(kind)[0]);

  if (Math.abs(left) < 1 && Math.abs(far) < 1 && Math.abs(shift) < 1 && insides(root).every((inside) => before.open.includes(inside) === after.open.includes(inside))) return;

  root.dataset.moving = "";
  const keep = roomKept(root);
  keep("--side-more", left);
  keep("--right-more", -far);
  keep("--page-left", -left);
  keep("--page-right", far);
  if (board) root.dataset.board = "";
  if (left) {
    // The panel's box is as wide as it ever is, and its left part is out of the window for the way.
    const wide = Math.max(0, left);
    const slide = (element: Element, sign: 1 | -1) => moves.push({ on: element, way: [
      { transform: `translateX(${sign * (left - wide)}px)` }, { transform: `translateX(${-sign * wide}px)` }] });
    slide(side!, 1);
    for (const child of inside) slide(child, -1);
    const edge = seam("start", after.side!);
    root.append(seam("start", window.left), edge);
    go(edge, left);
    go(part(head, "workspace-tabs"), left);
  }
  if (far) {
    go(right, far);
    const edge = seam("end", after.right!);
    root.append(edge);
    go(edge, far);
    go(part(head, "document-actions"), far);
  }
  // What a panel shows fades with it, over the buttons that stand there when it is closed.
  const fade = (element: Element | undefined, from: number, to: number) => {
    if (element) moves.push({ on: element, way: [{ opacity: from, visibility: "visible" }, { opacity: to, visibility: "visible" }] });
  };
  for (const [at, inside] of insides(root).entries()) {
    const was = before.open.includes(inside), now = after.open.includes(inside);
    if (was === now) continue;
    fade(inside, now ? 0 : 1, now ? 1 : 0);
    if (!now) for (const rail of at ? [part(right, "right-rail")] : [part(side, "side-rail-actions"), part(side, "rail-space")]) fade(rail, 0, 1);
  }
  // Lines of another width start where the old ones did, and go to their place with the panel.
  go(scroll, shift);

  running.set(root, playTogether(moves, timing, () => {
    running.delete(root);
    delete root.dataset.moving;
    delete root.dataset.board;
    for (const name of Object.keys(ROOM)) keep(name as keyof typeof ROOM, 0);
    for (const line of seams) line.remove();
  }));
}

/**
 * A sheet on the bottom of the screen got another height. It has it at once,
 * and only its picture goes the `by` pixels from the old upper edge to the new
 * one. What would be bare under it on the way has the sheet's own colour.
 */
export function slideHeight(sheet: HTMLElement, by: number, ms = duration("--motion-normal")): void {
  if (Math.abs(by) < 1 || stillness()) return;
  const { backgroundColor, boxShadow } = getComputedStyle(sheet);
  if (by < 0) sheet.style.boxShadow = `0 340px 0 300px ${backgroundColor}${boxShadow === "none" ? "" : `, ${boxShadow}`}`;
  const done = () => { sheet.style.boxShadow = ""; };
  holdStart(sheet.animate({ translate: [`0 ${by}px`, "0 0"] }, { duration: ms, easing: EASE })).finished.then(done, done);
}

/** What stands under an element, up to the edge of what scrolls, and a window further: that comes into sight when something closes. */
function under(element: HTMLElement): Map<HTMLElement, number> {
  const found = new Map<HTMLElement, number>();
  for (let at: HTMLElement | null = element; at && at !== document.body; at = at.parentElement) {
    if (at !== element && /auto|scroll/.test(getComputedStyle(at).overflowY)) break;
    for (let next = at.nextElementSibling; next && found.size < 120; next = next.nextElementSibling) {
      if (!(next instanceof HTMLElement)) continue;
      const { top, height } = next.getBoundingClientRect();
      if (top > 2 * window.innerHeight) break;
      if (height) found.set(next, top);
    }
  }
  return found;
}

/** Call it before a fold opens or closes: what stands under it glides to its new place, and what is in it fades in. */
export function glideFold(fold: HTMLDetailsElement): void {
  if (stillness()) return;
  const before = under(fold);
  const opened = new MutationObserver(() => {
    // Some of what a fold holds is made only once it is open.
    if (fold.open && fold.childElementCount < 2) return;
    opened.disconnect();
    const timing = { duration: duration("--motion-normal"), easing: EASE };
    const moves = Array.from(before, ([item, top]) => ({ item, by: top - item.getBoundingClientRect().top }));
    for (const { item, by } of moves) if (Math.abs(by) >= 1) holdStart(item.animate({ translate: [`0 ${by}px`, "0 0"] }, timing));
    if (!fold.open) return;
    // Seen once most of what covered it has gone.
    for (const inside of fold.children) if (inside.localName !== "summary") holdStart(inside.animate({ opacity: [0, 0, 1] }, { duration: timing.duration, easing: "linear" }));
  });
  opened.observe(fold, { attributes: true, attributeFilter: ["open"], childList: true });
  window.setTimeout(() => opened.disconnect(), 400);
}
