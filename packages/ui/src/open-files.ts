import type { NoteHost } from "./host";
import type { FileKind } from "./host.ts";
import type { AnnotationPlace, PdfDocument } from "./pdf-annotations.ts";

// The pictures and PDFs open in tabs, and the marks on them that no file has
// yet. They are kept here, not in the page that draws them: a page goes when
// another tab is shown, its marks do not. Pure, so `node --test` runs it.

/** A place in a note that shows a picture. */
export type Spot = {
  /** The note. */
  from: string;
  /** The picture it shows. */
  path: string;
  /** Which of the `of` places in the note that show this picture; null where that is not known. */
  nth: number | null;
  of: number;
};
/** One of the pictures of a note: a file, or an address on the internet. */
export type NotePicture = { path: string; name: string; spot: Spot | null } | { path: null; url: string; name: string };

/** Marks being made on a file. */
export type Work = {
  /** Writes them. False when something still needs the person: the page says what. `follow`: the tab goes on with the file they went to. */
  save(follow: boolean): Promise<boolean>;
  moved(from: string, to: string): void;
  release(): void;
};

export type FileState = {
  path: string;
  /** The tools are shown. */
  annotating: boolean;
  /** There are marks no file has. */
  unsaved: boolean;
  /** The marks are being written. */
  busy: boolean;
  /** The file is not in the vault any more. */
  gone: boolean;
  /** Where the note shows this picture, when it was opened from one. */
  spot: Spot | null;
  /** The pictures of that note, for the way to the next one. */
  pictures: NotePicture[];
  /** A page of a PDF to go to, or an annotation on it; a new object goes there again. */
  go: AnnotationPlace | null;
  /** The PDF as it was read last, for what stands beside its page. */
  pdf: PdfDocument | null;
};

/** The place on the page at the middle of the top edge of the window: it stays there when the window changes. */
/** `shown`: the page number a PDF gave for that place. */
export type Anchor = { page: number; down: number; across: number; shown?: number };

export class OpenFile {
  /** The same as long as the file is open, whatever its name becomes. */
  readonly id: number;
  state: FileState;
  zoom = 1;
  anchor: Anchor | null = null;
  kind: FileKind | null = null;
  work: Work | null = null;
  /** The tab it was opened from, which closing it returns to. */
  opener: string | null = null;
  /** The size and time the file had when it was last looked at. */
  stamp: string | null = null;
  private pages = 0;

  constructor(id: number, path: string) {
    this.id = id;
    this.state = { path, annotating: false, unsaved: false, busy: false, gone: false, spot: null, pictures: [], go: null, pdf: null };
  }

  set(change: Partial<FileState>): void {
    if ((Object.keys(change) as (keyof FileState)[]).every((key) => this.state[key] === change[key])) return;
    this.state = { ...this.state, ...change };
    this.rest();
    tell();
  }

  /** The person gave its marks up. */
  discard(): void {
    this.letGo();
    this.set({ unsaved: false, annotating: false });
  }

  /** A page shows the file; call the result when it goes. */
  attach(): () => void {
    this.pages += 1;
    return () => { this.pages -= 1; this.rest(); };
  }

  /** What was read for a page nobody looks at is let go, unless marks would go with it. */
  private rest(): void {
    if (this.pages || this.state.unsaved || this.state.busy) return;
    this.letGo();
  }

  /** What was read of it goes, also for those beside the page. */
  letGo(): void {
    this.work?.release();
    this.work = null;
    if (!this.state.pdf) return;
    this.state = { ...this.state, pdf: null };
    tell();
  }
}

let files: OpenFile[] = [];
let count = 0;
let version = 0;
const listeners = new Set<() => void>();
function tell(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}
export const watchFiles = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
/** Changes with every change of an open file. */
export const filesVersion = (): number => version;

/**
 * Where the marks of a file at `path` go as another file called `name`: beside
 * it, unless that is gone. Then neither its own name nor its folder, when that
 * is gone as well, comes back: deleting them may have been somebody's wish.
 * The vault itself is asked, since another program tells nobody of a deletion,
 * and a folder is always named: without one an import makes the usual one.
 */
export async function placeBeside(host: NoteHost, path: string, name: string): Promise<{ name: string; folder: string }> {
  const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
  if (await host.readAttachment!(path).then(() => true, () => false)) return { name, folder };
  const plain = (text: string) => text.normalize("NFC").toLowerCase();
  const end = /(\.[^.]+)?$/.exec(name)![0], stem = name.slice(0, name.length - end.length);
  // Its own name, or one the import would count up to: "x.png", "x 1.png", "x 2.png"…
  const own = plain(path.slice(path.lastIndexOf("/") + 1));
  const number = own === plain(name) ? 1 : own.startsWith(`${plain(stem)} `) && own.endsWith(plain(end)) ? Number(own.slice(stem.normalize("NFC").length + 1, own.length - end.length)) : NaN;
  const free = Number.isInteger(number) ? `${stem} ${number + 1}${end}` : name;
  const there = !folder || await host.listFolder(folder).then((page) => page.entries.length > 0, () => false);
  return { name: free, folder: there ? folder : "" };
}

// The one that came last to a name has it: a file moved onto the name of one that is gone.
// Unsaved marks go before that: they must stay in sight.
export const findFile = (path: string | undefined): OpenFile | undefined => {
  const own = files.filter(({ state }) => state.path === path);
  return own.find(({ state }) => state.unsaved) ?? own[own.length - 1];
};

/** The file at `path`, as open as it was. */
export function openFile(path: string): OpenFile {
  const found = findFile(path);
  if (found) return found;
  const file = new OpenFile(count += 1, path);
  files.push(file);
  return file;
}

export const unsavedFiles = (): OpenFile[] => files.filter(({ state }) => state.unsaved);
export const isUnsaved = (path: string | undefined): boolean => Boolean(path && files.some(({ state }) => state.unsaved && state.path === path));

const moveSpot = (spot: Spot | null, from: string, to: string): Spot | null => spot && (spot.from === from || spot.path === from)
  ? { ...spot, from: spot.from === from ? to : spot.from, path: spot.path === from ? to : spot.path } : spot;

/** A note or a file has another name now: what is open follows it. */
export function fileMoved(from: string, to: string): void {
  if (from === to) return;
  for (const file of files) {
    const { path, spot, pictures } = file.state;
    file.work?.moved(from, to);
    file.set({
      path: path === from ? to : path, spot: moveSpot(spot, from, to),
      pictures: pictures.some((one) => one.path === from || (one.path !== null && one.spot?.from === from))
        ? pictures.map((one) => one.path === null ? one : { ...one, path: one.path === from ? to : one.path, spot: moveSpot(one.spot, from, to) }) : pictures,
    });
  }
}

/** Lets go of a file, its unsaved marks too. */
export function forgetFile(file: OpenFile): void {
  if (!files.includes(file)) return;
  files = files.filter((one) => one !== file);
  file.letGo();
  tell();
}

/** Lets go of the files no tab has any more. One with unsaved marks stays, whatever became of its tab. */
export function keepFiles(paths: ReadonlySet<string>): void {
  for (const file of files) if (!file.state.unsaved && !file.state.busy && !paths.has(file.state.path)) forgetFile(file);
}

/** The vault closed. */
export function forgetFiles(): void {
  for (const file of files) forgetFile(file);
}

type Looker = {
  fileInfo?: (path: string) => Promise<{ size: number; modified?: number | null }>;
  readAttachment?: (path: string) => Promise<unknown>;
};
/** Looks whether the open files are still there and as they were. `changed` hears of one that is not. */
export async function lookAtFiles(host: Looker, changed: (path: string) => void): Promise<void> {
  await Promise.all(files.map(async (file) => {
    const { path, busy } = file.state;
    if (busy || /^https?:/i.test(path) || !host.fileInfo) return;
    const { stamp } = file;
    const info = await host.fileInfo(path).catch(() => null);
    // Some hosts know nothing of a file they have not fetched yet; reading it fetches it.
    const there = info !== null || await host.readAttachment?.(path).then(() => true, (error) => !/not_found|NotFound|No such file|is gone/i.test(`${(error as { code?: string } | null)?.code} ${(error as Error | null)?.message}`));
    // Saved, renamed or looked at again meanwhile: this answer is about another moment.
    if (file.state.path !== path || file.state.busy || file.stamp !== stamp) return;
    file.set({ gone: there === false });
    if (!info) return;
    file.stamp = `${info.size} ${info.modified ?? ""}`;
    if (stamp !== null && stamp !== file.stamp) changed(path);
  }));
}

type Ask = (files: OpenFile[]) => Promise<boolean>;
let ask: Ask | null = null;
/** The app's question about unsaved marks. */
export function askWith(question: Ask): () => void {
  ask = question;
  return () => { if (ask === question) ask = null; };
}

/** Whether the marks on `among` may go: they are saved, or the person gave them up. Nothing is asked when there are none. */
export async function mayLeave(among: OpenFile[] = unsavedFiles()): Promise<boolean> {
  const unsaved = among.filter(({ state }) => state.unsaved);
  return unsaved.length === 0 || (ask !== null && ask(unsaved));
}
