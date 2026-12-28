// Renames over the whole vault. Each shows what the core's preview says will
// change, is asked about in every mode, and can be taken back.
import { changeId, needs, problem, str, type ProposedChange } from "./ai-change.ts";
import type { AreaContext, AreaModule } from "./ai-tool-kit.ts";
import type { NoteHost } from "./host.ts";
import { wholeNotePatches } from "./units.ts";

const core = <T,>(work: Promise<T>): Promise<T> => work.catch((error) => { throw new Error(problem(error)); });
const names = (paths: string[], most = 20) => paths.length > most ? `${paths.slice(0, most).join("\n")}\nand ${paths.length - most} more` : paths.join("\n");
const count = (number: number, word: string) => `${number} ${word}${number === 1 ? "" : "s"}`;

async function renameTag(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const from = str(args.from).trim().replace(/^#/, ""), to = str(args.to).trim().replace(/^#/, "");
  needs(from && to, "Give the tag's name now and its new name.");
  const plan = await core(host.planTagRename!(from, to));
  const paths = [...new Set(plan.updates.map((update) => update.path))].sort();
  needs(paths.length, `No note has the tag #${from}.`);
  const skipped = plan.skipped.map((item) => `${item.path} (${item.reason})`);
  return {
    id: changeId(), title: `Rename #${from} to #${to} in ${count(paths.length, "note")}`, ask: true, noOpen: true, reversible: true, also: paths,
    preview: { path: paths[0], before: `#${from}`, after: `#${to} in:\n${names(paths)}${skipped.length ? `\nLeft as they are:\n${names(skipped)}` : ""}` },
    said: () => skipped.length ? `Left as they are: ${skipped.join(", ")}` : "",
    async apply() {
      const before = new Map<string, string>();
      for (const path of paths) before.set(path, (await host.readNote(path)).source);
      const receipt = await core(host.applyTagRename!(plan));
      const written = new Map<string, { revision: string; source: string }>();
      for (const path of receipt.updated) written.set(path, await host.readNote(path));
      const takeBack = async () => {
        const kept: string[] = [];
        for (const [path, after] of written) {
          if ((await host.readNote(path)).revision !== after.revision) { kept.push(path); continue; }
          await host.editNote({ path, revision: after.revision, patches: wholeNotePatches(after.source, before.get(path)!) });
        }
        needs(!kept.length, `These changed since and keep the new tag: ${kept.join(", ")}`);
      };
      // All or nothing: half a rename would be left without an Undo.
      if (receipt.conflicts.length) {
        await takeBack();
        needs(false, `These changed meanwhile, so nothing was renamed: ${receipt.conflicts.join(", ")}`);
      }
      return takeBack;
    },
  };
}

async function renameProperty(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const key = str(args.from).trim(), to = str(args.to).trim();
  needs(key && to, "Give the property's name now and its new name.");
  const change = { action: "rename_property" as const, key, to };
  const plan = await core(host.previewBulkChange!(change));
  const paths = plan.files.map((file) => file.path);
  needs(paths.length, `Nothing uses the property “${key}”.`);
  const notices = plan.notices.map((notice) => [notice.path ?? notice.name, notice.code].filter(Boolean).join(": "));
  return {
    id: changeId(), title: `Rename the property ${key} to ${to} in ${count(paths.length, "file")}`, ask: true, noOpen: true, reversible: !!host.undoBulkChange, also: paths,
    preview: { path: paths[0], before: key, after: `${to} in:\n${names(paths)}${notices.length ? `\nTo look at:\n${names(notices)}` : ""}` },
    said: () => notices.length ? `To look at: ${notices.join(", ")}` : "",
    async apply() {
      const receipt = await core(host.applyBulkChange!(change, plan.id));
      return host.undoBulkChange ? async () => { await core(host.undoBulkChange!(receipt.id)); } : null;
    },
  };
}

async function moveFolder(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const trim = (value: unknown) => str(value).trim().replace(/^\/+|\/+$/g, "");
  const path = trim(args.path), target = trim(args.new_path);
  needs(path && target, "Give the folder's path now and its new whole path.");
  needs(path !== target, "That is where the folder is now.");
  const plan = await core(host.planFolder!({ kind: "move", path, new_path: target })).catch((error: Error) => {
    const into = target.split("/").slice(0, -1).join("/");
    throw /destination parent is missing/i.test(error.message)
      ? new Error(`There is no folder “${into}” to move “${path}” into; a folder moves only into one that exists.`) : error;
  });
  needs(!plan.collisions.length, `Something is already there: ${plan.collisions.slice(0, 10).join(", ")}`);
  needs(plan.entries.length, `There is no folder “${path}”.`);
  const links = [...new Set(plan.links.map((link) => link.path))];
  const stuck = [...new Set(plan.problems.map((item) => `${item.path} (${item.reason})`))];
  // The plan lists folders too; the card counts and names what is in them.
  const files = plan.entries.filter((entry) => entry.revision !== null).map((entry) => entry.path);
  return {
    id: changeId(), title: `Move the folder ${path} to ${target}`, ask: true, noOpen: true, reversible: !!host.undoFolder, also: links,
    preview: { path, before: names(files), after: [
      `${count(files.length, "file")} in ${target}`,
      ...(links.length ? [`Links updated in:\n${names(links)}`] : []),
      ...(stuck.length ? [`Links that cannot be updated:\n${names(stuck)}`] : []),
    ].join("\n") },
    async apply() {
      const receipt = await core((host.moveFolder ?? host.renameFolder)!.call(host, plan));
      return host.undoFolder ? async () => { await core(host.undoFolder!(receipt.id)); } : null;
    },
  };
}

export const propose: AreaModule["propose"] = async (call, { host }: AreaContext) => {
  switch (call.name) {
    case "rename_tag": return renameTag(host, call.args);
    case "rename_property": return renameProperty(host, call.args);
    case "move_folder": return moveFolder(host, call.args);
  }
  return null;
};
