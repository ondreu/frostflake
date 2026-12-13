export type Operation =
  | { kind: "create"; source: string }
  | { kind: "edit"; expected_revision: string; start_byte: number; end_byte: number; replacement: string }
  | { kind: "append_task"; expected_revision: string; line: string }
  | { kind: "set_frontmatter"; expected_revision: string; set?: Record<string, unknown>; remove?: string[] }
  | { kind: "move"; expected_revision: string; new_path: string; link_updates: LinkUpdate[] }
  | { kind: "delete"; expected_revision: string }
  | { kind: "rename_tag"; from: string; to: string; plan: string };
export type LinkUpdate = {
  path: string; expected_revision: string; start_byte: number; end_byte: number; replacement: string;
};
export type DraftItem = { item_id: string; path: string; operation: Operation };

export function item(path: string, operation: Operation): DraftItem {
  return { path, operation, item_id: requestId() };
}

export function requestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0")).join("");
}
