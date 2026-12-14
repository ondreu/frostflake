// Stub for failing-first evidence: the full public API with empty returns.
export type ConflictExit = "adopt_mine" | "adopt_theirs" | "adopt_merged" | "keep_both" | "discard" | "later";
export type ConflictCause = {
  path: string; base: string | null; mine: string | null; theirs: string | null;
  working: string | null; binary: boolean;
};
export type ExitPlan = {
  exit: ConflictExit; bytes: string | null; siblingPath: string | null;
  siblingBytes: string | null; clear: boolean; snapshot: boolean; expectedRevision: string;
};
export type ExitReceipt = { plan: ExitPlan; snapshotToken: string; cleared: boolean };
export type ExitHost = {
  read(path: string): Promise<{ source: string; revision: string } | null>;
  has(path: string): Promise<boolean>;
  snapshot(path: string): Promise<string>;
  write(path: string, source: string, expectedRevision: string): Promise<{ source: string; revision: string }>;
  create(path: string, source: string): Promise<void>;
  restore(path: string, source: string, revision: string): Promise<void>;
};

export function bannerText(): string { return ""; }
export function siblingPath(_path: string, _taken: string[]): string { return ""; }
export function planExit(
  _cause: ConflictCause, _exit: ConflictExit, _merged: string | null,
  _expectedRevision: string, _taken: string[] = [],
): ExitPlan {
  return { exit: "later", bytes: null, siblingPath: null, siblingBytes: null, clear: false, snapshot: false, expectedRevision: "" };
}
export async function applyExit(_host: ExitHost, _plan: ExitPlan): Promise<ExitReceipt> {
  return { plan: _plan, snapshotToken: "", cleared: false };
}
export async function undoExit(_host: ExitHost, _receipt: ExitReceipt): Promise<boolean> { return false; }
