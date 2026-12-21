/** What dropping one part on another writes. No React, no DOM. */
import {
  childrenOf, declare, indentOf, linkParts, parseDiagram, partOf, ruleOf, setField, text,
  type Doc, type Edit, type Part, type Values,
} from "./mermaid-parts.ts";
import { setFlowField } from "./mermaid-flow.ts";

export type Drop = { where: "before" | "after" | "inside" | "connect"; target: Part } | { where: "out" };

const inRow = (doc: Doc, a: string, b: string) => a === b || Boolean(doc.kind?.rows?.some((row) => row.includes(a) && row.includes(b)));
const within = (doc: Doc, part: Part, outer: Part): boolean => {
  for (let at: Part | undefined = part; at; at = partOf(doc, at.parent)) if (at.key === outer.key) return true;
  return false;
};

/** Whether `part` can be put inside `target`: a card in a column, a box in a group, an idea under another. */
export function canHold(doc: Doc, part: Part, target: Part): boolean {
  if (within(doc, target, part) || partOf(doc, part.parent)?.key === target.key) return false;
  const rule = ruleOf(doc, target.kind)!;
  if (doc.kind?.flow) return part.kind === "box" && target.kind === "group";
  if (rule.fields.length && ruleOf(doc, part.kind)?.fields.some((field) => field.name === "group" && field.refs?.includes(target.kind))) return true;
  if (rule.section) return !ruleOf(doc, part.kind)?.section && !ruleOf(doc, part.kind)?.single;
  return Boolean(rule.holds?.includes(part.kind)) && (doc.kind?.nesting === "indent" || target.last > target.line);
}
/** Whether `part` can stand beside `target`. */
export function canStandBy(doc: Doc, part: Part, target: Part): boolean {
  return !doc.kind?.flow && !ruleOf(doc, part.kind)?.fixed && !ruleOf(doc, target.kind)?.fixed && inRow(doc, part.kind, target.kind) && !within(doc, target, part);
}
/** Whether dragging the part could put it anywhere else. */
export const canMove = (doc: Doc, part: Part): boolean => doc.parts.some((other) => other.key !== part.key && (canStandBy(doc, part, other) || canHold(doc, part, other)))
  || Boolean(ruleOf(doc, part.kind)?.fields.some((field) => field.name === "group") && (part.parent || text(part.values.group)));
export function canConnect(doc: Doc, part: Part, target: Part): boolean {
  const link = doc.kind?.link;
  return Boolean(link && part.id && target.id && part.key !== target.key && link.kinds.includes(part.kind) && link.kinds.includes(target.kind));
}
export const dragsToConnect = (doc: Doc): boolean => Boolean(doc.kind?.link) && doc.kind?.drag !== "move";

export function dropPart(doc: Doc, part: Part, drop: Drop): Edit | null {
  if (drop.where === "connect") return linkParts(doc, part.id!, drop.target.id!);
  const grouped = ruleOf(doc, part.kind)?.fields.some((field) => field.name === "group");
  if (drop.where === "out" || (drop.where === "inside" && grouped)) {
    if (!grouped) return null;
    const group = drop.where === "out" ? "" : drop.target.id!;
    return doc.kind?.flow ? setFlowField(doc, part, "group", group) : setField(doc, part, "group", group);
  }
  return placePart(doc, part, drop.target, drop.where);
}

/** Moves a part, with everything in it, beside another or inside it. */
export function placePart(source: Doc, moved: Part, beside: Part, where: "before" | "after" | "inside"): Edit | null {
  let { doc, part } = declare(source, moved);
  let target = doc.parts.find((item) => (beside.line < 0 ? item.id === beside.id : item.kind === beside.kind && text(item.values.label) === text(beside.values.label) && item.id === beside.id
    && item.line - beside.line === doc.lines.length - source.lines.length)) ?? partOf(doc, beside.key)!;
  if (target.line < 0) {
    const both = declare(doc, target);
    doc = both.doc;
    target = both.part;
    part = doc.parts.find((item) => item.id === part.id && item.line >= 0) ?? part;
  }
  const lines = [...doc.lines];
  const alone = (item: Part) => !doc.parts.some((other) => other !== item && other.line === item.line);
  if (where !== "inside" && part.last === part.line && target.last === target.line && !(alone(part) && alone(target))) {
    // Several on one line: only the words move.
    const word = lines[part.line].slice(part.start, part.end);
    const at = where === "before" ? target.start : target.end;
    const put = (line: string, from: number) => (where === "before" ? `${line.slice(0, from)}${word} ${line.slice(from)}` : `${line.slice(0, from)} ${word}${line.slice(from)}`);
    const cut = (line: string, from: number, to: number) => (line.slice(0, from) + line.slice(to).trimStart()).trimEnd();
    if (part.line === target.line) {
      const shift = part.start >= at ? word.length + 1 : 0;
      lines[part.line] = cut(put(lines[target.line], at), part.start + shift, part.end + shift);
    } else {
      lines[target.line] = put(lines[target.line], at);
      lines[part.line] = cut(lines[part.line], part.start, part.end);
      if (!lines[part.line].trim()) lines.splice(part.line, 1);
    }
    const next = lines.join("\n");
    return { texts: [next], focus: find(doc, next, part) };
  }
  const kept = lines.slice(part.line, part.last + 1);
  const first = childrenOf(doc, target.key).find((item) => item.line >= 0 && item !== part);
  const indent = where !== "inside" ? indentOf(lines[target.line]) : first ? indentOf(lines[first.line]) : `${indentOf(lines[target.line])}  `;
  const old = indentOf(lines[part.line]);
  const block = kept.map((line) => (line.startsWith(old) ? indent + line.slice(old.length) : line));
  const framed = where === "inside" && doc.kind?.nesting === "block" && !ruleOf(doc, target.kind)?.section;
  let at = where === "before" ? target.line : framed ? target.last : target.last + 1;
  if (at > part.line && at <= part.last) return null;
  lines.splice(part.line, kept.length);
  if (at > part.line) at -= kept.length;
  lines.splice(at, 0, ...block);
  return { texts: [lines.join("\n")], focus: `${at}:${indent.length + part.start - old.length}` };
}
/** The moved part in the new text. */
const find = (doc: Doc, next: string, part: Part) => {
  return parseDiagram(next, [doc.kind!]).parts.filter((item) => item.kind === part.kind && item.id === part.id && text(item.values.label) === text(part.values.label))[0]?.key ?? null;
};

/** Several fields of one part in one text: a point has two numbers, a pie slice moves its neighbour too. */
export function setFields(doc: Doc, changes: readonly { key: string; values: Values }[]): string {
  let next = doc;
  for (const { key, values } of changes) for (const [name, value] of Object.entries(values)) {
    const part = partOf(next, key);
    if (!part || text(part.values[name]) === text(value)) continue;
    next = parseDiagram(setField(next, part, name, value).texts[0], [next.kind!]);
  }
  return next.text;
}

const DAY = 86_400_000;
const LENGTH: Record<string, number> = { d: 1, w: 7, h: 1 / 24, m: 1 / 1440, s: 1 / 86400 };
/** The days a task takes, when its text says so. */
export function daysOf(task: Part): number | null {
  const found = /^(\d+(?:\.\d+)?)([dwhms])$/.exec(text(task.values.end));
  return found ? Number(found[1]) * LENGTH[found[2]] : null;
}
/** When a task starts: its own date, or the end of the ones it follows. */
export function startOf(doc: Doc, task: Part, depth = 0): number | null {
  const own = Date.parse(text(task.values.start));
  if (text(task.values.start)) return /^\d{4}-\d\d-\d\d$/.test(text(task.values.start)) ? own : null;
  const tasks = doc.parts.filter((part) => part.kind === "task");
  const before = text(task.values.after) ? tasks.find((part) => part.id === task.values.after) : tasks[tasks.indexOf(task) - 1];
  if (!before || depth > tasks.length) return null;
  const end = Date.parse(text(before.values.end));
  if (/^\d{4}-\d\d-\d\d$/.test(text(before.values.end))) return end;
  const [from, days] = [startOf(doc, before, depth + 1), daysOf(before)];
  return from === null || days === null ? null : from + days * DAY;
}
export const dateText = (time: number): string => new Date(Math.round(time / DAY) * DAY).toISOString().slice(0, 10);
export const later = (time: number, days: number): number => time + days * DAY;
