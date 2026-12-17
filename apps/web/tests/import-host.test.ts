// The browser host contract under `node --test`: a fake ABI adapter plays
// the wasm module, a memory store plays OPFS, and a real VaultList plays the
// localStorage list. No DOM, no real disk, no user data.
import assert from "node:assert/strict";
import test from "node:test";
import { webImportHost, type ImportCall, type PickResult } from "../src/import-host.ts";
import { VaultList } from "../src/vaults.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
}

type FixtureOptions = {
  pick?: PickResult | null;
  failWrite?: (path: string) => boolean;
  onWrite?: (path: string) => void;
  stale?: boolean;
};

function pack(json: unknown, blob = new Uint8Array(0)) {
  const text = encoder.encode(JSON.stringify(json));
  const out = new Uint8Array(4 + text.length + blob.length);
  new DataView(out.buffer).setUint32(0, text.length, true);
  out.set(text, 4);
  out.set(blob, 4 + text.length);
  return out;
}

function filesFrom(manifest: { entries: { path: string; size: number; offset?: number | null; len?: number | null; skip?: string }[] }, blob: Uint8Array) {
  return manifest.entries.filter((entry) => !entry.skip).map((entry) => ({
    source: entry.path,
    destination: entry.path,
    kind: /\.(md|csv)$/i.test(entry.path) ? "note" : "attachment",
    bytes_offset: entry.offset ?? null,
    bytes_len: entry.len ?? null,
  }));
}

function fakeCall(options: FixtureOptions, state: { plans: Map<string, unknown> }): ImportCall {
  return async (name, inputs) => {
    if (name === "pkm_import_report") {
      const plan = JSON.parse(decoder.decode(inputs[0]));
      const skipped = JSON.parse(decoder.decode(inputs[1]));
      const written = JSON.parse(decoder.decode(inputs[2]));
      const text = `# Import report\n\n${written.join("\n")}\n${skipped.map((s: { path: string; reason: string }) => `${s.path}: ${s.reason}`).join("\n")}`;
      return [0, pack({
        destination: plan.destination, notes_written: written.length + 1, attachments_written: 0,
        skipped, report_path: plan.report_path, report_text: text,
      })];
    }
    const manifest = JSON.parse(decoder.decode(inputs[0]));
    const blob = inputs[1];
    const entries = manifest.entries as { path: string; size: number; offset?: number | null; len?: number | null; skip?: string }[];
    const plan = {
      source: manifest.source, destination: manifest.destination, kind: "plain_markdown",
      counts: { notes: entries.filter((e) => /\.md$/i.test(e.path)).length, attachments: 0, folders: 0, frontmatter: 0, links_resolved: 0, links_broken: 0, skipped: 0 },
      skipped: [], limits: [], broken_links: [], report_path: "_Import report.md",
      files: filesFrom({ entries }, blob),
    };
    if (name === "pkm_import_preview") {
      state.plans.set(`${manifest.source}|${manifest.destination}`, plan);
      return [0, pack({ probe: {
        source: manifest.source, kind: plan.kind, counts: plan.counts, skipped: [], limits: [],
      }, plan })];
    }
    const expected = JSON.parse(decoder.decode(inputs[2]));
    if (options.stale || JSON.stringify(expected.files) !== JSON.stringify(plan.files)) {
      return [5, pack({ error: "refused", message: "the plan is stale: probe the source again" })];
    }
    const slices: Uint8Array[] = [];
    let total = 0;
    for (const file of plan.files) {
      if (file.bytes_offset !== null) {
        const part = blob.subarray(file.bytes_offset, file.bytes_offset + (file.bytes_len ?? 0));
        slices.push(part);
        total += part.length;
      }
    }
    const json = encoder.encode(JSON.stringify({ plan, files: plan.files }));
    const out = new Uint8Array(4 + json.length + total);
    new DataView(out.buffer).setUint32(0, json.length, true);
    out.set(json, 4);
    let at = 4 + json.length;
    for (const part of slices) { out.set(part, at); at += part.length; }
    return [0, out];
  };
}

function fixture(options: FixtureOptions = {}) {
  const storage = new MemoryStorage();
  const vaults = new VaultList(storage);
  const writes = new Map<string, Uint8Array>();
  const deleted: string[] = [];
  const state = { plans: new Map<string, unknown>() };
  const store = {
    async writeIf(path: string, bytes: Uint8Array, _expected: string | null) {
      if (options.failWrite?.(path)) throw new Error("disk full");
      options.onWrite?.(path);
      writes.set(path, bytes.slice());
    },
  };
  const picked: PickResult = options.pick === undefined ? {
    label: "MyVault",
    zip: false,
    files: [
      { name: "Note.md", path: "MyVault/Note.md", size: 6, arrayBuffer: async () => encoder.encode("# Note").buffer },
      { name: "pic.png", path: "MyVault/pic.png", size: 3, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer },
    ],
  } : options.pick!;
  const host = webImportHost(
    { presets: async () => ({ presets: [], max: 2 }) } as never,
    vaults,
    () => {},
    {
      call: fakeCall(options, state),
      pick: async () => picked,
      openStore: async () => ({ store }),
      deleteStore: async (_kind, location) => { deleted.push(location); },
      newId: () => "a".repeat(32),
      initializeHearth: () => {},
      opfsUnavailable: () => null,
    },
  );
  return { host, vaults, writes, deleted, store };
}

test("preview is read-only: no store writes and no listed vault", async () => {
  const f = fixture();
  await f.host.pickSource?.();
  const result = await f.host.preview("MyVault", "Imported notes");
  assert.equal(result.plan?.destination, "Imported notes");
  assert.equal(f.writes.size, 0);
  assert.equal(f.vaults.list().length, 0);
});

test("run writes only into the new vault store, byte-exact, and lists it last", async () => {
  let vaultsDuringWrite = -1;
  const f = fixture({ onWrite: () => { vaultsDuringWrite = f.vaults.list().length; } });
  const source = await f.host.pickSource?.();
  await f.host.preview(source!, "Imported notes");
  const run = await f.host.run(source!, "Imported notes");
  assert.equal(vaultsDuringWrite, 0);
  assert.equal(f.vaults.list().length, 1);
  assert.equal(f.vaults.list()[0].location, `notes-${"a".repeat(32)}`);
  assert.deepEqual([...f.writes.get("Note.md")!], [...encoder.encode("# Note")]);
  assert.deepEqual([...f.writes.get("pic.png")!], [1, 2, 3]);
  assert.equal(decoder.decode(f.writes.get("_Import report.md")!), run.report_text);
  await f.host.open?.("Imported notes"); // no throw; navigation is injected
});

test("a taken vault name is refused before any write", async () => {
  const f = fixture();
  f.vaults.create("Notebook", "opfs", { preset: "folders", nesting: 1, structure: 1 });
  await f.host.pickSource?.();
  await assert.rejects(() => f.host.preview("MyVault", "Notebook"), /already used/);
  assert.equal(f.writes.size, 0);
  assert.equal(f.vaults.list().length, 1);
});

test("a commit collision deletes only this run's new store", async () => {
  const f = fixture({ onWrite: (path) => {
    if (path === "_Import report.md") {
      f.vaults.create("Imported notes", "opfs", { preset: "folders", nesting: 1, structure: 1 }, "b".repeat(32));
    }
  } });
  const source = await f.host.pickSource?.();
  await f.host.preview(source!, "Imported notes");
  await assert.rejects(() => f.host.run(source!, "Imported notes"), /Could not add the new vault/);
  assert.deepEqual(f.deleted, [`notes-${"a".repeat(32)}`]);
});

test("a stale plan refuses before any write", async () => {
  const f = fixture({ stale: true });
  const source = await f.host.pickSource?.();
  await f.host.preview(source!, "Imported notes");
  await assert.rejects(() => f.host.run(source!, "Imported notes"), /stale/);
  assert.equal(f.writes.size, 0);
  assert.equal(f.vaults.list().length, 0);
});

test("a per-file write failure is named in skipped and in the report", async () => {
  const f = fixture({ failWrite: (path) => path === "pic.png" });
  const source = await f.host.pickSource?.();
  await f.host.preview(source!, "Imported notes");
  const run = await f.host.run(source!, "Imported notes");
  assert.ok(run.skipped.some((skip) => skip.path === "pic.png" && skip.reason.includes("write failed")));
  assert.match(run.report_text, /pic\.png: write failed/);
});

test("a report write failure throws plainly and leaves the vault unlisted", async () => {
  const f = fixture({ failWrite: (path) => path === "_Import report.md" });
  const source = await f.host.pickSource?.();
  await f.host.preview(source!, "Imported notes");
  await assert.rejects(() => f.host.run(source!, "Imported notes"), /Could not write the import report/);
  assert.equal(f.vaults.list().length, 0);
});

test("an unsafe relative path is refused before the wasm call", async () => {
  const f = fixture({ pick: {
    label: "Bad", zip: false,
    files: [{ name: "escape.md", path: "Bad/../escape.md", size: 1, arrayBuffer: async () => encoder.encode("x").buffer }],
  } });
  await f.host.pickSource?.();
  await assert.rejects(() => f.host.preview("Bad", "Imported notes"), /Unsafe source path/);
  assert.equal(f.writes.size, 0);
});

test("a missing source token gives a plain choose-again error", async () => {
  const f = fixture();
  await assert.rejects(() => f.host.preview("NotPicked", "Imported notes"), /Choose a folder or ZIP file again/);
  await f.host.pickZip?.();
  await assert.rejects(() => f.host.preview("Missing", "Imported notes"), /Choose a folder or ZIP file again/);
});
