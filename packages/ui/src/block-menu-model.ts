// The block handle's menu: which entries each block kind shows, in use order.
// Self-contained (no imports) so `node --experimental-strip-types` runs the
// tests directly.

export type BlockFacts = {
  /** The unit kind from the core: paragraph, heading, list_item, quote, fence, table, html, ... */
  unitKind: string;
  /** How the editor holds it: editable text or code, or a read-only atom view. */
  entryKind: "text" | "code" | "atom" | "pending";
  /** A fence's info string. */
  info?: string;
  /** A quote that is a callout. */
  callout?: boolean;
  hasUp: boolean;
  hasDown: boolean;
  /** Editable text that carries inline marks (bold, code, ...). */
  marked?: boolean;
  /** A target for "Copy link" (a heading link), or null when the block has none. */
  linkTarget: string | null;
  /** A task's panel, which has a menu of its own for what the task is. */
  task?: boolean;
  /** An ordinary checkbox that can become a task. */
  canBeTask?: boolean;
};

export type BlockMenuEntry =
  | { id: "turnInto" }
  | { id: "addLine" | "duplicate" | "moveUp" | "moveDown" | "copyLink" | "editSource" | "clearFormatting" | "makeTask" | "delete"; disabled?: boolean }
  | { id: "height"; value: EmbedHeight };

/** Pixels, or as tall as what the artifact draws. */
export type EmbedHeight = number | "full";

/** The embed heights offered in the menu of an artifact block. */
export const EMBED_HEIGHTS = [
  { label: "Short", value: 200 },
  { label: "Medium", value: 360 },
  { label: "Tall", value: 560 },
  { label: "Full", value: "full" },
] as const;

const TEXT_KINDS = new Set(["heading", "paragraph", "list_paragraph", "list_item", "quote"]);

/** The fence's first word, lower case. */
function word(info: string | undefined): string {
  return (info ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
}

export function isArtifactInfo(info: string | undefined): boolean {
  const w = word(info);
  return w === "artifact" || w === "artefact";
}

/** Whether the block's own Markdown is worth editing as source (not plain prose, dividers or quotes). */
export function needsSource(facts: BlockFacts): boolean {
  if (facts.callout) return true;
  if (facts.task) return false;
  if (facts.entryKind === "code") return true;
  // Read-only views (tables, html, math, diagrams, embeds): edit their Markdown.
  if (facts.entryKind === "atom") return facts.unitKind !== "rule";
  return false;
}

/** Whether "Turn into" applies: text blocks, and plain code fences. */
export function canTurnInto(facts: BlockFacts): boolean {
  if (facts.callout || facts.task) return false;
  return TEXT_KINDS.has(facts.unitKind) || (facts.unitKind === "fence" && facts.entryKind === "code");
}

/** The entries for one block, top to bottom. Delete is always last. */
export function blockMenu(facts: BlockFacts): BlockMenuEntry[] {
  const entries: BlockMenuEntry[] = [];
  if (facts.canBeTask) entries.push({ id: "makeTask" });
  if (canTurnInto(facts)) entries.push({ id: "turnInto" });
  entries.push({ id: "addLine" });
  entries.push({ id: "duplicate" });
  entries.push({ id: "moveUp", disabled: !facts.hasUp });
  entries.push({ id: "moveDown", disabled: !facts.hasDown });
  if (facts.linkTarget) entries.push({ id: "copyLink" });
  if (facts.entryKind === "text" && facts.marked) entries.push({ id: "clearFormatting" });
  if (needsSource(facts)) entries.push({ id: "editSource" });
  if (facts.unitKind === "fence" && isArtifactInfo(facts.info)) {
    for (const { value } of EMBED_HEIGHTS) entries.push({ id: "height", value });
  }
  entries.push({ id: "delete" });
  return entries;
}

/**
 * The info string with `height=` set (artifact fences only), keeping every
 * other attribute. A legacy `artefact` fence becomes `artifact html` so the
 * attribute is read.
 */
export function infoWithHeight(info: string, height: EmbedHeight): string {
  const trimmed = info.trim();
  const match = /^(artefact|artifact)(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return info;
  let rest = (match[2] ?? "").trim();
  if (match[1].toLowerCase() === "artefact" || !rest || /^[\w-]+=/.test(rest)) rest = `html ${rest}`.trim();
  rest = rest.replace(/(^|\s)height=(?:\d+|full)(?=\s|$)/, "$1").replace(/\s+/g, " ").trim();
  return `artifact ${rest} height=${height}`;
}
