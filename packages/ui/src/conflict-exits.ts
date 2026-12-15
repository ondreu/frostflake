// The kept-simple conflict resolver's decision core. Shared by web, desktop
// and Android; no DOM, no host imports, no WASM. See
// docs/design/flows/conflict-resolver.md.

/** The four exits, with Adopt split into the three things it can adopt. */
export type ConflictExit =
  | "adopt_mine" | "adopt_theirs" | "adopt_merged"
  | "keep_both" | "discard" | "later";

export type ConflictCause = {
  path: string;
  /** The common ancestor, when the record holds one. */
  base: string | null;
  /** The side originally shown at the path. */
  mine: string | null;
  /** The other side, kept in history while the conflict pends. */
  theirs: string | null;
  /** The note's bytes as typed while the banner was up, if any. */
  working: string | null;
  binary: boolean;
};

export type ExitPlan = {
  exit: ConflictExit;
  /** The note the plan applies to (the sibling uses `siblingPath`). */
  path: string;
  /** Bytes the note at `path` must end with; null means no note write. */
  bytes: string | null;
  /** Keep both: the clearly named new note beside the original. */
  siblingPath: string | null;
  siblingBytes: string | null;
  /** Whether the pending record is cleared after the write. */
  clear: boolean;
  /** Whether replaced bytes must be snapshotted before the write. */
  snapshot: boolean;
  /** The revision every note write is checked against. */
  expectedRevision: string;
};

export type ExitReceipt = { plan: ExitPlan; snapshotToken: string; cleared: boolean };

/**
 * The minimal host surface an exit needs. Every host already has these as
 * revision-checked note writes, private snapshot records and history restores;
 * the adapter supplies them without adding a WASM export or a vault sidecar.
 */
export type ExitHost = {
  read(path: string): Promise<{ source: string; revision: string } | null>;
  has(path: string): Promise<boolean>;
  /** Records the exact current bytes outside the vault; returns a token. */
  snapshot(path: string): Promise<string>;
  /** Snapshot tokens and the bytes they hold, for undo. */
  snapshots(): Promise<Array<{ token: string; path: string; source: string; revision: string }>>;
  write(path: string, source: string, expectedRevision: string): Promise<{ source: string; revision: string }>;
  create(path: string, source: string): Promise<void>;
  restore(path: string, source: string, revision: string): Promise<void>;
};

/** Exact banner copy; one string so every host says the same thing. */
export function bannerText(): string {
  return "This note has a conflict. Your edits are kept safe.";
}

/** A clearly named sibling next to the original, numbered when the name is taken. */
export function siblingPath(path: string, taken: string[]): string {
  const slash = path.lastIndexOf("/");
  const folder = slash < 0 ? "" : path.slice(0, slash + 1);
  const name = slash < 0 ? path : path.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  const used = new Set(taken.map((item) => item.toLowerCase()));
  const candidate = (suffix: string) => `${folder}${stem} (incoming${suffix})${extension}`;
  if (!used.has(candidate("").toLowerCase())) return candidate("");
  for (let number = 2; ; number += 1) {
    const next = candidate(` ${number}`);
    if (!used.has(next.toLowerCase())) return next;
  }
}

/**
 * Decides exactly what an exit writes. Pure: no host calls, no clocks. The
 * working copy is the default for Adopt/Mine, so edits typed while the banner
 * was up are never replaced by the older shown bytes.
 */
export function planExit(
  cause: ConflictCause,
  exit: ConflictExit,
  merged: string | null,
  expectedRevision: string,
  taken: string[] = [],
): ExitPlan {
  const base: ExitPlan = {
    exit, path: cause.path, bytes: null, siblingPath: null, siblingBytes: null,
    clear: false, snapshot: false, expectedRevision,
  };
  const working = cause.working ?? cause.mine ?? "";
  const theirs = cause.theirs ?? "";
  switch (exit) {
    case "adopt_mine":
      return { ...base, bytes: working, clear: true };
    case "adopt_theirs":
      return { ...base, bytes: theirs, clear: true, snapshot: true };
    case "adopt_merged":
      if (merged === null) throw new Error("no clean merge");
      return { ...base, bytes: merged, clear: true, snapshot: true };
    case "keep_both":
      return {
        ...base, siblingPath: siblingPath(cause.path, taken), siblingBytes: theirs,
        clear: true, snapshot: true,
      };
    case "discard":
      // The incoming side is already in local history; nothing to write.
      return { ...base, clear: true };
    case "later":
      return base;
  }
}

/**
 * Applies a plan as at most one revision-checked note write plus, for Keep
 * both, one new note. Replaced bytes are snapshotted first, so every exit is
 * undoable and the working copy stays recoverable even after Adopt/Theirs.
 */
export async function applyExit(host: ExitHost, plan: ExitPlan): Promise<ExitReceipt> {
  const snapshotToken = plan.snapshot && await host.has(plan.path)
    ? await host.snapshot(plan.path)
    : "";
  if (plan.bytes !== null) {
    const current = await host.read(plan.path);
    if (!current) throw new Error("not_found");
    if (current.source !== plan.bytes) {
      await host.write(plan.path, plan.bytes, plan.expectedRevision);
    }
  }
  if (plan.siblingPath) await host.create(plan.siblingPath, plan.siblingBytes ?? "");
  return { plan, snapshotToken, cleared: plan.clear };
}

/** Restores the snapshotted bytes and their exact original revision. */
export async function undoExit(host: ExitHost, receipt: ExitReceipt): Promise<boolean> {
  if (!receipt.snapshotToken) return false;
  const found = (await host.snapshots()).find((item) => item.token === receipt.snapshotToken);
  if (!found) return false;
  await host.restore(found.path, found.source, found.revision);
  return true;
}
