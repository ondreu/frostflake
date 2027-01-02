import type { ObjectType } from "./host";
import type { Said } from "./said";
import { Suspense } from "react";
import { loadedAhead } from "./ahead";
import type { NoteHost, Snapshot } from "./host";
import type { WorkbookLocation } from "./workbook-view";

export type TemplateSave = React.Ref<() => Promise<boolean>>;

export type PreviewProps = {
  templateSave?: TemplateSave;
  host: NoteHost;
  note: Snapshot;
  canWrite: boolean;
  /** Stable vault identity; scopes device-local close drafts. */
  vaultKey?: string;
  /** A write went through, or the latest version was read. */
  onNote: (note: Snapshot) => void;
  onStatus: (text: string) => void;
  onRecovery: (id: string) => void;
  openPath: (path: string, anchor?: Anchor) => void;
  /** A heading or block to show once the note is drawn; `nonce` repeats a jump. */
  anchor?: Anchor & { nonce: number };
  /** Changes when the user explicitly opens the note, including an already active tab. */
  activation?: number;
  /** Files were imported into the vault (paste/drop): refresh the explorer. */
  onFilesImported?: () => void;
  taskRefresh?: number;
  /** An object notebook: its types, and what to do when a property of one changed. */
  objects?: { types: ObjectType[]; onTypeChanged?: (said: Said) => void };
  /** The day this note is about, where the view already knows it. */
  day?: string;
  /**
   * A page of the Daily view, which says the day itself. `details` shows every
   * property and offers a cover and a picture; without it only what a person
   * gave the day is there, or with `own: false` nothing but the text and a cover.
   * `onDrawn` is told once the note's text stands on the page.
   */
  dayPage?: { details: boolean; own?: boolean; startIn?: "never" | "always"; onDrawn?: () => void };
  /** On the phone: the type chip under the title opens "Change type". */
  onChangeType?: () => void;
  /** Side panel destination on wide workspaces, or undefined for the inline phone layout. */
  propertiesTarget?: HTMLElement | null;
  /** Where the cover and the picture go, above the title; null until it is there. Without one they stand at the top of the note. */
  mediaTarget?: HTMLElement | null;
  /** Beside the object's type, where a missing cover or picture is offered. */
  mediaAddsTarget?: HTMLElement | null;
  /** Where the tags go when the title is not in the text: right under it. Without one the note shows no row of tags. */
  tagsTarget?: HTMLElement | null;
  /** The note's name is its title, above the text: a first H1 is an ordinary heading then. */
  titleAbove?: boolean;
  /** The note stands in a side panel: a heading of any level at its start is its title there. */
  beside?: boolean;
  commentsTarget?: HTMLElement | null;
  /** Where the formatting toolbar goes instead of over the text; null while that place is not there yet. */
  toolbarTarget?: HTMLElement | null;
  openComments?: () => void;
  onAbandonedBlockDraft?: (path: string, text: string) => void;
  onOpenWorkbook?: (note: Snapshot, location: WorkbookLocation) => void;
};

/** Where to go in a note: a heading, a block id, or the unit that holds a byte offset (a task's start). */
export type Anchor = { heading?: string; block?: string; byte?: number };

// The editor is a chunk of its own: the window stands before it, and a
// Source view or a grid does without the Tiptap bundle. It is fetched ahead,
// so that the first note need not wait for it.
const { Part: RichEditor, load: loadRichEditor } = loadedAhead(() => import("./rich-editor"));
export { loadRichEditor };

/** The note's live-preview editor (see rich-editor.tsx). */
export function Preview(props: PreviewProps) {
  return (
    <Suspense fallback={<p className="instruction" data-loading="editor">Reading the note…</p>}>
      <RichEditor {...props} />
    </Suspense>
  );
}
