import { invoke } from "@tauri-apps/api/core";
import type { BaseResult, ConflictCopy, ConflictComparison, FolderPage, GraphData, LinkTarget, NoteHost, Patch, Properties, SearchPage, SheetGrid, Snapshot, SyntaxResult, Unit } from "../../../packages/ui/src/host";

export const tauriHost: NoteHost = {
  async capabilities() {
    const [write, batch, recover] = await Promise.all([
      invoke<boolean>("can_write"), invoke<boolean>("can_batch"), invoke<boolean>("can_recover"),
    ]);
    return { write, batch, recover, search: true };
  },
  readNote: (path) => invoke<Snapshot>("read_note", { path }),
  editNote: (request) => invoke<Snapshot>("edit_note", request),
  blocks: async (source) => JSON.parse(await invoke<string>("note_blocks", { source })) as Unit[],
  async syntax(source, start, end, maxBytes): Promise<SyntaxResult> {
    try {
      const json = await invoke<string>("syntax_tree", {
        source, start: start ?? null, end: end ?? null, maxBytes: maxBytes ?? null,
      });
      return { ok: true, json };
    } catch (error) {
      const code = String(error);
      return { ok: false, error: code === "too_large" ? "too_large" : code === "invalid_range" ? "invalid_range" : "failed" };
    }
  },
  listPaths: () => invoke<string[]>("list_paths"),
  async search(query, cursor) {
    const page = await invoke<{ hits: { citation: { path: string }; title: string; excerpt: string }[]; next_cursor?: string | null }>(
      "search", { query, cursor: cursor ?? null });
    return { hits: page.hits.map((hit) => ({ path: hit.citation.path, title: hit.title, excerpt: hit.excerpt })), next_cursor: page.next_cursor ?? null } satisfies SearchPage;
  },
  graph: (center, depth) => invoke<GraphData>("note_graph", { center, depth }),
  listFolder: (folder, cursor) => invoke<FolderPage>("list_folder", { folder, cursor: cursor ?? null }),
  queryBase: (base, view) => invoke<BaseResult>("query_base", {
    base, view, nowMs: Date.now(), utcOffsetMinutes: -new Date().getTimezoneOffset(),
  }),
  properties: async (source) => JSON.parse(await invoke<string>("note_properties", { source })) as Properties,
  sheet: async (source) => JSON.parse(await invoke<string>("sheet_grid", { source })) as SheetGrid,
  async planTableCellEdit(source, unit, row, column, value) {
    const plan = JSON.parse(await invoke<string>("plan_table_cell_edit", {
      source, start: unit.start, end: unit.end, row, column, value,
    }));
    if (plan?.error) throw { message: plan.error };
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
  resolveLink: (source, target) => invoke<LinkTarget | null>("resolve_link", { source, target }),
  listConflicts: () => invoke<ConflictCopy[]>("sync_conflicts"),
  async compareConflict(copy) {
    const result = await invoke<{ copy_revision: string; note_revision: string | null; comparison: string | null }>(
      "compare_conflict", { copy });
    const parsed = result.comparison === null ? null : JSON.parse(result.comparison) as { lines?: ConflictComparison["lines"]; unrelated?: boolean };
    return {
      copy_revision: result.copy_revision, note_revision: result.note_revision,
      text: parsed !== null, lines: parsed?.lines ?? null,
      // Only a note at the path can be unrelated (an orphan compares with "").
      unrelated: result.note_revision !== null && parsed?.unrelated === true,
    };
  },
  resolveConflict: (copy, copyRevision, keep, noteRevision) =>
    invoke<{ resolved_to?: string; note_revision: string }>("resolve_conflict",
      { copy, copyRevision, keep, noteRevision: noteRevision ?? null }),
  async planCanvasEdit(source, edit) {
    const plan = JSON.parse(await invoke<string>("plan_canvas_edit", {
      source, id: edit.id, x: edit.x ?? null, y: edit.y ?? null, width: edit.width ?? null,
      height: edit.height ?? null, text: edit.text ?? null,
    }));
    if (plan?.error) throw { message: plan.message };
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
  async planCanvasChanges(source, changes) {
    const plan = JSON.parse(await invoke<string>("plan_canvas_changes", {
      source, request: JSON.stringify({ ops: changes }),
    }));
    if (plan?.error) throw { message: plan.message };
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
  async planCellEdit(source, row, column, value) {
    const plan = JSON.parse(await invoke<string>("plan_cell_edit", { source, row, column, value }));
    if (plan?.error) throw { message: plan.error };
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
  async planPropertyEdit(source, edit) {
    let json: string;
    try {
      json = await invoke<string>("plan_property_edit", { source, request: JSON.stringify(edit) });
    } catch (code) {
      throw { code };
    }
    const plan = JSON.parse(json);
    return plan ? { startByte: plan.start_byte, endByte: plan.end_byte, replacement: plan.replacement } as Patch : null;
  },
};
