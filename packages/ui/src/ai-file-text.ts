// The Markdown files of skills and agents: one property the app reads, and the
// instructions under the properties. What else stands among them is the user's.
import type { NoteHost } from "./host.ts";
import { textStart, unitsOf } from "./note-parts.ts";
import { applyPatch, sliceBytes } from "./units.ts";

type Host = Pick<NoteHost, "blocks" | "properties" | "planPropertyEdit">;

export async function readFileText(host: Host, text: string, key: string): Promise<{ value: string; body: string }> {
  const [units, { properties }] = await Promise.all([unitsOf(host, text), host.properties(text)]);
  const value = properties?.find(([name]) => name === key)?.[1];
  return { value: typeof value === "string" || typeof value === "number" ? String(value).trim() : "", body: sliceBytes(text, textStart(units), Infinity).trim() };
}

/** The file with its property and its instructions set. Other properties an existing file has stay as they are. */
export async function writeFileText(host: Host, key: string, value: string, body: string, previous = ""): Promise<string> {
  const said = value.replace(/\s+/g, " ").trim();
  const units = previous ? await unitsOf(host, previous) : [];
  let head = `---\n${key}: ${JSON.stringify(said)}\n---\n`;
  if (units.some(({ kind }) => kind === "frontmatter")) {
    head = sliceBytes(previous, 0, textStart(units));
    const patch = await host.planPropertyEdit(head, { set: { [key]: said } });
    if (patch) head = applyPatch(head, 0, patch);
  }
  return `${head.trimEnd()}\n\n${body.trim()}\n`;
}
