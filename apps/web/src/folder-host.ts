import type { FolderAction, FolderPlanEntry, FolderPlan, FolderReceipt, NoteHost } from "../../../packages/ui/src/host.ts";
import { companionOwner, companionPath } from "../../../packages/ui/src/companion.ts";
import { trashMetaPath, trashMetaText } from "../../../packages/ui/src/trash.ts";
import type { Patch } from "../../../packages/ui/src/units.ts";
import type { Core } from "./core.ts";
import type { FolderChange, FolderNode, FolderSession, FolderValue } from "./folder-storage.ts";
import { sameValue } from "./folder-storage.ts";
import { asidePath, sameBytes } from "./companions.ts";
import { type NoteStore, sha256 } from "./storage.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
// Rust's path key lowercases each Unicode scalar independently.
const folded = (path: string) => [...path.normalize("NFC")].map((character) => character.toLowerCase()).join("").normalize("NFC");
const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const mapped = (path: string, from: string, to: string) => inside(path, from) ? to + path.slice(from.length) : path;
const visible = (path: string) => path.split("/").every((component) => !component.startsWith("."));
const extension = (path: string) => /[^/]\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? "";
/** A path as the core checks it: the properties of a canvas, drawing or table are where it is. */
const plain = (path: string) => companionOwner(path) ?? path;
const stale = () => Object.assign(new Error("The folder changed while it was being reviewed."), { kind: "failed", code: "stale_revision" });

function destinationCollisions(nodes: FolderNode[], from: string, to: string): string[] {
  const key = folded(to);
  return nodes.filter((entry) => inside(folded(entry.path), key) && !inside(entry.path, from))
    .map((entry) => entry.path).sort(compare);
}

async function prepare(core: Core, session: FolderSession, action: FolderAction) {
  const from = action.path;
  if (!core.validFolderPath(from)) throw new Error("The source folder path is invalid.");
  const nodes = (await session.inventory()).sort((a, b) => compare(a.path, b.path));
  const indexed = new Map(nodes.map((entry) => [entry.path, entry]));
  const source = indexed.get(from);
  if (!source) throw new Error("The source folder is missing.");
  // A file that is no note, such as a picture or a PDF, is a tree of one entry.
  // A note has its own move, which also rewrites the links in it.
  if (!source.directory && (/\.md$/i.test(from) || (action.kind === "move" && extension(action.new_path) !== extension(from)))) {
    throw new Error("This operation does not move that file.");
  }
  const bytes = new Map<string, Uint8Array>();
  const entries: FolderPlanEntry[] = [];
  const names = new Set<string>();
  for (const entry of nodes.filter((entry) => inside(entry.path, from))) {
    const key = folded(entry.path);
    if (!core.validFolderPath(entry.directory ? entry.path : plain(entry.path)) || names.has(key)) {
      throw new Error("The folder contains a hidden, invalid or colliding path.");
    }
    names.add(key);
    const value = entry.directory ? null : await session.readBytes(entry.path);
    if (value) bytes.set(entry.path, value);
    else if (!entry.directory) throw stale();
    entries.push({ path: entry.path, revision: value && await sha256(value) });
  }

  let to: string;
  let collisions: string[] = [];
  let links: FolderPlan["links"] = [];
  let problems: FolderPlan["problems"] = [];
  let unwritten: FolderPlan["unwritten"];
  // The properties kept beside a single file go where it goes.
  const kept = source.directory ? null : companionPath(from);
  const properties = kept ? await session.readBytes(kept) : null;
  const observed: [path: string, revision: string][] = kept && properties ? [[kept, await sha256(properties)]] : [];
  let paths: string[] = [];
  if (action.kind === "move") {
    to = action.new_path;
    if (!core.validFolderPath(to) || to === from || folded(to).startsWith(`${folded(from)}/`)) {
      throw new Error("The destination folder path is invalid.");
    }
    if (source.directory && parent(to) && !indexed.get(parent(to))?.directory) throw new Error("The destination parent is missing.");
    collisions = destinationCollisions(nodes, from, to);
    // A folder still to be made can be neither a file nor a folder written in another case.
    for (let folder = parent(to); folder && !indexed.get(folder)?.directory; folder = parent(folder)) {
      collisions.push(...nodes.filter((entry) => folded(entry.path) === folded(folder)).map((entry) => entry.path));
    }
    if (collisions.length === 0) {
      paths = nodes.filter((entry) => !entry.directory && visible(entry.path)).map((entry) => entry.path);
      const notes: { path: string; source: string }[] = [];
      const canvases: typeof notes = [];
      // Properties may link to what moves; no link leads to them.
      const companions = nodes.filter((entry) => !entry.directory && companionOwner(entry.path) !== null && visible(plain(entry.path)));
      for (const path of [...paths, ...companions.map((entry) => entry.path)].filter((path) => /\.(md|canvas)$/i.test(path))) {
        const value = bytes.get(path) ?? await session.readBytes(path);
        if (!value) throw stale();
        if (path !== kept) observed.push([path, await sha256(value)]);
        try {
          (/\.md$/i.test(path) ? notes : canvases).push({ path, source: decoder.decode(value) });
          bytes.set(path, value);
        } catch { /* Non-UTF-8 files have no text links. */ }
      }
      const result = core.planFolderLinks(notes, paths, from, to, canvases);
      links = result.edits;
      problems = result.problems;
      unwritten = result.unwritten;
    }
  } else {
    if (indexed.get(".trash")?.directory === false) throw new Error("The Trash path is occupied.");
    const leaf = from.slice(from.lastIndexOf("/") + 1);
    // A file keeps its extension: `Plan (2).png`.
    const dot = source.directory ? -1 : leaf.lastIndexOf(".");
    const [stem, ending] = dot > 0 ? [leaf.slice(0, dot), leaf.slice(dot)] : [leaf, ""];
    let name = leaf;
    const taken = (path: string | null) => path !== null && destinationCollisions(nodes, from, path).length > 0;
    for (let count = 2; taken(`.trash/${name}`) || kept && taken(companionPath(`.trash/${name}`)); count += 1) {
      name = `${stem} (${count})${ending}`;
    }
    if (!core.validFolderPath(name)) throw new Error("The Trash destination name is too long.");
    to = `.trash/${name}`;
  }
  const plan = { action, from, to, entries, links, problems, ...(unwritten ? { unwritten } : {}), collisions };
  const revision = await sha256(encoder.encode(JSON.stringify([plan, observed, paths])));
  return { plan: { ...plan, revision }, nodes, bytes, properties };
}

async function apply(
  core: Core, session: FolderSession, reviewed: FolderPlan,
): Promise<FolderReceipt> {
  const { plan, bytes, nodes, properties } = await prepare(core, session, reviewed.action);
  if (plan.revision !== reviewed.revision) throw stale();
  if (plan.collisions.length || plan.problems.length) {
    throw new Error("The folder plan has unresolved collisions or link problems.");
  }
  const { from, to } = plan;
  const receipt = { id: crypto.randomUUID(), from, to };
  const changes = new Map<string, FolderChange>();
  const byPath = new Map<string, Patch[]>();
  for (const edit of plan.links) {
    const patches = byPath.get(edit.path) ?? [];
    patches.push({ startByte: edit.start_byte, endByte: edit.end_byte, replacement: edit.inserted });
    byPath.set(edit.path, patches);
  }
  const rewrite = (path: string, value: FolderValue): FolderValue => {
    const patches = byPath.get(path);
    if (!patches) return value;
    if (!(value instanceof Uint8Array)) throw stale();
    const result = core.applyPatches(value, core.revision(value), patches);
    if (!result.ok) throw stale();
    return result.bytes;
  };
  // Give an inferred IndexedDB parent an explicit entry so it survives when
  // its last child moves away. The OPFS parent already exists.
  const sourceParent = parent(from);
  if (sourceParent) changes.set(sourceParent, { path: sourceParent, before: "directory", after: "directory" });
  // A single file may go to a folder that is yet to be made.
  const known = new Set(nodes.filter((node) => node.directory).map((node) => node.path));
  for (let folder = parent(to); plan.action.kind === "move" && folder && !known.has(folder); folder = parent(folder)) {
    changes.set(folder, { path: folder, before: null, after: "directory" });
  }
  const deletedAt = Date.now();
  for (const entry of plan.entries) {
    const before = entry.revision === null ? "directory" : bytes.get(entry.path);
    if (before === undefined) throw stale();
    const destination = mapped(entry.path, from, to);
    changes.set(destination, { path: destination, before: null, after: rewrite(destination, before) });
    changes.set(entry.path, { path: entry.path, before, after: null });
    byPath.delete(destination);
    if (plan.action.kind === "delete" && before !== "directory" && companionOwner(entry.path) === null) {
      const sidecar = trashMetaPath(destination)!;
      if (nodes.some((node) => folded(node.path) === folded(sidecar))) {
        throw new Error("The Trash metadata destination is occupied.");
      }
      const text = trashMetaText({ original_path: entry.path, deleted_at_ms: deletedAt });
      changes.set(sidecar, { path: sidecar, before: null, after: encoder.encode(text) });
    }
  }
  const old = companionPath(from), next = companionPath(to);
  if (nodes.some((node) => node.path === from && !node.directory) && old && next) {
    const spelled = nodes.find((node) => !node.directory && node.path !== old && folded(node.path) === folded(next))?.path;
    const there = spelled ? await session.readBytes(spelled) : null;
    if (spelled && there && !sameBytes(there, properties)) {
      const aside = asidePath(next, nodes.map((node) => node.path));
      changes.set(aside, { path: aside, before: null, after: there });
    }
    if (spelled && spelled !== next && there) changes.set(spelled, { path: spelled, before: there, after: null });
    if (there || properties) changes.set(next, { path: next, before: spelled === next ? there : null, after: properties && rewrite(next, properties) });
    byPath.delete(next);
    if (properties) changes.set(old, { path: old, before: properties, after: null });
  }
  for (const path of byPath.keys()) {
    const before = bytes.get(path);
    if (!before) throw stale();
    changes.set(path, { path, before, after: rewrite(path, before) });
  }
  await session.commit({ receipt, changes: [...changes.values()] });
  return receipt;
}

async function undo(session: FolderSession, id: string): Promise<FolderReceipt> {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)) throw new Error("The folder receipt is invalid.");
  const original = await session.receipt(id);
  if (!original) throw new Error("The folder receipt is missing.");
  const previous = await session.receipt(`${id}-undo`);
  if (previous) return previous.receipt;
  const { from, to } = original.receipt;
  const inventory = await session.inventory();
  const indexed = new Map(inventory.map((entry) => [entry.path, entry.directory ? "directory" : "file"]));
  if (destinationCollisions(inventory, to, from).length > 0) throw new Error("The original folder path is occupied.");
  const expected = new Set(original.changes.filter((change) => inside(change.path, to)).map((change) => change.path));
  if (inventory.some((entry) => inside(entry.path, to) && !expected.has(entry.path))) throw stale();
  for (const change of original.changes) {
    const kind = indexed.get(change.path);
    const current = kind === "directory" ? kind : kind === "file" ? await session.readBytes(change.path) : null;
    if (!sameValue(current, change.after)) throw stale();
  }
  const receipt = { id: `${id}-undo`, from: to, to: from };
  // Properties first written after the move go back with the file too.
  const now = companionPath(to), then = companionPath(from);
  const written: FolderChange[] = [];
  if (now && then && indexed.get(to) === "file" && indexed.has(now) && !original.changes.some((change) => change.path === now)) {
    if (indexed.has(then)) throw new Error("The original folder path is occupied.");
    const bytes = await session.readBytes(now);
    if (bytes) written.push({ path: then, before: null, after: bytes }, { path: now, before: bytes, after: null });
  }
  await session.commit({ receipt, changes: [...written, ...original.changes.map(({ path, before, after }) => ({ path, before: after, after: before }))] });
  return receipt;
}

type FolderMethods = Pick<NoteHost, "planFolder" | "moveFolder" | "renameFolder" | "deleteFolder" | "undoFolder">;

export function folderMethods(
  core: Core, store: NoteStore, onWrite: () => void, moved: (from: string, to: string) => void | Promise<void> = () => {},
): FolderMethods {
  if (!store.withFolders) return {};
  const run: NonNullable<NoteStore["withFolders"]> = store.withFolders.bind(store);
  const perform = async (plan: FolderPlan, kind: FolderAction["kind"]) => {
    if (plan.action.kind !== kind) throw new Error("This folder plan is for a different action.");
    const receipt = await run((session) => apply(core, session, plan));
    await moved(receipt.from, receipt.to);
    onWrite();
    return receipt;
  };
  return {
    planFolder: (action) => run(async (session) => (await prepare(core, session, action)).plan),
    moveFolder: (plan) => perform(plan, "move"),
    renameFolder: (plan) => perform(plan, "move"),
    deleteFolder: (plan) => perform(plan, "delete"),
    async undoFolder(id) {
      const receipt = await run((session) => undo(session, id));
      await moved(receipt.from, receipt.to);
      onWrite();
      return receipt;
    },
  };
}
