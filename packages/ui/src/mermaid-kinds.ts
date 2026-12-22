/**
 * Every Mermaid diagram type the editor offers: what its parts are called,
 * how each is written, and the text a new diagram starts with. The reading
 * and editing is in mermaid-parts.ts; flowcharts have mermaid-flow.ts.
 */
import {
  childrenOf, freshId, freshText, list, plain, splitList, text,
  type Doc, type Field, type Kind, type Part, type Quote, type Rule, type Values,
} from "./mermaid-parts.ts";
import { SHAPES, writeArrow, writeBox } from "./mermaid-flow.ts";

type Groups = Record<string, string | undefined>;
const DIRECTIONS = [["TD", "Top to bottom"], ["LR", "Left to right"], ["BT", "Bottom to top"], ["RL", "Right to left"]] as const;
const words = (...items: string[]) => items.map((item) => [item, item[0].toUpperCase() + item.slice(1)] as const);
const label = (name = "Text", more: Partial<Field> = {}): Field => ({ name: "label", label: name, type: "text", ...more });
const idField = (name = "Name in the source"): Field => ({ name: "id", label: name, type: "text", more: true, mode: "raw" });
const arrowShow = (values: Values, nameFor: (id: string) => string) =>
  `${nameFor(text(values.from))} → ${nameFor(text(values.to))}${text(values.label) ? `: ${text(values.label)}` : ""}`;
const last = (doc: Doc, ...kinds: string[]): Part[] => doc.parts.filter((part) => kinds.includes(part.kind) && part.id);
/** The two parts a new connection starts between. */
const ends = (doc: Doc, ...kinds: string[]): { from: string; to: string } | null => {
  const all = last(doc, ...kinds);
  return all.length ? { from: (all.at(-2) ?? all.at(-1)!).id!, to: all.at(-1)!.id! } : null;
};
const isKind = (...kinds: string[]) => (part: Part) => kinds.includes(part.kind);
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const between = (kind: string, stem: (from: string, to: string) => string): Rule["mark"] => (values, part, doc) => {
  const [from, to] = [text(values.from), text(values.to)];
  return { stem: new RegExp(`^${stem(escape(from), escape(to))}$`), among: (other) => other === part
    || (other.kind === kind && doc.parts.includes(other) && other.values.from === values.from && other.values.to === values.to) };
};

/** `title X`, and other lines that are one word and a text. */
const single = (kind: string, name: string, word = kind, field: Partial<Field> = {}): Rule => ({
  kind, name, re: new RegExp(`^${word}\\s+(?<label>.+)$`, "i"), single: true, hidden: true, mark: () => null,
  fields: [label(name, { optional: true, ...field })],
  write: (values, q) => `${word} ${field.type === "number" || field.type === "choice" ? text(values.label) : q(text(values.label), field.mode)}`,
});
const FRAMES = [["loop", "Repeat"], ["alt", "Either … or"], ["opt", "Only if"], ["par", "At the same time"], ["critical", "Must finish"], ["break", "Stop here"]] as const;
const title = (field: Partial<Field> = {}) => single("title", "Title", "title", { mode: "raw", ...field });
const directionLine: Rule = { ...single("direction", "Direction", "direction", { type: "choice", options: DIRECTIONS.map(([id, name]) => [id === "TD" ? "TB" : id, name] as const) }) };
const section = (name: string, fallback: string): Rule => ({
  kind: "section", name, re: /^section\s+(?<label>.+)$/, section: true, icon: "folder", fields: [label("Name", { mode: "raw" })],
  write: (values) => `section ${text(values.label)}`, add: (doc) => ({ label: freshText(doc, fallback) }), inside: [""],
});
const headed = (word: string, fields: Field[], re: RegExp, write: (values: Values) => string): Rule =>
  ({ kind: "head", name: word, re, fields, write: (values) => write(values).trimEnd() });

// ---- flowcharts -------------------------------------------------------

const SHAPE_NAMES: Record<string, string> = { rect: "Rectangle", round: "Rounded", stadium: "Pill", decision: "Decision", circle: "Circle",
  cylinder: "Database", hexagon: "Hexagon", subprocess: "Subprocess", "double-circle": "Double circle", "lean-right": "Slanted right",
  "lean-left": "Slanted left", trapezoid: "Trapezoid", "trapezoid-top": "Trapezoid, wide top", flag: "Flag" };
const shapes = Object.entries(SHAPE_NAMES).filter(([shape]) => SHAPES.some((item) => item[0] === shape));
const flowRules = (box: string, group: string | null, extra: readonly (readonly [string, string])[] | null, lines = true): Rule[] => [
  { kind: "box", name: box, re: /$^/, id: "id", icon: "square", fixed: true, write: writeBox, add: () => ({ label: `New ${box.toLowerCase()}`, shape: "rect" }),
    fields: [label(), { name: "shape", label: extra ? "Kind" : "Shape", type: "choice", options: extra ?? shapes },
      ...(group ? [{ name: "group", label: group, type: "ref", refs: ["group"], optional: true } as Field] : []), idField()] },
  { kind: "arrow", name: "Arrow", re: /$^/, icon: "link", fixed: true, write: writeArrow, show: arrowShow, add: (doc) => ends(doc, "box"),
    mark: between("arrow", (from, to) => `L_${from}_${to}_\\d+`),
    fields: [label("Text", { optional: true }), { name: "from", label: "From", type: "ref", refs: ["box", "group"] }, { name: "to", label: "To", type: "ref", refs: ["box", "group"] },
      ...(lines ? [{ name: "line", label: "Line", type: "choice", options: [["solid", "Solid"], ["dotted", "Dotted"], ["thick", "Thick"], ["hidden", "Hidden"]] },
        { name: "head", label: "Ends", type: "choice", options: [["arrow", "Arrow"], ["none", "Plain line"], ["both-arrow", "Arrows at both ends"], ["dot", "Dot"], ["cross", "Cross"]] }] as Field[] : [])] },
  ...(group ? [{ kind: "group", name: group, re: /$^/, id: "id", icon: "board", fixed: true, holds: ["box"], opens: () => true,
    write: (values, q) => `subgraph ${text(values.id)}[${q(text(values.label))}]\nend`, add: (doc) => ({ id: freshId(doc, "g"), label: `New ${group.toLowerCase()}` }),
    fields: [label("Name")] } as Rule] : []),
];
const flowHead = (word: string): Rule => headed(word, [{ name: "direction", label: "Direction", type: "choice", options: DIRECTIONS }],
  new RegExp(`^(?<word>\\S+?)(?:\\s+(?<direction>TB|TD|BT|RL|LR|[<>^v]))?\\s*;?$`), (values) => `${text(values.word) || word} ${text(values.direction)}`);
const flowLink: Kind["link"] = { kinds: ["box", "group"], make: "arrow", next: "box", values: (from, to) => ({ from, to }) };

// ---- shared shapes of lines -------------------------------------------

/** Lines of an outline: only a text. */
const outline = (name: string, field: Partial<Field>, more: Partial<Rule> = {}): Rule => ({
  kind: "item", name, re: /^(?<label>.+)$/, icon: "list", fields: [label("Text", field)], holds: ["item"],
  write: (values, q) => q(text(values.label), field.mode), add: (doc) => ({ label: freshText(doc, `New ${name.toLowerCase()}`) }), ...more,
});
const MIND: readonly (readonly [string, string, string, string])[] = [["circle", "((", "))", "Circle"], ["bang", "))", "((", "Burst"], ["cloud", ")", "(", "Cloud"],
  ["hexagon", "{{", "}}", "Hexagon"], ["square", "[", "]", "Square"], ["rounded", "(", ")", "Rounded"]];
const readMind = (groups: Groups): Values => {
  const raw = groups.raw!;
  for (const [shape, open, close] of MIND) {
    const at = raw.indexOf(open);
    if (at >= 0 && raw.endsWith(close) && raw.length >= at + open.length + close.length && /^[^()[\]{}"]*$/.test(raw.slice(0, at))) {
      return { id: raw.slice(0, at), label: plain(raw.slice(at + open.length, -close.length)), shape };
    }
  }
  return { id: "", label: raw, shape: "" };
};
const args = (raw: string): string[] => splitList(`${raw},""`, ",").slice(0, -1).map(plain);
const HALF: Field[] = [["x", "Left to right"], ["y", "Bottom to top"]].map(([name, text]) => ({ name, label: text, type: "range" }));

// ---- charts: rows of numbers ------------------------------------------

const months = (doc: Doc): string[] => list(doc.parts.find((part) => part.kind === "x")?.values.items);
const series = (kind: string, name: string): Rule => ({
  kind, name, re: new RegExp(`^${kind}\\s+(?:(?<label>"[^"]*"|[^[\\s]+)\\s+)?\\[(?<values>[^\\]]*)\\]$`), icon: kind === "bar" ? "board" : "graph",
  fields: [{ name: "values", label: "Values", type: "list", numeric: true, captions: months }, label("Name", { optional: true, mode: "quoted" })],
  write: (values, q) => `${kind} ${text(values.label) ? `${q(text(values.label), "quoted")} ` : ""}[${list(values.values).join(", ")}]`,
  show: (values) => `${text(values.label) || name}: ${list(values.values).join(", ")}`,
  add: (doc) => ({ label: "", values: (months(doc).length ? months(doc) : ["", "", ""]).map((_, index) => String((index + 1) * 10)) }),
  mark: (values) => text(values.label) || null,
});
const axisLine = (kind: string, name: string): Rule => ({
  kind, name, re: new RegExp(`^${kind}-axis\\s+(?<low>"[^"]*"|.+?)(?:\\s*-->\\s*(?<high>.+))?$`), single: true, hidden: true, mark: () => null,
  fields: [{ name: "low", label: kind === "x" ? "Left end" : "Bottom end", type: "text", optional: true }, { name: "high", label: kind === "x" ? "Right end" : "Top end", type: "text", optional: true }],
  write: (values, q) => `${kind}-axis ${q(text(values.low) || "Low")}${text(values.high) ? ` --> ${q(text(values.high))}` : ""}`,
});
const corner = (number: number, name: string): Rule => ({ ...single(`quadrant-${number}`, name), hidden: true, mark: () => String(number) });
const radarAxis = {
  read: (raw: string) => plain(/\[(.*)\]$/.exec(raw)?.[1] ?? raw),
  write: (value: string, index: number, old: string | undefined, q: Quote) => `${/^[^[\s]+/.exec(old ?? "")?.[0] ?? `a${index + 1}${old === undefined ? "x" : ""}`}[${q(value, "quoted")}]`,
};
const axes = (doc: Doc): string[] => doc.parts.filter((part) => part.kind === "axis").flatMap((part) => list(part.values.items));

// ---- C4 ---------------------------------------------------------------

const C4 = ["Person", "System", "SystemDb", "SystemQueue", "Container", "ContainerDb", "ContainerQueue", "Component", "ComponentDb", "ComponentQueue"];
const C4_NAMES: Record<string, string> = { Person: "Person", System: "System", SystemDb: "Database system", SystemQueue: "Queue system", Container: "App or service",
  ContainerDb: "Database", ContainerQueue: "Queue", Component: "Component", ComponentDb: "Database component", ComponentQueue: "Queue component" };
const c4Items = C4.flatMap((item) => [[item, C4_NAMES[item]] as const, [`${item}_Ext`, `${C4_NAMES[item]}, outside`] as const]);
const c4Call = (...parts: string[]) => {
  while (parts.length > 2 && parts.at(-1) === '""') parts.pop();
  return parts.join(", ");
};

// ---- Gantt ------------------------------------------------------------

const TAGS = ["done", "active", "crit", "milestone", "vert"];
function readTask(groups: Groups): Values {
  const parts = groups.meta!.split(",").map((item) => item.trim());
  const tags = [];
  while (TAGS.includes(parts[0])) tags.push(parts.shift()!);
  const id = parts.length === 3 ? parts.shift()! : "";
  const [start, end] = parts.length > 1 ? parts : ["", parts[0] ?? ""];
  const after = /^after\s+(\S+)$/.exec(start);
  return { id, status: tags.includes("done") ? "done" : tags.includes("active") ? "active" : "", critical: tags.includes("crit") ? "yes" : "",
    milestone: tags.includes("milestone") ? "yes" : "", after: after?.[1] ?? "", start: after ? "" : start, end };
}
const task: Rule = {
  kind: "task", name: "Task", re: /^(?<label>[^:]+?)\s*:\s*(?<meta>.+)$/, id: "id", read: readTask, icon: "check", namesAfter: ":",
  settle: (_, changed): Values => (changed === "start" ? { after: "" } : changed === "after" ? { start: "" } : {}),
  orphan: (values, gone) => ({ after: gone.after, start: text(gone.after) ? "" : text(gone.start) || new Date().toISOString().slice(0, 10) }),
  fields: [label("Name", { mode: "raw" }), { name: "start", label: "Starts on", type: "date", optional: true }, { name: "after", label: "Or right after", type: "ref", refs: ["task"], optional: true },
    { name: "end", label: "Takes (3d, 2w) or ends on", type: "text", mode: "raw" }, { name: "status", label: "Status", type: "choice", options: [["", "Planned"], ["active", "In progress"], ["done", "Done"]] },
    { name: "critical", label: "Important", type: "toggle" }, { name: "milestone", label: "Milestone", type: "toggle" }, idField()],
  write: (values) => {
    const start = text(values.after) ? `after ${text(values.after)}` : text(values.start);
    const tags = [text(values.status), text(values.critical) && "crit", text(values.milestone) && "milestone"];
    // An id needs a start beside it: two words alone mean a start and an end.
    return `${text(values.label)} :${[...tags, start || !text(values.id) ? text(values.id) : "", start, text(values.end) || "1d"].filter(Boolean).join(", ")}`;
  },
  show: (values, nameFor) => `${text(values.label)} · ${text(values.start) || (text(values.after) && `after ${nameFor(text(values.after))}`) || ""} ${text(values.end)}`.replace(" ·  ", " · "),
  add: (doc) => {
    const before = last(doc, "task").at(-1);
    return { label: "New task", id: freshId(doc, "t"), end: "3d", ...(before ? { after: before.id! } : { start: new Date().toISOString().slice(0, 10) }) };
  },
  mark: (values, part, doc) => text(values.id) || `task${doc.parts.filter((item) => item.kind === "task").filter((item) => !item.id).indexOf(part) + 1}`,
};

// ---- boxes of a block diagram, use cases ------------------------------

const BLOCK = SHAPES.filter(([shape]) => !["flag"].includes(shape));
const readBlock = (raw: string | undefined): Values => {
  const found = BLOCK.find(([, open, close]) => raw?.startsWith(open) && raw.endsWith(close));
  return found ? { label: plain(raw!.slice(found[1].length, -found[2].length)), shape: found[0] } : {};
};
const NAME = "[\\p{L}\\p{N}_]+(?:-[\\p{L}\\p{N}_]+)*";
/** A word, or words in quotes: a name in class, state and ER diagrams. */
const WORD = `(?:"[^"]+"|${NAME})`;
const CARD: readonly (readonly [string, string, string])[] = [["||", "||", "Exactly one"], ["|o", "o|", "None or one"], ["}|", "|{", "One or more"], ["}o", "o{", "None or more"]];
const REL = "<\\|--|--\\|>|<\\|\\.\\.|\\.\\.\\|>|\\*--|--\\*|o--|--o|<--|-->|<\\.\\.|\\.\\.>|--|\\.\\.";
const REQ = ["requirement", "functionalRequirement", "interfaceRequirement", "performanceRequirement", "physicalRequirement", "designConstraint"];
const REQ_NAMES = ["Requirement", "Functional", "Interface", "Performance", "Physical", "Design constraint"];

const DETAILS: Rule[] = ([["id", "Number", "1"], ["text", "Text", "What must be true"], ["risk", "Risk", "low", "low", "medium", "high"],
  ["verifymethod", "Checked by", "test", "test", "analysis", "inspection", "demonstration"], ["type", "Type", "software"], ["docref", "Document", "link"]] as const).map(([kind, name, first, ...choices]): Rule => ({
  kind, name, re: new RegExp(`^${kind}\\s*:\\s*(?<label>.+)$`, "i"), inside: [["type", "docref"].includes(kind) ? "element" : "requirement"], icon: "list",
  fields: [label(name, choices.length ? { type: "choice", options: words(...choices) } : {})], read: (groups): Values => (choices.length ? { label: groups.label!.toLowerCase() } : {}),
  write: (values, q) => `${kind}: ${choices.length ? text(values.label) : q(text(values.label))}`, show: (values) => `${name}: ${text(values.label)}`, mark: () => null,
  add: (doc, parent) => (childrenOf(doc, parent?.key ?? null).some((part) => part.kind === kind) ? null : { label: first }),
}));

export const KINDS: readonly Kind[] = [
  { id: "flowchart", name: "Flowchart", about: "Steps, decisions and what follows", group: "Everyday", words: ["flowchart", "graph", "flowchart-elk"], flow: true, link: flowLink,
    head: flowHead("flowchart"), rules: flowRules("Box", "Group", null),
    template: "flowchart TD\n  A([Start]) --> B{Ready?}\n  B -->|Yes| C[Do it]\n  B -->|No| D[Prepare]\n  D --> B" },
  { id: "mindmap", name: "Mind map", about: "Ideas growing from one thought", group: "Everyday", words: ["mindmap"], nesting: "indent",
    template: "mindmap\n  root((Holiday))\n    Travel\n      Train\n      Boat\n    Packing\n    Food",
    rules: [{ kind: "icon", name: "Icon", re: /^(?:::icon\((?<label>[^)]*)\)|:::(?<style>.+))$/, hidden: true, fields: [], write: (values) => `::icon(${text(values.label)})`, mark: () => null },
      { ...outline("Idea", {}), re: /^(?<raw>.+)$/, read: readMind, icon: "spark",
        fields: [label(), { name: "shape", label: "Shape", type: "choice", options: [["", "Plain"], ...MIND.map(([shape, , , name]) => [shape, name] as const)] }],
        write: (values, q) => {
          const marks = MIND.find(([shape]) => shape === text(values.shape));
          if (!marks) return /^[^()[\]{}\n]+$/.test(text(values.label)) ? text(values.label) : `idea[${q(text(values.label), "quoted")}]`;
          return `${text(values.id)}${marks[1]}${q(text(values.label))}${marks[2]}`;
        },
        add: (doc, parent) => (parent || !doc.parts.length ? { label: freshText(doc, "New idea") } : null),
        mark: (values) => text(values.id) || text(values.label) }] },
  { id: "timeline", name: "Timeline", about: "What happened when", group: "Everyday", words: ["timeline"],
    head: headed("timeline", [{ name: "direction", label: "Direction", type: "choice", options: [["", "Left to right"], ["TD", "Top to bottom"]] }], /^timeline(?:\s+(?<direction>TD|LR))?$/, (values) => `timeline ${text(values.direction)}`),
    template: "timeline\n  title Our story\n  section Early days\n    2024 : The idea\n    2025 : First sketch : First customer\n  section Today\n    2026 : A shop of our own",
    rules: [title(), section("Section", "New section"),
      { kind: "event", name: "Event", re: /^:\s*(?<label>.+)$/, icon: "spark", fields: [label("Text", { mode: "raw" })], write: (values) => `: ${text(values.label)}`, mark: () => null },
      { kind: "period", name: "Date", re: /^(?<label>[^:]+?)(?:\s*:\s*(?<events>.+))?$/, icon: "calendar",
        fields: [label("When", { mode: "raw" }), { name: "events", label: "What happened", type: "list", separator: ":", mode: "raw" }],
        write: (values) => [text(values.label), ...list(values.events)].join(" : "), show: (values) => [text(values.label), list(values.events).join(", ")].filter(Boolean).join(": "),
        add: (doc) => ({ label: freshText(doc, "New date"), events: ["Something happened"] }), mark: (values) => text(values.label) }] },
  { id: "kanban", name: "Board", about: "Cards in columns", group: "Everyday", words: ["kanban"], nesting: "indent",
    template: "kanban\n  todo[To do]\n    c1[Buy paint]\n    c2[Measure the wall]\n  doing[In progress]\n    c3[Choose a colour]\n  done[Done]",
    rules: [["column", "Column", ""], ["card", "Card", "column"]].map(([kind, name, inside]): Rule => ({
      kind, name, inside: [inside], icon: kind === "card" ? "file" : "board", holds: kind === "column" ? ["card"] : undefined,
      re: /^(?:(?<id>[^\s[\]@]*)\[(?<label>.+?)\]|(?<bare>[^[\]@]+?))(?:@\{(?<meta>.*)\})?$/,
      read: (groups) => {
        const meta = Object.fromEntries([...(groups.meta ?? "").matchAll(/(\w+)\s*:\s*("[^"]*"|'[^']*'|[^,]+)/g)].map((item) => [item[1], plain(item[2]).replace(/^'(.*)'$/, "$1")]));
        return { ...(groups.bare ? { label: groups.bare } : {}), assigned: meta.assigned ?? "", priority: meta.priority ?? "", ticket: meta.ticket ?? "" };
      },
      fields: [label(), ...(kind === "card" ? [{ name: "assigned", label: "Who", type: "text", optional: true },
        { name: "priority", label: "Priority", type: "choice", options: [["", "None"], ["Very High", "Very high"], ["High", "High"], ["Low", "Low"], ["Very Low", "Very low"]] },
        { name: "ticket", label: "Ticket", type: "text", optional: true, more: true }] as Field[] : [])],
      write: (values, q) => {
        const meta = ["assigned", "ticket", "priority"].filter((item) => text(values[item])).map((item) => `${item}: ${q(text(values[item]), "quoted")}`);
        return `${text(values.id)}[${q(text(values.label))}]${meta.length ? `@{ ${meta.join(", ")} }` : ""}`;
      },
      add: (doc) => ({ id: freshId(doc, kind === "card" ? "c" : "col"), label: `New ${name.toLowerCase()}` }),
      id: "id", mark: (values) => text(values.id) || text(values.label),
    })) },
  { id: "journey", name: "Journey", about: "How each step of an experience feels", group: "Everyday", words: ["journey"],
    template: "journey\n  title Buying a ticket\n  section Before\n    Find a train: 4: Me\n    Pay: 2: Me, Bank\n  section On the way\n    Read a book: 5: Me",
    rules: [title(), section("Section", "New section"), { kind: "step", name: "Step", re: /^(?<label>[^:]+?)\s*:\s*(?<score>\d)(?:\s*:\s*(?<people>.*))?$/, icon: "check",
      fields: [label("What happens", { mode: "raw" }), { name: "score", label: "How it feels", type: "choice", options: [["5", "5 – great"], ["4", "4 – good"], ["3", "3 – fine"], ["2", "2 – poor"], ["1", "1 – bad"]] },
        { name: "people", label: "Who", type: "list", mode: "raw" }],
      write: (values) => `${text(values.label)}: ${text(values.score) || "3"}${list(values.people).length ? `: ${list(values.people).join(", ")}` : ""}`,
      show: (values) => `${text(values.label)} · ${text(values.score)}`, add: () => ({ label: "New step", score: "3", people: ["Me"] }), mark: (values) => text(values.label) }] },
  { id: "gantt", name: "Project plan", about: "Tasks on a calendar (Gantt)", group: "Plans", words: ["gantt"],
    template: "gantt\n  title Project plan\n  dateFormat YYYY-MM-DD\n  section Prepare\n    Research :done, t1, 2027-01-04, 5d\n    Design :active, t2, after t1, 7d\n  section Build\n    First version :t3, after t2, 10d\n    Launch :milestone, t4, after t3, 0d",
    rules: [title(), section("Section", "New section"), { ...single("excludes", "Days off", "excludes", { mode: "raw", hint: "weekends, or dates" }) },
      { kind: "setting", name: "Setting", re: /^(?<label>(?:dateFormat|axisFormat|tickInterval|todayMarker|includes|weekday|weekend|inclusiveEndDates|topAxis|displayMode|click)\b.*)$/, hidden: true, fields: [], write: (values) => text(values.label), mark: () => null }, task] },
  { id: "quadrant", name: "Priorities", about: "Four squares: effort against value", group: "Plans", words: ["quadrantChart"],
    template: "quadrantChart\n  title What to do first\n  x-axis Easy --> Hard\n  y-axis Low value --> High value\n  quadrant-1 Plan it\n  quadrant-2 Do it now\n  quadrant-3 Maybe later\n  quadrant-4 Skip\n  Fix the door: [0.2, 0.85]\n  New kitchen: [0.8, 0.75]\n  Repaint the shed: [0.35, 0.25]",
    rules: [title(), axisLine("x", "Left to right"), axisLine("y", "Bottom to top"), corner(2, "Top left"), corner(1, "Top right"), corner(3, "Bottom left"), corner(4, "Bottom right"),
      { kind: "point", name: "Point", re: /^(?<label>"[^"]*"|[^:[]+?)\s*:\s*\[\s*(?<x>[\d.]+)\s*,\s*(?<y>[\d.]+)\s*\](?<style>.*)$/, icon: "pin", fields: [label(), ...HALF],
        write: (values, q) => `${q(text(values.label))}: [${text(values.x)}, ${text(values.y)}]${text(values.style)}`, show: (values) => text(values.label),
        add: (doc) => ({ label: freshText(doc, "New point"), x: "0.5", y: "0.5" }), mark: (values) => text(values.label) }] },
  { id: "pie", name: "Pie chart", about: "Shares of a whole", group: "Charts", words: ["pie"],
    head: headed("pie", [{ name: "values", label: "Show the numbers", type: "toggle" }], /^pie(?:\s+(?<values>showData))?(?:\s+title\s+(?<title>.+))?$/,
      (values) => `pie${text(values.values) ? " showData" : ""}${text(values.title) ? ` title ${text(values.title)}` : ""}`),
    template: "pie showData\n  title Monthly budget\n  \"Rent\" : 45\n  \"Food\" : 30\n  \"Savings\" : 25",
    rules: [title(), { kind: "slice", name: "Slice", re: /^(?<label>"[^"]*"|'[^']*')\s*:\s*(?<value>[\d.]+)$/, icon: "graph", fields: [label("Name", { mode: "quoted" }), { name: "value", label: "Amount", type: "number" }],
      write: (values, q) => `${q(text(values.label), "quoted")} : ${text(values.value)}`, show: (values) => `${text(values.label)}: ${text(values.value)}`,
      add: (doc) => ({ label: freshText(doc, "New slice"), value: "10" }), mark: (values) => text(values.label) }] },
  { id: "xychart", name: "Bar and line chart", about: "Numbers side by side or over time", group: "Charts", words: ["xychart-beta", "xychart"],
    head: headed("xychart-beta", [{ name: "direction", label: "Bars", type: "choice", options: [["", "Standing"], ["horizontal", "Lying"]] }], /^(?<word>xychart(?:-beta)?)(?:\s+(?<direction>horizontal|vertical))?$/, (values) => `${text(values.word)} ${text(values.direction)}`),
    template: "xychart-beta\n  title \"Sales this year\"\n  x-axis [Jan, Feb, Mar, Apr]\n  y-axis \"Pieces\" 0 --> 100\n  bar [30, 55, 80, 65]\n  line [20, 50, 90, 70]",
    rules: [title({ mode: "quoted" }), { kind: "x", name: "Columns", re: /^x-axis\s+(?:(?<label>"[^"]*"|[^[\s"]+)\s+)?\[(?<items>.*)\]$/, icon: "list", fixed: true,
      fields: [{ name: "items", label: "Columns", type: "list" }, label("Title", { optional: true, mode: "quoted" })],
      write: (values, q) => `x-axis ${text(values.label) ? `${q(text(values.label), "quoted")} ` : ""}[${list(values.items).map((item) => q(item)).join(", ")}]`,
      show: (values) => `Columns: ${list(values.items).join(", ")}`, add: (doc) => (doc.parts.some((part) => part.kind === "x") ? null : { items: ["A", "B", "C"] }), mark: () => null },
      { kind: "y", name: "Scale", re: /^y-axis(?:\s+(?<label>"[^"]*"|(?!-?[\d.]+\s*-->)[^\s"]+))?(?:\s+(?<low>-?[\d.]+)\s*-->\s*(?<high>-?[\d.]+))?$/, icon: "list", fixed: true,
        fields: [label("Title", { optional: true, mode: "quoted" }), { name: "low", label: "From", type: "number", optional: true }, { name: "high", label: "To", type: "number", optional: true }],
        write: (values, q) => `y-axis${text(values.label) ? ` ${q(text(values.label), "quoted")}` : ""}${text(values.low) || text(values.high) ? ` ${text(values.low) || "0"} --> ${text(values.high) || "100"}` : ""}`,
        show: (values) => `Scale: ${text(values.low)}–${text(values.high)} ${text(values.label)}`, add: (doc) => (doc.parts.some((part) => part.kind === "y") ? null : { low: "0", high: "100" }), mark: () => null },
      series("bar", "Bars"), series("line", "Line")] },
  { id: "radar", name: "Radar chart", about: "Compare several skills or qualities", group: "Charts", words: ["radar-beta"],
    template: "radar-beta\n  title Skills\n  axis a1[\"Cooking\"], a2[\"Driving\"], a3[\"Singing\"], a4[\"Drawing\"]\n  curve c1[\"Anna\"]{4, 3, 5, 2}\n  curve c2[\"Petr\"]{2, 5, 1, 4}\n  max 5",
    rules: [title(), single("max", "Highest value", "max", { type: "number" }), single("min", "Lowest value", "min", { type: "number" }), single("graticule", "Grid", "graticule", { type: "choice", options: [["circle", "Circles"], ["polygon", "Straight lines"]] }),
      { kind: "setting", name: "Setting", re: /^(?<label>(?:ticks|showLegend)\b.*)$/, hidden: true, fields: [], write: (values) => text(values.label), mark: () => null },
      { kind: "axis", name: "Directions", re: /^axis\s+(?<items>.+)$/, icon: "list", fixed: true, fields: [{ name: "items", label: "Directions", type: "list", item: radarAxis }],
        write: (values, q) => `axis ${list(values.items).map((item, index) => radarAxis.write(item, index, undefined, q)).join(", ")}`, show: (values) => list(values.items).join(", "),
        add: (doc) => (axes(doc).length ? null : { items: ["A", "B", "C"] }), mark: () => null },
      { kind: "curve", name: "Curve", re: /^curve\s+(?<id>[\p{L}\p{N}_-]+)(?:\[(?<label>[^\]]*)\])?\s*\{(?<values>[^}:]*)\}$/u, id: "id", icon: "graph",
        fields: [label("Name", { mode: "quoted" }), { name: "values", label: "Values", type: "list", numeric: true, captions: axes }, idField()],
        write: (values, q) => `curve ${text(values.id)}${text(values.label) ? `[${q(text(values.label), "quoted")}]` : ""}{${list(values.values).join(", ")}}`,
        show: (values) => `${text(values.label) || text(values.id)}: ${list(values.values).join(", ")}`, add: (doc) => ({ id: freshId(doc, "c"), label: "New curve", values: axes(doc).map(() => "3") }) }] },
  { id: "sankey", name: "Flow of amounts", about: "Where money or energy goes (Sankey)", group: "Charts", words: ["sankey-beta", "sankey"], indent: "",
    template: "sankey-beta\nSalary,Rent,900\nSalary,Food,400\nSalary,Savings,300\nSavings,Holiday,200",
    link: { kinds: ["place"], make: "flow", values: (from, to) => ({ from, to, value: "100" }) },
    rules: [{ kind: "place", name: "Place", re: /$^/, id: "id", icon: "square", fixed: true, fields: [{ name: "id", label: "Name", type: "text" }], write: () => "", mark: (values) => text(values.id) },
      { kind: "flow", name: "Flow", re: /^(?<from>"(?:[^"]|"")*"|[^,]+?)\s*,\s*(?<to>"(?:[^"]|"")*"|[^,]+?)\s*,\s*(?<value>[\d.]+)$/, icon: "link",
        fields: [{ name: "from", label: "From", type: "ref", refs: ["place"] }, { name: "to", label: "To", type: "ref", refs: ["place"] }, { name: "value", label: "Amount", type: "number" }],
        write: (values, q) => `${[values.from, values.to].map((item) => (/[,"]/.test(text(item)) ? q(text(item), "quoted") : text(item))).join(",")},${text(values.value)}`,
        show: (values) => `${text(values.from)} → ${text(values.to)}: ${text(values.value)}`, add: (doc) => { const from = last(doc, "place")[0]?.id ?? "From"; return { from, to: freshText(doc, "New place"), value: "100" }; },
        mark: (values) => `${text(values.from)}->${text(values.to)}` }] },
  { id: "treemap", name: "Treemap", about: "Sizes as nested rectangles", group: "Charts", words: ["treemap-beta", "treemap"], nesting: "indent", indent: "",
    template: "treemap-beta\n\"Home\"\n  \"Rent\": 900\n  \"Energy\": 200\n\"Fun\"\n  \"Books\": 80\n  \"Trips\": 250",
    rules: [title(), { kind: "item", name: "Area", re: /^(?<label>"[^"]*")(?:\s*:\s*(?<value>[\d.]+))?(?<style>:::.+)?$/, icon: "square", holds: ["item"],
      fields: [label("Name", { mode: "quoted" }), { name: "value", label: "Size", type: "number", optional: true, hint: "Leave empty when it holds other areas" }],
      write: (values, q) => `${q(text(values.label), "quoted")}${text(values.value) ? `: ${text(values.value)}` : ""}${text(values.style)}`,
      show: (values) => `${text(values.label)}${text(values.value) ? `: ${text(values.value)}` : ""}`, add: (doc) => ({ label: freshText(doc, "New area"), value: "100" }), mark: (values) => text(values.label) }] },
  { id: "venn", name: "Venn diagram", about: "What things have in common", group: "Charts", words: ["venn-beta"],
    template: "venn-beta\n  title Good tea\n  set A[\"Hot\"]\n  set B[\"Sweet\"]\n  union A,B[\"Tea with honey\"]",
    rules: [title(), { kind: "set", name: "Circle", re: /^set\s+(?<id>[\p{L}\p{N}_]+)(?:\[(?<label>.*?)\])?(?:\s*:\s*(?<value>[\d.]+))?$/u, id: "id", icon: "square",
      fields: [label("Text", { mode: "quoted" }), { name: "value", label: "Size", type: "number", optional: true }, idField()],
      write: (values, q) => `set ${text(values.id)}${text(values.label) ? `[${q(text(values.label), "quoted")}]` : ""}${text(values.value) ? `: ${text(values.value)}` : ""}`,
      add: (doc) => ({ id: "ABCDEFGH".split("").find((item) => !doc.parts.some((part) => part.id === item)) ?? freshId(doc, "s"), label: "New circle" }) },
      { kind: "union", name: "Overlap", re: /^union\s+(?<sets>[\p{L}\p{N}_]+(?:\s*,\s*[\p{L}\p{N}_]+)+)(?:\[(?<label>.*?)\])?(?:\s*:\s*(?<value>[\d.]+))?$/u, icon: "link",
        fields: [label("Text", { mode: "quoted", optional: true }), { name: "sets", label: "Between", type: "list", refs: ["set"], max: 1 }, { name: "value", label: "Size", type: "number", optional: true }],
        write: (values, q) => `union ${list(values.sets).join(",")}${text(values.label) ? `[${q(text(values.label), "quoted")}]` : ""}${text(values.value) ? `: ${text(values.value)}` : ""}`,
        show: (values, nameFor) => `${list(values.sets).map(nameFor).join(" + ")}${text(values.label) ? `: ${text(values.label)}` : ""}`,
        add: (doc) => { const sets = last(doc, "set").slice(-2).map((part) => part.id!); return sets.length > 1 ? { sets, label: "Both" } : null; },
        mark: (values) => list(values.sets).join("|") }] },
  { id: "sequence", name: "Conversation", about: "Who sends what to whom, in order (sequence)", group: "Software", words: ["sequenceDiagram"], nesting: "block", close: /^end$/i, closeText: "end", ordered: true, drag: "move", rows: [["message", "note"]],
    template: "sequenceDiagram\n  actor A as Anna\n  participant B as Shop\n  A->>B: Place an order\n  Note over B: Check the stock\n  B-->>A: Confirm\n  loop Every day\n    B-->>A: Send an update\n  end",
    link: { kinds: ["person"], make: "message", next: "person", values: (from, to) => ({ from, to, label: "New message", arrow: "->>" }) },
    rules: [title(), { kind: "person", name: "Participant", re: /^(?:create\s+)?(?<what>participant|actor)\s+(?<id>\S.*?)(?:\s+as\s+(?<label>.+))?$/, id: "id", icon: "user",
      fields: [label("Name", { mode: "raw" }), { name: "what", label: "Drawn as", type: "choice", options: [["participant", "Box"], ["actor", "Person"]] }, idField()],
      write: (values) => `${text(values.what) || "participant"} ${text(values.id)}${text(values.label) ? ` as ${text(values.label)}` : ""}`, show: (values) => text(values.label) || text(values.id),
      add: (doc) => ({ what: "participant", id: freshId(doc, "p"), label: "New participant" }) },
      { kind: "note", name: "Note", re: /^note\s+(?<where>right of|left of|over)\s+(?<who>[^:]+?)\s*:\s*(?<label>.*)$/i, icon: "file",
        fields: [label("Text", { mode: "raw" }), { name: "where", label: "Where", type: "choice", options: [["over", "Over"], ["left of", "Left of"], ["right of", "Right of"]] }, { name: "who", label: "Of", type: "list", refs: ["person"] }],
        write: (values) => `Note ${text(values.where).toLowerCase()} ${list(values.who).slice(0, text(values.where).toLowerCase() === "over" ? 2 : 1).join(",")}: ${text(values.label)}`,
        add: (doc) => { const person = last(doc, "person").at(-1); return person ? { where: "over", who: [person.id!], label: "New note" } : null; },
        mark: () => ({ stem: /^i\d+$/, among: isKind("message", "note") }) },
      { kind: "message", name: "Message", re: /^(?<from>[^\s:][^:]*?)\s*(?<arrow><<-->>|<<->>|-->>|->>|--x|-x|--\)|-\)|-->|->)\s*(?<act>[+-]?)\s*(?<to>[^:]+?)\s*:\s*(?<label>.*)$/, icon: "chat",
        fields: [label("Text", { mode: "raw" }), { name: "from", label: "From", type: "ref", refs: ["person"] }, { name: "to", label: "To", type: "ref", refs: ["person"] },
          { name: "arrow", label: "Line", type: "choice", options: [["->>", "Message"], ["-->>", "Reply (dashed)"], ["-)", "Send and go on"], ["-x", "Lost message"], ["<<->>", "Both ways"], ["->", "Plain line"], ["-->", "Plain dashed line"], ["--)", "Send and go on, dashed"], ["--x", "Lost, dashed"], ["<<-->>", "Both ways, dashed"]] }],
        write: (values) => `${text(values.from)}${text(values.arrow) || "->>"}${text(values.act)}${text(values.to)}: ${text(values.label)}`, show: arrowShow,
        add: (doc) => { const both = ends(doc, "person"); const said = doc.parts.filter((part) => part.kind === "message").at(-1);
          return both ? { ...both, ...(said ? { from: said.values.to, to: said.values.from } : {}), label: "New message", arrow: "->>" } : null; },
        mark: () => ({ stem: /^i\d+$/, among: isKind("message", "note") }) },
      { kind: "branch", name: "Otherwise", re: /^(?<what>else|and|option)\b\s*(?<label>.*)$/, inside: ["block"], icon: "link", fields: [label("When", { mode: "raw", optional: true })],
        write: (values) => `${text(values.what) || "else"} ${text(values.label)}`, show: (values) => `Otherwise: ${text(values.label)}`, mark: () => null,
        add: (_, parent) => { const what = { alt: "else", par: "and", critical: "option" }[text(parent?.values.what)]; return what ? { what, label: "something else" } : null; } },
      { kind: "block", name: "Frame", re: /^(?<what>loop|alt|opt|par|critical|break)\b\s*(?<label>.*)$/, opens: () => true, icon: "board", holds: ["message", "note", "branch"],
        fields: [{ name: "what", label: "What it means", type: "choice", options: FRAMES }, label("When", { mode: "raw", optional: true })],
        write: (values) => (values.new ? `${text(values.what)} ${text(values.label)}\nend` : `${text(values.what)} ${text(values.label)}`), show: (values) => `${FRAMES.find(([what]) => what === values.what)?.[1]}: ${text(values.label)}`, mark: () => null,
        add: () => ({ what: "loop", label: "Every day", new: "yes" }) },
      { kind: "box", name: "Participant group", re: /^box\b\s*(?<label>.*)$/, opens: () => true, icon: "board", fields: [label("Colour and name", { mode: "raw" })], write: (values) => `box ${text(values.label)}`, mark: () => null },
      { kind: "shade", name: "Shaded part", re: /^rect\b\s*(?<label>.*)$/, opens: () => true, icon: "board", fields: [label("Colour", { mode: "raw" })], write: (values) => `rect ${text(values.label)}`, mark: () => null },
      { kind: "active", name: "Activity", re: /^(?<what>activate|deactivate|destroy)\s+(?<who>.+)$/, hidden: true, fields: [{ name: "who", label: "Who", type: "ref", refs: ["person"] }], write: (values) => `${text(values.what)} ${text(values.who)}`, mark: () => null },
      { kind: "numbers", name: "Numbered messages", re: /^autonumber\b(?<rest>.*)$/, single: true, hidden: true, fields: [{ name: "on", label: "Number the messages", type: "toggle" }], read: () => ({ on: "yes" }), write: (values) => `autonumber${text(values.rest)}`, mark: () => null }] },
  { id: "state", name: "States", about: "What state something is in, and what changes it", group: "Software", words: ["stateDiagram-v2", "stateDiagram"], nesting: "block", close: /^\}$/, closeText: "}",
    template: "stateDiagram-v2\n  s1 : Draft\n  s2 : In review\n  [*] --> s1\n  s1 --> s2 : Submit\n  s2 --> s1 : Changes needed\n  s2 --> [*] : Approve",
    link: { kinds: ["state"], make: "change", next: "state", values: (from, to) => ({ from, to }) },
    rules: [title(), directionLine,
      { kind: "change", name: "Change", re: new RegExp(`^(?<from>\\[\\*\\]|${NAME})(?::::[\\w-]+)?\\s*-->\\s*(?<to>\\[\\*\\]|${NAME})(?::::[\\w-]+)?(?:\\s*:\\s*(?<label>.*))?$`, "u"), icon: "link",
        fields: [label("What causes it", { mode: "raw", optional: true }), ...(["from", "to"] as const).map((name): Field => ({ name, label: name === "from" ? "From" : "To", type: "ref", refs: ["state"], options: [["[*]", name === "from" ? "Start" : "End"]] }))],
        write: (values) => `${text(values.from)} --> ${text(values.to)}${text(values.label) ? ` : ${text(values.label)}` : ""}`,
        show: (values, nameFor) => `${text(values.from) === "[*]" ? "Start" : nameFor(text(values.from))} → ${text(values.to) === "[*]" ? "End" : nameFor(text(values.to))}${text(values.label) ? `: ${text(values.label)}` : ""}`,
        add: (doc) => ends(doc, "state") ?? { from: "[*]", to: "s1" }, mark: () => ({ stem: /^edge\d+$/, among: isKind("change") }) },
      { kind: "note", name: "Note", re: new RegExp(`^note\\s+(?<where>right of|left of)\\s+(?<who>${NAME})\\s*:\\s*(?<label>.+)$`, "iu"), icon: "file",
        fields: [label("Text", { mode: "raw" }), { name: "where", label: "Where", type: "choice", options: [["left of", "Left of"], ["right of", "Right of"]] }, { name: "who", label: "Of", type: "ref", refs: ["state"] }],
        write: (values) => `note ${text(values.where)} ${text(values.who)} : ${text(values.label)}`, add: (doc) => { const state = last(doc, "state").at(-1); return state ? { where: "right of", who: state.id!, label: "New note" } : null; },
        mark: (values) => ({ stem: new RegExp(`^${text(values.who)}----note-\\d+$`), among: (other) => other.kind === "note" && other.values.who === values.who }) },
      { kind: "state", name: "State", re: new RegExp(`^(?:state\\s+(?:(?<label>"[^"]*")\\s+as\\s+)?(?<id>${NAME})(?:\\s*<<(?<type>\\w+)>>)?\\s*(?<open>\\{)?|(?<id2>${NAME})(?:\\s*:\\s*(?<text>.+))?)$`, "u"), id: "id", icon: "square", opens: (groups) => Boolean(groups.open), holds: ["state", "change"],
        read: (groups) => ({ ...(groups.id2 ? { id: groups.id2 } : {}), ...(groups.text ? { label: groups.text } : {}) }),
        fields: [label("Text", { mode: "quoted" }), { name: "type", label: "Kind", type: "choice", options: [["", "State"], ["choice", "Choice"], ["fork", "Split"], ["join", "Join"]] }, idField()],
        write: (values, q) => (text(values.type) ? `state ${text(values.id)} <<${text(values.type)}>>`
          : text(values.open) ? `state ${text(values.label) && values.label !== values.id ? `${q(text(values.label), "quoted")} as ` : ""}${text(values.id)} {` : `${text(values.id)}${text(values.label) ? ` : ${text(values.label)}` : ""}`),
        show: (values) => text(values.label) || text(values.id), add: (doc) => ({ id: freshId(doc, "s"), label: "New state" }) },
      { kind: "style", name: "Style", re: /^(?<label>(?:classDef|class|style|hide empty|scale)\b.*|--)$/, hidden: true, fields: [], write: (values) => text(values.label), mark: () => null }] },
  { id: "class", name: "Classes", about: "Types, what they hold, how they relate", group: "Software", words: ["classDiagram", "classDiagram-v2"], nesting: "block", close: /^\}$/, closeText: "}",
    template: "classDiagram\n  class Animal {\n    +String name\n    +eat() void\n  }\n  class Dog {\n    +bark() void\n  }\n  Animal <|-- Dog : is a",
    link: { kinds: ["class"], make: "relation", next: "class", values: (from, to) => ({ from, to, arrow: "-->" }) },
    rules: [title(), directionLine,
      { kind: "member", name: "Line inside", re: /^(?<label>.+)$/, inside: ["class"], icon: "list", fields: [label("Text", { mode: "raw", hint: "+name for public, -name for private, name() for something it does" })],
        write: (values) => text(values.label), add: () => ({ label: "+name" }), mark: () => null },
      { kind: "class", name: "Class", re: new RegExp(`^class\\s+(?<id>${NAME}(?:~[^~]+~)?)(?:\\[(?<label>"[^"]*")\\])?(?<style>:::[\\w-]+)?\\s*(?<open>\\{(?<empty>\\s*\\})?)?$`, "u"), id: "id", icon: "square", holds: ["member"],
        opens: (groups) => Boolean(groups.open) && !groups.empty, read: (groups) => ({ open: groups.open && !groups.empty ? "{" : "" }),
        fields: [label("Name", { mode: "quoted" }), idField()], show: (values) => text(values.label) || text(values.id), add: (doc) => ({ id: freshId(doc, "Thing"), open: "" }),
        write: (values, q) => `class ${text(values.id)}${text(values.label) ? `[${q(text(values.label), "quoted")}]` : ""}${text(values.style)}${text(values.open) ? " {" : ""}` },
      { kind: "space", name: "Group", re: /^namespace\s+(?<label>\S+)\s*\{$/, opens: () => true, icon: "board", holds: ["class"], fields: [label("Name", { mode: "raw" })], write: (values) => `namespace ${text(values.label)} {${values.new ? `\n  class ${text(values.new)}\n}` : ""}`,
        add: (doc) => ({ label: freshText(doc, "Group"), new: freshId(doc, "Thing") }), mark: (values) => text(values.label) },
      { kind: "relation", name: "Relation", re: new RegExp(`^(?<from>${NAME}(?:~[^~]+~)?)(?:\\s+(?<many>"[^"]*"))?\\s*(?<arrow>${REL})\\s*(?:(?<many2>"[^"]*")\\s+)?(?<to>${NAME}(?:~[^~]+~)?)(?:\\s*:\\s*(?<label>.*))?$`, "u"), icon: "link",
        fields: [label("Text", { mode: "raw", optional: true }), { name: "from", label: "From", type: "ref", refs: ["class"] }, { name: "to", label: "To", type: "ref", refs: ["class"] },
          { name: "arrow", label: "Meaning", type: "choice", options: [["<|--", "Second is a kind of first"], ["--|>", "First is a kind of second"], ["*--", "First is made of second"], ["o--", "First has second"], ["-->", "First uses second"], ["..>", "First depends on second"], ["--", "Connected"], ["..", "Loosely connected"],
            ["..|>", "First fulfils second"], ["<|..", "Second fulfils first"], ["--*", "Second is made of first"], ["--o", "Second has first"], ["<--", "Second uses first"], ["<..", "Second depends on first"]] },
          { name: "many", label: "How many of the first", type: "text", mode: "quoted", optional: true, more: true }, { name: "many2", label: "How many of the second", type: "text", mode: "quoted", optional: true, more: true }],
        write: (values, q) => `${text(values.from)}${text(values.many) ? ` ${q(text(values.many), "quoted")}` : ""} ${text(values.arrow) || "-->"} ${text(values.many2) ? `${q(text(values.many2), "quoted")} ` : ""}${text(values.to)}${text(values.label) ? ` : ${text(values.label)}` : ""}`,
        show: arrowShow, add: (doc) => { const both = ends(doc, "class"); return both ? { ...both, arrow: "-->" } : null; }, mark: between("relation", (from, to) => `id_${from}_${to}_\\d+`) },
      { kind: "line", name: "Line inside", re: new RegExp(`^(?<who>${NAME})\\s*:\\s*(?<label>.+)$`, "u"), icon: "list", fields: [label("Text", { mode: "raw" }), { name: "who", label: "Of", type: "ref", refs: ["class"] }],
        write: (values) => `${text(values.who)} : ${text(values.label)}`, mark: () => null },
      { kind: "style", name: "Style", re: /^(?<label>(?:classDef|cssClass|style|note|<<|click|link|callback).*)$/, hidden: true, fields: [], write: (values) => text(values.label), mark: () => null }] },
  { id: "er", name: "Database tables", about: "Records, their fields and relations", group: "Software", words: ["erDiagram"], nesting: "block", close: /^\}$/, closeText: "}",
    template: "erDiagram\n  CUSTOMER {\n    int id PK\n    string name\n  }\n  ORDER {\n    int id PK\n    date placed\n  }\n  CUSTOMER ||--o{ ORDER : places",
    link: { kinds: ["entity"], make: "relation", next: "entity", values: (from, to) => ({ from, to, left: "||", right: "o{", line: "--", label: "has" }) },
    rules: [title(), directionLine,
      { kind: "column", name: "Field", re: /^(?<type>\S+)\s+(?<label>\S+)(?:\s+(?<key>(?:PK|FK|UK)(?:\s*,\s*(?:PK|FK|UK))*))?(?:\s+(?<comment>"[^"]*"))?$/, inside: ["entity"], icon: "list",
        fields: [label("Name", { mode: "raw", hint: "One word" }), { name: "type", label: "Type", type: "text", mode: "raw", hint: "string, int, date…" }, { name: "key", label: "Key", type: "choice", options: [["", "None"], ["PK", "Main key"], ["FK", "Points at another table"], ["UK", "Unique"]] }, { name: "comment", label: "Note", type: "text", mode: "quoted", optional: true }],
        write: (values, q) => `${text(values.type)} ${text(values.label)}${text(values.key) ? ` ${text(values.key)}` : ""}${text(values.comment) ? ` ${q(text(values.comment), "quoted")}` : ""}`,
        show: (values) => `${text(values.label)} · ${text(values.type)}`, add: (doc) => ({ type: "string", label: freshId(doc, "field") }), mark: () => null },
      { kind: "relation", name: "Relation", re: new RegExp(`^(?<from>${WORD})\\s*(?<left>\\|\\||\\|o|\\}\\||\\}o)(?<line>--|\\.\\.)(?<right>\\|\\||o\\||\\|\\{|o\\{)\\s*(?<to>${WORD})(?:\\s*:\\s*(?<label>.*))?$`, "u"), icon: "link",
        fields: [label("Text", { optional: true }), { name: "from", label: "From", type: "ref", refs: ["entity"] }, { name: "left", label: "How many of the first", type: "choice", options: CARD.map(([left, , name]) => [left, name] as const) },
          { name: "to", label: "To", type: "ref", refs: ["entity"] }, { name: "right", label: "How many of the second", type: "choice", options: CARD.map(([, right, name]) => [right, name] as const) }, { name: "line", label: "Line", type: "choice", options: [["--", "Solid"], ["..", "Dashed"]], more: true }],
        write: (values, q) => { const name = (id: string) => (/^[\p{L}\p{N}_-]+$/u.test(id) ? id : q(id, "quoted")); return `${name(text(values.from))} ${text(values.left)}${text(values.line)}${text(values.right)} ${name(text(values.to))} : ${text(values.label) ? q(text(values.label)) : '""'}`; },
        show: arrowShow, add: (doc) => { const both = ends(doc, "entity"); return both ? { ...both, left: "||", right: "o{", line: "--", label: "has" } : null; }, mark: between("relation", (from, to) => `id_entity-${from}-\\d+_entity-${to}-\\d+_\\d+`) },
      { kind: "entity", name: "Table", re: new RegExp(`^(?<id>${WORD})(?:\\[(?<label>[^\\]]*)\\])?(?<style>:::[\\w-]+)?\\s*(?<open>\\{(?<empty>\\s*\\})?)?$`, "u"), id: "id", icon: "table", holds: ["column"], opens: (groups) => Boolean(groups.open) && !groups.empty, read: (groups) => ({ open: groups.open && !groups.empty ? "{" : "" }),
        fields: [label("Name", { mode: "quoted" }), idField()], show: (values) => text(values.label) || text(values.id), add: (doc) => ({ id: freshId(doc, "TABLE"), open: "" }),
        write: (values, q) => `${/^[\p{L}\p{N}_-]+$/u.test(text(values.id)) ? text(values.id) : q(text(values.id), "quoted")}${text(values.label) ? `[${q(text(values.label), "quoted")}]` : ""}${text(values.style)}${text(values.open) ? " {" : ""}` }] },
  { id: "gitgraph", name: "Git history", about: "Branches, commits and merges", group: "Software", words: ["gitGraph", "gitGraph:"],
    head: headed("gitGraph", [{ name: "direction", label: "Direction", type: "choice", options: [["", "Left to right"], ["TB", "Top to bottom"], ["BT", "Bottom to top"]] }], /^(?<word>gitGraph)(?:\s+(?<direction>LR|TB|BT))?(?<colon>:?)$/, (values) => `gitGraph${text(values.direction) ? ` ${text(values.direction)}` : ""}${text(values.colon)}`),
    template: "gitGraph\n  commit id: \"Start\"\n  branch feature\n  commit id: \"New page\"\n  checkout main\n  commit id: \"Fix\"\n  merge feature tag: \"v1\"",
    rules: [{ kind: "commit", name: "Commit", re: /^commit\b(?<meta>.*)$/, icon: "check", read: (groups) => gitMeta(groups.meta!), fields: [label("Name", { optional: true }), { name: "tag", label: "Tag", type: "text", optional: true }, { name: "type", label: "Look", type: "choice", options: [["", "Normal"], ["HIGHLIGHT", "Highlighted"], ["REVERSE", "Undone"]] }],
      write: (values, q) => `commit${writeGit(values, q)}`, show: (values) => `${text(values.label) || "Commit"}${text(values.tag) ? ` (${text(values.tag)})` : ""}`, add: (doc) => ({ label: freshText(doc, "New commit") }), mark: (values) => text(values.label) || null },
    { kind: "branch", name: "New branch", re: /^branch\s+(?<id>"[^"]*"|\S+)(?:\s+order:\s*(?<order>\d+))?$/, id: "id", icon: "link", fields: [{ name: "id", label: "Name", type: "text" }], write: (values, q) => `branch ${gitName(text(values.id), q)}${text(values.order) ? ` order: ${text(values.order)}` : ""}`, show: (values) => text(values.id), add: (doc) => ({ id: freshId(doc, "branch") }), mark: (values) => text(values.id) },
    { kind: "checkout", name: "Go to branch", re: /^(?<what>checkout|switch)\s+(?<to>"[^"]*"|\S+)$/, icon: "arrowUp", fields: [{ name: "to", label: "Branch", type: "ref", refs: ["branch"], options: [["main", "main"]] }], write: (values, q) => `${text(values.what) || "checkout"} ${gitName(text(values.to), q)}`, show: (values) => text(values.to), add: () => ({ to: "main" }), mark: () => null },
    { kind: "merge", name: "Merge", re: /^merge\s+(?<from>"[^"]*"|\S+)(?<meta>.*)$/, icon: "link", read: (groups) => gitMeta(groups.meta!), fields: [{ name: "from", label: "Bring in", type: "ref", refs: ["branch"], options: [["main", "main"]] }, label("Name", { optional: true }), { name: "tag", label: "Tag", type: "text", optional: true }],
      write: (values, q) => `merge ${gitName(text(values.from), q)}${writeGit(values, q)}`, show: (values) => `${text(values.from)}${text(values.tag) ? ` (${text(values.tag)})` : ""}`, add: gitMerge, mark: (values) => text(values.label) || null },
    { kind: "pick", name: "Copied commit", re: /^cherry-pick\b(?<label>.*)$/, icon: "check", fields: [label("What", { mode: "raw" })], write: (values) => `cherry-pick ${text(values.label)}`, mark: () => null }] },
  { id: "architecture", name: "System map", about: "Servers, databases and how they connect", group: "Software", words: ["architecture-beta", "architecture"],
    template: "architecture-beta\n  group home(cloud)[Home]\n  service app(server)[App] in home\n  service db(database)[Data] in home\n  service web(internet)[Internet]\n  web:R --> L:app\n  app:R -- L:db",
    link: { kinds: ["service"], make: "edge", next: "service", values: (from, to) => ({ from, to, side: "R", arrow: "-->", side2: "L" }) },
    rules: [title(), ...["service", "group"].map((kind): Rule => ({ kind, name: kind === "group" ? "Group" : "Service", re: new RegExp(`^${kind}\\s+(?<id>[\\p{L}\\p{N}_-]+)(?:\\((?<icon>[^)]*)\\))?(?:\\[(?<label>.*)\\])?(?:\\s+in\\s+(?<group>[\\p{L}\\p{N}_-]+))?$`, "u"), id: "id", icon: kind === "group" ? "board" : "square",
      fields: [label("Name"), { name: "icon", label: "Picture", type: "choice", options: words("server", "database", "disk", "cloud", "internet") }, { name: "group", label: "Group", type: "ref", refs: ["group"], optional: true }, idField()],
      write: (values, q) => `${kind} ${text(values.id)}${text(values.icon) ? `(${text(values.icon)})` : ""}${text(values.label) ? `[${q(text(values.label))}]` : ""}${text(values.group) ? ` in ${text(values.group)}` : ""}`, show: (values) => text(values.label) || text(values.id),
      add: (doc) => ({ id: freshId(doc, kind === "group" ? "g" : "s"), icon: kind === "group" ? "cloud" : "server", label: `New ${kind}` }) })),
    { kind: "junction", name: "Crossing", re: /^junction\s+(?<id>\S+)(?:\s+in\s+(?<group>\S+))?$/, id: "id", icon: "plus", fields: [{ name: "group", label: "Group", type: "ref", refs: ["group"], optional: true }, idField()], write: (values) => `junction ${text(values.id)}${text(values.group) ? ` in ${text(values.group)}` : ""}`, show: (values) => text(values.id) },
    { kind: "edge", name: "Connection", re: /^(?<from>[\p{L}\p{N}_-]+)(?<whole>\{group\})?:(?<side>[LRTB])\s*(?<arrow><-->|<--|-->|--)\s*(?<side2>[LRTB]):(?<to>[\p{L}\p{N}_-]+)(?<whole2>\{group\})?$/u, icon: "link", show: arrowShow,
      fields: [{ name: "from", label: "From", type: "ref", refs: ["service", "junction"] }, { name: "to", label: "To", type: "ref", refs: ["service", "junction"] }, { name: "arrow", label: "Line", type: "choice", options: [["-->", "Arrow"], ["--", "Plain line"], ["<--", "Arrow back"], ["<-->", "Arrows at both ends"]] },
        ...(["side", "side2"] as const).map((name): Field => ({ name, label: name === "side" ? "Leaves from" : "Arrives at", type: "choice", options: [["L", "Left"], ["R", "Right"], ["T", "Top"], ["B", "Bottom"]] }))],
      write: (values) => `${text(values.from)}${text(values.whole)}:${text(values.side)} ${text(values.arrow)} ${text(values.side2)}:${text(values.to)}${text(values.whole2)}`,
      add: (doc) => { const both = ends(doc, "service"); return both && both.from !== both.to ? { ...both, side: "R", arrow: "-->", side2: "L" } : null; }, mark: (values) => `${text(values.from)}-${text(values.to)}` }] },
  { id: "c4", name: "Software overview", about: "People, systems and what they do together (C4)", group: "Software", words: ["C4Context", "C4Container", "C4Component", "C4Dynamic", "C4Deployment"], nesting: "block", close: /^\}$/, closeText: "}",
    template: "C4Context\n  title A web shop\n  Person(anna, \"Customer\", \"Buys things\")\n  System(shop, \"Web shop\", \"Takes orders\")\n  System_Ext(bank, \"Bank\", \"Handles payments\")\n  Rel(anna, shop, \"Orders from\")\n  Rel(shop, bank, \"Sends payments to\")",
    link: { kinds: ["thing"], make: "relation", next: "thing", values: (from, to) => ({ from, to, label: "Uses", what: "Rel" }) },
    rules: [title(), { kind: "relation", name: "Relation", namesAfter: "(", re: /^(?<what>Rel(?:_\w+)?|BiRel(?:_\w+)?)\((?<args>.*)\)$/, icon: "link", show: arrowShow, read: (groups) => { const [from, to, name, tech] = args(groups.args!); return { from, to, label: name ?? "", tech: tech ?? "" }; },
      fields: [label("Text", { mode: "quoted" }), { name: "from", label: "From", type: "ref", refs: ["thing", "area"] }, { name: "to", label: "To", type: "ref", refs: ["thing", "area"] }, { name: "tech", label: "How", type: "text", optional: true }],
      write: (values, q) => `${text(values.what) || "Rel"}(${c4Call(text(values.from), text(values.to), q(text(values.label), "quoted"), q(text(values.tech), "quoted"))})`, add: (doc) => { const both = ends(doc, "thing"); return both ? { ...both, label: "Uses" } : null; }, mark: (values) => `${text(values.from)}-${text(values.to)}` },
    { kind: "area", name: "Boundary", namesAfter: "(", re: /^(?<what>(?:Enterprise_|System_|Container_)?Boundary|(?:Deployment_)?Node(?:_[LR])?)\((?<args>.*)\)\s*\{$/, id: "id", icon: "board", opens: () => true, holds: ["thing"], read: (groups) => { const [id, name, extra] = args(groups.args!); return { id, label: name ?? "", extra: extra ?? "" }; },
      fields: [label("Name", { mode: "quoted" }), idField()], write: (values, q) => `${text(values.what)}(${c4Call(text(values.id), q(text(values.label), "quoted"), q(text(values.extra), "quoted"))}) {${values.new ? `\n  System(${text(values.new)}, "New part")\n}` : ""}`, add: (doc) => ({ what: "Boundary", id: freshId(doc, "b"), label: "New boundary", new: freshId(doc, "s") }) },
    { kind: "thing", name: "Part", namesAfter: "(", re: new RegExp(`^(?<what>${C4.flatMap((item) => [`${item}_Ext`, item]).join("|")})\\((?<args>.*)\\)$`), id: "id", icon: "square",
      read: (groups): Values => { const [id, name, a, b] = args(groups.args!); return /^(Container|Component)/.test(groups.what!) ? { id, label: name ?? "", tech: a ?? "", about: b ?? "" } : { id, label: name ?? "", about: a ?? "" }; },
      fields: [label("Name", { mode: "quoted" }), { name: "what", label: "Kind", type: "choice", options: c4Items }, { name: "about", label: "What it does", type: "text", optional: true }, { name: "tech", label: "Technology", type: "text", optional: true, more: true }, idField()],
      write: (values, q) => { const inner = /^(Container|Component)/.test(text(values.what)); const say = (name: string) => q(text(values[name]), "quoted"); return `${text(values.what)}(${inner ? c4Call(text(values.id), say("label"), say("tech"), say("about")) : c4Call(text(values.id), say("label"), say("about"))})`; },
      add: (doc) => ({ what: doc.word === "C4Component" ? "Component" : doc.word === "C4Container" ? "Container" : "System", id: freshId(doc, "s"), label: "New part" }) },
    { kind: "style", name: "Style", re: /^(?<label>Update\w+\(.*\))$/, hidden: true, fields: [], write: (values) => text(values.label), mark: () => null }] },
  { id: "block", name: "Block diagram", about: "Boxes you place in columns yourself", group: "More", words: ["block-beta", "block"], drag: "move", rows: [["block", "gap", "frame"]], nesting: "block", close: /^end$/, closeText: "end",
    template: "block-beta\n  columns 3\n  a[\"Input\"]\n  b[\"Work\"]\n  c[\"Result\"]\n  a --> b\n  b --> c",
    link: { kinds: ["block"], make: "arrow", next: "block", values: (from, to) => ({ from, to }) },
    rules: [{ ...single("columns", "Columns", "columns", { type: "number" }), inside: ["", "frame"] },
      { kind: "arrow", name: "Arrow", re: new RegExp(`^(?<from>${NAME})\\s*(?<line><?(?:--|==|-\\.))(?:\\s*(?<label>"[^"]*")\\s*(?:--|==|\\.-))?(?<head>->|=>|>|-)\\s*(?<to>${NAME})$`, "u"), icon: "link", show: arrowShow, read: (groups) => ({ line: groups.line!.includes("=") ? "thick" : groups.line!.includes(".") ? "dotted" : "solid", head: /[>]/.test(groups.head!) ? "arrow" : "none" }),
        fields: [label("Text", { optional: true, mode: "quoted" }), { name: "from", label: "From", type: "ref", refs: ["block"] }, { name: "to", label: "To", type: "ref", refs: ["block"] }],
        write: (values, q) => { const plainLine = text(values.head) === "none"; const words = text(values.label); return `${text(values.from)} ${words ? `-- ${q(words, "quoted")} ` : ""}${plainLine ? "---" : "-->"} ${text(values.to)}`; }, add: (doc) => ends(doc, "block"), mark: between("arrow", (from, to) => `\\d+-${from}-${to}`) },
      { kind: "frame", name: "Group", re: new RegExp(`^block(?::(?<id>${NAME})(?::(?<span>\\d+))?)?$`, "u"), id: "id", icon: "board", opens: () => true, holds: ["block"], fields: [{ name: "span", label: "Columns wide", type: "number", optional: true }, idField()], show: (values) => text(values.id),
        write: (values) => `block:${text(values.id)}${text(values.span) ? `:${text(values.span)}` : ""}${values.new ? `\n  ${text(values.new)}["New block"]\nend` : ""}`, add: (doc) => ({ id: freshId(doc, "g"), new: freshId(doc, "n") }) },
      { kind: "style", name: "Style", re: /^(?<label>(?:classDef|class|style)\s.*)$/, hidden: true, fields: [], write: (values) => text(values.label), mark: () => null },
      { kind: "gap", name: "Empty place", re: /^space(?::(?<span>\d+))?(?=\s|$)/, many: true, icon: "minus", fields: [{ name: "span", label: "Columns wide", type: "number", optional: true }], write: (values) => `space${text(values.span) ? `:${text(values.span)}` : ""}`, show: () => "", add: () => ({}), mark: () => null },
      { kind: "block", name: "Block", re: new RegExp(`^(?<id>${NAME})(?<shape>\\[[^\\s"\\]]*"[^"]*"[^\\s"[]*\\]|[[({>]+[^"]*?[\\])}]+|[[({>]+"[^"]*"[\\])}]+)?(?::(?<span>\\d+))?(?=\\s|$)`, "u"), many: true, id: "id", icon: "square", read: (groups) => ({ shape: "rect", ...readBlock(groups.shape) }),
        fields: [label("Text", { mode: "quoted" }), { name: "shape", label: "Shape", type: "choice", options: shapes.filter(([shape]) => shape !== "flag") }, { name: "span", label: "Columns wide", type: "number", optional: true }, idField()], show: (values) => text(values.label) || text(values.id),
        write: (values, q) => { const marks = SHAPES.find((item) => item[0] === text(values.shape)) ?? SHAPES.find((item) => item[0] === "rect")!; return `${text(values.id)}${marks[1]}${q(text(values.label) || text(values.id), "quoted")}${marks[2]}${text(values.span) ? `:${text(values.span)}` : ""}`; },
        add: (doc) => ({ id: freshId(doc, "n"), label: "New block", shape: "rect" }) }] },
  { id: "swimlane", name: "Swimlanes", about: "Steps, each in the lane of who does it", group: "Plans", words: ["swimlane-beta"], flow: true, link: flowLink, head: flowHead("swimlane-beta"), rules: flowRules("Box", "Lane", null),
    template: "swimlane-beta LR\n  subgraph l1[Customer]\n    a[Order]\n    d[Receive]\n  end\n  subgraph l2[Shop]\n    b{In stock?}\n    c[Pack]\n  end\n  a --> b\n  b -->|yes| c\n  c --> d" },
  { id: "ishikawa", name: "Causes of a problem", about: "What led to it (fishbone)", group: "Plans", words: ["ishikawa-beta", "ishikawa"], nesting: "indent",
    template: "ishikawa-beta\n  Late delivery\n    People\n      Too few drivers\n    Machine\n      Old van\n    Method\n      No plan for holidays",
    rules: [{ ...outline("Cause", { mode: "raw" }), add: (doc, parent) => (parent || !doc.parts.length ? { label: freshText(doc, "New cause") } : null) }] },
  { id: "cynefin", name: "Kinds of problems", about: "Clear, complicated, complex or chaotic (Cynefin)", group: "Plans", words: ["cynefin-beta"],
    template: "cynefin-beta\n  title Our week\n  clear\n    \"Pay the bills\"\n  complicated\n    \"Repair the boiler\"\n  complex\n    \"Win new customers\"\n  chaotic\n    \"Burst pipe\"",
    rules: [title(), { kind: "shift", name: "Move", re: /^(?<from>clear|complicated|complex|chaotic|confusion)\s*-->\s*(?<to>clear|complicated|complex|chaotic|confusion)(?:\s*:\s*(?<label>"[^"]*"))?$/, inside: ["", "area"], icon: "link", show: arrowShow,
      fields: [label("Text", { mode: "quoted", optional: true }), ...["from", "to"].map((name): Field => ({ name, label: name === "from" ? "From" : "To", type: "choice", options: words("clear", "complicated", "complex", "chaotic", "confusion") }))],
      write: (values, q) => `${text(values.from)} --> ${text(values.to)}${text(values.label) ? ` : ${q(text(values.label), "quoted")}` : ""}`, add: () => ({ from: "complex", to: "complicated", label: "Learned" }), mark: (values) => `${text(values.from)}-${text(values.to)}` },
    { kind: "area", name: "Area", re: /^(?<label>clear|complicated|complex|chaotic|confusion)$/, section: true, inside: [""], icon: "folder", holds: ["item"], fields: [{ name: "label", label: "Kind", type: "choice", options: words("clear", "complicated", "complex", "chaotic", "confusion") }], write: (values) => text(values.label), mark: (values) => text(values.label),
      show: (values) => text(values.label)[0].toUpperCase() + text(values.label).slice(1), add: (doc) => { const free = ["clear", "complicated", "complex", "chaotic", "confusion"].find((name) => !doc.parts.some((part) => part.kind === "area" && part.values.label === name)); return free ? { label: free } : null; } },
    { kind: "item", name: "Item", re: /^(?<label>"[^"]*")$/, inside: ["area"], icon: "list", fields: [label("Text", { mode: "quoted" })], write: (values, q) => q(text(values.label), "quoted"), add: (doc) => ({ label: freshText(doc, "New item") }), mark: (values) => text(values.label) }] },
  { id: "wardley", name: "Strategy map", about: "What users need and how mature it is (Wardley)", group: "Plans", words: ["wardley-beta"],
    template: "wardley-beta\n  title Tea shop\n  anchor Customer [0.95, 0.6]\n  component Tea [0.8, 0.7]\n  component Kettle [0.4, 0.5]\n  Customer -> Tea\n  Tea -> Kettle",
    link: { kinds: ["part"], make: "need", next: "part", values: (from, to) => ({ from, to }) },
    rules: [title(), { kind: "part", name: "Part", re: /^(?<what>component|anchor)\s+(?<id>"[^"]*"|[^"[]+?)\s*\[\s*(?<y>[\d.]+)\s*,\s*(?<x>[\d.]+)\s*\](?<rest>.*)$/, id: "id", icon: "square", show: (values) => text(values.id),
      fields: [{ name: "id", label: "Name", type: "text" }, { name: "x", label: "How common it is", type: "range" }, { name: "y", label: "How visible to the user", type: "range" }, { name: "what", label: "Kind", type: "choice", options: [["component", "Part"], ["anchor", "User or need"]] }],
      write: (values, q) => `${text(values.what)} ${q(text(values.id))} [${text(values.y)}, ${text(values.x)}]${text(values.rest)}`, add: (doc) => ({ what: "component", id: freshText(doc, "New part"), x: "0.5", y: "0.5" }) },
    { kind: "evolve", name: "Where it is going", re: /^evolve\s+(?<who>"[^"]*"|.+?)\s+(?<x>[\d.]+)$/, icon: "arrowUp", fields: [{ name: "who", label: "Part", type: "ref", refs: ["part"] }, { name: "x", label: "How common it will be", type: "range" }], write: (values, q) => `evolve ${q(text(values.who))} ${text(values.x)}`, show: (values) => text(values.who), add: (doc) => { const part = last(doc, "part").at(-1); return part ? { who: part.id!, x: "0.8" } : null; }, mark: () => null },
    { kind: "need", name: "Needs", re: /^(?<from>"[^"]*"|[^"\->]+?)\s*(?<arrow>->|-\.->)\s*(?<to>"[^"]*"|[^";]+?)(?:\s*;\s*(?<label>.+))?$/, icon: "link", show: arrowShow, fields: [label("Text", { mode: "raw", optional: true }), { name: "from", label: "From", type: "ref", refs: ["part"] }, { name: "to", label: "To", type: "ref", refs: ["part"] }],
      write: (values, q) => `${q(text(values.from))} ${text(values.arrow) || "->"} ${q(text(values.to))}${text(values.label) ? `; ${text(values.label)}` : ""}`, add: (doc) => ends(doc, "part"), mark: (values) => `${text(values.from)}-${text(values.to)}` },
    { kind: "setting", name: "Setting", re: /^(?<label>(?:size|note|evolution|annotations?|pipeline)\b.*)$/, hidden: true, fields: [], write: (values) => text(values.label), mark: () => null }] },
  { id: "treeview", name: "Folder tree", about: "Files and folders, or any outline", group: "More", words: ["treeView-beta"], nesting: "indent",
    template: "treeView-beta\n  garden\n    plan.md\n    photos\n      spring.jpg\n      summer.jpg\n    budget.csv", rules: [{ ...outline("Item", {}), icon: "folder", mark: (values) => text(values.label).replace(/\/$/, "") }] },
  { id: "usecase", name: "Use cases", about: "Who can do what with a system", group: "Software", words: ["usecase-beta"], nesting: "block", close: /^end$/, closeText: "end",
    template: "usecase-beta\n  actor c(\"Customer\")\n  systemBoundary shop(\"Web shop\")\n    order(\"Order goods\")\n    pay(\"Pay\")\n  end\n  c --> order\n  c --> pay",
    link: { kinds: ["actor", "use"], make: "arrow", next: "use", values: (from, to) => ({ from, to }) },
    rules: [directionLine, ...[["actor", "Person"], ["systemBoundary", "System"], ["use", "Use"]].map(([kind, name]): Rule => ({ kind, name, id: "id", icon: kind === "actor" ? "user" : kind === "use" ? "square" : "board", ...(kind === "systemBoundary" ? { opens: () => true, holds: ["use"] } : {}),
      re: new RegExp(`^${kind === "use" ? "" : `${kind}\\s+`}(?<id>${NAME})(?:[([](?<label>"[^"]*"|[^"()[\\]]*)[)\\]])?$`, "u"), fields: [label("Name", { mode: "quoted" }), idField()], show: (values) => text(values.label) || text(values.id),
      write: (values, q) => `${kind === "use" ? "" : `${kind} `}${text(values.id)}${text(values.label) ? `(${q(text(values.label), "quoted")})` : ""}${values.new ? "\nend" : ""}`,
      add: (doc) => ({ id: freshId(doc, kind === "actor" ? "a" : kind === "use" ? "u" : "s"), label: `New ${name.toLowerCase()}`, ...(kind === "systemBoundary" ? { new: "yes" } : {}) }) })),
    { kind: "arrow", name: "Arrow", re: new RegExp(`^(?<from>${NAME})\\s*--(?:\\s+(?<label>[^->]+?)\\s+--)?(?<head>>?)\\s*(?<to>${NAME})$`, "u"), icon: "link", show: arrowShow, fields: [label("Text", { mode: "raw", optional: true }), { name: "from", label: "From", type: "ref", refs: ["actor", "use"] }, { name: "to", label: "To", type: "ref", refs: ["actor", "use"] }],
      write: (values) => `${text(values.from)} --${text(values.label) ? ` ${text(values.label)} --` : ""}${values.head === undefined ? ">" : text(values.head)} ${text(values.to)}`, add: (doc) => { const actor = last(doc, "actor")[0]; const use = last(doc, "use").at(-1); return actor && use ? { from: actor.id!, to: use.id! } : null; }, mark: () => ({ stem: /^edge-\d+$/, among: isKind("arrow", "include") }) },
    { kind: "include", name: "Includes", re: new RegExp(`^(?<from>${NAME})\\s*\\.\\.>\\s*:\\s*(?<label>include|extend)\\s+(?<to>${NAME})$`, "u"), icon: "link", show: arrowShow, fields: [{ name: "label", label: "Kind", type: "choice", options: [["include", "Always includes"], ["extend", "Can extend"]] }, { name: "from", label: "From", type: "ref", refs: ["use"] }, { name: "to", label: "To", type: "ref", refs: ["use"] }],
      write: (values) => `${text(values.from)} ..> : ${text(values.label)} ${text(values.to)}`, add: (doc) => { const both = ends(doc, "use"); return both && both.from !== both.to ? { ...both, label: "include" } : null; }, mark: () => ({ stem: /^edge-\d+$/, among: isKind("arrow", "include") }) }] },
  { id: "requirement", name: "Requirements", about: "What must be true, and what proves it", group: "More", words: ["requirementDiagram"], nesting: "block", close: /^\}$/, closeText: "}",
    template: "requirementDiagram\n  requirement login {\n    id: 1\n    text: \"Users can sign in\"\n    risk: high\n    verifymethod: test\n  }\n  element app {\n    type: \"web page\"\n  }\n  app - satisfies -> login",
    link: { kinds: ["requirement", "element"], make: "relation", values: (from, to) => ({ from, to, how: "satisfies" }) },
    rules: [directionLine, ...DETAILS,
    { kind: "requirement", name: "Requirement", re: new RegExp(`^(?<what>${REQ.join("|")})\\s+(?<id>"[^"]+"|[^\\s{]+)\\s*\\{$`), id: "id", icon: "check", opens: () => true, holds: ["text", "id", "risk", "verifymethod"], fields: [{ name: "id", label: "Name", type: "text", mode: "bare" }, { name: "what", label: "Kind", type: "choice", options: REQ.map((item, index) => [item, REQ_NAMES[index]] as const) }], show: (values) => text(values.id),
      write: (values, q) => `${text(values.what)} ${/^\w+$/.test(text(values.id)) ? text(values.id) : q(text(values.id), "quoted")} {${values.new ? "\n  id: 1\n  text: \"What must be true\"\n}" : ""}`, add: (doc) => ({ what: "requirement", id: freshId(doc, "requirement"), new: "yes" }) },
    { kind: "element", name: "Element", re: /^element\s+(?<id>"[^"]+"|[^\s{]+)\s*\{$/, id: "id", icon: "square", opens: () => true, holds: ["type", "docref"], fields: [{ name: "id", label: "Name", type: "text", mode: "bare" }], show: (values) => text(values.id), write: (values, q) => `element ${/^\w+$/.test(text(values.id)) ? text(values.id) : q(text(values.id), "quoted")} {${values.new ? "\n  type: \"software\"\n}" : ""}`, add: (doc) => ({ id: freshId(doc, "element"), new: "yes" }) },
    { kind: "relation", name: "Relation", re: /^(?<from>"[^"]+"|\S+)\s+-\s*(?<how>\w+)\s*->\s+(?<to>"[^"]+"|\S+)$/, icon: "link", fields: [{ name: "from", label: "From", type: "ref", refs: ["element", "requirement"] }, { name: "how", label: "How", type: "choice", options: words("satisfies", "verifies", "contains", "copies", "derives", "refines", "traces") }, { name: "to", label: "To", type: "ref", refs: ["requirement", "element"] }],
      write: (values, q) => { const name = (id: string) => (/^\w+$/.test(id) ? id : q(id, "quoted")); return `${name(text(values.from))} - ${text(values.how)} -> ${name(text(values.to))}`; }, show: (values) => `${text(values.from)} ${text(values.how)} ${text(values.to)}`, add: (doc) => { const from = last(doc, "element").at(-1); const to = last(doc, "requirement").at(-1); return from && to ? { from: from.id!, to: to.id!, how: "satisfies" } : null; }, mark: between("relation", (from, to) => `${from}-${to}-\\d+`) },
    { kind: "style", name: "Style", re: /^(?<label>(?:classDef|class|style)\s.*)$/, hidden: true, fields: [], write: (values) => text(values.label), mark: () => null }] },
  { id: "packet", name: "Data packet", about: "Which bits mean what", group: "More", words: ["packet-beta", "packet"], template: "packet-beta\n  title A small packet\n  +16: \"From\"\n  +16: \"To\"\n  +32: \"Number\"",
    rules: [title(), { kind: "bits", name: "Field", re: /^(?<bits>\+\d+|\d+(?:-\d+)?)\s*:\s*(?<label>"[^"]*")$/, icon: "square", fields: [label("Name", { mode: "quoted" }), { name: "bits", label: "Bits", type: "text", mode: "raw", hint: "+8 for the next eight, or 0-7" }], write: (values, q) => `${text(values.bits)}: ${q(text(values.label), "quoted")}`,
      show: (values) => `${text(values.label)} · ${text(values.bits)}`, add: () => ({ bits: "+8", label: "New field" }), mark: (values, part, doc) => bitRange(doc, part) }] },
  { id: "eventmodeling", name: "Event model", about: "Screens, commands and events over time", group: "More", words: ["eventmodeling"], template: "eventmodeling\n  tf 01 ui Cart\n  tf 02 cmd AddItem\n  tf 03 evt ItemAdded\n  tf 04 rmo CartView",
    rules: [{ kind: "frame", name: "Step", re: /^(?<word>tf|timeframe|rf|resetframe)\s+(?<id>\d+)\s+(?<what>\w+)\s+(?<label>[\w.]+)(?<rest>.*)$/, id: "id", icon: "square", show: (values) => `${text(values.label)}`, fields: [label("Name", { mode: "raw", hint: "One word" }), { name: "what", label: "Kind", type: "choice", options: [["ui", "Screen"], ["cmd", "Command"], ["evt", "Event"], ["rmo", "View of the data"], ["pcr", "Automation"]] }],
      read: (groups) => ({ what: { command: "cmd", event: "evt", readmodel: "rmo", processor: "pcr" }[groups.what!] ?? groups.what! }), write: (values) => `${text(values.word) || "tf"} ${text(values.id)} ${text(values.what)} ${text(values.label)}${text(values.rest)}`,
      add: (doc) => { const next = Math.max(0, ...doc.parts.map((part) => Number(part.id) || 0)) + 1; return { id: String(next).padStart(2, "0"), what: "evt", label: `Step${next}` }; } }] },
  { id: "railroad", name: "Grammar", about: "What is allowed to follow what (railroad)", group: "More", words: ["railroad-ebnf-beta"], template: "railroad-ebnf-beta\n  digit = \"0\" | \"1\" | \"2\" ;\n  number = [ \"-\" ] , digit , { digit } ;",
    rules: [title(), { kind: "rule", name: "Rule", re: /^(?<id>[\p{L}_][\p{L}\p{N}_-]*)\s*=\s*(?<label>.+?)\s*;$/u, id: "id", icon: "list", show: (values) => `${text(values.id)} = ${text(values.label)}`, fields: [{ name: "id", label: "Name", type: "text", mode: "raw" }, label("What it is made of", { mode: "raw", hint: "\"text\", one , after another, a | b for a choice, [ maybe ], { repeated }" })], write: (values) => `${text(values.id)} = ${text(values.label)} ;`, add: (doc) => ({ id: freshId(doc, "rule"), label: '"text"' }) }] },
  { id: "agentflow", name: "Agent flow", about: "Tasks, tools and decisions of an assistant", group: "More", words: ["agentflow-beta"], flow: true, link: flowLink, head: flowHead("agentflow-beta"), rules: flowRules("Step", null, [["input", "Input"], ["task", "Task"], ["tool", "Tool"], ["action", "Action"], ["refdoc", "Document"], ["decision", "Decision"], ["rect", "Plain"]], false),
    template: "agentflow-beta TD\n  a@{ shape: input, label: \"Question\" }\n  b@{ shape: task, label: \"Plan\" }\n  c@{ shape: tool, label: \"Search\" }\n  d@{ shape: action, label: \"Answer\" }\n  a --> b\n  b --> c\n  c --> d" },
];

function gitMeta(meta: string): Values {
  const read = (word: string) => plain(new RegExp(`\\b${word}:\\s*("[^"]*"|\\S+)`).exec(meta)?.[1] ?? "");
  return { label: read("id"), tag: read("tag"), type: read("type") };
}
function writeGit(values: Values, q: Quote): string {
  return `${text(values.label) ? ` id: ${q(text(values.label), "quoted")}` : ""}${text(values.type) ? ` type: ${text(values.type)}` : ""}${text(values.tag) ? ` tag: ${q(text(values.tag), "quoted")}` : ""}`;
}
const gitName = (name: string, q: Quote) => (/^[\w./-]+$/.test(name) ? name : q(name, "quoted"));
/** The branch the last line is on, and the one that could be merged into it. */
function gitMerge(doc: Doc): Values | null {
  let on = "main";
  const ahead = new Set<string>();
  for (const part of doc.parts) {
    if (part.line < 0) continue;
    if (part.kind === "branch") on = part.id!;
    if (part.kind === "checkout") on = text(part.values.to);
    if (part.kind === "commit") ahead.add(on);
    if (part.kind === "merge") ahead.delete(text(part.values.from));
  }
  ahead.delete(on);
  const from = [...ahead].at(-1);
  return from ? { from } : null;
}
/** Where a field of a packet ended up, counting `+8` from the one before. */
function bitRange(doc: Doc, part: Part): string | null {
  let next = 0;
  for (const other of doc.parts) {
    if (other.kind !== "bits") continue;
    const bits = text(other.values.bits);
    const [from, to] = bits.startsWith("+") ? [next, next + Number(bits) - 1] : bits.split("-").map(Number);
    if (other === part) return `${from}-${to ?? from}`;
    next = (to ?? from) + 1;
  }
  return null;
}

