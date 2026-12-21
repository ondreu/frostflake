/** Picks the plainest way to write an edit that still reads and draws. No React, no I/O of its own. */
import { nodeNameProblem } from "./mermaid-editor-model.ts";
import { KINDS } from "./mermaid-kinds.ts";
import { childrenOf, list, parseDiagram, partOf, ruleOf, text, type Doc, type Edit, type Part } from "./mermaid-parts.ts";
import { addBox, namedInText, removeFlow, setFlowField } from "./mermaid-flow.ts";
import { addPart, linkParts, removePart, setField, type Values } from "./mermaid-parts.ts";

export const readDiagram = (source: string): Doc => parseDiagram(source, KINDS);
/** The words of the picture, or null when the text does not draw. */
export type Draw = (source: string) => Promise<string | null>;
export type Accepted = { text: string; focus: string | null };

const same = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");

/**
 * The first text that draws and, for a field, reads back as the value that was
 * meant. A text whose words show in the picture beats one that only draws.
 */
export async function accept(edit: Edit | null, draw: Draw, meant?: { name?: string; value?: string | string[]; parts: number }): Promise<Accepted | null> {
  let second: Accepted | null = null;
  for (const source of edit?.texts ?? []) {
    const doc = readDiagram(source);
    if (meant && !meant.name && doc.parts.filter((item) => item.line >= 0).length < meant.parts) continue;
    if (meant?.name && meant.value !== undefined) {
      const part = partOf(doc, edit!.focus);
      if (!part || doc.parts.length !== meant.parts) continue;
      const read = part.values[meant.name];
      const wanted = meant.value;
      if (Array.isArray(wanted) ? wanted.join("\n") !== list(read).join("\n") : !same(text(read), wanted) && !(wanted === "" && read === undefined)
        && meant.name !== "group") continue;
    }
    const drawn = await draw(source);
    if (drawn === null) continue;
    const words = meant?.value !== undefined && !Array.isArray(meant.value) && meant.name === "label" ? meant.value.replace(/<br\s*\/?>/g, "") : "";
    if (!words || drawn.replace(/\s+/g, "").includes(words.replace(/\s+/g, ""))) return { text: source, focus: edit!.focus };
    second ??= { text: source, focus: edit!.focus };
  }
  return second;
}

/** Whether `id` can be a new name for the part. */
export function nameProblem(doc: Doc, part: Part, id: string): "empty" | "syntax" | "taken" | "text" | null {
  if (!id) return "empty";
  if (doc.parts.some((other) => other.key !== part.key && other.id === id)) return "taken";
  if (doc.kind?.flow && nodeNameProblem(id, [])) return "syntax";
  if (part.id && doc.kind?.flow && namedInText(doc, part.id)) return "text";
  return null;
}

function fitSeries(source: string, before: string[], after: string[]): string {
  let doc = readDiagram(source);
  const gone = before.findIndex((item, index) => after[index] !== item);
  doc.parts.forEach((_, index) => {
    const part = doc.parts[index];
    const values = list(part.values.values);
    if (values.length !== before.length) return;
    const next = after.length > before.length ? [...values, "1"] : values.filter((_, at) => at !== gone);
    doc = readDiagram(setField(doc, part, "values", next).texts[0]);
  });
  return doc.text;
}

export async function changeField(doc: Doc, part: Part, name: string, value: string | string[], draw: Draw): Promise<Accepted | null> {
  const change = doc.kind?.flow && part.kind !== "head" ? setFlowField(doc, part, name, text(value)) : setField(doc, part, name, value);
  // A column more or less is a number more or less in every row of the chart.
  if (Array.isArray(value) && (part.kind === "x" || part.kind === "axis")) {
    const before = list(part.values[name]);
    if (before.length !== value.length) change.texts = change.texts.map((source) => fitSeries(source, before, value));
  }
  return accept(change, draw, { name, value, parts: doc.parts.length });
}

export async function removeFrom(doc: Doc, part: Part, keep: boolean, draw: Draw): Promise<Accepted | null> {
  const change = doc.kind?.flow ? removeFlow(doc, part, keep) : removePart(doc, part, keep);
  // Nothing left has no picture, and is still what was asked for.
  if (!readDiagram(change.texts[0]).parts.some((item) => item.line >= 0)) return { text: change.texts[0], focus: null };
  return accept(change, draw);
}

/** Adds a part and says which one it is. */
export async function addTo(doc: Doc, kind: string, options: { parent?: Part | null; after?: Part | null; over?: Values }, draw: Draw): Promise<Accepted | null> {
  if (doc.kind?.flow && kind === "box") {
    const change = addBox(doc, { group: options.parent, label: text(doc.kind.rules[0].add!(doc, null)!.label) });
    return newest(doc, await accept(change, draw), "box");
  }
  const added = await accept(addPart(doc, kind, options), draw);
  return doc.kind?.flow ? newest(doc, added, kind) : added;
}
/** The last part of its kind that was not there before. */
function newest(before: Doc, done: Accepted | null, kind: string): Accepted | null {
  if (!done) return null;
  const old = new Set(before.parts.map((part) => part.id ?? part.key));
  const all = readDiagram(done.text).parts.filter((part) => part.kind === kind);
  return { text: done.text, focus: (all.find((part) => part.id && !old.has(part.id)) ?? all.at(-1))?.key ?? null };
}

export async function connect(doc: Doc, from: string, to: string, draw: Draw): Promise<Accepted | null> {
  const done = await accept(linkParts(doc, from, to), draw);
  return doc.kind?.flow ? newest(doc, done, "arrow") : done;
}

/** An example without its contents: one part, and what the diagram cannot do without. */
export async function clear(doc: Doc, draw: Draw): Promise<Accepted> {
  const real = (at: Doc) => at.parts.filter((part) => part.line >= 0 && ruleOf(at, part.kind)?.add && !ruleOf(at, part.kind)?.single && (at.kind?.flow || !ruleOf(at, part.kind)?.fixed));
  // Something that can be connected to, or the first thing with nothing inside it.
  const kept = (at: Doc) => real(at).find((part) => part.id && at.kind?.link?.next && at.kind.link.kinds.includes(part.kind) && !(at.kind.flow && part.kind !== "box"))
    ?? real(at).find((part) => !childrenOf(at, part.key).length);
  let now = doc;
  // From the end, so that what stays keeps its place.
  for (let left = real(now).length; left > 0; left = Math.min(left - 1, real(now).length)) {
    const part = real(now)[left - 1];
    const stays = kept(now);
    let above = stays;
    while (above && above !== part) above = partOf(now, above.parent);
    if (!part || above === part) continue;
    const done = await removeFrom(now, part, false, draw);
    if (done?.text) now = readDiagram(done.text);
  }
  return { text: now.text, focus: kept(now)?.key ?? null };
}

/** Adds the next thing, already connected to `part`. */
export async function addNext(doc: Doc, part: Part, draw: Draw): Promise<Accepted | null> {
  const link = doc.kind?.link;
  if (!link?.next || !part.id) return null;
  if (doc.kind!.flow) {
    const change = addBox(doc, { from: part, label: text(doc.kind!.rules[0].add!(doc, null)!.label) });
    return newest(doc, await accept(change, draw), "box");
  }
  const thing = await addTo(doc, link.next, { parent: null }, draw);
  if (!thing) return null;
  const next = readDiagram(thing.text);
  const id = partOf(next, thing.focus)?.id;
  const linked = id ? await accept(linkParts(next, part.id, id), draw) : null;
  if (!linked) return null;
  return { text: linked.text, focus: readDiagram(linked.text).parts.find((item) => item.id === id)?.key ?? null };
}
