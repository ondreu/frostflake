// The templates of canvases, drawings, tables and artifacts: ordinary files
// under Templates/, opened and changed like any other. What one holds, with
// its properties, is what a new file of its kind starts with. The first is
// called after its kind; objects.json may name another as the default.
import { fileEdited } from "./file-dates.ts";
import { isMissing } from "./base-write.ts";
import { companionPath } from "./companion.ts";
import { newDrawingName } from "./drawing-model.ts";
import type { NoteHost, PathAsk } from "./host";
import { newFileSeed, objectFileTitle } from "./object-shell-model.ts";
import { sampleNow, VARIABLE_PATTERN, variableResult, type Sample } from "./template-variables.ts";

export type TemplatedKind = "tables" | "drawings" | "canvases" | "artifacts";
const FILES: Record<TemplatedKind, { name: string; ending: string; of: RegExp }> = {
  tables: { name: "Table", ending: ".csv", of: /\.(csv|tsv)$/i },
  drawings: { name: "Drawing", ending: ".excalidraw.md", of: /\.excalidraw(\.md)?$/i },
  canvases: { name: "Canvas", ending: ".canvas", of: /\.canvas$/i },
  artifacts: { name: "Artifact", ending: ".artifact.html", of: /\.artifact\.html$/i },
};
export const isTemplated = (kind: string): kind is TemplatedKind => kind in FILES;

/** Asks for all of them. */
export const FILE_TEMPLATES: PathAsk = { folder: "Templates", direct: true, limit: 500,
  endings: [".csv", ".tsv", ".canvas", ".excalidraw", ".excalidraw.md", ".artifact.html"] };

/** What one file of the kind is called. */
export const templateName = (kind: TemplatedKind): string => FILES[kind].name;

/** Where the template of a kind is when nobody made another the default. */
export const ownTemplate = (kind: TemplatedKind): string => `Templates/${FILES[kind].name}${FILES[kind].ending}`;

/** The templates there are for a kind, the one new files start from first. */
export function templatesOfKind(kind: TemplatedKind, paths: readonly string[], chosen?: string): string[] {
  const all = paths.filter((path) => FILES[kind].of.test(path)).sort((a, b) => a.localeCompare(b));
  const first = [chosen, ownTemplate(kind)].find((path) => path && all.includes(path));
  return first ? [first, ...all.filter((path) => path !== first)] : all;
}

/** Fills in the date and the like. A value that could end a text of the file is left as it is written. */
export function filledText(text: string, sample: Sample, unsafe = /["\\\n]/): string {
  return text.replace(VARIABLE_PATTERN, (whole, name: string, format: string | undefined, filter: string | undefined) => {
    const value = filter ? null : variableResult(name, format, sample);
    return value === null || unsafe.test(value) ? whole : value;
  });
}

/** The hidden properties beside a file; null when it has none. */
async function propertiesBeside(host: NoteHost, path: string): Promise<string | null> {
  const beside = companionPath(path);
  if (!beside || !host.createCompanion) return null;
  return host.readNote(beside).then(({ source }) => source, (error) => { if (isMissing(error)) return null; throw error; });
}

const bytes = (text: string) => new TextEncoder().encode(text);

/** Makes a file of the kind from `template`, with its properties, and gives its path. */
export async function fileFromTemplate(host: NoteHost, kind: TemplatedKind, template: string): Promise<string> {
  const [{ source }, properties] = await Promise.all([host.readNote(template), propertiesBeside(host, template)]);
  const name = kind === "drawings" ? newDrawingName(new Date()) : newFileSeed(kind === "tables" ? "table" : kind === "canvases" ? "canvas" : "artifact").name;
  const sample = sampleNow(FILES[kind].name, objectFileTitle(name));
  // A page may use double braces for something of its own.
  const { path } = await host.importAttachment!({ bytes: bytes(kind === "artifacts" ? source : filledText(source, sample, kind === "tables" ? /["\n,;\t]/ : undefined)), name });
  if (properties !== null && companionPath(path)) await host.createCompanion!(path, filledText(properties, sample));
  fileEdited(host, path, true);
  return path;
}

/** Makes a template called `name`, as a copy of `from` or empty, and gives its path. */
export async function createFileTemplate(host: NoteHost, kind: TemplatedKind, name = FILES[kind].name, from?: string): Promise<string> {
  const file = `${name}${FILES[kind].ending}`;
  if (!from && kind === "drawings") return (await host.createDrawing!(`Templates/${file}`)).path;
  const source = from ? (await host.readNote(from)).source : newFileSeed(kind === "tables" ? "table" : kind === "canvases" ? "canvas" : "artifact").text;
  const properties = from ? await propertiesBeside(host, from) : null;
  const { path } = await host.importAttachment!({ bytes: bytes(source), name: file, folder: "Templates" });
  if (properties !== null && companionPath(path)) await host.createCompanion!(path, properties);
  return path;
}
