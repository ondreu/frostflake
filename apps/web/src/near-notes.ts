// Which notes mean much the same: the browser's side of `NearNotes` in
// crates/pkm-retrieval/src/similar.rs, with the same bounds, order and scores.
// A note is compared with the others when the model has read it, so the answer
// is there when it is asked for.

import type { SimilarPair } from "../../../packages/ui/src/host.ts";
import type { PassageVector } from "./search-vectors.ts";

/** How many of its nearest notes each note keeps. */
const KEPT = 32;
const LOWEST = 0.3;

type Near = { score: number; path: string };

export class NearNotes {
  private notes = new Map<string, { vector: Float32Array; near: Near[] }>();
  private floor: number;

  /** `floor` is the cosine below which two notes have nothing to do with each other. */
  constructor(floor: number) { this.floor = floor; }

  set(path: string, passages: Pick<PassageVector, "values" | "scale">[]) {
    this.remove(path);
    if (!passages.length) return;
    const vector = new Float32Array(passages[0].values.length);
    for (const { values, scale } of passages) for (let at = 0; at < vector.length; at += 1) vector[at] += values[at] * scale;
    const norm = Math.hypot(...vector);
    if (!norm) return;
    for (let at = 0; at < vector.length; at += 1) vector[at] /= norm;
    const near: Near[] = [];
    for (const [other, note] of this.notes) {
      let score = 0;
      for (let at = 0; at < vector.length; at += 1) score += vector[at] * note.vector[at];
      if (score < this.floor) continue;
      keep(near, score, other);
      keep(note.near, score, path);
    }
    this.notes.set(path, { vector, near });
  }

  remove(path: string) {
    if (!this.notes.delete(path)) return;
    for (const note of this.notes.values()) {
      const at = note.near.findIndex((other) => other.path === path);
      if (at >= 0) note.near.splice(at, 1);
    }
  }

  pairs(perNote = 5, maxPairs = 2_000): SimilarPair[] {
    const found = new Map<string, SimilarPair>();
    for (const [path, { near }] of this.notes) {
      for (const { score, path: other } of near) {
        const [a, b] = path < other ? [path, other] : [other, path];
        const part = Math.min(1, Math.max(0, (score - this.floor) / (1 - this.floor)));
        found.set(`${a}\n${b}`, { a, b, score: Math.round((LOWEST + part * (1 - LOWEST)) * 1e6) / 1e6 });
      }
    }
    const order = (one: string, two: string) => one < two ? -1 : one > two ? 1 : 0;
    const count = new Map<string, number>();
    const chosen: SimilarPair[] = [];
    for (const pair of [...found.values()].sort((x, y) => y.score - x.score || order(x.a, y.a) || order(x.b, y.b))) {
      if (chosen.length >= maxPairs) break;
      const [a, b] = [count.get(pair.a) ?? 0, count.get(pair.b) ?? 0];
      if (a >= perNote || b >= perNote) continue;
      count.set(pair.a, a + 1);
      count.set(pair.b, b + 1);
      chosen.push(pair);
    }
    return chosen;
  }
}

function keep(near: Near[], score: number, path: string) {
  if (near.length === KEPT && score <= near[KEPT - 1].score) return;
  const after = near.findIndex((other) => other.score < score);
  near.splice(after < 0 ? near.length : after, 0, { score, path });
  if (near.length > KEPT) near.pop();
}
