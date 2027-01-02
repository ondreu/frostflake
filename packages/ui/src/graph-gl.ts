// Draws the picture of a graph with many notes on the graphics card: a pan, a
// zoom or a step of the notes is a few numbers there, where painting thousands
// of circles and lines takes longer than a frame. It shows the same picture as
// graph-draw.ts. The areas of the groups still come from the painter, as one
// image, and names and rings are drawn on the canvas above.
//
// Where there is no graphics card, or it goes away, graph-stage.ts takes over.

import { spotGlide, type PlacedSpot } from "./graph-areas.ts";
import { closeOf, drawOver, similarDots, thickOf, windowOf, type Scene } from "./graph-draw.ts";
import { namesAt } from "./graph-look.ts";
import type { FromPainter, PaintScene, ToPainter } from "./graph-painter.ts";
import { createStage, type Lights, type Stage, type View } from "./graph-stage.ts";

/** Programs that stand in for a graphics card; the page paints faster than they do. */
const NO_CARD = /swiftshader|llvmpipe|softpipe|software|basic render/i;
/** Pictures the card is measured on, and how long one may take it, in milliseconds. */
const TRIED = 5; const SLOW = 14;
/** One image of the areas fades into the next. */
const MIX = 160;
/** The notes of one row of a texture. */
const ROW = 2048;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform vec4 uSeen; // left and top of what is seen, device pixels for each unit, units for each pixel of the page
uniform vec2 uSize; // the canvas in device pixels
uniform float uDpr, uFocus, uMany, uNotes;
uniform sampler2D uPlace, uFact, uState;
vec4 clip(vec2 px) { return vec4(px.x / uSize.x * 2. - 1., 1. - px.y / uSize.y * 2., 0., 1.); }
vec2 screen(vec2 at) { return (at - uSeen.xy) * uSeen.z; }
ivec2 cell(int index) { return ivec2(index % ${ROW}, index / ${ROW}); }
vec2 placeOf(int index) { return texelFetch(uPlace, cell(index), 0).xy; }
vec4 factOf(int index) { return texelFetch(uFact, cell(index), 0); }
vec2 stateOf(int index) { return texelFetch(uState, cell(index), 0).xy; }
float radiusOf(float degree, float over) {
  float least = (uMany > .5 ? 1.2 + min(3.2, sqrt(degree) * .3) : 2.4) * uNotes;
  float usual = (2.7 + min(7.5, sqrt(degree) * 1.75)) * uNotes;
  return max(usual * pow(uSeen.w, .45), least * uSeen.w) * (1. + .2 * over);
}
float restOf(float least, float part) { return 1. - (1. - least) * uFocus * (1. - part); }
vec2 corner() { return vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.; }
const vec4 NONE = vec4(2., 2., 2., 1.);
`;
/** What a fragment shader needs; a texture it does not use must not count against it. */
const TAIL = `#version 300 es
precision highp float;
precision highp int;
out vec4 color;
`;
const LINK = `
layout(location = 0) in uvec2 aEnds;
layout(location = 1) in float aStrong;
uniform float uThick, uCalm, uActive, uPass, uArrow, uWide;
uniform vec3 uLine, uAccent;
/** What is lit lies over what is not. */
bool linkOf(out vec2 a, out vec2 b, out float part, out vec4 ink) {
  int from = int(aEnds.x), to = int(aEnds.y);
  part = max(aStrong, uActive > .5 ? 0. : min(stateOf(from).x, stateOf(to).x) * .5);
  if (uPass >= 0. && (part >= .04 ? 1. : 0.) != uPass) return false;
  a = placeOf(from); b = placeOf(to);
  ink = vec4(mix(uLine, uAccent, uActive * part), mix(uCalm * restOf(.22, part), .95, uActive * part));
  return true;
}
`;
const PROGRAMS = {
  link: [`${HEAD}${LINK}
out vec2 vAt; flat out float vHalf; flat out vec4 vInk;
void main() {
  vec2 a, b; float part; gl_Position = NONE;
  if (!linkOf(a, b, part, vInk)) return;
  a = screen(a); b = screen(b);
  float far = distance(a, b);
  if (far < .01) return;
  vec2 along = (b - a) / far;
  vHalf = uThick * uSeen.z * (1. + .55 * part) / 2.;
  vec2 edge = corner();
  float reach = vHalf + 1.;
  vAt = vec2(0., edge.y * reach);
  gl_Position = clip(mix(a, b, edge.x * .5 + .5) + vec2(-along.y, along.x) * vAt.y);
}`, `${TAIL}in vec2 vAt; flat in float vHalf; flat in vec4 vInk;
void main() {
  float ink = clamp(vHalf + .5 - abs(vAt.y), 0., 1.) * min(1., 2. * vHalf) * vInk.a;
  color = vec4(vInk.rgb * ink, ink);
}`],
  arrow: [`${HEAD}${LINK}
out vec2 vAt; flat out float vArm; flat out vec4 vInk;
void main() {
  vec2 a, b; float part; gl_Position = NONE;
  if (!linkOf(a, b, part, vInk)) return;
  vInk.a *= max(uArrow, uActive * part);
  if (vInk.a < .004) return;
  vec2 from = screen(a), to = screen(b);
  float far = distance(from, to);
  if (far < .01) return;
  vec2 back = (from - to) / far;
  int index = int(aEnds.y);
  float tip = (radiusOf(factOf(index).x, stateOf(index).y) + 2.5 * uSeen.w) * uSeen.z;
  vArm = min((4. + uWide * .625) * uDpr, tip);
  vec2 edge = corner();
  vAt = vec2(edge.x * .5 + .5, edge.y) * (vArm + 1.);
  gl_Position = clip(to + back * (tip + vAt.x) + vec2(-back.y, back.x) * vAt.y);
}`, `${TAIL}in vec2 vAt; flat in float vArm; flat in vec4 vInk;
void main() {
  float edge = min(vAt.x * sin(.38) - abs(vAt.y) * cos(.38), vArm * cos(.38) - vAt.x);
  float ink = clamp(edge + .5, 0., 1.) * vInk.a;
  color = vec4(vInk.rgb * ink, ink);
}`],
  note: [`${HEAD}
uniform float uPass, uClose;
uniform vec3 uGroups[10];
out vec2 vAt; flat out vec3 vRound; flat out vec4 vInk;
void main() {
  vec4 fact = factOf(gl_InstanceID);
  vec2 state = stateOf(gl_InstanceID);
  float lit = fact.w > .5 ? 1. : state.x;
  gl_Position = NONE;
  if (uPass >= 0. && (lit >= .5 ? 1. : 0.) != uPass) return;
  float r = radiusOf(fact.x, state.y) * uSeen.z;
  vRound = vec3(r, uClose > .5 ? r + 1.2 * uDpr : 0., fact.y);
  vInk = vec4(uGroups[int(fact.z) + 1], restOf(.24, lit));
  vAt = corner() * (r + 1.2 * uDpr + 1.);
  gl_Position = clip(screen(placeOf(gl_InstanceID)) + vAt);
}`, `${TAIL}in vec2 vAt; flat in vec3 vRound; flat in vec4 vInk;
uniform vec3 uBack;
uniform float uDpr;
void main() {
  float far = length(vAt);
  float ground = clamp(vRound.y + .5 - far, 0., 1.);
  float ink = clamp(vRound.x + .5 - far, 0., 1.);
  if (vRound.z > .5) { // not there yet: a dashed ring
    float step = mod(atan(vAt.y, vAt.x) * vRound.x, 4.5 * uDpr);
    ink = clamp(.6 * uDpr + .5 - abs(far - vRound.x), 0., 1.) * clamp(2. * uDpr + .5 - step, 0., 1.);
  }
  ink *= vInk.a;
  color = vec4(uBack * ground * (1. - ink) + vInk.rgb * ink, ground * (1. - ink) + ink);
}`],
  dot: [`${HEAD}
layout(location = 0) in vec3 aDot;
uniform float uThick;
out vec2 vAt; flat out vec2 vDot;
void main() {
  vDot = vec2(uThick * uSeen.z, aDot.z);
  vAt = corner() * (vDot.x + 1.);
  gl_Position = clip(screen(aDot.xy) + vAt);
}`, `${TAIL}in vec2 vAt; flat in vec2 vDot;
uniform vec3 uAccent;
void main() { float ink = clamp(vDot.x + .5 - length(vAt), 0., 1.) * vDot.y; color = vec4(uAccent * ink, ink); }`],
  ground: [`${HEAD}
uniform vec4 uBox;
out vec2 vAt;
void main() { vAt = corner() * .5 + .5; gl_Position = clip(screen(uBox.xy + vAt * uBox.zw)); }`, `${TAIL}in vec2 vAt;
uniform sampler2D uImage;
uniform float uPart;
void main() { color = texture(uImage, vAt) * uPart; }`],
} as const;
type Name = keyof typeof PROGRAMS;
type Box = { x: number; y: number; wide: number; high: number };
type Ground = Box & { texture: WebGLTexture; part: number };

/** A color of the theme as the card takes it. */
function colorReader() {
  const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const known = new Map<string, [number, number, number]>();
  return (text: string): [number, number, number] => {
    let found = known.get(text);
    if (!found) {
      if (ctx) { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = "#000"; ctx.fillStyle = text; ctx.fillRect(0, 0, 1, 1); }
      const [r, g, b] = ctx?.getImageData(0, 0, 1, 1).data ?? [0, 0, 0];
      known.set(text, found = [r / 255, g / 255, b / 255]);
    }
    return found;
  };
}

function glStage(top: HTMLCanvasElement, onLost: () => void, makeWorker: () => Worker): Stage | null {
  const canvas = document.createElement("canvas");
  // A check asks for it also where a program stands in for the card.
  const any = (globalThis as { frostflakeGraphGl?: boolean }).frostflakeGraphGl === true;
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: !any });
  if (!gl) return null;
  const named = gl.getExtension("WEBGL_debug_renderer_info");
  if (!any && NO_CARD.test(String(gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER)))) { gl.getExtension("WEBGL_lose_context")?.loseContext(); return null; }
  const made = {} as Record<Name, { program: WebGLProgram; at: (name: string) => WebGLUniformLocation | null }>;
  for (const name of Object.keys(PROGRAMS) as Name[]) {
    const program = gl.createProgram()!;
    [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER].forEach((kind, index) => {
      const shader = gl.createShader(kind)!;
      gl.shaderSource(shader, PROGRAMS[name][index]);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    });
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.getExtension("WEBGL_lose_context")?.loseContext(); return null; }
    const places = new Map<string, WebGLUniformLocation | null>();
    made[name] = { program, at: (key) => { if (!places.has(key)) places.set(key, gl.getUniformLocation(program, key)); return places.get(key)!; } };
  }
  let worker: Worker;
  try { worker = makeWorker(); } catch { return null; }

  canvas.className = top.className;
  canvas.setAttribute("aria-hidden", "true");
  top.before(canvas);

  let over = false;
  const lost = (event?: Event) => { event?.preventDefault(); if (!over) onLost(); };
  canvas.addEventListener("webglcontextlost", lost);

  const colorOf = colorReader();
  const linkArray = gl.createVertexArray();
  const dotArray = gl.createVertexArray();
  const plainArray = gl.createVertexArray();
  const ends = gl.createBuffer(); const strong = gl.createBuffer(); const dots = gl.createBuffer();
  gl.bindVertexArray(linkArray);
  gl.bindBuffer(gl.ARRAY_BUFFER, ends);
  gl.enableVertexAttribArray(0); gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 0, 0); gl.vertexAttribDivisor(0, 1);
  gl.bindBuffer(gl.ARRAY_BUFFER, strong);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(1, 1);
  gl.bindVertexArray(dotArray);
  gl.bindBuffer(gl.ARRAY_BUFFER, dots);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(0, 1);
  gl.bindVertexArray(null);
  const texture = (filter: number) => {
    const next = gl.createTexture()!;
    // The lists of the notes keep the first three places for themselves.
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, next);
    for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, filter);
    for (const key of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, key, gl.CLAMP_TO_EDGE);
    return next;
  };
  /** A number or more for each note. */
  const list = (unit: number, wide: 2 | 4) => {
    const own = texture(gl.NEAREST);
    let rows = -1; let data = new Float32Array(0);
    return (count: number, fill: (into: Float32Array) => void) => {
      const next = Math.max(1, Math.ceil(count / ROW));
      if (data.length !== next * ROW * wide) data = new Float32Array(next * ROW * wide);
      fill(data);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, own);
      const shape = wide === 2 ? gl.RG : gl.RGBA;
      if (rows !== next) { gl.texImage2D(gl.TEXTURE_2D, 0, wide === 2 ? gl.RG32F : gl.RGBA32F, ROW, next, 0, shape, gl.FLOAT, data); rows = next; }
      else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROW, next, shape, gl.FLOAT, data);
    };
  };
  const placeList = list(0, 2); const factList = list(1, 4); const stateList = list(2, 2);

  let scene: PaintScene | null = null;
  let look = 0;
  let places = new Float32Array(0);
  /** What the card holds: the places of this step, the notes, and what is lit. */
  let sent = { version: -1, facts: false, links: false, lit: null as Float32Array | null, still: false };
  let grounds: Ground[] = [];
  /** What the image of the areas is of, and the one that is being painted. */
  let groundOf: { version: number; look: number; moving: boolean } | null = null;
  let order: { version: number; look: number; moving: boolean } | null = null;
  let toldVersion = -1;
  let spots: PlacedSpot[] | null = null;
  let glide = spotGlide();
  let arrived = false;
  let mixing = false;
  const tell = (message: ToPainter) => worker.postMessage(message);
  const drop = (ground: Ground) => gl.deleteTexture(ground.texture);

  worker.onerror = lost as () => void;
  worker.onmessage = ({ data }: MessageEvent<FromPainter>) => {
    if (over) { data.image?.close(); return; }
    groundOf = order;
    order = null;
    arrived = true;
    spots = data.spots;
    if (!data.image || !data.box) { if (!data.image && data.failed) lost(); return; }
    const next = texture(gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, data.image);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    data.image.close();
    grounds.push({ ...data.box, texture: next, part: 0 });
    if (grounds.length > 3) drop(grounds.shift()!);
  };
  const copyPlaces = (notes: View["notes"]) => {
    if (places.length !== notes.length * 2) places = new Float32Array(notes.length * 2);
    for (let index = 0; index < notes.length; index += 1) { places[index * 2] = notes[index].x; places[index * 2 + 1] = notes[index].y; }
  };
  let placesOf = -1;
  /** Not every browser says what draws, so the first pictures are timed. */
  const took: number[] = [];
  const point = new Uint8Array(4);

  return {
    idle: true,
    get ready() { return !!scene; },
    get busy() { return arrived || mixing; },
    change(next: Partial<PaintScene>): void {
      scene = { ...scene, ...next } as PaintScene;
      if ("kinds" in next) glide = spotGlide();
      look += 1;
      sent.facts = false;
      if (next.links) sent.links = false;
      if (next.hosts) { sent.version = -1; placesOf = -1; toldVersion = -1; }
      if ("kinds" in next && !next.kinds) { grounds.forEach(drop); grounds = []; spots = null; }
      tell({ op: "scene", scene: { ...next, ...(next.links ? { links: new Int32Array(0) } : {}), ...(next.similar ? { similar: [] } : {}) } });
    },
    work(): void {},
    want({ notes, version, moving }: View): void {
      if (order || !scene?.kinds || (groundOf?.version === version && groundOf.look === look && groundOf.moving === moving)) return;
      if (placesOf !== version) { copyPlaces(notes); placesOf = version; }
      order = { version, look, moving };
      const sends = toldVersion !== version;
      toldVersion = version;
      tell({ op: "ground", places: sends ? places.slice() : null, moving });
    },
    draw(above: HTMLCanvasElement, view: View, ms: number): boolean {
      const ctx = above.getContext("2d");
      if (!ctx || !scene || gl.isContextLost()) return false;
      arrived = false;
      const { width, height, dpr, camera, motion, lights, notes, names, version } = view;
      const wide = Math.round(width * dpr); const high = Math.round(height * dpr);
      for (const each of [canvas, above]) if (each.width !== wide || each.height !== high) { each.width = wide; each.height = high; }
      if (placesOf !== version) { copyPlaces(notes); placesOf = version; }
      const shown: Scene = { ...scene, places };
      const began = performance.now();
      const count = notes.length; const links = scene.links.length / 2;
      const { degree, ghosts, slots, current, beside, colors, look: choice, many } = scene;
      if (sent.version !== version) { placeList(count, (into) => into.set(places)); sent.version = version; }
      if (!sent.facts) {
        factList(count, (into) => {
          for (let index = 0; index < count; index += 1) {
            into[index * 4] = degree[index]; into[index * 4 + 1] = ghosts[index]; into[index * 4 + 2] = slots[index];
            into[index * 4 + 3] = index === current || index === beside ? 1 : 0;
          }
        });
        sent.facts = true;
      }
      if (!sent.links) { gl.bindBuffer(gl.ARRAY_BUFFER, ends); gl.bufferData(gl.ARRAY_BUFFER, Uint32Array.from(scene.links), gl.STATIC_DRAW); }
      if (!sent.links || sent.lit !== motion.lit || !sent.still || motion.busy) {
        stateList(count, (into) => { for (let index = 0; index < count; index += 1) { into[index * 2] = motion.lit[index]; into[index * 2 + 1] = motion.over[index]; } });
        gl.bindBuffer(gl.ARRAY_BUFFER, strong);
        const values = motion.links.length === links ? motion.links : new Float32Array(links);
        gl.bufferData(gl.ARRAY_BUFFER, values, gl.DYNAMIC_DRAW);
        sent = { ...sent, lit: motion.lit, still: !motion.busy, links: true };
      }

      const seen = windowOf(camera, width, height, dpr);
      const active = lights.one !== null;
      const close = closeOf(shown, seen);
      const use = (name: Name) => {
        const { program, at } = made[name];
        gl.useProgram(program);
        gl.uniform4f(at("uSeen"), seen.left, seen.top, seen.scale * dpr, seen.px);
        gl.uniform2f(at("uSize"), wide, high);
        for (const [key, value] of [["uDpr", dpr], ["uFocus", motion.focus], ["uMany", many ? 1 : 0], ["uNotes", choice.noteSize / 100]] as const) gl.uniform1f(at(key), value);
        ["uPlace", "uFact", "uState"].forEach((key, unit) => gl.uniform1i(at(key), unit));
        return at;
      };
      gl.viewport(0, 0, wide, high);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      // The areas: the newest fades in over the ones before it.
      if (grounds.length) {
        const newest = grounds.at(-1)!;
        if (newest.part < 1) newest.part = Math.min(1, newest.part + ms / MIX);
        if (newest.part === 1 && grounds.length > 1) { grounds.slice(0, -1).forEach(drop); grounds = [newest]; }
        mixing = newest.part < 1;
        const at = use("ground");
        gl.bindVertexArray(plainArray);
        gl.activeTexture(gl.TEXTURE3);
        gl.uniform1i(at("uImage"), 3);
        grounds.forEach((ground, index) => {
          gl.bindTexture(gl.TEXTURE_2D, ground.texture);
          gl.uniform4f(at("uBox"), ground.x, ground.y, ground.wide, ground.high);
          gl.uniform1f(at("uPart"), index === grounds.length - 1 ? ground.part : 1 - newest.part);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        });
      } else mixing = false;

      // What is lit is drawn after the rest.
      const passes = motion.focus > 0 || active || lights.lit || motion.busy ? [0, 1] : [-1];
      if (links) {
        const arrows = choice.names === "all" ? 1 : namesAt(seen.scale, 2);
        for (const name of (choice.arrows && (arrows > 0 || active) ? ["link", "arrow"] : ["link"]) as Name[]) {
          const at = use(name);
          gl.bindVertexArray(linkArray);
          gl.uniform1f(at("uThick"), thickOf(shown, seen));
          gl.uniform1f(at("uCalm"), many ? (close ? 0.45 : 0.3) : Math.max(0.3, Math.min(0.55, 0.57 - links / 4000)));
          gl.uniform1f(at("uActive"), active ? 1 : 0);
          gl.uniform1f(at("uArrow"), arrows);
          gl.uniform1f(at("uWide"), choice.linkWidth / 100);
          gl.uniform3fv(at("uLine"), colorOf(colors.line));
          gl.uniform3fv(at("uAccent"), colorOf(colors.accent));
          for (const pass of passes) { gl.uniform1f(at("uPass"), pass); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, links); }
        }
      }
      const arcs = similarDots(shown, motion, seen);
      if (arcs.length) {
        const at = use("dot");
        gl.bindVertexArray(dotArray);
        gl.bindBuffer(gl.ARRAY_BUFFER, dots);
        gl.bufferData(gl.ARRAY_BUFFER, Float32Array.from(arcs), gl.DYNAMIC_DRAW);
        gl.uniform1f(at("uThick"), thickOf(shown, seen));
        gl.uniform3fv(at("uAccent"), colorOf(colors.accent));
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, arcs.length / 3);
      }
      const at = use("note");
      gl.bindVertexArray(plainArray);
      gl.uniform1f(at("uClose"), close ? 1 : 0);
      gl.uniform3fv(at("uBack"), colorOf(colors.back));
      gl.uniform3fv(at("uGroups"), [colors.plain, ...colors.groups].flatMap(colorOf));
      for (const pass of passes) { gl.uniform1f(at("uPass"), pass); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count); }
      gl.bindVertexArray(null);
      if (!any && took.length < TRIED) {
        // A point can be read only once the picture is done.
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, point);
        // The first one also makes the card ready.
        if (took.push(performance.now() - began) === TRIED && Math.min(...took.slice(1)) > SLOW) { queueMicrotask(onLost); }
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, wide, high);
      const placed = spots && glide(spots);
      if (placed?.gliding) arrived = true;
      if (drawOver(ctx, shown, seen, { names, groups: placed?.names ?? null, over: view.over, lit: lights.lit, motion }, lights.one)) arrived = true;
      return true;
    },
    stop(): void {
      over = true;
      worker.terminate();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
    },
  };
}

/** The stage for a graph with many notes, under the canvas `top`: on the graphics card, or painted where there is none. */
export function createGraphStage(top: HTMLCanvasElement,
  makeWorker: () => Worker = () => new Worker(new URL("./graph-painter.ts", import.meta.url), { type: "module" })): Stage {
  let scene: Partial<PaintScene> = {};
  let now: Stage | null = null;
  const painted = () => { now?.stop(); now = createStage(); if ("degree" in scene) now.change(scene); };
  try { now = glStage(top, painted, makeWorker); } catch { /* Painted instead. */ }
  if (!now) painted();
  return {
    get idle() { return now!.idle; },
    get ready() { return now!.ready; },
    get busy() { return now!.busy; },
    change(next) { scene = { ...scene, ...next }; now!.change(next); },
    work() { now!.work(); },
    want(view) { now!.want(view); },
    draw(canvas, view, ms) { return now!.draw(canvas, view, ms); },
    stop() { now!.stop(); },
  };
}
export type { Lights };
