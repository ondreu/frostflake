// The Home dashboard, pins, saving an attachment and reading a PDF.
import { bytes, changeId, needs, problem, str, type ProposedChange } from "./ai-change.ts";
import { allFiles, noteNamed, oneFile, type AreaContext, type AreaModule } from "./ai-tool-kit.ts";
import { addCardGeometry, EMPTY_HEARTH } from "./hearth-grid.ts";
import { removeCardFromLayout } from "./hearth-layout-flow.ts";
import type { HearthLayout, HearthSnapshot } from "./hearth-types.ts";
import type { NoteHost } from "./host.ts";
import { cleanArtifactSource } from "./artifact-source.ts";
import { resolveFile } from "./ai-vault-tools.ts";
import { newId } from "./id.ts";
import { wholeNotePatches } from "./units.ts";

const core = <T,>(work: Promise<T>): Promise<T> => work.catch((error) => { throw new Error(problem(error)); });

const home = async (host: NoteHost): Promise<HearthSnapshot> => await core(host.hearthRead!()) ?? { layout: EMPTY_HEARTH, revision: null };
/** Rows of cards a usual window shows before Home has to scroll. */
const ROWS_SEEN = 10;

/** Puts an earlier layout back, only if Home is still as this change left it. */
const putBack = (host: NoteHost, layout: HearthLayout, revision: string | null) => async () => {
  needs((await home(host)).revision === revision, "Home was changed since; change it there instead.");
  await core(host.hearthWrite!(layout, revision));
};

async function addCard(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const title = str(args.title).replace(/\s+/g, " ").trim();
  needs(title, "The card needs a title.");
  // A saved artifact goes there as a copy of its page; its saved data stays in the file.
  const html = str(args.html).trim() || !str(args.path).trim() ? str(args.html)
    : cleanArtifactSource((await core(host.readNote(await resolveFile(host, str(args.path), "artifact")))).source);
  needs(html.trim() && html.length <= 500_000, "The page is empty or too long.");
  const was = await home(host);
  const card = addCardGeometry(was.layout, { id: newId(), title });
  const scrolls = !was.layout.scrollable && card.grid.wide.y + card.grid.wide.h > ROWS_SEEN;
  return {
    id: changeId(), title: `Add the card “${title}” to Home${scrolls ? " (Home starts to scroll)" : ""}`, reversible: true, noOpen: true, page: html,
    preview: { path: "Home", before: "", after: html },
    async apply() {
      needs((await home(host)).revision === was.revision, "Home changed since this was proposed; nothing was added.");
      await core(host.hearthCardWrite!(card.id, html, null));
      const saved = await core(host.hearthWrite!({ ...was.layout, cards: [...was.layout.cards, card], ...(scrolls ? { scrollable: true } : {}) }, was.revision));
      return putBack(host, was.layout, saved.revision);
    },
  };
}

async function removeCard(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const was = await home(host);
  const wanted = str(args.card).trim().toLowerCase();
  const found = was.layout.cards.filter((card) => card.id.toLowerCase() === wanted || card.title.toLowerCase() === wanted);
  needs(found.length, `Home has no card “${str(args.card)}”. The cards are: ${was.layout.cards.map((card) => card.title).join(", ") || "none"}.`);
  needs(found.length === 1, `Home has ${found.length} cards titled “${str(args.card)}”. Give the id from read_home.`);
  const [card] = found;
  return {
    id: changeId(), title: `Remove the card “${card.title}” from Home`, ask: true, noOpen: true, reversible: true,
    preview: { path: "Home", before: card.title, after: "Taken off Home; its page is kept" },
    async apply() {
      needs((await home(host)).revision === was.revision, "Home changed since this was proposed; nothing was removed.");
      const saved = await core(host.hearthWrite!(removeCardFromLayout(was.layout, card.id), was.revision));
      return putBack(host, was.layout, saved.revision);
    },
  };
}

async function pinNote(host: NoteHost, args: Record<string, unknown>, unpin: boolean): Promise<ProposedChange> {
  const pins = (await core(host.listPinned!())).map((pin) => pin.path);
  // A pinned note may be gone; it can still be unpinned by its path.
  const path = unpin && pins.includes(str(args.path)) ? str(args.path) : await noteNamed(host, args.path);
  const at = pins.indexOf(path);
  if (unpin) {
    needs(at >= 0, `${path} is not pinned.`);
    return {
      id: changeId(), title: `Unpin ${path}`, reversible: !!host.pin, preview: { path, before: pins.join("\n"), after: pins.filter((pin) => pin !== path).join("\n") },
      async apply() { await core(host.unpin!(path)); return host.pin ? async () => { await core(host.pin!(path, at)); } : null; },
    };
  }
  const position = args.position === undefined ? undefined : Math.floor(Number(args.position)) - 1;
  needs(position === undefined || (position >= 0 && position <= pins.length - (at >= 0 ? 1 : 0)), `There is no place ${str(args.position)} among ${pins.length} pins.`);
  needs(at < 0 || (position !== undefined && position !== at && host.movePinned), `${path} is already pinned.`);
  const next = pins.filter((pin) => pin !== path);
  next.splice(position ?? next.length, 0, path);
  return {
    id: changeId(), title: at < 0 ? `Pin ${path}` : `Move the pin ${path}`, reversible: !!host.unpin, preview: { path, before: pins.join("\n"), after: next.join("\n") },
    async apply() {
      if (at < 0) { await core(host.pin!(path, position)); return host.unpin ? async () => { await core(host.unpin!(path)); } : null; }
      await core(host.movePinned!(path, position!));
      return async () => { await core(host.movePinned!(path, at)); };
    },
  };
}

async function importFile(host: NoteHost, args: Record<string, unknown>, context: AreaContext): Promise<ProposedChange> {
  const attached = context.files?.() ?? [];
  const words = str(args.text);
  let data: () => Promise<Uint8Array>, name = str(args.name).trim(), what: string;
  if (words && !str(args.attachment)) {
    needs(/\.[a-z0-9]{1,8}$/i.test(name), "Give the file a name with its extension.");
    data = async () => new TextEncoder().encode(words);
    what = words.length > 2000 ? `${words.slice(0, 2000)}\n…` : words;
  } else {
    const wanted = str(args.attachment).trim().toLowerCase();
    const file = wanted ? [...attached].reverse().find((item) => item.name.toLowerCase() === wanted) : attached[attached.length - 1];
    needs(file, attached.length ? `No attached file is named “${str(args.attachment)}”. Attached: ${attached.map((item) => item.name).join(", ")}.`
      : "Nothing is attached to this chat. Ask the user to attach the file, or give its text.");
    data = async () => new Uint8Array(await file.data.arrayBuffer());
    name ||= file.name;
    // A picture pasted without an extension still opens as one.
    if (!/\.[a-z0-9]{1,8}$/i.test(name)) name += `.${file.data.type.split("/")[1]?.split("+")[0] || "bin"}`;
    what = `The attached file ${file.name}, ${file.data.size} bytes`;
  }
  needs(!/[\\/:*?"<>|]/.test(name) && !name.startsWith("."), "The file name has a character a file name cannot hold.");
  const folder = str(args.folder).trim().replace(/^\/+|\/+$/g, "");
  const notePath = str(args.note).trim() ? await noteNamed(host, args.note) : undefined;
  const note = notePath ? await host.readNote(notePath) : null;
  const preview = { path: notePath ?? (folder ? `${folder}/${name}` : name), before: "", after: notePath ? `${what}\nEmbedded at the end of ${notePath}` : what };
  let saved = "";
  return {
    id: changeId(), title: notePath ? `Add ${name} to ${notePath}` : `Save ${name}`, preview, reversible: !!host.deleteNote, creates: true,
    said: () => `It is at ${saved}.`,
    async apply() {
      if (note) needs((await host.readNote(note.path)).revision === note.revision, `${note.path} changed since this was proposed; nothing was written.`);
      const made = await core(host.importAttachment!({ name, bytes: await data(), ...(folder ? { folder } : {}), ...(notePath ? { notePath } : {}) }));
      saved = made.path;
      const revision = host.readAttachment ? (await host.readAttachment(made.path)).revision : (await host.readNote(made.path)).revision;
      let undoEmbed: (() => Promise<void>) | null = null;
      if (note) {
        const eol = note.source.includes("\r\n") ? "\r\n" : "\n";
        const lead = !note.source || note.source.endsWith(`${eol}${eol}`) ? "" : note.source.endsWith("\n") ? eol : `${eol}${eol}`;
        const after = `${note.source}${lead}${made.embed}${eol}`;
        const written = await host.editNote({ path: note.path, revision: note.revision, patches: [{ startByte: bytes(note.source), endByte: bytes(note.source), replacement: `${lead}${made.embed}${eol}` }] });
        undoEmbed = async () => {
          needs((await host.readNote(note.path)).revision === written.revision, `${note.path} changed after the file was added; remove it there.`);
          await host.editNote({ path: note.path, revision: written.revision, patches: wholeNotePatches(after, note.source) });
        };
      } else preview.path = made.path;
      if (!host.deleteNote) return null;
      const remove = async () => { await host.deleteNote!({ path: made.path, expectedRevision: revision }); };
      return async () => { await undoEmbed?.(); await remove(); };
    },
  };
}

export const read: AreaModule["read"] = async (call, context: AreaContext) => {
  const { host, report } = context;
  const { args } = call;
  switch (call.name) {
    case "read_home": {
      const { layout } = await home(host);
      report?.({ kind: "read", label: "Looked at Home", paths: [] });
      return layout.cards.length ? JSON.stringify(layout.cards.map((card) => ({ id: card.id, title: card.title, ...(card.template ? { kind: card.template } : {}) })))
        : "Home has no cards.";
    }
    case "list_pins": {
      const pins = await core(host.listPinned!());
      report?.({ kind: "read", label: "Listed the pins", paths: pins.map((pin) => pin.path) });
      return pins.length ? JSON.stringify(pins.map((pin, at) => ({ position: at + 1, path: pin.path, ...(pin.missing ? { missing: true } : {}) }))) : "Nothing is pinned.";
    }
    case "read_pdf": {
      const path = oneFile((await allFiles(host)).filter((item) => /\.pdf$/i.test(item)), str(args.path), "PDF");
      const from = Math.max(1, Math.floor(Number(args.from_page) || 1)), to = Math.floor(Number(args.to_page) || from + 99);
      needs(to >= from, "The last page comes before the first.");
      const file = await core(host.readAttachment!(path));
      const pdfText = context.pdfText ?? (await import("./ai-pdf-browser.ts")).pdfText;
      const found = await pdfText(file.bytes, from, to).catch((error) => { throw new Error(`${path} could not be read as a PDF: ${problem(error)}`); });
      needs(from <= found.pages, `${path} has ${found.pages} pages.`);
      report?.({ kind: "read", label: "Read the PDF", paths: [path] });
      const text = found.text.length > 40_000 ? `${found.text.slice(0, 40_000)}\n[…cut: ask for later pages]` : found.text;
      return `${path}, ${found.pages} pages\n\n${text.replace(/\[page \d+\]/g, "").trim() ? text : "No text found: the pages are pictures."}`;
    }
  }
  return null;
};

export const propose: AreaModule["propose"] = async (call, context: AreaContext) => {
  const { host } = context;
  switch (call.name) {
    case "add_home_card": return addCard(host, call.args);
    case "remove_home_card": return removeCard(host, call.args);
    case "pin_note": return pinNote(host, call.args, false);
    case "unpin_note": return pinNote(host, call.args, true);
    case "import_attachment": return importFile(host, call.args, context);
  }
  return null;
};

