// Search by meaning inside the search worker: lets the model read the notes in
// the background, keeps their vectors, and compares a question with them. A
// question never waits for a note to be read.

import type { Reading, SearchHit, SimilarPair } from "../../../packages/ui/src/host.ts";
import type { SearchRequest } from "../../../packages/ui/src/search-request.ts";
import type { Core } from "./core.ts";
import { NearNotes } from "./near-notes.ts";
import { UNRELATED } from "./search-model.ts";
import type { NoteVectors, PassageVector } from "./search-vectors.ts";

/** Less similar passages are not worth handing to the core, which has the real limit. */
const FAR = 0.2;
const MOST = 5_000;
/** Notes read at a time: enough to keep every model worker busy. */
const READERS = 4;

export type Embed = (text: string, query: boolean) => Promise<Float32Array>;

type Answer = { id: number; vector: Float32Array | null };

/** The model's workers behind one function. A question goes before the notes that wait. */
export function modelPool(ports: Pick<MessagePort, "postMessage" | "onmessage">[]): Embed {
  type Job = { text: string; query: boolean; resolve: (vector: Float32Array) => void; reject: (error: Error) => void };
  const waiting: Job[] = [];
  const free = [...ports];
  let id = 0;
  function next() {
    while (free.length && waiting.length) {
      const port = free.pop()!;
      const job = waiting.shift()!;
      port.onmessage = ({ data }: MessageEvent<Answer>) => {
        free.push(port);
        if (data.vector) job.resolve(data.vector);
        else job.reject(new Error("the model failed"));
        next();
      };
      port.postMessage({ id: id++, text: job.text, query: job.query });
    }
  }
  return (text, query) => new Promise((resolve, reject) => {
    const job = { text, query, resolve, reject };
    if (query) waiting.unshift(job);
    else waiting.push(job);
    next();
  });
}

/** A vector in a quarter of its size; the similarity changes by less than 0.01. */
export function pack(vector: Float32Array): { values: Int8Array; scale: number } {
  let most = 0;
  for (const value of vector) most = Math.max(most, Math.abs(value));
  const scale = most / 127 || 1;
  return { values: Int8Array.from(vector, (value) => Math.round(value / scale)), scale };
}

export function similarity(query: Float32Array, { values, scale }: { values: Int8Array; scale: number }): number {
  let sum = 0;
  for (let at = 0; at < query.length; at += 1) sum += query[at] * values[at];
  return sum * scale;
}

export class Meaning {
  private ended = false;
  private waiting = new Set<string>();
  private read = new Map<string, PassageVector[]>();
  /** What was read of a note that changed since: most of its passages stay the same. */
  private before = new Map<string, PassageVector[]>();
  /** Counts the changes of each note, to drop what was read of an older text. */
  private versions = new Map<string, number>();
  private running = 0;
  private near = new NearNotes(UNRELATED);
  private asked = new Map<string, Float32Array>();
  private told = 0;
  private breathed = 0;

  private core: Pick<Core, "findPassages" | "findWords" | "findMeaning">;
  private embed: Embed;
  private saved: NoteVectors;
  private tell: (read: Reading) => void;

  constructor(core: Pick<Core, "findPassages" | "findWords" | "findMeaning">, embed: Embed, saved: NoteVectors, tell: (read: Reading) => void) {
    this.core = core;
    this.embed = embed;
    this.saved = saved;
    this.tell = tell;
  }

  end() {
    this.ended = true;
    this.waiting.clear();
    this.read.clear();
    this.near = new NearNotes(UNRELATED);
  }

  progress(): Reading {
    return { done: this.read.size, total: this.read.size + this.waiting.size + this.running };
  }

  changed(paths: string[], gone: string[]) {
    if (this.ended) return;
    for (const path of gone) {
      this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
      const known = [this.waiting.delete(path), this.read.delete(path), this.before.delete(path)].includes(true);
      if (known) void this.saved.remove(path);
      this.near.remove(path);
    }
    for (const path of paths) {
      this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
      const read = this.read.get(path);
      if (read) this.before.set(path, read);
      this.read.delete(path);
      this.waiting.add(path);
    }
    this.report(true);
    while (this.running < READERS && this.waiting.size > this.running) void this.work();
  }

  private report(now = false) {
    if (!now && Date.now() - this.told < 200) return;
    this.told = Date.now();
    if (!this.ended) this.tell(this.progress());
  }

  /** Gives questions their turn: notes whose vectors are known are read without a pause. */
  private async breathe() {
    if (Date.now() - this.breathed < 15) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    this.breathed = Date.now();
  }

  private async work() {
    this.running += 1;
    let failures = 0;
    try {
      while (!this.ended && failures < 3) {
        const [path] = this.waiting;
        if (path === undefined) break;
        this.waiting.delete(path);
        const version = this.versions.get(path);
        try {
          const vectors = await this.vectorsOf(path);
          if (this.ended) return;
          if (this.versions.get(path) === version) {
            this.read.set(path, vectors);
            this.near.set(path, vectors);
            this.before.delete(path);
          }
        } catch {
          failures += 1;
          if (this.versions.get(path) === version) this.waiting.add(path);
        }
        this.report();
      }
    } finally {
      this.running -= 1;
      this.report(true);
    }
  }

  private async vectorsOf(path: string): Promise<PassageVector[]> {
    await this.breathe();
    const known = new Map((this.before.get(path) ?? await this.saved.get(path)).map((passage) => [passage.key, passage]));
    const passages = this.core.findPassages(path);
    let computed = known.size !== new Set(passages.map(({ key }) => key)).size;
    const vectors: PassageVector[] = [];
    for (const { key, start, end, chunk } of passages) {
      const have = known.get(key);
      if (!have) {
        computed = true;
        if (this.ended) return [];
      }
      vectors.push({ key, start, end, ...(have ? { values: have.values, scale: have.scale } : pack(await this.embed(chunk, false))) });
    }
    if (computed && !this.ended) await this.saved.put(path, vectors);
    return vectors;
  }

  /** The pairs of notes that mean much the same; null until every note is read. */
  pairs(perNote?: number, maxPairs?: number): SimilarPair[] | null {
    const { done, total } = this.progress();
    return done < total ? null : this.near.pairs(perNote, maxPairs);
  }

  async find(request: SearchRequest, alone: boolean): Promise<{ hits: SearchHit[]; read: Reading }> {
    const words = this.core.findWords(request.query).trim();
    if (!words) return { hits: [], read: this.progress() };
    let query = this.asked.get(words);
    if (!query) {
      query = await this.embed(words, true);
      if (this.asked.size > 20) this.asked.clear();
      this.asked.set(words, query);
    }
    const near: [string, number, number, number][] = [];
    for (const [path, passages] of this.read) {
      for (const passage of passages) {
        const score = similarity(query, passage);
        if (score >= FAR) near.push([path, passage.start, passage.end, score]);
      }
    }
    near.sort((a, b) => b[3] - a[3]);
    return { hits: this.core.findMeaning(request, alone, near.slice(0, MOST)), read: this.progress() };
  }
}
