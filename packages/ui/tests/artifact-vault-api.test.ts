import assert from "node:assert/strict";
import { test } from "node:test";
import type { DailySettings, NoteHost, Patch, Snapshot } from "../src/host.ts";
import {
  parseVaultManifest, queryCsvRows, queryDailyProperties, scopeDigest, setDailyProperty, upsertCsvRow,
} from "../src/artifact-vault-api.ts";

const settings: DailySettings = {
  folder: "Daily", format: "YYYY-MM-DD", template: "Templates/Daily.md", carryOver: false,
};
const manifestSource = `<!doctype html><meta charset="utf-8">
<script type="application/frostflake-manifest+json">{"version":1,"capabilities":[{"name":"vault:query:daily-properties","scope":{"type":"daily-notes","keys":["run:read"],"maxDays":400}},{"name":"vault:action:set-daily-property","scope":{"type":"daily-notes","keys":["run:read"],"maxDays":400}}]}</script>
<main>Habits</main><script>void 0</script>`;

const BODY = "---\ntitle: Keep\n---\n\nBody bytes.\n";
const EDITED = "---\ntitle: Keep\nrun:read: true\n---\n\nBody bytes.\n";
const patch: Patch = { startByte: Buffer.byteLength("---\ntitle: Keep\n"), endByte: Buffer.byteLength("---\ntitle: Keep\n"), replacement: "run:read: true\n" };

type HostState = { reads: string[]; edits: unknown[]; creates: string[]; blockEdits: unknown[]; stale?: boolean };
function fakeHost(state: HostState, sources: Record<string, string> = {}): NoteHost {
  const readNote = async (path: string): Promise<Snapshot> => {
    state.reads.push(path);
    return { path, source: sources[path] ?? BODY, revision: "rev-1" };
  };
  return {
    readNote,
    listDailyNotes: async () => ({ notes: [
      { date: "2026-12-14", path: "Daily/2026-12-14.md" },
      { date: "2026-12-13", path: "Daily/2026-12-13.md" },
    ] }),
    listPaths: async () => ["Daily/2026-12-14.md", "Daily/2026-12-13.md", "Notes/other.md"],
    properties: async (source: string) => {
      const rows: [string, string | number | boolean][] = [];
      for (const line of source.split("\n")) {
        const match = /^([\w:-]+): (true|false|-?\d+|.*)$/.exec(line);
        if (!match) continue;
        const raw = match[2];
        rows.push([match[1], raw === "true" ? true : raw === "false" ? false : /^-?\d+$/.test(raw) ? Number(raw) : raw]);
      }
      return { present: true, properties: rows, error: null };
    },
    planPropertyEdit: async () => patch,
    editNote: async (request: { path: string; revision: string }) => {
      state.edits.push(request);
      if (state.stale || request.revision !== "rev-1") throw { kind: "failed", code: "conflict", message: "Note changed." };
      const source = sources[request.path] ?? BODY;
      const bytes = Buffer.from(source);
      const next = Buffer.concat([bytes.subarray(0, patch.startByte), Buffer.from(patch.replacement), bytes.subarray(patch.endByte)]).toString("utf8");
      sources[request.path] = next;
      return { path: request.path, source: next, revision: "rev-2" };
    },
    dailyNote: async (date: string) => {
      state.creates.push(date);
      sources[`Daily/${date}.md`] = BODY;
      return { path: `Daily/${date}.md`, created: true };
    },
    objectTypes: async () => ({ version: 1, types: [{ name: "Habit", icon: "check", folder: "Daily", file_name: "{{date}}", template: "", base: "", properties: [
      { key: "run:read", name: "Read", kind: "checkbox" as const },
    ], view: { kind: "table" as const, columns: [], sort: [] } }] }),
    capabilities: async () => ({ write: true, batch: true, recover: true, search: true }),
  } as unknown as NoteHost;
}
const fresh = () => ({ reads: [], edits: [], creates: [], blockEdits: [] } as HostState);

test("manifest declares only bounded vault capabilities", () => {
  const parsed = parseVaultManifest(manifestSource);
  assert.deepEqual(parsed?.capabilities.map((item) => item.name), ["vault:query:daily-properties", "vault:action:set-daily-property"]);
  assert.deepEqual(parsed?.capabilities[0].scope.keys, ["run:read"]);
  assert.equal(parsed?.capabilities[0].scope.maxDays, 400);
  assert.equal(parseVaultManifest(manifestSource.replaceAll('"maxDays":400', '"maxDays":401')), null);
  assert.equal(parseVaultManifest(manifestSource.replace("frostflake-manifest", "frostflake-other")), null);
  assert.equal(parseVaultManifest(manifestSource + manifestSource), null);
});

test("scope digest changes when declared keys change", async () => {
  const a = await scopeDigest(parseVaultManifest(manifestSource)!);
  const b = await scopeDigest(parseVaultManifest(manifestSource.replaceAll("run:read", "run:write"))!);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, b);
});

test("daily property query returns only declared keys in the date range", async () => {
  const state = fresh();
  const host = fakeHost(state, { "Daily/2026-12-13.md": "---\nrun:read: true\nsecret: yes\n---\n\nBody bytes.\n" });
  const result = await queryDailyProperties(host, parseVaultManifest(manifestSource)!, {
    from: "2026-12-13", to: "2026-12-14", keys: ["run:read"],
  }, settings);
  assert.deepEqual(result, {
    "2026-12-13": { "run:read": true },
    "2026-12-14": {},
  });
});

test("daily property query refuses an undeclared key before reading notes", async () => {
  const state = fresh();
  await assert.rejects(queryDailyProperties(fakeHost(state), parseVaultManifest(manifestSource)!, {
    from: "2026-12-13", to: "2026-12-14", keys: ["secret"],
  }, settings), /not declared/);
  assert.deepEqual(state.reads, []);
});

test("daily property query refuses a path outside the daily-notes scope", async () => {
  const state = fresh();
  const host = fakeHost(state);
  host.listDailyNotes = async () => ({ notes: [{ date: "2026-12-14", path: "Notes/other.md" }] });
  await assert.rejects(queryDailyProperties(host, parseVaultManifest(manifestSource)!, {
    from: "2026-12-14", to: "2026-12-14",
  }, settings), /outside the daily-notes scope/);
  assert.deepEqual(state.reads, []);
});

test("daily property query refuses a range longer than 400 days", async () => {
  const state = fresh();
  await assert.rejects(queryDailyProperties(fakeHost(state), parseVaultManifest(manifestSource)!, {
    from: "2026-01-01", to: "2027-02-06",
  }, settings), /400 days/);
  assert.deepEqual(state.reads, []);
});

test("setting a daily property creates the day's note, preserves other bytes and offers undo", async () => {
  const state = fresh();
  const sources = { "Daily/2026-12-12.md": BODY };
  const result = await setDailyProperty(fakeHost(state, sources), parseVaultManifest(manifestSource)!, {
    day: "2026-12-12", key: "run:read", value: true,
  }, settings);
  assert.deepEqual(state.creates, ["2026-12-12"]);
  assert.equal(result.created, true);
  assert.equal(sources["Daily/2026-12-12.md"], EDITED);
  assert.equal(state.edits.length, 1);
  assert.equal(result.undoAvailable, true);
});

test("setting a daily property refuses an undeclared key or a wrong typed value without writing", async () => {
  const state = fresh();
  const manifest = parseVaultManifest(manifestSource)!;
  await assert.rejects(setDailyProperty(fakeHost(state), manifest, {
    day: "2026-12-14", key: "secret", value: true,
  }, settings), /not declared/);
  await assert.rejects(setDailyProperty(fakeHost(state), manifest, {
    day: "2026-12-14", key: "run:read", value: "true",
  }, settings), /checkbox/);
  assert.deepEqual(state.edits, []);
});

test("setting a daily property refuses a stale revision without writing bytes", async () => {
  const state = fresh();
  state.stale = true;
  const sources = { "Daily/2026-12-14.md": BODY };
  await assert.rejects(setDailyProperty(fakeHost(state, sources), parseVaultManifest(manifestSource)!, {
    day: "2026-12-14", key: "run:read", value: true,
  }, settings), (error) => (error as { code?: string }).code === "conflict");
  assert.equal(sources["Daily/2026-12-14.md"], BODY);
  assert.equal(state.edits.length, 1);
});

const csvManifestSource = `<!doctype html><meta charset="utf-8">
<script type="application/frostflake-manifest+json">{"version":1,"capabilities":[{"name":"vault:query:csv-rows","scope":{"type":"csv-file","path":"Attachments/habits.csv","columns":["date","run:read","note"],"keyColumn":"date","maxDays":400}},{"name":"vault:action:upsert-csv-row","scope":{"type":"csv-file","path":"Attachments/habits.csv","columns":["date","run:read","note"],"keyColumn":"date","maxDays":400}}]}</script>
<main>Habits</main><script>void 0</script>`;
const CSV_HEADER = "date,run:read,note\n";
const CSV = CSV_HEADER + '2026-12-14,false,"keep, comma"\n2026-12-13,false,other\n';
const csvManifest = () => parseVaultManifest(csvManifestSource)!;

function csvHost(state: HostState, sources: Record<string, string> = {}): NoteHost {
  const path = "Attachments/habits.csv";
  const base = fakeHost(state, sources);
  return {
    ...base,
    listDailyNotes: async () => ({ notes: [] }),
    listPaths: async () => [path, "Notes/other.md"],
    readNote: async () => {
      state.reads.push(path);
      return { path, source: sources[path] ?? CSV, revision: "rev-1" };
    },
    sheet: async (source: string) => {
      const rows = source.trimEnd().split("\n").map((line) => {
        const out: string[] = [];
        let cell = "", quoted = false;
        for (let i = 0; i < line.length; i++) {
          const char = line[i];
          if (char === '"') {
            if (quoted && line[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted;
          } else if (char === "," && !quoted) { out.push(cell); cell = ""; } else cell += char;
        }
        out.push(cell);
        return out;
      });
      return { delimiter: ",", rows };
    },
    planCsvBlockEdit: async (source: string, _index: number, edit: { op: string; row: number; values?: string[] }) => {
      state.blockEdits.push(edit);
      if (edit.op !== "insert_row") throw new Error("Only insert_row is expected here.");
      const prefix = "```csv\n".length;
      const close = source.lastIndexOf("```\n");
      const body = source.slice(prefix, close);
      const start = prefix + Buffer.byteLength(body);
      const values = (edit.values ?? []).map((value) => /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
      return { startByte: start, endByte: start, replacement: values.join(",") + "\n" };
    },
    planCellEdit: async (source: string, row: number, column: number, value: string) => {
      const lines = source.split("\n");
      const fields = lines[row].split(",");
      const startByte = Buffer.byteLength(lines.slice(0, row).join("\n") + (row ? "\n" : "") + fields.slice(0, column).join(",") + (column ? "," : ""));
      const old = fields[column];
      return { startByte, endByte: startByte + Buffer.byteLength(old), replacement: value };
    },
    editNote: async (request: { path: string; revision: string; patches: Patch[] }) => {
      state.edits.push(request);
      if (state.stale || request.revision !== "rev-1") throw { kind: "failed", code: "conflict", message: "File changed." };
      let next = sources[path] ?? CSV;
      for (const edit of [...request.patches].sort((a, b) => b.startByte - a.startByte)) {
        const bytes = Buffer.from(next);
        next = Buffer.concat([bytes.subarray(0, edit.startByte), Buffer.from(edit.replacement), bytes.subarray(edit.endByte)]).toString("utf8");
      }
      sources[path] = next;
      return { path, source: next, revision: "rev-2" };
    },
  } as unknown as NoteHost;
}

test("CSV manifest declares a fixed path and declared columns", async () => {
  const parsed = csvManifest();
  assert.deepEqual(parsed.capabilities.map((item) => item.name), ["vault:query:csv-rows", "vault:action:upsert-csv-row"]);
  assert.deepEqual(parsed.capabilities[0].scope.columns, ["date", "run:read", "note"]);
  assert.equal(parsed.capabilities[0].scope.path, "Attachments/habits.csv");
  assert.notEqual(await scopeDigest(parsed), await scopeDigest(parseVaultManifest(csvManifestSource.replaceAll("habits.csv", "other.csv"))!));
  assert.equal(parseVaultManifest(csvManifestSource.replace('"columns":["date","run:read","note"]', '"columns":[]')), null);
});

test("CSV query returns only declared columns and keyed rows in range", async () => {
  const state = fresh();
  const result = await queryCsvRows(csvHost(state), csvManifest(), { from: "2026-12-13", to: "2026-12-14" });
  assert.deepEqual(result, { "2026-12-14": { "run:read": "false", note: "keep, comma" },
    "2026-12-13": { "run:read": "false", note: "other" } });
});

test("CSV query refuses an undeclared column before reading the file", async () => {
  const state = fresh();
  await assert.rejects(queryCsvRows(csvHost(state), csvManifest(), { columns: ["secret"] }), /not declared/);
  assert.deepEqual(state.reads, []);
});

test("CSV query refuses a path outside the attachments folder", async () => {
  const state = fresh();
  const manifest = parseVaultManifest(csvManifestSource.replaceAll("Attachments/habits.csv", "Notes/habits.csv"))!;
  await assert.rejects(queryCsvRows(csvHost(state), manifest, {}), /outside the attachments|not in the vault/);
  assert.deepEqual(state.reads, []);
});

test("CSV upsert edits one cell and preserves the header and every other byte", async () => {
  const state = fresh();
  const sources = { "Attachments/habits.csv": CSV };
  const result = await upsertCsvRow(csvHost(state, sources), csvManifest(), {
    key: "2026-12-14", cells: { "run:read": "true" },
  });
  assert.equal(result.created, false);
  assert.equal(sources["Attachments/habits.csv"], CSV_HEADER + '2026-12-14,true,"keep, comma"\n2026-12-13,false,other\n');
  assert.equal(state.edits.length, 1);
});

test("CSV upsert appends a new RFC 4180 quoted row for a new key", async () => {
  const state = fresh();
  const sources = { "Attachments/habits.csv": CSV };
  await upsertCsvRow(csvHost(state, sources), csvManifest(), {
    key: "2026-12-15", cells: { "run:read": "true", note: 'read, "today"' },
  });
  assert.equal(sources["Attachments/habits.csv"], CSV + '2026-12-15,true,"read, ""today"""\n');
});

test("CSV upsert refuses undeclared columns and stale revisions without writing", async () => {
  const state = fresh();
  const sources = { "Attachments/habits.csv": CSV };
  const host = csvHost(state, sources);
  await assert.rejects(upsertCsvRow(host, csvManifest(), { key: "2026-12-14", cells: { secret: "x" } }), /not declared/);
  state.stale = true;
  await assert.rejects(upsertCsvRow(host, csvManifest(), { key: "2026-12-14", cells: { "run:read": "true" } }), (error) => (error as { code?: string }).code === "conflict");
  assert.equal(sources["Attachments/habits.csv"], CSV);
});

test("CSV upsert of several cells patches in header order and keeps exact bytes", async () => {
  const state = fresh();
  const simple = "date,run:read,note\n2026-12-14,false,plain\n";
  const sources = { "Attachments/habits.csv": simple };
  await upsertCsvRow(csvHost(state, sources), csvManifest(), {
    key: "2026-12-14", cells: { note: "later text", "run:read": "true" },
  });
  assert.equal(sources["Attachments/habits.csv"], "date,run:read,note\n2026-12-14,true,later text\n");
});

test("new CSV rows are written by the core CSV planner, not a second writer", async () => {
  const state = fresh();
  const sources = { "Attachments/habits.csv": CSV };
  await upsertCsvRow(csvHost(state, sources), csvManifest(), {
    key: "2026-12-15", cells: { "run:read": "true", note: 'read, "today"' },
  });
  assert.equal(state.blockEdits.length, 1);
  assert.equal((state.blockEdits[0] as { op: string }).op, "insert_row");
  assert.equal(sources["Attachments/habits.csv"], CSV + '2026-12-15,true,"read, ""today"""\n');
});
