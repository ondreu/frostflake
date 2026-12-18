// Browser ImportHost. The source is a page-memory token: picked File objects
// are read only at Preview/Run, never mutated, and nothing is written until
// a fresh plan has been checked against the preview. All external effects are
// injectable so the contract runs under `node --test` with a fake store.

import type { ImportHost, Plan, Preview, RunResult, Skip } from "../../../packages/ui/src/import-model.ts";
import type { Core } from "./core.ts";
import type { VaultList, BrowserVault } from "./vaults.ts";
import {
  buildManifest, chooseStoreKind, normalizeDestination, stripRootPath, unpackResult,
} from "./import-source.ts";

export type ImportCall = (
  name: "pkm_import_preview" | "pkm_import_prepare" | "pkm_import_report",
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
const NOTE = /\.(md|csv)$/i;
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

async function defaultCall(): Promise<ImportCall> {
  const loader = await (await import("./core.ts")).loadImport();
  return (name, inputs) => Promise.resolve(loader.call(name, inputs));
}

async function defaultStore(core: Core, kind: "opfs" | "indexeddb", location: string) {
  return (await import("./storage.ts")).openStore(core, kind, location);
}

async function defaultProfile(core: Core) {
  const { max } = await core.presets();
  return { preset: "folders" as const, nesting: Math.min(1, max), structure: Math.min(2, max) };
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

  async function callImport(name: Parameters<ImportCall>[0], inputs: Uint8Array[]) {
    const call = (deps.call ?? (await defaultCall())) as ImportCall;
    return call(name, inputs);
  }

  /// Read-only first pass: the pure planner decides the kept set from a
  /// metadata-only manifest, so no note is read just to be skipped later.
  async function keptSources(source: string, destination: string, picked: PickResult) {
    const entries = picked.files.map((file) => ({
      path: stripRootPath(file.path, file.name), size: file.size,
    }));
    const { manifest, blob } = buildManifest(source, "folder", destination, entries);
    const [status, raw] = await callImport("pkm_import_preview", [manifest, blob]);
    const { json } = unpackResult(raw);
    refuse(status, json);
    return new Set((json as Preview).plan?.files.map((file) => file.source) ?? []);
  }

  async function manifestFor(source: string, destination: string) {
    const picked = sources.get(source);
    if (!picked) throw new Error("Choose a folder or ZIP file again.");
    if (normalizeDestination(destination, vaults.list().map((vault) => vault.name)) !== destination) {
      throw new Error("That vault name is already used or is not a valid name. Choose another name.");
    }
    if (picked.zip) {
      const file = picked.files[0];
      if (file.size > MAX_ZIP_BYTES) {
        throw new Error("That ZIP is larger than the 200 MiB import limit. Choose a smaller archive.");
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.length > MAX_ZIP_BYTES) {
        throw new Error("That ZIP is larger than the 200 MiB import limit. Choose a smaller archive.");
      }
      return buildManifest(source, "zip", destination, [], bytes);
    }
    const entries: {
      path: string; size: number; bytes?: Uint8Array; skip?: string;
    }[] = [];
    const kept = await keptSources(source, destination, picked);
    for (const file of picked.files) {
      const path = stripRootPath(file.path, file.name);
      const isNote = NOTE.test(path);
      if (isNote && kept.has(path)) {
        try {
          entries.push({ path, size: file.size, bytes: new Uint8Array(await file.arrayBuffer()) });
        } catch {
          entries.push({ path, size: file.size, skip: "unreadable" });
        }
      } else {
        // Skipped paths and attachments stay metadata-only: the pure planner
        // names them from declared size and the browser reads them only when
        // `prepare` actually returns them.
        entries.push({ path, size: file.size });
      }
    }
    return buildManifest(source, "folder", destination, entries);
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
      return picked.label;
    },
    async pickZip() {
      const picked = await (deps.pick ?? domPicker())(true);
      if (!picked) return null;
      sources.set(picked.label, picked);
      return picked.label;
    },
    async preview(source: string, destination = "") {
      const target = normalizeDestination(destination, vaults.list().map((vault) => vault.name));
      if (!target) throw new Error("That vault name is already used or is not a valid name. Choose another name.");
      const { manifest, blob } = await manifestFor(source, target);
      const [status, raw] = await callImport("pkm_import_preview", [manifest, blob]);
      const { json } = unpackResult(raw);
      refuse(status, json);
      const result = json as Preview;
      if (result.plan) plans.set(`${source}|${target}`, result.plan);
      return result;
    },
    async run(source: string, destination: string) {
      const target = normalizeDestination(destination, vaults.list().map((vault) => vault.name));
      if (!target) throw new Error("That vault name is already used or is not a valid name. Choose another name.");
      const expected = plans.get(`${source}|${target}`);
      if (!expected) throw new Error("Preview the source again before running the import.");
      const { manifest, blob } = await manifestFor(source, target);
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

      const written: string[] = [];
      const skipped: Skip[] = [];
      const picked = sources.get(source);
      for (const file of files) {
        let bytes: Uint8Array;
        if (file.bytes_offset !== null && file.bytes_offset !== undefined) {
          bytes = prepared.bytes.slice(file.bytes_offset, file.bytes_offset + (file.bytes_len ?? 0));
        } else {
          const original = picked?.files.find((item) => stripRootPath(item.path, item.name) === file.source);
          if (!original) {
            skipped.push({ path: file.destination, reason: "write failed: source file is no longer available" });
            continue;
          }
          bytes = new Uint8Array(await original.arrayBuffer());
        }
        try {
          await store.writeIf(file.destination, bytes, null);
          written.push(file.destination);
        } catch (error) {
          skipped.push({ path: file.destination, reason: `write failed: ${messageOf(error)}` });
        }
      }

      const [reportStatus, reportRaw] = await callImport("pkm_import_report", [
        encoder.encode(JSON.stringify(plan)),
        encoder.encode(JSON.stringify(skipped)),
        encoder.encode(JSON.stringify(written)),
      ]);
      const reported = unpackResult(reportRaw);
      refuse(reportStatus, reported.json);
      const outcome = reported.json as RunResult;
      try {
        await store.writeIf(outcome.report_path, encoder.encode(outcome.report_text), null);
      } catch {
        throw new Error("Could not write the import report. The new vault was not added.");
      }

      const profile = await defaultProfile(core);
      let vault: BrowserVault;
      try {
        vault = vaults.create(target, kind, profile, id);
      } catch (error) {
        const remove = deps.deleteStore ?? (async (k, loc) => (await import("./storage.ts")).deleteStore(k, loc));
        await remove(kind, location);
        throw new Error(`Could not add the new vault: ${messageOf(error)}`);
      }
      if (deps.initializeHearth) deps.initializeHearth(id, false);
      else await (await import("../../../packages/ui/src/hearth-history.ts")).initializeHearthOnDevice(id, false);
      lastVault.set(target, vault);
      return outcome;
    },
    async open(destination: string) {
      const vault = lastVault.get(destination);
      if (!vault) throw new Error("Open the imported vault from the import that created it.");
      go(`?vault=${vault.id}`);
    },
  };
}
