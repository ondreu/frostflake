import assert from "node:assert/strict";
import test from "node:test";
import { grantArtifactPermission } from "../src/artifact-permissions.ts";
import { cardsAboutToRun } from "../src/hearth-warm.ts";
import type { HearthCard } from "../src/hearth-types.ts";
import { runGuest } from "./fixtures/artifact-guest.ts";

const saved = new Map<string, string>();
globalThis.localStorage ??= { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); },
  removeItem: (key: string) => { saved.delete(key); } } as never;

const card = (id: string, y: number, more = {}) => ({ id, title: id, phoneOrder: y, grid: { wide: { x: 0, y, w: 6, h: 4 } }, ...more }) as unknown as HearthCard;
const view = { vaultKey: "warm", phone: false, medium: false, height: 600 };

test("sandboxes load early only for cards in the first view that the user allowed to run", () => {
  const hash = "a".repeat(64);
  const cards = [card("allowed", 0), card("asks", 4), card("below", 60)];
  assert.equal(cardsAboutToRun(cards, view), 0, "a card that was never allowed waits for its button, and needs none");
  for (const id of ["allowed", "below"]) assert.ok(grantArtifactPermission("warm", `hearth:${id}`, "run", hash));
  assert.equal(cardsAboutToRun(cards, view), 1);
  assert.equal(cardsAboutToRun(cards, { ...view, height: 9_000 }), 2);
  assert.equal(cardsAboutToRun(cards, { ...view, vaultKey: "another" }), 0);
});

test("a page's clock starts with the page, however long its sandbox waited", async () => {
  const guest = await runGuest("console.log(performance.now() < 100)", undefined, "", 300);
  assert.deepEqual(guest.logs, ["log: true"]);
});
