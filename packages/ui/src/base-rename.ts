// A property renamed from a base: in every note the base lists, whatever view
// it is in, and in the bases that read it. The core writes all of it at once;
// here is what it has to be told, and what happens when notes change meanwhile.

import { baseBlocks, namedBase } from "./base-block.ts";
import { BaseRows } from "./base-rows.ts";
import { applyPatch } from "./base-write.ts";
import { companionOwner } from "./companion.ts";
import type { BaseOptions, BulkChange, BulkPlan, NoteHost, RenameScope } from "./host";

type RenameChange = Extract<BulkChange, { action: "rename_property" }>;

/** Every note a base lists, over all its views and past their limits. `cut`: there are more than a view can have. */
export async function listedNotes(host: NoteHost, base: string | null, options: BaseOptions = {}): Promise<{ notes: string[]; cut: boolean }> {
  const found = new Set<string>();
  let cut = false;
  const text = options.source ?? (base === null ? null : await host.readText(base));
  for (let view = 0, views = 1; view < views; view += 1) {
    let source = text;
    if (source !== null) for (const patch of await host.planBaseViewEdit!(source, { view, limit: null })) source = applyPatch(source, patch);
    const result = await host.askBase(base, { view, search: "", rows: 1 }, { ...options, ...(source !== null ? { source } : {}) });
    views = result.views.length;
    cut ||= result.total > result.notes;
    for (const path of await new BaseRows(host, result).paths()) found.add(path);
  }
  return { notes: [...found], cut };
}

/** What these bases list: files, and the blocks of notes. */
export async function listedByOthers(host: NoteHost, paths: readonly string[]): Promise<NonNullable<RenameScope["listed"]>> {
  const listed: NonNullable<RenameScope["listed"]> = [];
  for (const path of new Set(paths)) {
    // One that cannot be read stays unsure, and is named.
    try {
      if (/\.base$/i.test(path)) listed.push({ path, notes: (await listedNotes(host, path)).notes });
      else for (const fence of await baseBlocks(host, (await host.readNote(path)).source)) {
        if (namedBase(fence) === null) listed.push({ path, fence, notes: (await listedNotes(host, null, { source: fence, thisPath: path })).notes });
      }
    } catch { /* named as it is */ }
  }
  return listed;
}

/** The notes a plan could not be written for as it was agreed to: changed since, or not among them then. */
export function changedSince(agreed: BulkPlan, now: BulkPlan): string[] {
  const before = new Map(agreed.files.map((file) => [file.path, file.expected_revision]));
  const objects = new Set(now.objects);
  return now.files.filter((file) => before.get(file.path) !== file.expected_revision)
    .map((file) => companionOwner(file.path) ?? file.path).filter((path) => objects.has(path));
}

/**
 * Writes the rename as it was agreed to. A note that changed since is left as
 * it is, and is named in the plan this gives; the others are written.
 */
export async function applyRename(host: NoteHost, change: RenameChange, agreed: BulkPlan): Promise<{ plan: BulkPlan; id: string }> {
  let plan = agreed;
  let wanted = change;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return { plan, id: (await host.applyBulkChange!(wanted, plan.id)).id };
    } catch (failure) {
      if ((failure as { code?: string } | null)?.code !== "conflict" || attempt >= 4) throw failure;
      plan = await host.previewBulkChange!(wanted);
      const changed = changedSince(agreed, plan);
      if (changed.length) {
        wanted = { ...wanted, only: { ...wanted.only!, skip: [...new Set([...wanted.only!.skip ?? [], ...changed])] } };
        plan = await host.previewBulkChange!(wanted);
      }
    }
  }
}
