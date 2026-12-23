// Browser ImportHost. The source is a page-memory token: picked File objects
// are read only at Preview/Run, never mutated, and nothing is written until
// a fresh plan has been checked against the preview. All external effects are
// injectable so the contract runs under `node --test` with a fake store.

import type { Choices, ImportHost, Plan, Preview, RunResult, Skip, Suggested } from "../../../packages/ui/src/import-model.ts";
import type { Core, ImportCallName } from "./core.ts";
import type { VaultList, BrowserVault } from "./vaults.ts";
import {
  buildManifest, chooseStoreKind, isRead, MAX_READ_BYTES, normalizeDestination, stripRootPath, unpackResult, type PickEntry,
} from "./import-source.ts";

export type ImportCall = (
  name: ImportCallName,
  inputs: Uint8Array[],
) => Promise<[number, Uint8Array]>;

export type PickedFile = {
  name: string;
  path: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
};

export type PickResult = { label: string; zip: boolean; files: PickedFile[] };

export type NoteStoreLike = {
  writeIf(path: string, bytes: Uint8Array, expected: string | null): Promise<void>;
  /** Present on real stores; a non-empty answer refuses the import. */
  list?(): Promise<string[]>;
};

export type WebImportDeps = {
  call?: ImportCall;
  pick?: (zip: boolean) => Promise<PickResult | null>;
  openStore?: (core: Core, kind: "opfs" | "indexeddb", location: string) => Promise<{ store: NoteStoreLike }>;
  deleteStore?: (kind: "opfs" | "indexeddb", location: string) => Promise<void>;
  newId?: () => string;
  initializeHearth?: (id: string, starter: boolean) => void;
  opfsUnavailable?: () => string | null;
  now?: () => number;
};

const MAX_ZIP_BYTES = 200 * 1024 * 1024;
const encoder = new TextEncoder();
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Create the hidden file input only when a picker is actually used. */
function domPicker(): (zip: boolean) => Promise<PickResult | null> {
  return (zip) => new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = !zip;
    if (zip) input.accept = ".zip,application/zip";
    else input.setAttribute("webkitdirectory", "");
    input.style.display = "none";
    input.addEventListener("change", () => {
      const files = Array.from(input.files ?? []);
      input.remove();
      if (!files.length) { resolve(null); return; }
      if (zip) {
        const file = files[0];
        resolve({
          label: file.name,
          zip: true,
          files: [{
            name: file.name, path: file.name, size: file.size,
            arrayBuffer: () => file.arrayBuffer(),
          }],
        });
        return;
      }
      const paths = files.map((file) => file.webkitRelativePath || file.name);
      resolve({
        label: paths[0].split("/")[0] || "Folder",
        zip: false,
        files: files.map((file, index) => ({
          name: file.name,
          path: paths[index],
          size: file.size,
          arrayBuffer: () => file.arrayBuffer(),
        })),
      });
    }, { once: true });
    input.addEventListener("cancel", () => { input.remove(); resolve(null); }, { once: true });
    input.addEventListener("error", () => { input.remove(); reject(new Error("The file picker could not read that source.")); }, { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

/** A few files at a time: each waits on the disk far longer than on the page. */
async function eachFile<Item>(items: Item[], run: (item: Item, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await run(items[index], index);
    }
  }));
}

type Contents = { zip?: Uint8Array; entries: PickEntry[] };

async function defaultCall(): Promise<ImportCall> {
  const loader = await (await import("./core.ts")).loadImport();
  return (name, inputs) => Promise.resolve(loader.call(name, inputs));
}

async function defaultStore(core: Core, kind: "opfs" | "indexeddb", location: string) {
  return (await import("./storage.ts")).openStore(core, kind, location);
}

export function webImportHost(
  core: Core,
  vaults: VaultList,
  go: (url: string) => void = (url) => location.assign(url),
  deps: WebImportDeps = {},
): ImportHost {
  const sources = new Map<string, PickResult>();
  const plans = new Map<string, Plan>();
  const lastVault = new Map<string, BrowserVault>();
  let reading: { source: string; contents: Contents } | null = null;

  async function callImport(name: Parameters<ImportCall>[0], inputs: Uint8Array[]) {
    const call = (deps.call ?? (await defaultCall())) as ImportCall;
    return call(name, inputs);
  }

  /** The name as it will be listed, or a refusal in words. */
  function targetName(destination: string): string {
    const target = normalizeDestination(destination, vaults.list().map((vault) => vault.name));
    if (!target) throw new Error("That notebook name is already used or is not a valid name. Choose another name.");
    return target;
  }

  /** What the picked source holds, read from the browser's files. */
  async function read(source: string): Promise<Contents> {
    const picked = sources.get(source);
    if (!picked) throw new Error("Choose a folder or ZIP file again.");
    const tooLarge = "That ZIP is larger than the 200 MiB import limit. Choose a smaller archive.";
    if (picked.zip) {
      const file = picked.files[0];
      if (file.size > MAX_ZIP_BYTES) throw new Error(tooLarge);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length > MAX_ZIP_BYTES) throw new Error(tooLarge);
      return { zip: bytes, entries: [] };
    }
    let total = 0;
    const entries = picked.files.map((file): PickEntry & { read: boolean } => {
      const path = stripRootPath(file.path, file.name);
      const read = isRead(path, file.size) && total + file.size <= MAX_READ_BYTES;
      if (read) total += file.size;
      return { path, size: file.size, read };
    });
    await eachFile(picked.files, async (file, index) => {
      const entry = entries[index];
      if (!entry.read) return;
      try {
        entry.bytes = new Uint8Array(await file.arrayBuffer());
      } catch {
        entry.skip = "unreadable";
      }
    });
    return { entries };
  }

  /** The same reading serves the suggestions and every preview; a run reads again. */
  async function contents(source: string): Promise<Contents> {
    if (reading?.source !== source) reading = { source, contents: await read(source) };
    return reading.contents;
  }

  function manifestFor(source: string, destination: string, from: Contents, choices?: Choices) {
    return buildManifest(source, from.zip ? "zip" : "folder", destination, from.entries, from.zip, choices);
  }

  function refuse(status: number, json: unknown): void {
    if (status === 0) return;
    const message = (json as { message?: string })?.message;
    throw new Error(message && typeof message === "string" ? message : "The import could not be completed.");
  }

  return {
    sourceNeedsPicker: true,
    destinationKind: "vault",
    async pickSource() {
      const picked = await (deps.pick ?? domPicker())(false);
      if (!picked) return null;
      if (picked.zip) throw new Error("Choose a folder, not a ZIP file.");
      sources.set(picked.label, picked);
      reading = null;
      return picked.label;
    },
    async pickZip() {
      const picked = await (deps.pick ?? domPicker())(true);
      if (!picked) return null;
      sources.set(picked.label, picked);
      reading = null;
      return picked.label;
    },
    async suggest(source: string, destination: string) {
      const target = targetName(destination);
      const { manifest, blob } = manifestFor(source, target, await contents(source));
      const [status, raw] = await callImport("pkm_import_suggest", [manifest, blob]);
      const { json } = unpackResult(raw);
      refuse(status, json);
      return json as Suggested;
    },
    async preview(source: string, destination: string, choices?: Choices) {
      const target = targetName(destination);
      const { manifest, blob } = manifestFor(source, target, await contents(source), choices);
      const [status, raw] = await callImport("pkm_import_preview", [manifest, blob]);
      const { json } = unpackResult(raw);
      refuse(status, json);
      const result = json as Preview;
      if (result.plan) plans.set(`${source}|${target}`, result.plan);
      return result;
    },
    async run(source: string, destination: string, onProgress?: (done: number, total: number) => void) {
      const target = targetName(destination);
      const expected = plans.get(`${source}|${target}`);
      if (!expected) throw new Error("Preview the source again before running the import.");
      // Read again: what changed since the preview makes the plan stale.
      const { manifest, blob } = manifestFor(source, target, await read(source), expected.choices);
      const [status, raw] = await callImport("pkm_import_prepare", [
        manifest, blob, encoder.encode(JSON.stringify(expected)),
      ]);
      const prepared = unpackResult(raw);
      refuse(status, prepared.json);
      const { plan, files } = prepared.json as {
        plan: Plan;
        files: { source: string; destination: string; kind: string; bytes_offset: number | null; bytes_len: number | null }[];
      };

      const reason = deps.opfsUnavailable ? deps.opfsUnavailable() : (await import("./storage.ts")).opfsUnavailableReason();
      const kind = chooseStoreKind(reason);
      const id = deps.newId ? deps.newId() : (await import("./vaults.ts")).newId();
      const location = `notes-${id}`;
      const opened = deps.openStore
        ? await deps.openStore(core, kind, location)
        : await defaultStore(core, kind, location);
      const store = opened.store;
      // A store name is a fresh random id, but never trust that it is empty:
      // writing into an occupied store could replace notes the user already
      // has. Refuse before the first write, and leave that store untouched.
      if ((await store.list?.() ?? []).length > 0) {
        throw new Error("This notebook's storage is not empty. Nothing was written.");
      }

      const failures: Skip[] = [];
      const picked = new Map(sources.get(source)?.files.map((file) => [stripRootPath(file.path, file.name), file]));
      let done = 0;
      await eachFile(files, async (file) => {
        if (done++ % 50 === 0) onProgress?.(done, files.length);
        let bytes: Uint8Array;
        if (file.bytes_offset !== null && file.bytes_offset !== undefined) {
          bytes = prepared.bytes.slice(file.bytes_offset, file.bytes_offset + (file.bytes_len ?? 0));
        } else {
          const original = picked.get(file.source);
          try {
            if (!original) throw new Error("source file is no longer available");
            bytes = new Uint8Array(await original.arrayBuffer());
          } catch (error) {
            failures.push({ path: file.destination, reason: `write failed: ${messageOf(error)}` });
            return;
          }
        }
        try {
          await store.writeIf(file.destination, bytes, null);
        } catch (error) {
          failures.push({ path: file.destination, reason: `write failed: ${messageOf(error)}` });
        }
      });
      failures.sort((a, b) => (a.path < b.path ? -1 : 1));
      onProgress?.(files.length, files.length);

      const [reportStatus, reportRaw] = await callImport("pkm_import_report", [
        encoder.encode(JSON.stringify(plan)),
        encoder.encode(JSON.stringify(failures)),
      ]);
      const reported = unpackResult(reportRaw);
      refuse(reportStatus, reported.json);
      const outcome = reported.json as RunResult;
      try {
        if (plan.objects && outcome.changes_text) {
          await store.writeIf(plan.objects.changes_path, encoder.encode(outcome.changes_text), null);
        }
        await store.writeIf(outcome.report_path, encoder.encode(outcome.report_text), null);
      } catch {
        throw new Error("Could not write the import report. The new notebook was not added.");
      }

      const profile = { preset: "folders" as const, nesting: 1, structure: 2 };
      let vault: BrowserVault;
      try {
        vault = vaults.create(target, kind, profile, id);
      } catch (error) {
        const remove = deps.deleteStore ?? (async (k, loc) => (await import("./storage.ts")).deleteStore(k, loc));
        await remove(kind, location);
        throw new Error(`Could not add the new notebook: ${messageOf(error)}`);
      }
      if (deps.initializeHearth) deps.initializeHearth(id, false);
      else await (await import("../../../packages/ui/src/hearth-history.ts")).initializeHearthOnDevice(id, false);
      lastVault.set(target, vault);
      reading = null;
      return outcome;
    },
    async open(destination: string) {
      const vault = lastVault.get(destination);
      if (!vault) throw new Error("Open the imported notebook from the import that made it.");
      go(`?vault=${vault.id}`);
    },
  };
}
