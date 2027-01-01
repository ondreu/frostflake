import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DEFAULT_LOOK, noteAt } from "../src/graph-look.ts";
import { createMotion } from "../src/graph-motion.ts";
import type { PaintOrder, ToPainter } from "../src/graph-painter.ts";
import { createStage, type View } from "../src/graph-stage.ts";

const COUNT = 5000;
const notes = Array.from({ length: COUNT }, (_, index) => ({ x: index % 100 * 40, y: Math.floor(index / 100) * 40 }));
const links = Int32Array.from({ length: (COUNT - 1) * 2 }, (_, at) => (at >> 1) + at % 2);
const scene = {
  degree: new Int32Array(COUNT).fill(2), ghosts: new Uint8Array(COUNT), slots: new Int8Array(COUNT), links, similar: [], look: DEFAULT_LOOK, many: true, current: -1, beside: -1,
  colors: { line: "1", accent: "2", plain: "3", back: "4", ink: "5", groups: ["6"], font: "x" }, hosts: [], groups: notes.map(() => "A"), kinds: null,
};

/** A canvas that counts circles, lines and pictures. */
function fakeCanvas() {
  const drawn: Record<string, number> = {};
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (kept, name: string) => kept[name] ?? ((..._args: unknown[]) => { drawn[name] = (drawn[name] ?? 0) + 1; return name === "measureText" ? { width: 10 } : undefined; }),
    set: (kept, name: string, value) => { kept[name] = value; return true; },
  });
  const take = () => { const now = { ...drawn }; for (const name of Object.keys(drawn)) delete drawn[name]; return now; };
  return { canvas: { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement, take };
}
function setup(t: TestContext) {
  const sent: ToPainter[] = [];
  const worker = { postMessage: (message: ToPainter) => sent.push(message), terminate() {}, onmessage: null, onerror: null } as unknown as Worker;
  const stage = createStage(() => worker);
  t.after(() => stage.stop());
  stage.change(scene);
  const motion = createMotion(COUNT, notes.slice(1).map((_, at) => ({ source: at, target: at + 1 })), []);
  const view: View = { width: 800, height: 600, dpr: 1, camera: { x: 800, y: 300, size: 600 }, notes, version: 1, moving: false, steady: true,
    lights: { lit: null, one: null, dims: false }, over: null, held: -1, motion, names: notes.map((_, index) => `Note ${index}`) };
  const orders = () => sent.filter((message) => message.op === "paint").map((message) => (message as { order: PaintOrder }).order);
  const answer = () => {
    const { wide, high } = orders().at(-1)!;
    worker.onmessage!({ data: { image: { width: wide, height: high, close() {} }, spots: null } } as MessageEvent);
  };
  return { stage, view, motion, orders, answer, worker, ...fakeCanvas() };
}

test("a pan moves the picture instead of drawing the notes again", (t) => {
  const { stage, view, orders, answer, canvas, take } = setup(t);
  assert.equal(stage.draw(canvas, view, 16), false, "nothing to show yet");
  stage.want(view); answer();
  stage.want(view); answer();
  assert.equal(orders().length, 2, "the picture, and the whole graph for beyond its edge");
  for (let step = 1; step <= 10; step += 1) {
    const moved = { ...view, camera: { ...view.camera, x: view.camera.x + step * 10 }, steady: false };
    stage.want(moved);
    assert.ok(stage.draw(canvas, moved, 16));
    const drawn = take();
    assert.equal(drawn.drawImage, 1);
    assert.equal((drawn.arc ?? 0) + (drawn.lineTo ?? 0), 0, "no note and no link");
  }
  assert.equal(orders().length, 2, "the picture reaches further than the stage");
  stage.want({ ...view, camera: { ...view.camera, x: view.camera.x + 100 } });
  assert.equal(orders().length, 3, "at rest it is painted for the place where it stands");
  assert.equal(orders()[2].places, null, "notes that did not move are not sent again");
});

test("a note in the hand is drawn by itself, with its own links only", (t) => {
  const { stage, view, orders, answer, canvas, take } = setup(t);
  stage.want(view); answer();
  const held = { ...view, held: 1030, version: 2, moving: true, notes: notes.map((note, index) => index === 1030 ? { x: 1100, y: 600 } : note) };
  stage.want(held);
  assert.equal(orders().at(-1)!.but, 1030);
  answer();
  stage.draw(canvas, held, 16);
  const drawn = take();
  assert.equal(drawn.lineTo, 2);
  assert.ok(drawn.arc <= 2, `${drawn.arc} circles`);
});

test("another note lit up mixes two pictures little by little, and the last one stays alone", (t) => {
  const { stage, view, answer, canvas, take } = setup(t);
  stage.want(view); answer();
  const lit = { ...view, lights: { lit: new Set([1030, 1031]), one: 1030, dims: true } };
  stage.want(lit); answer();
  stage.draw(canvas, lit, 16);
  assert.equal(take().drawImage, 2);
  assert.ok(stage.busy);
  for (let frame = 0; frame < 60; frame += 1) stage.draw(canvas, lit, 16);
  take();
  stage.draw(canvas, lit, 16);
  assert.equal(take().drawImage, 1);
  assert.equal(stage.busy, false);
});

test("notes that came to rest are painted once more, with their areas", (t) => {
  const { stage, view, orders, answer } = setup(t);
  stage.want({ ...view, moving: true }); answer();
  stage.want(view);
  assert.equal(orders().length, 2);
  assert.equal(orders()[1].moving, false);
});

test("when nothing changes, no note and no link is looked at", () => {
  let looked = 0;
  const pairs = Array.from({ length: COUNT }, (_, at) => ({ get source() { looked += 1; return at; }, get target() { looked += 1; return at; } }));
  const motion = createMotion(COUNT, pairs, []);
  const nothing = { lit: null, one: null, dims: false, over: null };
  motion.step(16, nothing);
  looked = 0;
  for (let frame = 0; frame < 20; frame += 1) motion.step(16, { ...nothing, over: frame });
  assert.equal(looked, 0);
});

test("only the notes near the pointer are measured", () => {
  let looked = 0;
  const all = notes.map(({ x, y }) => ({ x, y, get degree() { looked += 1; return 2; } }));
  assert.equal(noteAt(all, { x: 401, y: 401 }, DEFAULT_LOOK, 1, false), 1010);
  assert.ok(looked < 5, `${looked} notes measured`);
});
