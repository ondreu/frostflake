import type { FolderReceipt } from "../../../packages/ui/src/host.ts";

export type FolderNode = { path: string; directory: boolean };
export type FolderValue = Uint8Array | "directory" | null;
export type FolderChange = { path: string; before: FolderValue; after: FolderValue };
export type FolderTransaction = { receipt: FolderReceipt; changes: FolderChange[] };

export interface FolderSession {
  inventory(): Promise<FolderNode[]>;
  readBytes(path: string): Promise<Uint8Array | null>;
  receipt(id: string): Promise<FolderTransaction | null>;
  commit(transaction: FolderTransaction): Promise<void>;
}

export function sameValue(left: FolderValue, right: FolderValue): boolean {
  if (left === right) return true;
  return left instanceof Uint8Array && right instanceof Uint8Array
    && left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** Files are installed before removing originals. Empty folders are removed
 * from the bottom up, without recursively deleting any unplanned entry. */
export function folderWrites(changes: FolderChange[], rollback = false): FolderChange[] {
  return changes
    .map((change) => rollback ? { path: change.path, before: change.after, after: change.before } : change)
    .sort((a, b) => {
      const order = (value: FolderValue) => value === "directory" ? 0 : value === null ? 2 : 1;
      const category = order(a.after) - order(b.after);
      return category || (a.after === null ? b.path.length - a.path.length : a.path.length - b.path.length);
    });
}

type OnDiskValue = "directory" | null | [number, number];
type OnDiskChange = { path: string; before: OnDiskValue; after: OnDiskValue };
type OnDiskTransaction = { receipt: FolderReceipt; changes: OnDiskChange[] };

// Private OPFS state: a JSON index followed by the exact bytes it references.
// A single writable-stream close publishes the complete record.
export function encodeFolderJournal(transaction: FolderTransaction): Blob {
  const buffers: Uint8Array<ArrayBuffer>[] = [];
  const offsets = new Map<Uint8Array, [number, number]>();
  let size = 0;
  const encode = (value: FolderValue): OnDiskValue => {
    if (!(value instanceof Uint8Array)) return value;
    const existing = offsets.get(value);
    if (existing) return existing;
    const range: [number, number] = [size, size + value.length];
    size = range[1];
    offsets.set(value, range);
    buffers.push(value as Uint8Array<ArrayBuffer>);
    return range;
  };
  const manifest: OnDiskTransaction = {
    receipt: transaction.receipt,
    changes: transaction.changes.map(({ path, before, after }) => ({ path, before: encode(before), after: encode(after) })),
  };
  const text = new TextEncoder().encode(JSON.stringify(manifest));
  const header = new Uint8Array(4);
  new DataView(header.buffer).setUint32(0, text.length);
  return new Blob([header, text, ...buffers]);
}

export async function decodeFolderJournal(file: File): Promise<FolderTransaction | null> {
  if (file.size === 0) return null;
  const bytes = await file.arrayBuffer();
  const end = 4 + new DataView(bytes).getUint32(0);
  if (end > bytes.byteLength) throw new Error("The folder recovery record is damaged.");
  const manifest = JSON.parse(new TextDecoder().decode(bytes.slice(4, end))) as OnDiskTransaction;
  const decode = (value: OnDiskValue): FolderValue => {
    if (!Array.isArray(value)) return value;
    const [start, stop] = value;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stop)
      || start < 0 || stop < start || end + stop > bytes.byteLength) {
      throw new Error("The folder recovery record is damaged.");
    }
    return new Uint8Array(bytes, end + start, stop - start);
  };
  return {
    receipt: manifest.receipt,
    changes: manifest.changes.map(({ path, before, after }) => ({ path, before: decode(before), after: decode(after) })),
  };
}
