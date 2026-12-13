import type { ArtifactRecord } from "./artifact-types";

/** Bounded parsing of a card's own data section; malformed bytes stay source, never records. */
const STATE_RE = /<script\b(?=[^>]*\bdata-frostflake-state\s*=\s*["']ndjson["'])[^>]*>([\s\S]*?)<\/script\s*>/i;
const MAX_STATE_BYTES = 256 * 1024;

function validRecords(value: unknown): value is ArtifactRecord[] {
  if (!Array.isArray(value) || value.length > 1000) return false;
  let total = 0;
  return value.every((record) => {
    if (!record || typeof record !== "object" || Array.isArray(record) || typeof record.id !== "string") return false;
    if (!((typeof record.ts === "string" && typeof record.d === "string" && "v" in record) || typeof record.del === "string")) return false;
    try {
      const size = new TextEncoder().encode(JSON.stringify(record)).length;
      total += size + 1;
      return size <= 16 * 1024 && total <= MAX_STATE_BYTES;
    } catch { return false; }
  });
}

export function artifactStateSnapshot(source: string): ArtifactRecord[] | undefined {
  const match = source.match(STATE_RE);
  if (!match) return undefined;
  const body = match[1].trim();
  if (new TextEncoder().encode(body).length > MAX_STATE_BYTES) return undefined;
  try {
    const records = body ? body.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as ArtifactRecord) : [];
    return validRecords(records) ? records : undefined;
  } catch { return undefined; }
}
