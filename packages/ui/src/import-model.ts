// Import preview shapes and plain formatting shared by the wizard and its
// unit tests. Self-contained (no imports from React or a host), like
// units.ts, so `node --test` loads it directly. The field names are the
// JSON names from `pkm_import` (snake_case on the wire).

import { t } from "./i18n.ts";

export type SourceKind =
  | "obsidian_vault" | "plain_markdown" | "notion_folder" | "notion_zip"
  | "bear_markdown" | "empty";

export type Counts = {
  notes: number; attachments: number; folders: number; frontmatter: number;
  links_resolved: number; links_broken: number; skipped: number;
};

export type Skip = { path: string; reason: string };
export type PlannedFile = { source: string; destination: string; kind: string; changed: boolean; changes: string[]; object_type?: string };
export type Probe = { source: string; kind: SourceKind; counts: Counts; skipped: Skip[]; limits: string[] };
export type Plan = {
  source: string; destination: string; kind: SourceKind; counts: Counts;
  skipped: Skip[]; limits: string[]; files: PlannedFile[];
  broken_links: string[]; link_problems?: string[]; report_path: string;
  choices?: Choices; objects?: ObjectsPlan; resume?: boolean;
};
export type Preview = { probe: Probe; plan?: Plan };
export type RunResult = {
  destination: string; notes_written: number; attachments_written: number;
  skipped: Skip[]; report_path: string; report_text: string; changes_text?: string;
};

export type ReasonKind = "property" | "category" | "folder" | "tag" | "name" | "properties" | "link" | "list";
export type Reason = { kind: ReasonKind; value: string; notes: number };
export type PropertyMap = { from: string; to: string | null; kind: string; notes: number; choices?: string[] };
export type Part = { id: string; label: string; name: string; plural: string; notes: number };
export type Split = { by: "folder" | "property" | "tag"; property?: string; parts: Part[] };
/** A kind of thing the core found in the notes. */
export type Suggestion = {
  id: string; name: string; plural: string; icon: string; built_in: boolean; recommended: boolean;
  reasons: Reason[]; sure: string[]; unsure: string[]; examples: string[];
  properties: PropertyMap[]; splits?: Split[];
};
export type Undecided = { path: string; could_be: string[] };
export type Suggestions = { types: Suggestion[]; undecided: Undecided[]; notes: number; plain: number };
export type Suggested = { probe: Probe; suggestions: Suggestions };

export type From = { suggestion: string; part?: string; include_unsure?: boolean };
export type PropertyChoice = { from: string; to: string | null; kind?: string };
export type TypeChoice = { name: string; plural?: string; icon?: string; from: From[]; properties?: PropertyChoice[] };
/** What the person decided; the core plans from this and nothing else. */
export type Choices = { types: TypeChoice[]; notes?: Record<string, string | null> };

export type PlannedType = { name: string; plural: string; icon: string; notes: number; properties: PropertyMap[] };
export type Notice = { kind: string; paths: string[] };
export type ObjectsPlan = {
  types: PlannedType[]; plain_notes: number; added: number; links_updated: number;
  notices: Notice[]; changes_path: string;
};

/** The only operations the UI is allowed to ask a host to perform. */
export interface ImportHost {
  /** The system folder/zip picker, or null when cancelled. */
  pickSource?(title: string, onFiles?: (count: number) => void): Promise<string | null>;
  /** A Notion ZIP picker, offered by web hosts alongside the folder picker. */
  pickZip?(title: string, onFiles?: (count: number) => void): Promise<string | null>;
  /** Ends a pick that is still bringing the files; it then answers null. */
  stopPick?(): void;
  /** Where the notebook for these notes would go; the person can change it. */
  suggestDestination?(source: string): Promise<string | null>;
  /** True when the source can only be set by a picker (web), so the field is read-only. */
  sourceNeedsPicker?: boolean;
  /** `vault` selects the browser-storage wording; `folder` (default) is desktop. */
  destinationKind?: "folder" | "vault";
  /** Read-only: what the source is and the kinds of thing in it. Refuses a
   *  destination that cannot be used, before the person answers anything. */
  suggest(source: string, destination: string): Promise<Suggested>;
  /** Read-only: the exact plan. Without choices, notes stay as they are. */
  preview(source: string, destination: string, choices?: Choices): Promise<Preview>;
  /** Writes the previewed plan into the given, not-yet-existing destination. */
  run(source: string, destination: string, onProgress?: (done: number, total: number) => void): Promise<RunResult>;
  /** Opens the new destination after the run. */
  open?(destination: string): Promise<void>;
  /** Starts the page over in the notebook `open` opened, where `open` does not do that itself. */
  startOver?(): void;
}

/** What a phone needs of itself for an import: the notes are copied into the app, and the app keeps the notebook. */
export type PhoneSource = {
  pick(kind: "folder" | "zip", onFiles: (count: number) => void): Promise<{ path: string; name: string; unread: string[] } | null>;
  stop(): void;
  /** The copy is not needed any more. */
  done(): void;
  /** The folder of a notebook with that name. */
  place(name: string): Promise<string>;
};

/** The import of an app that works with folders, for a phone: only names are shown and asked for. */
export function phoneImport(host: ImportHost, phone: PhoneSource): ImportHost {
  let notes: { path: string; name: string; unread: string[] } | null = null;
  const from = () => {
    if (!notes) throw new Error(t("import.pickAgain", "Choose your notes again."));
    return notes.path;
  };
  const place = (name: string) => {
    if (/[/\\]|^\.+$/.test(name)) throw new Error(t("restore.badName", "A name cannot have / or \\ in it."));
    return phone.place(name);
  };
  const pick = async (kind: "folder" | "zip", onFiles?: (count: number) => void) => {
    const picked = await phone.pick(kind, onFiles ?? (() => undefined));
    if (picked) notes = picked;
    return picked?.name ?? null;
  };
  return {
    ...host,
    sourceNeedsPicker: true,
    destinationKind: "vault",
    pickSource: (_, onFiles) => pick("folder", onFiles),
    pickZip: (_, onFiles) => pick("zip", onFiles),
    stopPick: phone.stop,
    async suggestDestination() {
      const path = await host.suggestDestination?.(from());
      return path?.split("/").pop() ?? null;
    },
    suggest: async (_, name) => host.suggest(from(), await place(name)),
    async preview(_, name, choices) {
      const { probe, plan } = await host.preview(from(), await place(name), choices);
      const unread = notes!.unread.map((path) => ({ path, reason: "unreadable" }));
      return { probe, plan: plan && { ...plan, destination: name, skipped: [...unread, ...plan.skipped] } };
    },
    async run(_, name, onProgress) {
      const result = await host.run(from(), await place(name), onProgress);
      notes = null;
      phone.done();
      return result;
    },
  };
}

/** A destination must be a new folder, never an existing one or a traversal. */
export function safeDestination(raw: string): string | null {
  const value = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!value || value === "." || value === "..") return null;
  if (value.split("/").includes("..")) return null;
  return value;
}

export function sourceLabel(kind: SourceKind): string {
  switch (kind) {
    case "obsidian_vault": return t("import.kind.obsidian", "Obsidian vault");
    case "plain_markdown": return t("import.kind.markdown", "Folder of Markdown notes");
    case "notion_folder": return t("import.kind.notionFolder", "Notion Markdown and CSV export folder");
    case "notion_zip": return t("import.kind.notionZip", "Notion Markdown and CSV export ZIP");
    case "bear_markdown": return t("import.kind.bear", "Bear or Apple Notes Markdown export");
    default: return t("import.kind.empty", "No notes found");
  }
}

/** "1 note", "3 notes": the two forms are separate messages. */
export function noteCount(count: number): string {
  return count === 1 ? t("import.note.one", "1 note") : t("import.note.many", "{count} notes", { count: count.toLocaleString("en") });
}

/** What the picked source holds, in one sentence. */
export function foundSummary(probe: Probe): string {
  const { counts } = probe;
  return t("import.found", "{kind}: {notes} and {files}.", {
    kind: sourceLabel(probe.kind), notes: noteCount(counts.notes),
    files: counts.attachments === 1 ? t("import.file.one", "1 other file")
      : t("import.file.many", "{count} other files", { count: counts.attachments.toLocaleString("en") }),
  });
}

/** Why the core thinks notes are one kind of thing. */
export function reasonText({ kind, value, notes }: Reason): string {
  const values = { count: notes.toLocaleString("en"), value };
  switch (kind) {
    case "property": return t("import.reason.property", "{count} say “{value}”", values);
    case "category": return t("import.reason.category", "{count} have “{value}”", values);
    case "folder": return t("import.reason.folder", "{count} in the folder “{value}”", values);
    case "tag": return t("import.reason.tag", "{count} tagged #{value}", values);
    case "name":
      if (!value) return t("import.reason.day", "{count} named after a day", values);
      if (value === "@") return t("import.reason.at", "{count} with a name that starts with @", values);
      return t("import.reason.name", "{count} with “{value}” in the name", values);
    case "properties": return t("import.reason.properties", "{count} with {value}", values);
    case "link": return t("import.reason.link", "{count} linked from other notes as {value}", values);
    case "list": return t("import.reason.list", "{count} listed in “{value}”", values);
  }
}

/** Why a file was left out, in words. */
export function skipReason(reason: string): string {
  switch (reason) {
    case "hidden_or_system": return t("import.skip.hidden", "hidden or system file");
    case "symlink": return t("import.skip.symlink", "a shortcut to another place");
    case "too_deep": return t("import.skip.deep", "too many folders deep");
    case "too_large": return t("import.skip.large", "too large");
    case "file_limit": return t("import.skip.files", "over the number of files one import takes");
    case "size_limit": return t("import.skip.size", "over the size one import takes");
    case "unreadable": return t("import.skip.unreadable", "it could not be read");
    case "not_a_file": return t("import.skip.notFile", "not an ordinary file");
    default: return reason;
  }
}

/** Every skip is named, with its reason, in the preview and in the report. */
export function skipLines(items: Skip[]): string[] {
  return items.map((item) => `${item.path} — ${skipReason(item.reason)}`);
}

/** Every changed file is named with what changes in it. A move is said once
 *  for all of them, not on every line. */
export function changeLines(files: PlannedFile[]): string[] {
  return files.flatMap((file) => {
    const changes = file.changes.filter((change) => change !== "moved");
    return changes.length ? [`${file.destination} — ${changes.join("; ")}`] : [];
  });
}

/** What needs a look after the import: a short title and what it means. */
export function noticeText(kind: string): [title: string, detail: string] {
  switch (kind) {
    case "unreadable_properties": return [t("import.notice.unreadable", "Notes with broken properties"),
      t("import.notice.unreadableHint", "Their properties cannot be changed safely. They stay plain notes, exactly as they are.")];
    case "folder_queries": return [t("import.notice.queries", "Dataview queries to check"),
      t("import.notice.queriesHint", "These notes ask for a folder, a type or a property that gets a new name. The queries stay as written.")];
    case "folder_views": return [t("import.notice.views", "Views to check"),
      t("import.notice.viewsHint", "These views filter by a folder, a type or a property that gets a new name. The filters stay as written.")];
    case "property_kept": return [t("import.notice.kept", "Properties that keep their old name"),
      t("import.notice.keptHint", "The new name is already used in these notes.")];
    case "not_text": return [t("import.notice.notText", "Notes that cannot be read as text"),
      t("import.notice.notTextHint", "They are kept as files.")];
    default: return [t("import.notice.links", "Links to check"),
      t("import.notice.linksHint", "Some links in these files cannot follow what they point at.")];
  }
}

export const UNAVAILABLE = t("import.unavailable",
  "Import is not available in this app build.");

/** Plain words for a folder an earlier import stopped in. */
export function stoppedImport() {
  return {
    notice: t("import.stopped",
      "An earlier import into this folder stopped before it finished. You can finish it, or start over with another folder. Nothing is deleted."),
    finish: t("import.finish", "Finish the import"),
    startOver: t("import.startOver", "Start over"),
  };
}

export function doneText(run: RunResult): string {
  return t("import.doneSummary", "{notes} and {files} are in the new notebook “{name}”. The report in it lists every change. To undo the import, delete the notebook.", {
    name: run.destination.replace(/[/\\]+$/, "").replace(/^.*[/\\]/, ""),
    // The report is counted with the notes; the person did not bring it.
    notes: noteCount(Math.max(0, run.notes_written - 1)),
    files: run.attachments_written === 1 ? t("import.file.one", "1 other file")
      : t("import.file.many", "{count} other files", { count: run.attachments_written.toLocaleString("en") }),
  });
}
