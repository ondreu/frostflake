import { exportPicture, UnwritableType } from "./annotate-draw";
import { editedName, editIn, EMPTY, originalPlaces, shown, stepsOf, stepTo, withEdit, withoutHidden, writableType, type Mark, type Picture, type PictureType, type Steps } from "./annotate-model";
import { fileChanged, fileVersion } from "./attachment-changes";
import { showAt } from "./embed-places";
import type { FileTools } from "./file-opening";
import type { Notice } from "./file-page";
import { Held } from "./held";
import { errorMessage, type AttachmentBytes, type NoteHost } from "./host";
import { t } from "./i18n";
import { isNotKept, keptVersion } from "./kept-versions";
import { placeBeside, type OpenFile, type Work } from "./open-files";

export { targetFor } from "./embed-places";

// Marks on a picture. The marked picture takes the place of the original in the
// same file once the host has the original in its version history; the file also
// remembers its marks, so they can be changed later, on the original's pixels.
// Where the original cannot be kept, or its format cannot be written, the marked
// picture is a file of its own beside it. This half goes on when the page is not shown.

const isConflict = (error: unknown) => (error as { kind?: string } | null)?.kind === "conflict";
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

export type Session = {
  image: HTMLImageElement;
  release: () => void;
  picture: Picture;
  /** The picture the marks are made on: the original, or an edited picture whose original is gone. */
  original: { path: string; hash: string };
  /** The file saving writes. `own`: a copy, whose original is another file. Null: saving makes a new one. */
  edited: { path: string; revision: string; own: boolean } | null;
  /** Why the marks cannot go into the file itself. */
  copies: "format" | "history" | null;
  type: PictureType;
  /** The file opened says it has an original, and it is not on this device. */
  lost: boolean;
  /** An edited picture that is already beside this original. */
  other: string | null;
};

async function decode(host: NoteHost, path: string, bytes: Uint8Array<ArrayBuffer>, mime: string): Promise<{ image: HTMLImageElement; release: () => void }> {
  const image = new Image();
  const own = URL.createObjectURL(new Blob([bytes], { type: mime }));
  image.src = own;
  try {
    await image.decode();
    return { image, release: () => URL.revokeObjectURL(own) };
  } catch {
    URL.revokeObjectURL(own);
    const converted = await host.convertImage(path);
    if (!converted) throw new Error(t("annotate.unreadable", "This picture could not be opened for marking."));
    image.src = converted.url;
    await image.decode();
    return { image, release: converted.release };
  }
}

/** Whether a picture has see-through parts, judged on a small copy. */
function seeThrough(image: HTMLImageElement): boolean {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0, 64, 64);
  const { data } = context.getImageData(0, 0, 64, 64);
  for (let at = 3; at < data.length; at += 4) if (data[at] < 250) return true;
  return false;
}

const typeOf = (bytes: Uint8Array): "image/png" | "image/jpeg" | "image/gif" | null => bytes[0] === 0x89 ? "image/png" : bytes[0] === 0xFF ? "image/jpeg" : bytes[0] === 0x47 ? "image/gif" : null;

/** The original an edited picture names: this file as it was, or a file of its own. */
async function originalIn(host: NoteHost, path: string, edit: { original: string; hash: string }): Promise<{ path: string; base: AttachmentBytes; file: boolean } | null> {
  const before = await keptVersion(host, path, edit.hash);
  if (before) return { path, base: before, file: false };
  const places = originalPlaces(path, edit.original);
  for (const place of places) {
    const candidate = await host.readAttachment!(place).catch(() => null);
    if (candidate?.revision.startsWith(edit.hash)) return { path: place, base: candidate, file: true };
  }
  // A copy, made because the file itself was changed elsewhere since.
  for (const place of places) {
    const kept = await keptVersion(host, place, edit.hash);
    if (kept) return { path: place, base: kept, file: true };
  }
  return null;
}

/** Another format than the picture's own, for a copy of it. */
const copyType = (bytes: Uint8Array, image: HTMLImageElement): PictureType => {
  const own = typeOf(bytes);
  return own === "image/jpeg" ? own : own === "image/png" || own === "image/gif" || seeThrough(image) ? "image/png" : "image/jpeg";
};

async function load(host: NoteHost, path: string): Promise<Session> {
  const file = await host.readAttachment!(path);
  const edit = editIn(file.bytes);
  const found = edit && await originalIn(host, path, edit);
  const base: AttachmentBytes = found?.base ?? file;
  const original = found?.path ?? path;
  const kind = await host.fileKind(original);
  const writable = writableType(file.bytes);
  const { image, release } = await decode(host, original, base.bytes, writableType(base.bytes) ?? (kind.kind === "image" ? kind.mime : ""));
  // A picture this app wrote as a copy is its own to write again; any other only when it can be had back.
  const copies = found?.file ? null : !writable ? "format" : !host.attachmentVersions ? "history" : null;
  const edited = copies ? null : { path, revision: file.revision, own: found?.file ?? false };
  const type = edited && writable ? writable : copyType(file.bytes, image);
  let other: string | null = null;
  if (!edited && !edit) {
    const name = `${folderOf(path) ? `${folderOf(path)}/` : ""}${editedName(nameOf(path), type)}`;
    const candidate = await host.readAttachment!(name).catch(() => null);
    if (candidate && editIn(candidate.bytes)?.hash === base.revision.slice(0, 16)) other = name;
  }
  return {
    image, release, type, other, copies, lost: edit !== null && !found,
    picture: edit && found ? { marks: edit.marks, crop: edit.crop } : EMPTY,
    original: { path: original, hash: base.revision.slice(0, 16) },
    edited,
  };
}

/** The file that is the original of the edited copy at `path`, or null when it is not there any more. */
export async function originalOf(host: NoteHost, path: string): Promise<string | null> {
  const edit = editIn((await host.readAttachment!(path)).bytes);
  if (edit) {
    for (const place of originalPlaces(path, edit.original)) {
      if ((await host.readAttachment!(place).catch(() => null))?.revision.startsWith(edit.hash)) return place;
    }
  }
  return null;
}

export type PictureTool = "pen" | "arrow" | "box" | "text" | "highlighter" | "blur" | "crop";
/** Words being typed on the picture; `index` is the mark they change. */
export type Entry = { at: [number, number]; text: string; index: number | null; color: string; size: number };

export type PictureState = {
  steps: Steps<Picture>;
  /** What the file has. */
  clean: Picture;
  tool: PictureTool;
  color: string;
  marker: string;
  size: number;
  entry: Entry | null;
  problem: Notice | null;
};
export const START: PictureState = { steps: stepsOf(EMPTY), clean: EMPTY, tool: "pen", color: "#E5342B", marker: "#FFD60A", size: 1, entry: null, problem: null };

/** What is said of a copy that was made in place of writing the file. */
export const copySaved = (name: string, why: "format" | "history") => why === "history"
  ? t("annotate.copiedHistory", "Saved as a copy, {name}. The original could not be stored in the version history here, so it was not written over.", { name })
  : t("annotate.copiedFormat", "Saved as a copy, {name}. This kind of picture cannot be written with marks here, so the original was left as it is.", { name });

export class PictureWork implements Work {
  readonly held: Held<PictureState>;
  /** Of the bytes the marks were read from. */
  version: number;
  constructor(readonly file: OpenFile, readonly tools: FileTools, readonly session: Session, version: number) {
    this.version = version;
    this.held = new Held({ ...START, steps: stepsOf(session.picture), clean: session.picture },
      ({ steps, clean, entry }) => file.set({ unsaved: shown(steps) !== clean || Boolean(entry?.text.trim()) }));
  }

  /** The note shows another picture than the file these marks are in: saving puts this one there. */
  elsewhere(): boolean {
    const { edited } = this.session;
    const { spot } = this.file.state;
    return Boolean(edited?.own && spot && spot.path !== edited.path);
  }

  change(picture: Picture): void { this.held.set({ problem: null, steps: stepTo(this.held.now.steps, picture) }); }

  /** Takes in the words being typed. */
  commit(): void {
    const { entry, steps } = this.held.now;
    if (!entry) return;
    const picture = shown(steps);
    const text = entry.text.replace(/\s+$/, "");
    this.held.set({ entry: null });
    const old = entry.index === null ? null : picture.marks[entry.index];
    if (old?.kind === "text") {
      if (old.text === text && old.color === entry.color && old.width === entry.size) return;
      const list: Mark[] = [...picture.marks];
      if (text) list[entry.index!] = { ...old, text, color: entry.color, width: entry.size }; else list.splice(entry.index!, 1);
      this.change({ ...picture, marks: list });
    } else if (text) this.change({ ...picture, marks: [...picture.marks, { kind: "text", color: entry.color, width: entry.size, at: entry.at, text }] });
  }

  async save(follow: boolean, asNew = false): Promise<boolean> {
    const { file, session, tools } = this;
    if (file.state.busy) return false;
    this.commit();
    const picture = shown(this.held.now.steps);
    file.set({ busy: true });
    this.held.set({ problem: null });
    let copied = false;
    try {
      if (picture !== this.held.now.clean || !session.edited) {
        // One frame, so the button says what is going on before the picture is drawn at full size.
        await new Promise((done) => setTimeout(done, 20));
        const kept = withoutHidden(picture);
        // A file that is gone is not written again under its name: that may be somebody's wish.
        const target = asNew || file.state.gone ? null : session.edited;
        copied = !(target && await this.writeOver(target, kept));
        if (copied) await this.writeCopy(kept);
        this.held.set({ clean: picture });
      }
    } catch (error) {
      this.held.set({ problem: isConflict(error) ? {
        alert: true, text: t("annotate.changedElsewhere", "{name} was changed elsewhere meanwhile, so it was not written over.", { name: nameOf(session.edited!.path) }),
        actions: [{ label: t("annotate.saveAsNew", "Save as another file"), run: () => void this.save(true, true) }],
      } : { alert: true, text: errorMessage(error) } });
      file.set({ busy: false });
      return false;
    }
    const { path } = session.edited!;
    const inNote = await this.showInNote();
    if (!inNote) this.held.set({ problem: { alert: true, text: t("annotate.noteKept", "Saved as {name}, but the note still shows the other picture: its text changed meanwhile.", { name: nameOf(path) }) } });
    else if (copied && session.copies) {
      const text = copySaved(nameOf(path), session.copies);
      if (follow) this.held.set({ problem: { text } }); else tools.say(text);
    }
    if ((follow || !inNote) && path !== file.state.path) tools.goOn(file, path);
    file.set({ busy: false });
    return inNote;
  }

  /** Writes the picture into the file itself. False when that is not possible, and a copy is to be made. */
  private async writeOver(target: NonNullable<Session["edited"]>, picture: Picture): Promise<boolean> {
    const { session, tools: { host } } = this;
    const bare = !target.own && !picture.marks.length && !picture.crop;
    // Every mark was taken away again: the original itself comes back, not a picture drawn anew.
    if (bare && target.revision.startsWith(session.original.hash)) return true;
    try {
      const bytes = (bare ? (await keptVersion(host, target.path, session.original.hash))?.bytes : null) ?? await this.drawn(picture);
      target.revision = await host.replaceAttachment!({ path: target.path, bytes, expectedRevision: target.revision, ownCopy: target.own });
    } catch (error) {
      if (error instanceof UnwritableType) {
        session.copies = "format";
        session.type = seeThrough(session.image) ? "image/png" : "image/jpeg";
      } else if (isNotKept(error)) session.copies = "history";
      else throw error;
      return false;
    }
    this.written(target.path);
    return true;
  }

  private async writeCopy(picture: Picture): Promise<void> {
    const { file, session, tools: { host } } = this;
    const from = session.edited?.path ?? session.original.path;
    const { path } = await host.importAttachment!({ bytes: await this.drawn(picture), ...await placeBeside(host, from, editedName(nameOf(from), session.type)) });
    session.edited = { path, revision: (await host.readAttachment!(path)).revision, own: true };
    file.set({ gone: false });
    this.written(path);
  }

  /** The picture with its marks, at full size, as a file that remembers them. */
  private async drawn(picture: Picture): Promise<Uint8Array<ArrayBuffer>> {
    const { image, type, original } = this.session;
    const drawing = await exportPicture(image, picture, type);
    if (!drawing) throw new Error(t("annotate.tooLarge", "This device cannot draw a picture this large. Nothing was saved."));
    return withEdit(drawing, { original: original.path, hash: original.hash, width: image.naturalWidth, height: image.naturalHeight, ...picture });
  }

  private written(path: string): void {
    fileChanged(path);
    this.version = fileVersion(path);
    this.file.stamp = null;
    this.tools.filesChanged();
  }

  /** The note this picture was opened from shows the edited one from now on, open or not. */
  private async showInNote(): Promise<boolean> {
    const { spot, pictures } = this.file.state;
    const path = this.session.edited!.path;
    if (!spot || spot.path === path) return true;
    try {
      const note = await showAt(this.tools.host, spot, path);
      if (!note) return false;
      this.tools.noteSaved(note);
    } catch { return false; }
    const now = { ...spot, path, nth: spot.of > 1 ? 0 : spot.nth, of: 1 };
    this.file.set({ spot: now, pictures: pictures.map((one) => one.path !== null && one.spot?.from === spot.from && one.spot.path === spot.path && one.spot.nth === spot.nth ? { path, name: nameOf(path), spot: now } : one) });
    return true;
  }

  moved(from: string, to: string): void {
    const { original, edited } = this.session;
    if (original.path === from) original.path = to;
    if (edited?.path === from) { edited.path = to; this.version = fileVersion(to); }
    else if (this.file.state.path === from) this.version = fileVersion(to);
  }
  release(): void { this.session.release(); }
}

/** Reads the picture for marks. Rejects when it cannot be read. */
export async function pictureWork(file: OpenFile, tools: FileTools): Promise<PictureWork> {
  const { path } = file.state;
  const version = fileVersion(path);
  return new PictureWork(file, tools, await load(tools.host, path), version);
}
