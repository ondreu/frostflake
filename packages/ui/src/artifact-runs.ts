// What the artifacts of this window do, for the user and for the assistant:
// which version runs, whether it stopped and why, and its last errors. Kept in
// memory only; nothing of it is written to the vault.

export type StopReason = "timeout" | "error" | "sandbox" | "too-large" | "revoked" | "unresponsive";
export type ArtifactRun = {
  /** The hash of the page without its saved data. */
  version: string;
  state: "running" | "off-screen" | "stopped" | "waiting";
  /** Why it stopped, or what it waits for, as the user reads it. */
  why?: string;
  since: number;
  errors: { text: string; at: number; times: number }[];
};

const MAX_ERRORS = 5;
const MAX_RUNS = 200;
const runs = new Map<string, ArtifactRun>();

/** `artifact` is what the permissions are kept under: `hearth:<id>` or the path of the file. */
export function noteRun(artifact: string, version: string, state: ArtifactRun["state"], why?: string) {
  const known = runs.get(artifact);
  const same = known?.version === version;
  // A stopped page stays stopped until it runs again.
  if (same && known.state === "stopped" && state === "off-screen") return;
  if (same && known.state === state && known.why === why) return;
  runs.delete(artifact);
  runs.set(artifact, { version, state, ...(why ? { why } : {}), since: Date.now(), errors: same ? known.errors : [] });
  while (runs.size > MAX_RUNS) runs.delete(runs.keys().next().value!);
}

export function noteRunError(artifact: string, text: string) {
  const run = runs.get(artifact);
  if (!run) return;
  const said = text.slice(0, 500), last = run.errors.find((error) => error.text === said);
  if (last) { last.at = Date.now(); last.times++; return; }
  run.errors = [{ text: said, at: Date.now(), times: 1 }, ...run.errors].slice(0, MAX_ERRORS);
}

/** The vault whose permissions the artifacts of this window run under. */
let vault = "";
export function setRunVault(vaultKey: string | undefined) { vault = vaultKey ?? ""; }
export const runVault = () => vault;

export const artifactRun = (artifact: string): ArtifactRun | null => runs.get(artifact) ?? null;
export function clearArtifactRuns() { runs.clear(); }
