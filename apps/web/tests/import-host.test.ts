// The browser host contract under `node --test`: a fake ABI adapter plays
// the wasm module, a memory store plays OPFS, and a real VaultList plays the
// localStorage list. No DOM, no real disk, no user data.
import assert from "node:assert/strict";
import test from "node:test";
import { webImportHost, type ImportCall, type PickResult } from "../src/import-host.ts";
import { VaultList } from "../src/vaults.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LIMIT = 10 * 1024 * 1024;

type Entry = { path: string; size: number; offset?: number | null; len?: number | null; skip?: string };

/// Test-only stand-in for the pure wasm planner: it decides the kept set from
/// declared sizes and names so the host's read behaviour is observable.
function keepDecisions(entries: Entry[]) {
  const kept: Entry[] = [];
  const skipped: { path: string; reason: string }[] = [];
  for (const entry of entries) {
    if (entry.skip) { skipped.push({ path: entry.path, reason: entry.skip }); continue; }
    const parts = entry.path.split("/");
    if (parts.some((part) => part.startsWith(".") || ["Thumbs.db", "desktop.ini"].includes(part))) {
      skipped.push({ path: entry.path, reason: "hidden_or_system" }); continue;
    }
    if (parts.length - 1 > 32) { skipped.push({ path: entry.path, reason: "too_deep" }); continue; }
    kept.push(entry);
  }
  return { kept, skipped };
}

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
  opfsReason?: string | null;
  collideStore?: "opfs" | "indexeddb";
  dom?: boolean;
};

function pack(json: unknown, blob = new Uint8Array(0)) {
  const text = encoder.encode(JSON.stringify(json));
  const out = new Uint8Array(4 + text.length + blob.length);
  new DataView(out.buffer).setUint32(0, text.length, true);
  out.set(text, 4);
  out.set(blob, 4 + text.length);
  return out;
}

function filesFrom(kept: Entry[]) {
  return kept.map((entry) => ({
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
      const text = `# Import report\n\n${skipped.map((s: { path: string; reason: string }) => `${s.path}: ${s.reason}`).join("\n")}`;
      return [0, pack({
        destination: plan.destination, notes_written: plan.files.length + 1, attachments_written: 0,
        skipped, report_path: plan.report_path, report_text: text,
        ...(plan.objects ? { changes_text: "From,To\n" } : {}),
      })];
    }
    const manifest = JSON.parse(decoder.decode(inputs[0]));
    const blob = inputs[1];
    const entries = manifest.entries as Entry[];
    const { kept, skipped } = keepDecisions(entries);
    const plan = {
      source: manifest.source, destination: manifest.destination,
      kind: entries.some((entry) => entry.path.startsWith(".obsidian/")) ? "obsidian_vault" : "plain_markdown",
      counts: { notes: entries.filter((e) => /\.md$/i.test(e.path)).length, attachments: 0, folders: 0, frontmatter: 0, links_resolved: 0, links_broken: 0, skipped: 0 },
      skipped, limits: [], broken_links: [], report_path: "_Import report.md",
      files: filesFrom(kept),
      ...(manifest.choices ? {
        choices: manifest.choices,
        objects: { types: [], plain_notes: 0, added: 0, links_updated: 0, notices: [], changes_path: "Tables/Import changes.csv" },
      } : {}),
    };
    if (name === "pkm_import_suggest") {
      return [0, pack({ probe: { source: manifest.source, kind: plan.kind, counts: plan.counts, skipped, limits: [] },
        suggestions: { types: [], undecided: [], notes: 1, plain: 1 } })];
    }
    if (name === "pkm_import_preview") {
      state.plans.set(`${manifest.source}|${manifest.destination}`, plan);
      return [0, pack({ probe: {
        source: manifest.source, kind: plan.kind, counts: plan.counts, skipped: plan.skipped, limits: [],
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
      pick: options.dom ? undefined : async () => picked,
      openStore: async () => ({ store }),
      deleteStore: async (kind, location) => { deleted.push(`${kind}:${location}`); },
      newId: () => "a".repeat(32),
      initializeHearth: () => {},
      opfsUnavailable: () => options.opfsReason ?? null,
    },
  );
  return { host, vaults, writes, deleted, store };
}

test("preview is read-only: no store writes and no listed vault", async () => {
  const f = fixture();
  await f.host.pickSource?.("");
  const result = await f.host.preview("MyVault", "Imported notes");
  assert.equal(result.plan?.destination, "Imported notes");
  assert.equal(f.writes.size, 0);
  assert.equal(f.vaults.list().length, 0);
});

test("run writes only into the new vault store, byte-exact, and lists it last", async () => {
  let vaultsDuringWrite = -1;
  const f = fixture({ onWrite: () => { vaultsDuringWrite = f.vaults.list().length; } });
  const source = await f.host.pickSource?.("");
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
  await f.host.pickSource?.("");
  await assert.rejects(() => f.host.preview("MyVault", "Notebook"), /already used/);
  assert.equal(f.writes.size, 0);
  assert.equal(f.vaults.list().length, 1);
});

test("a commit collision deletes only this run's new store", async () => {
  const collideStore = "opfs";
  const f = fixture({ onWrite: (path) => {
    if (path === "_Import report.md") {
      f.vaults.create("Imported notes", collideStore, { preset: "folders", nesting: 1, structure: 1 }, "b".repeat(32));
    }
  } });
  const source = await f.host.pickSource?.("");
  await f.host.preview(source!, "Imported notes");
  await assert.rejects(() => f.host.run(source!, "Imported notes"), /Could not add the new notebook/);
  assert.deepEqual(f.deleted, ["opfs:notes-" + "a".repeat(32)]);
});

test("a stale plan refuses before any write", async () => {
  const f = fixture({ stale: true });
  const source = await f.host.pickSource?.("");
  await f.host.preview(source!, "Imported notes");
  await assert.rejects(() => f.host.run(source!, "Imported notes"), /stale/);
  assert.equal(f.writes.size, 0);
  assert.equal(f.vaults.list().length, 0);
});

test("a per-file write failure is named in skipped and in the report", async () => {
  const f = fixture({ failWrite: (path) => path === "pic.png" });
  const source = await f.host.pickSource?.("");
  await f.host.preview(source!, "Imported notes");
  const run = await f.host.run(source!, "Imported notes");
  assert.ok(run.skipped.some((skip) => skip.path === "pic.png" && skip.reason.includes("write failed")));
  assert.match(run.report_text, /pic\.png: write failed/);
});

test("a report write failure throws plainly and leaves the vault unlisted", async () => {
  const f = fixture({ failWrite: (path) => path === "_Import report.md" });
  const source = await f.host.pickSource?.("");
  await f.host.preview(source!, "Imported notes");
  await assert.rejects(() => f.host.run(source!, "Imported notes"), /Could not write the import report/);
  assert.equal(f.vaults.list().length, 0);
});

test("an unsafe relative path is refused before the wasm call", async () => {
  const f = fixture({ pick: {
    label: "Bad", zip: false,
    files: [{ name: "escape.md", path: "Bad/../escape.md", size: 1, arrayBuffer: async () => encoder.encode("x").buffer }],
  } });
  await f.host.pickSource?.("");
  await assert.rejects(() => f.host.preview("Bad", "Imported notes"), /Unsafe source path/);
  assert.equal(f.writes.size, 0);
});

test("a missing source token gives a plain choose-again error", async () => {
  const f = fixture();
  await assert.rejects(() => f.host.preview("NotPicked", "Imported notes"), /Choose a folder or ZIP file again/);
  await f.host.pickZip?.("");
  await assert.rejects(() => f.host.preview("Missing", "Imported notes"), /Choose a folder or ZIP file again/);
});

function countedFile(path: string, size: number, text: string, reads: Map<string, number>) {
  return {
    name: path.split("/").pop() ?? path,
    path: "MyVault/" + path,
    size,
    arrayBuffer: async () => {
      reads.set(path, (reads.get(path) ?? 0) + 1);
      return encoder.encode(text).buffer;
    },
  };
}

/// Only text the planner needs is held in memory; the rest is copied file by file.
test("large notes and attachments are not read for a preview and are copied by the run", async () => {
  const reads = new Map<string, number>();
  const f = fixture({ pick: {
    label: "MyVault", zip: false,
    files: [
      countedFile("large.md", LIMIT + 1, "x", reads),
      countedFile("large.png", LIMIT + 1, "y", reads),
      countedFile("ok.md", 4, "# Ok", reads),
    ],
  } });
  const source = await f.host.pickSource?.("");
  await f.host.preview(source!, "Imported notes");
  assert.equal(reads.get("large.md") ?? 0, 0, "large note was read in preview");
  assert.equal(reads.get("large.png") ?? 0, 0, "large attachment was read in preview");
  await f.host.run(source!, "Imported notes");
  assert.equal(decoder.decode(f.writes.get("large.md")!), "x");
  assert.equal(decoder.decode(f.writes.get("large.png")!), "y");
});

test("suggestions and previews share one reading, and a run reads again", async () => {
  const reads = new Map<string, number>();
  const f = fixture({ pick: { label: "MyVault", zip: false, files: [countedFile("Note.md", 6, "# Note", reads)] } });
  const source = await f.host.pickSource?.("");
  await f.host.suggest(source!, "Imported notes");
  await f.host.preview(source!, "Imported notes", { types: [] });
  await f.host.preview(source!, "Imported notes", { types: [] });
  assert.equal(reads.get("Note.md"), 1);
  await f.host.run(source!, "Imported notes");
  assert.equal(reads.get("Note.md"), 2, "a change after the preview must be seen");
});

test("a run keeps the previewed choices and writes the table of changes before the report", async () => {
  const order: string[] = [];
  const f = fixture({ onWrite: (path) => order.push(path) });
  const source = await f.host.pickSource?.("");
  const choices = { types: [{ name: "Book", from: [{ suggestion: "Book" }] }] };
  const preview = await f.host.preview(source!, "Imported notes", choices);
  assert.deepEqual(preview.plan?.choices, choices);
  const progress: number[] = [];
  await f.host.run(source!, "Imported notes", (done, total) => progress.push(done / total));
  assert.deepEqual(order.slice(-2), ["Tables/Import changes.csv", "_Import report.md"]);
  assert.equal(progress.at(-1), 1);
});

test("a taken name is refused before any note is read", async () => {
  const reads = new Map<string, number>();
  const f = fixture({ pick: { label: "MyVault", zip: false, files: [countedFile("Note.md", 6, "# Note", reads)] } });
  f.vaults.create("Notebook", "opfs", { preset: "folders", nesting: 1, structure: 1 });
  const source = await f.host.pickSource?.("");
  await assert.rejects(() => f.host.suggest(source!, "Notebook"), /already used/);
  assert.equal(reads.size, 0);
});

test("hidden picked files are skipped in preview and run and still detect obsidian", async () => {
  const f = fixture({ pick: { label: "MyVault", zip: false, files: [
    countedFile(".obsidian/app.json", 4, "{}", new Map()),
    countedFile(".git/HEAD", 4, "ref", new Map()),
    countedFile("Note.md", 6, "# Note", new Map()),
  ] } });
  const source = await f.host.pickSource?.("");
  const preview = await f.host.preview(source!, "Imported notes");
  assert.equal(preview.probe.kind, "obsidian_vault");
  for (const path of [".obsidian/app.json", ".git/HEAD"]) {
    assert.ok(preview.plan?.skipped.some((skip) => skip.path === path && skip.reason === "hidden_or_system"));
    assert.ok(!preview.plan?.files.some((file) => file.source === path));
  }
  await f.host.run(source!, "Imported notes");
  assert.equal(f.writes.has(".obsidian/app.json"), false);
  assert.equal(f.writes.has(".git/HEAD"), false);
});

test("a cancelled picker resolves null and removes the hidden input", async () => {
  const global = globalThis as unknown as { document?: unknown };
  const previous = global.document;
  const listeners = new Map<string, (() => void)[]>();
  let removed = false;
  let clicked = false;
  const input = {
    type: "", multiple: false, accept: "", style: { display: "" }, files: [] as unknown,
    setAttribute: () => {},
    addEventListener: (name: string, fn: () => void) => {
      listeners.set(name, [...(listeners.get(name) ?? []), fn]);
    },
    remove: () => { removed = true; },
    click: () => { clicked = true; },
  };
  global.document = { createElement: () => input, body: { appendChild: () => {} } };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const f = fixture({ dom: true, pick: null });
    const pending = f.host.pickSource?.("") ?? Promise.resolve(null);
    assert.equal(clicked, true);
    for (const fn of listeners.get("cancel") ?? []) fn();
    const result = await Promise.race([
      pending,
      new Promise<null>((_, reject) => {
        timer = setTimeout(() => reject(new Error("picker did not resolve on cancel")), 400);
      }),
    ]);
    assert.equal(result, null);
    assert.equal(removed, true);
  } finally {
    if (timer) clearTimeout(timer);
    global.document = previous;
  }
});

test("OPFS unavailable selects indexeddb and cleanup deletes that store on collision", async () => {
  const f = fixture({
    opfsReason: "OPFS is not available",
    collideStore: "indexeddb",
    onWrite: (path) => {
      if (path === "_Import report.md") {
        f.vaults.create("Imported notes", "indexeddb", { preset: "folders", nesting: 1, structure: 1 }, "b".repeat(32));
      }
    },
  });
  const source = await f.host.pickSource?.("");
  await f.host.preview(source!, "Imported notes");
  await assert.rejects(() => f.host.run(source!, "Imported notes"), /Could not add the new notebook/);
  assert.equal(f.vaults.list().find((vault) => vault.name === "Imported notes")?.store, "indexeddb");
  assert.deepEqual(f.deleted, ["indexeddb:notes-" + "a".repeat(32)]);
});
