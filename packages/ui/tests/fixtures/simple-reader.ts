// Stands in for the core where a test only needs some answer to what a text
// holds: its properties, and every other line as a paragraph. It is no reading
// of Markdown; whatever depends on one is tested over the real core, in
// apps/web/tests/real-core.
import type { Json } from "../../src/host.ts";
import type { Unit } from "../../src/units.ts";

const size = (text: string) => new TextEncoder().encode(text).length;
const HEAD = /^\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)?---[^\n]*(?:\n|$)/;

export const simpleReader = {
  async blocks(source: string): Promise<Unit[]> {
    const out: Unit[] = [];
    let at = 0;
    const add = (kind: Unit["kind"], text: string) => {
      const words = size(text.replace(/\r?\n$/, ""));
      out.push({ kind, start: at, end: at + size(text), content_start: at, content_end: at + words, level: 0, ordered: false, task: null, hash: `${at}`,
        inline: kind === "paragraph" ? [{ t: "text", text: text.trim(), start: at, end: at + words }] : [], cells: [], aligns: [] });
      at += size(text);
    };
    const head = HEAD.exec(source)?.[0] ?? "";
    if (head) add("frontmatter", head);
    for (const line of source.slice(head.length).split(/(?<=\n)/)) if (line) add(line.trim() ? "paragraph" : "blank", line);
    return out;
  },
  async properties(source: string) {
    const head = HEAD.exec(source)?.[0] ?? "";
    const properties = [...head.matchAll(/^([\w-]+): *(.*?)\r?$/gm)].map(([, key, value]): [string, Json] => [key, value.startsWith('"') ? JSON.parse(value) as string : value]);
    return { present: !!head, error: null, properties };
  },
};
