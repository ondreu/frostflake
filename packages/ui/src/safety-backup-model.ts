// Settings → Safety helper model. Kept free of host and DOM dependencies so
// the same rules are unit-tested on desktop, web and Android.

export type BackupStatus = {
  enabled: boolean;
  folder: string;
  keep: number;
  includeTrash: boolean;
  lastAt: string;
  lastResult: string;
  sizeBytes: number;
  files: { name: string; size: number }[];
};

export type BackupReportRow = {
  name: string;
  size: number;
  entries: number;
  verified: boolean;
  pruned: string[];
};

export type BackupPreview = {
  name: string;
  entries: { path: string; size: number }[];
  totalBytes: number;
};

export type SafetySettings = {
  enabled: boolean;
  folder: string;
  keep: number;
  includeTrash: boolean;
};

export const DEFAULT_SAFETY: SafetySettings = {
  enabled: false,
  folder: "",
  keep: 14,
  includeTrash: false,
};

export function retentionChoices(): number[] {
  return [];
}

export function backupSummary(status: BackupStatus): string {
  return "";
}

export function shouldRemind(lastPromptAt: number | null, now: number): boolean {
  return false;
}

export function downloadName(now: Date): string {
  return "";
}

export function previewNote(preview: BackupPreview): string {
  return "";
}
