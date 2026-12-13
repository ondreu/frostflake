// Shared, pure helpers for the tag explorer, tag rename and semantic search.
// Hosts and the UI use the same shapes, so a preview is always the plan an
// apply call receives.

/** One byte update of a tag rename, planned by the shared core. */
export type TagRenameUpdate = {
  path: string;
  expected_revision: string;
  start_byte: number;
  end_byte: number;
  replacement: string;
};

/** A note the planner left alone, with the core's reason. */
export type TagRenameSkip = { path: string; reason: string };

/** The preview a host returns before it writes anything. */
export type TagRenamePreview = {
  from: string;
  to: string;
  batch_id: string;
  /** Native batch recovery replays the same item id. */
  item_id?: string;
  plan: string;
  updates: TagRenameUpdate[];
  skipped: TagRenameSkip[];
};

/** What a completed rename wrote, and the recovery id to replay it. */
export type TagRenameReceipt = {
  batch_id: string;
  updated: string[];
  conflicts: string[];
};

/** A tagged-note list is a descendant filter: a parent includes its children. */
export function taggedNotesCriteria(tag: string): { tags: string[]; tagMatch: "descendants" } {
  return { tags: [tag], tagMatch: "descendants" };
}

/** The preview's notes and skipped notes, in words and in machine-readable form. */
export function renameSummary(preview: TagRenamePreview): {
  updated: number;
  paths: string[];
  skipped: [string, string][];
  text: string;
} {
  const paths = [...new Set(preview.updates.map((update) => update.path))].sort();
  const skipped = preview.skipped.map((item): [string, string] => [item.path, item.reason]);
  const text = `${paths.length} ${paths.length === 1 ? "note" : "notes"} will be updated` +
    (skipped.length ? `; ${skipped.length} skipped` : "") + ".";
  return { updated: paths.length, paths, skipped, text };
}

/**
 * Semantic ranking needs the local embedding model. When a hybrid search
 * comes back with a lexical ranking, say so instead of implying the model ran.
 */
export function semanticFallback(ranking: string | undefined, mode: string): boolean {
  if (mode !== "hybrid") return false;
  return !ranking?.startsWith("hybrid-");
}
