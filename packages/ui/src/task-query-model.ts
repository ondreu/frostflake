import { t } from "./i18n.ts";

// The words of a `tasks` block as conditions a person can click together, and
// back. What the builder has no control for stays as it was written, line for
// line; the shared core alone says what a query means.

export type RuleKind = "status" | "date" | "text" | "tags" | "priority" | "repeat" | "wait";
export type RuleField = "status" | "due" | "scheduled" | "start" | "happens" | "created" | "done" | "cancelled" | "path" | "filename" | "folder"
  | "heading" | "description" | "tags" | "priority" | "recurring" | "blocked" | "blocking";
export type RuleOp = "is" | "isNot" | "on" | "before" | "after" | "until" | "since" | "has" | "hasNot" | "includes" | "excludes" | "above" | "below";
export type Rule = { field: RuleField; op: RuleOp; value: string };

export type QueryItem =
  | { kind: "rule"; rule: Rule }
  | { kind: "group"; join: "AND" | "OR"; rules: Rule[] }
  /** A line kept as it was written. */
  | { kind: "other"; line: string };

export type QueryDraft = {
  title: string;
  items: QueryItem[];
  /** Empty when the block does not say, or says it in a way the builder leaves alone. */
  sort: string;
  sortReverse: boolean;
  group: string;
  limit: string;
  /** Details that are not shown, by the core's names. */
  hide: string[];
};

export const RULE_FIELDS: { id: RuleField; label: string; kind: RuleKind }[] = [
  { id: "status", label: t("tasks.field.status", "Status"), kind: "status" },
  { id: "due", label: t("tasks.field.due", "Due"), kind: "date" },
  { id: "scheduled", label: t("tasks.field.scheduled", "Scheduled"), kind: "date" },
  { id: "start", label: t("tasks.field.start", "Start"), kind: "date" },
  { id: "happens", label: t("query.happens", "Any of these dates"), kind: "date" },
  { id: "created", label: t("query.created", "Created"), kind: "date" },
  { id: "done", label: t("query.doneOn", "Done on"), kind: "date" },
  { id: "cancelled", label: t("query.cancelledOn", "Cancelled on"), kind: "date" },
  { id: "priority", label: t("tasks.field.priority", "Priority"), kind: "priority" },
  { id: "tags", label: t("tasks.field.tags", "Tags"), kind: "tags" },
  { id: "description", label: t("tasks.name", "Task name"), kind: "text" },
  { id: "filename", label: t("query.note", "Note"), kind: "text" },
  { id: "folder", label: t("query.folder", "Folder"), kind: "text" },
  { id: "path", label: t("query.path", "Note path"), kind: "text" },
  { id: "heading", label: t("query.heading", "Heading"), kind: "text" },
  { id: "recurring", label: t("tasks.field.repeat", "Repeat"), kind: "repeat" },
  { id: "blocked", label: t("query.blocked", "Waits for another"), kind: "wait" },
  { id: "blocking", label: t("query.blocking", "Another waits for it"), kind: "wait" },
];

const YES_NO: RuleOp[] = ["is", "isNot"];
const OPS: Record<RuleKind, RuleOp[]> = {
  status: YES_NO,
  date: ["on", "before", "after", "until", "since", "has", "hasNot"],
  text: ["includes", "excludes"],
  tags: ["includes", "excludes", "has", "hasNot"],
  priority: ["is", "isNot", "above", "below"],
  repeat: YES_NO,
  wait: YES_NO,
};
export const kindOf = (field: RuleField): RuleKind => RULE_FIELDS.find(({ id }) => id === field)!.kind;
export const opsOf = (field: RuleField): RuleOp[] => OPS[kindOf(field)];

export function opLabel(field: RuleField, op: RuleOp): string {
  const kind = kindOf(field);
  if (kind === "repeat" || kind === "wait") return op === "is" ? t("query.yes", "yes") : t("query.no", "no");
  switch (op) {
    case "is": return t("query.is", "is");
    case "isNot": return t("query.isNot", "is not");
    case "on": return t("query.on", "on");
    case "before": return t("query.before", "before");
    case "after": return t("query.after", "after");
    case "until": return t("query.until", "until");
    case "since": return t("query.since", "from");
    case "has": return t("query.has", "is set");
    case "hasNot": return t("query.hasNot", "is not set");
    case "includes": return t("query.includes", "contains");
    case "excludes": return t("query.excludes", "does not contain");
    case "above": return t("query.above", "higher than");
    case "below": return t("query.below", "lower than");
  }
}

/** Whether a rule needs a value besides its operator. */
export function needsValue({ field, op }: Rule): boolean {
  const kind = kindOf(field);
  return kind !== "repeat" && kind !== "wait" && op !== "has" && op !== "hasNot";
}

export const STATUS_VALUES: { id: string; label: string }[] = [
  { id: "FINISHED", label: t("query.finished", "Done or cancelled") },
  { id: "TODO", label: t("tasks.status.open", "To do") },
  { id: "IN_PROGRESS", label: t("tasks.status.progress", "In progress") },
  { id: "ON_HOLD", label: t("tasks.status.hold", "On hold") },
  { id: "DONE", label: t("tasks.status.done", "Done") },
  { id: "CANCELLED", label: t("tasks.status.cancelled", "Cancelled") },
];
export const PRIORITY_VALUES = ["highest", "high", "medium", "none", "low", "lowest"] as const;
/** Days and periods that move with the calendar, so a saved overview stays right. */
export const DATE_WORDS = ["today", "tomorrow", "yesterday", "in 7 days", "this week", "next week", "last week", "this month", "next month"];

export const QUERY_SORTS: { id: string; label: string }[] = [
  { id: "urgency", label: t("query.urgency", "Urgency") }, { id: "due", label: t("tasks.field.due", "Due") },
  { id: "priority", label: t("tasks.field.priority", "Priority") }, { id: "status.type", label: t("tasks.field.status", "Status") },
  { id: "description", label: t("tasks.name", "Task name") }, { id: "path", label: t("query.note", "Note") },
  { id: "scheduled", label: t("tasks.field.scheduled", "Scheduled") }, { id: "start", label: t("tasks.field.start", "Start") },
  { id: "created", label: t("query.created", "Created") }, { id: "done", label: t("query.doneOn", "Done on") },
];
export const QUERY_GROUPS: { id: string; label: string }[] = [
  { id: "due", label: t("tasks.field.due", "Due") }, { id: "priority", label: t("tasks.field.priority", "Priority") },
  { id: "status.type", label: t("tasks.field.status", "Status") }, { id: "tags", label: t("tasks.field.tags", "Tags") },
  { id: "filename", label: t("query.note", "Note") }, { id: "folder", label: t("query.folder", "Folder") },
  { id: "heading", label: t("query.heading", "Heading") }, { id: "done", label: t("query.doneOn", "Done on") },
];
/** The details a row can show, by the names `hide` takes. */
export const DETAILS: { id: string; label: string }[] = [
  { id: "due date", label: t("tasks.field.due", "Due") }, { id: "priority", label: t("tasks.field.priority", "Priority") },
  { id: "tags", label: t("tasks.field.tags", "Tags") }, { id: "recurrence rule", label: t("tasks.field.repeat", "Repeat") },
  { id: "scheduled date", label: t("tasks.field.scheduled", "Scheduled") }, { id: "start date", label: t("tasks.field.start", "Start") },
  { id: "depends on", label: t("tasks.field.dependsOn", "Waits for") }, { id: "created date", label: t("query.created", "Created") },
  { id: "done date", label: t("query.doneOn", "Done on") }, { id: "cancelled date", label: t("query.cancelledOn", "Cancelled on") },
  { id: "backlink", label: t("query.note", "Note") },
];

export const NEW_RULE: Rule = { field: "status", op: "isNot", value: "FINISHED" };

/** What a rule starts as when its field changes. */
export function ruleFor(field: RuleField): Rule {
  const op = opsOf(field)[0];
  const kind = kindOf(field);
  return { field, op, value: kind === "status" ? "DONE" : kind === "priority" ? "high" : kind === "date" ? "today" : "" };
}

export const ruleReady = (rule: Rule): boolean => !needsValue(rule) || oneLine(rule.value) !== "";

/** A value as one line that cannot continue onto the next. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim().replace(/\\+$/, "");

/** A rule in the query's own words. */
export function ruleLine(rule: Rule): string {
  const { field, op } = rule;
  const value = oneLine(rule.value);
  const not = op === "isNot";
  switch (kindOf(field)) {
    case "status": return value === "FINISHED" ? (not ? "not done" : "done") : `status.type ${not ? "is not" : "is"} ${value}`;
    case "date": {
      if (op === "has" || op === "hasNot") return `${op === "has" ? "has" : "no"} ${field} date`;
      const word = { on: "on", before: "before", after: "after", until: "on or before", since: "on or after" }[op as "on"];
      return `${field} ${word} ${value}`;
    }
    case "text": return `${field} ${op === "excludes" ? "does not include" : "includes"} ${value}`;
    case "tags": return op === "has" ? "has tags" : op === "hasNot" ? "no tags" : `tags ${op === "excludes" ? "do not include" : "include"} ${value}`;
    case "priority": return `priority is ${not ? "not " : op === "above" ? "above " : op === "below" ? "below " : ""}${value}`;
    case "repeat": return not ? "is not recurring" : "is recurring";
    case "wait": return `is ${not ? "not " : ""}${field}`;
  }
}

/** The rule a line says, or null when the builder has no control for it. */
export function parseRule(line: string): Rule | null {
  const words = line.trim();
  const lower = words.toLowerCase().replace(/\s+/g, " ");
  const simple: Record<string, Rule> = {
    done: { field: "status", op: "is", value: "FINISHED" }, "not done": { field: "status", op: "isNot", value: "FINISHED" },
    "is recurring": { field: "recurring", op: "is", value: "" }, "is not recurring": { field: "recurring", op: "isNot", value: "" },
    "is blocked": { field: "blocked", op: "is", value: "" }, "is not blocked": { field: "blocked", op: "isNot", value: "" },
    "is blocking": { field: "blocking", op: "is", value: "" }, "is not blocking": { field: "blocking", op: "isNot", value: "" },
    "has tags": { field: "tags", op: "has", value: "" }, "no tags": { field: "tags", op: "hasNot", value: "" },
  };
  if (Object.hasOwn(simple, lower)) return { ...simple[lower] };
  let found = /^status\.type is (not )?([a-z_]+)$/.exec(lower);
  if (found) {
    const value = found[2].toUpperCase();
    return STATUS_VALUES.some(({ id }) => id === value && id !== "FINISHED") ? { field: "status", op: found[1] ? "isNot" : "is", value } : null;
  }
  found = /^priority is (?:(not|above|below) )?(highest|high|medium|none|low|lowest)$/.exec(lower);
  if (found) return { field: "priority", op: found[1] === "not" ? "isNot" : (found[1] as RuleOp | undefined) ?? "is", value: found[2] };
  found = /^(has|no) (due|scheduled|start|happens|created|done|cancelled) date$/.exec(lower);
  if (found) return { field: found[2] as RuleField, op: found[1] === "has" ? "has" : "hasNot", value: "" };
  found = /^(due|scheduled|start|happens|created|done|cancelled) (on or before|on or after|before|after|on) (.+)$/.exec(lower);
  if (found) return { field: found[1] as RuleField, op: ({ "on or before": "until", "on or after": "since" } as Record<string, RuleOp>)[found[2]] ?? found[2] as RuleOp, value: found[3] };
  found = /^(description|filename|folder|path|heading)\s+(includes|does not include)\s+(.+)$/i.exec(words);
  if (found) return { field: found[1].toLowerCase() as RuleField, op: /^inc/i.test(found[2]) ? "includes" : "excludes", value: found[3] };
  found = /^tags?\s+(includes?|do(?:es)? not include)\s+(.+)$/i.exec(words);
  if (found) return { field: "tags", op: /^inc/i.test(found[1]) ? "includes" : "excludes", value: found[2] };
  return null;
}

/** Bracket pairs a group may use; the first that none of its values holds is written. */
const PAIRS = ["()", "[]", "{}", '""'] as const;

/** The parts of `(a) OR (b)`, or null when it is anything else. */
function parseGroup(line: string): Extract<QueryItem, { kind: "group" }> | null {
  const rules: Rule[] = [];
  let join: "AND" | "OR" | null = null;
  let rest = line.trim();
  while (rest) {
    const pair = PAIRS.find(([open]) => rest[0] === open);
    const close = pair ? rest.indexOf(pair[1], 1) : -1;
    if (!pair || close < 0) return null;
    const inner = rest.slice(1, close);
    // Nested groups, and words that hold a bracket, are left as they are.
    if (inner.includes(pair[0])) return null;
    const rule = parseRule(inner);
    if (!rule) return null;
    rules.push(rule);
    rest = rest.slice(close + 1).trim();
    if (!rest) break;
    const word = /^(AND|OR)\b/.exec(rest)?.[1] as "AND" | "OR" | undefined;
    if (!word || (join && word !== join)) return null;
    join = word;
    rest = rest.slice(word.length).trim();
    if (!rest) return null;
  }
  return rules.length > 1 && join ? { kind: "group", join, rules } : null;
}

function groupLine(join: "AND" | "OR", rules: Rule[]): string {
  const lines = rules.filter(ruleReady).map(ruleLine);
  if (lines.length < 2) return lines.join("");
  const all = lines.join("");
  // Brackets of any kind count as nesting to the core, so a value that holds one goes in quotes.
  const [open, close] = !/[()[\]{}"]/.test(all) ? PAIRS[0] : !all.includes('"') ? PAIRS[3] : PAIRS.find(([a, b]) => !all.includes(a) && !all.includes(b)) ?? PAIRS[0];
  return lines.map((line) => `${open}${line}${close}`).join(` ${join} `);
}

/** Lines, with those that end in `\` kept together with the next. */
function logicalLines(source: string): string[] {
  const lines: string[] = [];
  let open = false;
  for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
    if (open) lines[lines.length - 1] += `\n${line}`;
    else lines.push(line);
    open = line.endsWith("\\");
  }
  return lines;
}

export function parseQuery(source: string): QueryDraft {
  const draft: QueryDraft = { title: "", items: [], sort: "", sortReverse: false, group: "", limit: "", hide: [] };
  const lines = logicalLines(source);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  while (lines.length && !lines[0].trim()) lines.shift();
  const title = /^#\s*(\S.*)$/.exec(lines[0] ?? "");
  if (title && !lines[0].includes("\n")) { draft.title = title[1].trim(); lines.shift(); }
  const count = (word: RegExp) => lines.filter((line) => word.test(line.trim())).length;
  // Several sorts or levels, and what a preset may say, depend on their order: then they stay as written.
  const plain = count(/^preset\b|\{\{/i) === 0;
  const oneSort = plain && count(/^sort by\b/i) === 1;
  const oneGroup = plain && count(/^group by\b/i) === 1;
  const oneLimit = plain && count(/^limit\b/i) === 1;
  const details = new Set(DETAILS.map(({ id }) => id));
  for (const line of lines) {
    const words = line.trim();
    const lower = words.toLowerCase().replace(/\s+/g, " ");
    const sort = /^sort by (\S+)( reverse)?$/.exec(lower);
    if (oneSort && sort && QUERY_SORTS.some(({ id }) => id === sort[1])) { draft.sort = sort[1]; draft.sortReverse = !!sort[2]; continue; }
    const group = /^group by (\S+)$/.exec(lower);
    if (oneGroup && group && QUERY_GROUPS.some(({ id }) => id === group[1])) { draft.group = group[1]; continue; }
    const limit = /^limit (?:to )?(\d+)(?: tasks?)?$/.exec(lower);
    if (oneLimit && limit) { draft.limit = limit[1]; continue; }
    const hide = /^(hide|show) (.+)$/.exec(lower);
    if (plain && hide) {
      const name = hide[2] === "backlinks" ? "backlink" : hide[2];
      if (details.has(name)) {
        draft.hide = draft.hide.filter((known) => known !== name);
        if (hide[1] === "hide") draft.hide.push(name);
        continue;
      }
    }
    const rule = parseRule(line);
    draft.items.push(rule ? { kind: "rule", rule } : parseGroup(line) ?? { kind: "other", line });
  }
  return draft;
}

/** Whether a kept line is something to show: not a blank or a note to oneself. */
export const saysSomething = (line: string): boolean => !!line.trim() && !line.trim().startsWith("#");

export function queryText(draft: QueryDraft): string {
  const lines: string[] = [];
  const title = oneLine(draft.title).replace(/^#+\s*/, "");
  if (title) lines.push(`# ${title}`);
  for (const item of draft.items) {
    if (item.kind === "rule") { if (ruleReady(item.rule)) lines.push(ruleLine(item.rule)); }
    else if (item.kind === "group") { const line = groupLine(item.join, item.rules); if (line) lines.push(line); }
    // A fence mark in the words would end the block itself.
    else if (!/^\s{0,3}(```|~~~)/m.test(item.line)) lines.push(item.line);
  }
  if (draft.sort) lines.push(`sort by ${draft.sort}${draft.sortReverse ? " reverse" : ""}`);
  if (draft.group) lines.push(`group by ${draft.group}`);
  if (/^\d+$/.test(draft.limit)) lines.push(`limit ${draft.limit}`);
  for (const name of draft.hide) lines.push(`hide ${name}`);
  return lines.join("\n");
}

/** The title an overview carries in its first line. */
export const queryTitle = (source: string): string => parseQuery(source).title;

/** The levels of a nested group's name that differ from the group before it. */
export function newLevels(keys: string[], before: string[] | undefined): { level: number; key: string }[] {
  const from = before ? keys.findIndex((key, index) => key !== before[index]) : 0;
  return from < 0 ? [] : keys.slice(from).map((key, index) => ({ level: from + index, key }));
}
