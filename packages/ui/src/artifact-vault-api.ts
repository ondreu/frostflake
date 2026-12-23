/**
 * Lazy artifact vault API. Loaded only by cards whose trusted source declares
 * a `application/frostflake-manifest+json` block. Host-only: guest code never
 * supplies a path, scope, byte range or manifest of its own.
 *
 * All writes go through the host's shared-core planners and the revision-checked
 * `editNote` path. The CSV row upsert is deliberately minimal: it reuses the
 * core CSV parser (`sheet`) and cell planner (`planCellEdit`), and only appends
 * one RFC 4180 row when the key is new. The `iris/csv-tables` row work is an
 * overlap to reuse later; see docs/design/artifact-vault-api.md.
 */
import { undoPatches } from "./history.ts";
import type { ArtifactCapability } from "./artifact-permissions.ts";
import type { DailySettings, Json, NoteHost, Patch } from "./host.ts";

export const VAULT_CAPABILITIES = [
  "vault:query:daily-properties", "vault:action:set-daily-property",
  "vault:query:csv-rows", "vault:action:upsert-csv-row",
] as const;
export type VaultCapability = (typeof VAULT_CAPABILITIES)[number];
export type VaultScope =
  | { type: "daily-notes"; keys: string[]; maxDays?: number }
  | { type: "csv-file"; path: string; columns: string[]; keyColumn: string; maxDays?: number };
export type VaultCapabilityDeclaration = { name: VaultCapability; scope: VaultScope };
export type VaultManifest = { version: 1; capabilities: VaultCapabilityDeclaration[] };

const MAX_MANIFEST_BYTES = 4_096;
const MAX_CAPABILITIES = 8;
const MAX_KEYS = 40;
export const VAULT_MAX_DAYS = 400;
const MAX_REPLY_BYTES = 64_000;
const KEY_RE = /^[A-Za-z][\w:.-]{0,99}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MANIFEST_TAG = /<script\b[^>]*\btype\s*=\s*["']application\/frostflake-manifest\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi;
const enc = new TextEncoder();
const bytes = (value: string) => enc.encode(value).length;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, allowed: string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));

export function isVaultCapability(capability: string): capability is VaultCapability {
  return (VAULT_CAPABILITIES as readonly string[]).includes(capability);
}

/** Parse a host-owned manifest. Any malformed or unknown declaration grants nothing. */
export function parseVaultManifest(source: string): VaultManifest | null {
  const tags = [...source.matchAll(MANIFEST_TAG)];
  if (tags.length !== 1 || bytes(tags[0][1]) > MAX_MANIFEST_BYTES) return null;
  let value: unknown;
  try { value = JSON.parse(tags[0][1]); } catch { return null; }
  if (!isRecord(value) || value.version !== 1 || !exactKeys(value, ["version", "capabilities"])) return null;
  if (!Array.isArray(value.capabilities) || !value.capabilities.length || value.capabilities.length > MAX_CAPABILITIES) return null;
  const seen = new Set<string>();
  const capabilities: VaultCapabilityDeclaration[] = [];
  for (const item of value.capabilities) {
    if (!isRecord(item) || !exactKeys(item, ["name", "scope"]) || typeof item.name !== "string" ||
      !isVaultCapability(item.name) || seen.has(item.name)) return null;
    seen.add(item.name);
    const scope = item.scope;
    if (!isRecord(scope)) return null;
    const maxDays = scope.maxDays;
    if (maxDays !== undefined && (!Number.isInteger(maxDays) || (maxDays as number) < 1 || (maxDays as number) > VAULT_MAX_DAYS)) return null;
    if (scope.type === "daily-notes") {
      if (!exactKeys(scope, ["type", "keys", "maxDays"]) || !Array.isArray(scope.keys) ||
        !scope.keys.length || scope.keys.length > MAX_KEYS) return null;
      const keys = scope.keys;
      if (!keys.every((key) => typeof key === "string" && KEY_RE.test(key)) || new Set(keys).size !== keys.length) return null;
      capabilities.push({ name: item.name, scope: { type: "daily-notes", keys: keys as string[], ...(maxDays === undefined ? {} : { maxDays: maxDays as number }) } });
      continue;
    }
    if (scope.type === "csv-file") {
      if (!exactKeys(scope, ["type", "path", "columns", "keyColumn", "maxDays"]) || typeof scope.path !== "string" ||
        typeof scope.keyColumn !== "string" || !Array.isArray(scope.columns) || !scope.columns.length || scope.columns.length > MAX_KEYS) return null;
      const columns = scope.columns;
      if (!columns.every((column) => typeof column === "string" && KEY_RE.test(column)) ||
        new Set(columns).size !== columns.length || !KEY_RE.test(scope.keyColumn) ||
        !columns.includes(scope.keyColumn) || !validCsvPath(scope.path)) return null;
      capabilities.push({ name: item.name, scope: { type: "csv-file", path: scope.path, columns: columns as string[],
        keyColumn: scope.keyColumn, ...(maxDays === undefined ? {} : { maxDays: maxDays as number }) } });
      continue;
    }
    return null;
  }
  return { version: 1, capabilities };
}

/** Binds a grant to exactly what the manifest declared. */
export async function scopeDigest(manifest: VaultManifest): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("Secure digests are unavailable.");
  const canonical = JSON.stringify(manifest.capabilities.map(({ name, scope }) => ({ name, scope }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", enc.encode(canonical));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function describeVaultManifest(manifest: VaultManifest) {
  const query = manifest.capabilities.find((item) => item.name === "vault:query:daily-properties" || item.name === "vault:query:csv-rows");
  const action = manifest.capabilities.find((item) => item.name === "vault:action:set-daily-property" || item.name === "vault:action:upsert-csv-row");
  if (!query || !action || query.scope.type !== action.scope.type) throw new Error("The artifact declares no complete storage target.");
  if (query.scope.type === "daily-notes" && action.scope.type === "daily-notes") {
    return { kind: "daily" as const, read: query.scope.keys, write: action.scope.keys,
      maxDays: Math.min(VAULT_MAX_DAYS, query.scope.maxDays ?? VAULT_MAX_DAYS, action.scope.maxDays ?? VAULT_MAX_DAYS) };
  }
  const readScope = query.scope, writeScope = action.scope;
  if (readScope.type === "csv-file" && writeScope.type === "csv-file" && readScope.path === writeScope.path) {
    const columns = readScope.columns.filter((column) => column !== readScope.keyColumn);
    return { kind: "csv" as const, read: columns, write: writeScope.columns.filter((column) => column !== writeScope.keyColumn),
      maxDays: Math.min(VAULT_MAX_DAYS, readScope.maxDays ?? VAULT_MAX_DAYS, writeScope.maxDays ?? VAULT_MAX_DAYS),
      path: readScope.path, keyColumn: readScope.keyColumn };
  }
  throw new Error("The artifact's read and write scopes disagree.");
}

function scopeOf(manifest: VaultManifest, capability: VaultCapability): VaultScope {
  const found = manifest.capabilities.find((item) => item.name === capability);
  if (!found) throw new Error(`Capability ${capability} is not declared in this artifact.`);
  return found.scope;
}
function checkArgs(args: unknown, allowed: string[]): Record<string, unknown> {
  if (!isRecord(args) || !exactKeys(args, allowed)) throw new Error("Invalid bridge arguments.");
  return args;
}
function date(value: unknown): string | null {
  if (typeof value !== "string" || !DATE_RE.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}
function localDate(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
function range(args: Record<string, unknown>, maxDays: number): { from: string; to: string; days: number } {
  const to = date(args.to) ?? localDate();
  const from = args.from === undefined ? localDate() : date(args.from);
  if (!from || args.from !== undefined && !date(args.from)) throw new Error("A valid YYYY-MM-DD date is required.");
  if (from > to) throw new Error("The date range is reversed.");
  const days = daysBetween(from, to) + 1;
  if (days < 1 || days > Math.min(VAULT_MAX_DAYS, maxDays)) throw new Error(`A date range of at most ${Math.min(VAULT_MAX_DAYS, maxDays)} days is allowed.`);
  return { from, to, days };
}
function visibleNotePath(path: string): boolean {
  return !!path && !path.startsWith("/") && !path.includes("\\") && /\.md$/i.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== ".." && !part.startsWith("."));
}
function validCsvPath(path: string): boolean {
  return !!path && !path.startsWith("/") && !path.includes("\\") && /\.csv$/i.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== ".." && !part.startsWith("."));
}
/** A vault with a rule of its own keeps its days anywhere; the host's list is the scope then. */
const ruledDaily = async (host: NoteHost): Promise<boolean> => !!(await host.vaultRules?.())?.daily;
function dailyPath(path: string, settings: DailySettings, ruled: boolean): boolean {
  if (ruled) return visibleNotePath(path);
  const folder = (settings.folder ?? "Daily").replace(/^\/+|\/+$/g, "");
  return visibleNotePath(path) && (folder ? path.startsWith(`${folder}/`) : !path.includes("/"));
}
function assertCsvScope(hostScope: Extract<VaultScope, { type: "csv-file" }>, paths: string[]): void {
  if (!paths.includes(hostScope.path) || !validCsvPath(hostScope.path) || !hostScope.path.startsWith("Attachments/")) {
    throw new Error("That file is outside the attachments scope.");
  }
}
function applyPatch(source: string, patch: Patch): string {
  const data = enc.encode(source);
  return new TextDecoder().decode(concatBytes(data.subarray(0, patch.startByte), enc.encode(patch.replacement), data.subarray(patch.endByte)));
}
function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}
async function declaredKind(host: NoteHost, key: string): Promise<string | undefined> {
  const types = await host.objectTypes?.();
  return types?.types.flatMap((type) => type.properties).find((property) => property.key === key)?.kind;
}
function valueMatchesKind(value: unknown, kind: string | undefined): boolean {
  if (!kind) return typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null;
  if (kind === "checkbox") return typeof value === "boolean";
  if (kind === "number") return typeof value === "number" && Number.isFinite(value);
  if (kind === "text") return typeof value === "string";
  if (kind === "date") return typeof value === "string" && !!date(value);
  return false;
}

/** Read declared daily-note properties only. Missing notes are omitted, never created. */
export async function queryDailyProperties(
  host: NoteHost, manifest: VaultManifest, args: unknown, settings: DailySettings,
): Promise<Record<string, Record<string, Json>>> {
  const scope = scopeOf(manifest, "vault:query:daily-properties");
  if (scope.type !== "daily-notes") throw new Error("This artifact declares no daily-note read scope.");
  const input = checkArgs(args, ["from", "to", "keys"]);
  const { from, to } = range(input, scope.maxDays ?? VAULT_MAX_DAYS);
  const requested = input.keys === undefined ? scope.keys : input.keys;
  if (!Array.isArray(requested) || requested.length > MAX_KEYS ||
    !requested.every((key) => typeof key === "string" && scope.keys.includes(key))) {
    throw new Error("That key is not declared in this artifact.");
  }
  if (!host.listDailyNotes) throw new Error("Daily notes are unavailable.");
  const ruled = await ruledDaily(host);
  const paths = new Set(await host.listPaths());
  const result: Record<string, Record<string, Json>> = {};
  const seen = new Set<string>();
  let entriesSeen = 0;
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
    const page = await host.listDailyNotes(cursor, 200, settings);
    for (const entry of page.notes) {
      if (seen.has(entry.path) || entry.date < from || entry.date > to) continue;
      seen.add(entry.path);
      entriesSeen++;
      if (!dailyPath(entry.path, settings, ruled) || !paths.has(entry.path)) {
        throw new Error("That note is outside the daily-notes scope.");
      }
      const snapshot = await host.readNote(entry.path);
      const properties = await host.properties(snapshot.source);
      if (!properties.properties) continue;
      const values = new Map(properties.properties);
      const selected: Record<string, Json> = {};
      for (const key of requested as string[]) if (values.has(key)) selected[key] = values.get(key)!;
      result[entry.date] = selected;
      if (Object.keys(result).length > MAX_KEYS * 3) throw new Error("The query result is too large.");
    }
    if (!page.next || entriesSeen > 1_000) break;
    cursor = page.next;
  }
  if (bytes(JSON.stringify(result)) > MAX_REPLY_BYTES) throw new Error("The query result exceeds the size limit.");
  return result;
}

/** Write one declared property in a day's note, creating that note from the daily template if missing. */
export async function setDailyProperty(
  host: NoteHost, manifest: VaultManifest, args: unknown, settings: DailySettings,
): Promise<{ day: string; key: string; created: boolean; changed: boolean; undoAvailable: boolean; undo?: () => Promise<unknown> }> {
  const scope = scopeOf(manifest, "vault:action:set-daily-property");
  if (scope.type !== "daily-notes") throw new Error("This artifact declares no daily-note write scope.");
  const input = checkArgs(args, ["day", "key", "value"]);
  const day = date(input.day);
  if (!day) throw new Error("A valid YYYY-MM-DD date is required.");
  const key = input.key;
  if (typeof key !== "string" || !scope.keys.includes(key)) throw new Error("That property key is not declared in this artifact.");
  const today = localDate();
  if (day > today || -daysBetween(day, today) > (scope.maxDays ?? VAULT_MAX_DAYS)) throw new Error("That day is outside the declared date range.");
  if (!valueMatchesKind(input.value, await declaredKind(host, key))) {
    throw new Error(`${key} must be a ${await declaredKind(host, key) ?? "text"} value.`);
  }
  if (!(await host.capabilities()).write) throw new Error("The vault is read-only.");
  if (!host.dailyNote || !host.listDailyNotes || !host.planPropertyEdit) throw new Error("Daily-note writes are unavailable.");
  const ruled = await ruledDaily(host);
  const paths = new Set(await host.listPaths());
  let path: string | null = null;
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < 10 && !path; pageNumber++) {
    const page = await host.listDailyNotes(cursor, 200, settings);
    const entry = page.notes.find((note) => note.date === day);
    if (entry) {
      if (!dailyPath(entry.path, settings, ruled) || !paths.has(entry.path)) throw new Error("That note is outside the daily-notes scope.");
      path = entry.path;
    }
    if (!page.next) break;
    cursor = page.next;
  }
  let created = false;
  if (!path) {
    const daily = await host.dailyNote(day, settings);
    if (!dailyPath(daily.path, settings, ruled) || !paths.has(daily.path)) {
      // A newly created note may not be in a stale listPaths snapshot; only its path shape is checked.
      if (!dailyPath(daily.path, settings, ruled)) throw new Error("That note is outside the daily-notes scope.");
    }
    path = daily.path;
    created = daily.created;
  }
  const current = await host.readNote(path);
  const patch = await host.planPropertyEdit(current.source, { set: { [key]: input.value as Json } });
  if (!patch) return { day, key, created, changed: false, undoAvailable: false };
  const saved = await host.editNote({ path, revision: current.revision, patches: [patch] });
  const [inverse] = undoPatches(current.source, [patch], saved.source);
  return { day, key, created, changed: true, undoAvailable: true,
    undo: async () => { const restored = await host.editNote({ path, revision: saved.revision, patches: [inverse] }); return restored; } };
}

/** Read declared CSV columns for keyed rows in a date range. */
export async function queryCsvRows(
  host: NoteHost, manifest: VaultManifest, args: unknown,
): Promise<Record<string, Record<string, string>>> {
  const scope = scopeOf(manifest, "vault:query:csv-rows");
  if (scope.type !== "csv-file") throw new Error("This artifact declares no CSV read scope.");
  const input = checkArgs(args, ["from", "to", "columns"]);
  const { from, to } = input.from === undefined && input.to === undefined
    ? { from: "", to: "9999-99-99" } : range(input, scope.maxDays ?? VAULT_MAX_DAYS);
  const requested = input.columns === undefined ? scope.columns : input.columns;
  if (!Array.isArray(requested) || requested.length > MAX_KEYS ||
    !requested.every((column) => typeof column === "string" && scope.columns.includes(column))) {
    throw new Error("That column is not declared in this artifact.");
  }
  assertCsvScope(scope, await host.listPaths());
  const snapshot = await host.readNote(scope.path);
  const grid = await host.sheet(snapshot.source);
  if ("error" in grid) throw new Error(grid.error);
  const header = grid.rows[0] ?? [];
  const keyIndex = header.indexOf(scope.keyColumn);
  if (keyIndex < 0) throw new Error("The CSV header has no declared key column.");
  for (const column of scope.columns) if (!header.includes(column)) throw new Error("The CSV header is missing a declared column.");
  const result: Record<string, Record<string, string>> = {};
  for (const row of grid.rows.slice(1)) {
    const day = row[keyIndex] ?? "";
    if (day < from || day > to || result[day]) continue;
    const cells: Record<string, string> = {};
    for (const column of requested as string[]) {
      if (column === scope.keyColumn) continue;
      cells[column] = row[header.indexOf(column)] ?? "";
    }
    result[day] = cells;
  }
  if (bytes(JSON.stringify(result)) > MAX_REPLY_BYTES) throw new Error("The query result exceeds the size limit.");
  return result;
}

/** Upsert one keyed CSV row; only declared columns and that row's bytes change. */
export async function upsertCsvRow(
  host: NoteHost, manifest: VaultManifest, args: unknown,
): Promise<{ key: string; created: boolean; changed: boolean; undoAvailable: boolean; undo?: () => Promise<unknown> }> {
  const scope = scopeOf(manifest, "vault:action:upsert-csv-row");
  if (scope.type !== "csv-file") throw new Error("This artifact declares no CSV write scope.");
  const input = checkArgs(args, ["key", "cells", "column", "value"]);
  const key = date(input.key);
  if (!key) throw new Error("A valid YYYY-MM-DD key is required.");
  if (Date.parse(`${key}T00:00:00Z`) < Date.parse(`${localDate()}T00:00:00Z`) - (scope.maxDays ?? VAULT_MAX_DAYS) * 86_400_000) {
    throw new Error("That row is outside the declared date range.");
  }
  const cells: Record<string, string> = {};
  if (input.cells !== undefined) {
    if (!isRecord(input.cells)) throw new Error("Invalid cells.");
    for (const [column, value] of Object.entries(input.cells)) {
      if (!scope.columns.includes(column) || column === scope.keyColumn || typeof value !== "string") {
        throw new Error("That column is not declared in this artifact (or its value is not text).");
      }
      cells[column] = value;
    }
  } else if (input.column !== undefined) {
    if (typeof input.column !== "string" || !scope.columns.includes(input.column) || input.column === scope.keyColumn ||
      typeof input.value !== "string") throw new Error("A declared column and text value are required.");
    cells[input.column] = input.value;
  } else throw new Error("A cell or column/value pair is required.");
  if (!Object.keys(cells).length) return { key, created: false, changed: false, undoAvailable: false };
  if (!(await host.capabilities()).write) throw new Error("The vault is read-only.");
  if (!host.planCellEdit) throw new Error("CSV writes are unavailable.");
  assertCsvScope(scope, await host.listPaths());
  const snapshot = await host.readNote(scope.path);
  const grid = await host.sheet(snapshot.source);
  if ("error" in grid) throw new Error(grid.error);
  const header = grid.rows[0] ?? [];
  const keyIndex = header.indexOf(scope.keyColumn);
  if (keyIndex < 0) throw new Error("The CSV header has no declared key column.");
  for (const column of Object.keys(cells)) if (!header.includes(column)) throw new Error("The CSV header is missing a declared column.");
  const rowIndex = grid.rows.findIndex((row, index) => index > 0 && row[keyIndex] === key);
  const original = snapshot.source;
  const patches: Patch[] = [];
  let source = original;
  let delta = 0;
  if (rowIndex >= 0) {
    // Core cell patches are byte offsets in source order: plan them left to
    // right even when the guest supplied the cells in another order.
    const ordered = Object.entries(cells).sort((a, b) => header.indexOf(a[0]) - header.indexOf(b[0]));
    for (const [column, value] of ordered) {
      const computed = await host.planCellEdit(source, rowIndex, header.indexOf(column), value);
      if (!computed) continue;
      patches.push({ startByte: computed.startByte - delta, endByte: computed.endByte - delta, replacement: computed.replacement });
      delta += bytes(computed.replacement) - (computed.endByte - computed.startByte);
      source = applyPatch(source, computed);
    }
  } else {
    if (!host.planCsvBlockEdit) throw new Error("CSV row writes are unavailable.");
    // The core CSV writer already quotes RFC 4180 values and plans the row
    // insert. Wrap the attachment in a temporary csv fence so that planner
    // is used unchanged; shift its byte offsets back into file coordinates.
    const prefix = "```csv\n";
    const addedNewline = original && !original.endsWith("\n") ? 1 : 0;
    const wrapped = `${prefix}${original}${addedNewline ? "\n" : ""}` + "```\n";
    const fields = header.map(() => "");
    fields[keyIndex] = key;
    for (const [column, value] of Object.entries(cells)) fields[header.indexOf(column)] = value;
    const computed = await host.planCsvBlockEdit(wrapped, 0, { op: "insert_row", row: grid.rows.length, values: fields });
    if (!computed) throw new Error("The CSV row could not be planned.");
    const map = (offset: number) => Math.max(0, offset - bytes(prefix) - (offset >= bytes(prefix) + bytes(original) ? addedNewline : 0));
    patches.push({ startByte: map(computed.startByte), endByte: map(computed.endByte), replacement: computed.replacement });
  }
  if (!patches.length) return { key, created: false, changed: false, undoAvailable: false };
  const saved = await host.editNote({ path: scope.path, revision: snapshot.revision,
    patches: [...patches].sort((a, b) => a.startByte - b.startByte) });
  const inverses = patches.map((patch) => undoPatches(original, [patch], applyPatch(original, patch))[0]).reverse();
  let revision = saved.revision;
  return { key, created: rowIndex < 0, changed: true, undoAvailable: true, undo: async () => {
    for (const inverse of inverses) revision = (await host.editNote({ path: scope.path, revision, patches: [inverse] })).revision;
    return revision;
  } };
}