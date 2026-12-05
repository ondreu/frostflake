import fixture from "../../../scripts/fixtures/web_fixture.json";
import { byteRange, visibleSource } from "../../desktop/src/selection.ts";
import { loadCore } from "./core.ts";
import { openStore, type StoredNote } from "./storage.ts";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const sourceField = element<HTMLTextAreaElement>("source");
const replacementField = element<HTMLInputElement>("replacement");
const status = element<HTMLParagraphElement>("status");
const draftLabel = element<HTMLParagraphElement>("draft");
const saveButton = element<HTMLButtonElement>("save");
const reloadButton = element<HTMLButtonElement>("reload");

const core = await loadCore();
const store = await openStore(core, new URLSearchParams(location.search).get("store"));
const persisted = (await navigator.storage?.persisted?.()) ?? false;
const estimate = await navigator.storage?.estimate?.();
element("store").textContent =
  `Storage: ${store.kind}; persisted: ${persisted}; usage: ${estimate?.usage ?? "unknown"} of ${estimate?.quota ?? "unknown"} bytes`;

let open: { note: StoredNote; source: string } | null = null;
// A draft is bound to the revision and byte range it was made against.
let draft: { path: string; revision: string; startByte: number; endByte: number } | null = null;

function show(message: string) {
  status.textContent = message;
}

async function refreshList() {
  const list = element<HTMLUListElement>("notes");
  list.replaceChildren(...(await store.list()).filter((path) => path.endsWith(".md")).map((path) => {
    const button = document.createElement("button");
    button.textContent = path;
    button.onclick = () => openNote(path);
    const item = document.createElement("li");
    item.append(button);
    return item;
  }));
}

async function openNote(path: string) {
  const note = await store.read(path);
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(note.bytes);
  open = { note, source };
  element("path").textContent = path;
  element("revision").textContent = note.revision;
  sourceField.value = visibleSource(source);
  reloadButton.disabled = false;
  saveButton.disabled = draft === null;
}

element("import").onclick = async () => {
  for (const [path, text] of Object.entries(fixture.files)) {
    await store.put(path, new TextEncoder().encode(text));
  }
  await refreshList();
  show("Imported the synthetic fixture.");
};

element("select").onclick = () => {
  if (!open) return;
  try {
    const { startByte, endByte } = byteRange(open.source, {
      start: sourceField.selectionStart, end: sourceField.selectionEnd,
    });
    draft = { path: open.note.path, revision: open.note.revision, startByte, endByte };
    draftLabel.textContent = `Draft for bytes ${startByte}–${endByte} at revision ${open.note.revision.slice(0, 12)}`;
    saveButton.disabled = false;
    show("");
  } catch (error) {
    show(String(error instanceof Error ? error.message : error));
  }
};

saveButton.onclick = async () => {
  if (!draft) return;
  const path = draft.path;
  const result = await store.edit({
    path: draft.path,
    expectedRevision: draft.revision,
    startByte: draft.startByte,
    endByte: draft.endByte,
    replacement: replacementField.value,
  });
  if (result.ok) {
    draft = null;
    draftLabel.textContent = "";
    replacementField.value = "";
    await openNote(path);
    show(`Saved revision ${result.revision}`);
  } else if (result.error === "conflict") {
    show(`Conflict: the note changed. Current revision ${result.current_revision}. Reload and select the range again; the draft is kept.`);
  } else {
    show(`Rejected: ${result.error}`);
  }
};

reloadButton.onclick = () => open && openNote(open.note.path);

await refreshList();
show("Ready.");

// Test hooks for the automated spike check; the UI above is the primary path.
Object.assign(window, { pkmSpike: { core, store, persisted, estimate } });
