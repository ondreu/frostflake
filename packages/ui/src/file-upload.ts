// Files from the device into the notebook: the picker, and the import a drop
// on the left panel and "New" in Files share.

import type { Json, NoteHost } from "./host";
import { t } from "./i18n.ts";
import { shownName } from "./note-names.ts";
import { writeProperty } from "./base-write.ts";

export type Uploaded = {
  /** Where the files are shown from: their File objects, or themselves in a notebook without objects. */
  paths: string[];
  message: string;
  /** Why a file was not added, or its properties not saved. */
  problem: string;
};

const LONG = 64 * 1024 * 1024;

/** What `importAttachment` gets of a file: its bytes, or the file itself when it is too long to hold in memory. */
export const bytesOf = async (file: File): Promise<Uint8Array | Blob> =>
  file.size > LONG ? file : new Uint8Array(await file.arrayBuffer());

/** What to say while a long file is copied; nothing for one that is there at once. */
export const copying = (file: File) => file.size > LONG ? t("files.copying", "Copying {name} into the vault…", { name: file.name }) : "";

/** Asks for files with the device's own dialog; none when it is closed without a choice. */
export function pickFiles(camera = false): Promise<File[]> {
  return new Promise((done) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = !camera;
    if (camera) { input.accept = "image/*"; input.setAttribute("capture", "environment"); }
    input.hidden = true;
    input.dataset.uploadFiles = "";
    // One that was closed without a word (an old web view) goes when the next one opens.
    document.querySelectorAll("input[data-upload-files]").forEach((old) => old.remove());
    const end = (files: File[]) => { input.remove(); done(files); };
    input.addEventListener("change", () => end(Array.from(input.files ?? [])));
    input.addEventListener("cancel", () => end([]));
    document.body.append(input);
    input.click();
  });
}

/** Adds the files one after another and tells a failure with `say`; each gets `properties`, as the place it was added in asks. */
export async function importFiles(host: NoteHost, files: readonly File[], say: (failure: unknown) => string, properties: Record<string, Json> = {}): Promise<Uploaded> {
  const paths: string[] = [];
  let problem = "";
  for (const file of files) {
    try {
      const { path } = await host.importAttachment!({ bytes: await bytesOf(file), name: file.name });
      const object = await host.findFileWrapper?.(path).catch(() => null);
      paths.push(object ?? path);
      if (object && Object.keys(properties).length) await writeProperty(host, object, { set: properties });
    } catch (failure) {
      problem = `${file.name}: ${say(failure)}`;
    }
  }
  const message = paths.length === 0 ? "" : paths.length === 1
    ? t("objects.fileAdded", "Added {name}.", { name: shownName(paths[0]) })
    : t("objects.filesAdded", "Added {count} files.", { count: paths.length });
  return { paths, message, problem };
}
