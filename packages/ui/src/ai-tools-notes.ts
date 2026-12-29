// Tasks, the daily note, the Inbox, templates and object types, through the
// same host calls their views use.
import { bytes, changeId, list, needs, problem, record, removeCreated, rewriteChange, str, type ProposedChange } from "./ai-change.ts";
import { changedLines, noteNamed, oneFile, type AreaContext, type AreaModule } from "./ai-tool-kit.ts";
import { companionOwner } from "./companion.ts";
import { taskAt } from "./ai-vault-tools.ts";
import { isDay, todayString } from "./daily-model.ts";
import { applyPatches } from "./history.ts";
import { newId } from "./id.ts";
import { finishCapture, inboxDone } from "./inbox-finish.ts";
import { DEFAULT_INBOX_SETTINGS } from "./inbox-model.ts";
import type { InboxDone, NoteHost, Snapshot } from "./host.ts";
import { taskEnd } from "./task-actions.ts";
import { carryMode, carryRows, carryTo, changeTypes } from "./type-changes.ts";
import { sliceBytes, wholeNotePatches } from "./units.ts";
import { findTasks } from "./task-list.ts";
import { findPaths, MOST, NOTES, noteLink } from "./vault-paths.ts";
import { isDrawingPath } from "./drawing-model.ts";
import { isProject } from "./task-project.ts";

const core = <T,>(work: Promise<T>): Promise<T> => work.catch((error) => { throw new Error(problem(error)); });

const dayAsked = (value: unknown) => {
  const day = str(value).trim() || todayString();
  needs(isDay(day), `“${day}” is not a day. Write it as YYYY-MM-DD.`);
  return day;
};

async function dailyPath(host: NoteHost, day: string, settings: AreaContext["daily"]): Promise<string | null> {
  let cursor: string | undefined;
  do {
    const page = await core(host.listDailyNotes!(cursor, 200, settings));
    const found = page.notes.find((note) => note.date === day);
    if (found) return found.path;
    // Newest first: past the day, it is not there.
    cursor = page.notes.length && page.notes[page.notes.length - 1].date >= day ? page.next : undefined;
  } while (cursor);
  return null;
}

/** `text` put at the end of a note, after an empty line when there is none. */
const atEnd = (source: string, text: string) => {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lead = source === "" || source.endsWith(`${eol}${eol}`) ? "" : source.endsWith("\n") ? eol : `${eol}${eol}`;
  return `${source}${lead}${text.replace(/\r?\n/g, eol)}`;
};

// ---------- Done tasks to another note ----------

async function moveDoneTasks(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const filter = args.every_checkbox ? null : await host.taskFilter?.() ?? "#task";
  const to = str(args.to).trim().replace(/^\[\[|\]\]$/g, "").replace(/^\/+/, "");
  needs(to, "Which note should get the done tasks?");
  const notes = (await findPaths(host, [{ ...NOTES, names: [to], limit: MOST }]))[0].paths;
  const lower = to.toLowerCase().replace(/\.md$/, "");
  const named = notes.filter((path) => path.toLowerCase().replace(/\.md$/, "") === lower);
  const found = named.length ? named : notes.filter((path) => path.toLowerCase().replace(/\.md$/, "").split("/").pop() === lower);
  needs(found.length <= 1, `“${to}” could be ${found.slice(0, 5).join(" or ")}. Give the whole path.`);
  const target = found[0] ?? (/\.md$/i.test(to) ? to : `${to}.md`);
  let sources: string[];
  if (str(args.from).trim()) {
    sources = [await noteNamed(host, args.from)];
    needs(sources[0] !== target, "The done tasks are already in that note.");
  } else {
    const templates = (await host.listTemplates?.().catch(() => null))?.templates_folder;
    const found = await core(findTasks(host, { global_filter: filter, today: "", columns: ["done"] }));
    needs(found.total === found.tasks.length, `This vault has ${found.total} done tasks, too many to move at once. Name the note to take them from.`);
    const done = found.tasks.filter((task) => task.status === "done" && !task.object);
    sources = [...new Set(done.map((task) => task.path))].filter((path) => path !== target && !(templates && path.startsWith(`${templates}/`)));
    needs(sources.length, `There are no done tasks to move.${filter ? ` Only checkboxes tagged ${filter} count here; set every_checkbox to take every ticked box.` : ""}`);
  }
  const archive: Snapshot | null = found[0] ? await host.readNote(found[0]) : null;
  let gathered = archive?.source ?? "";
  const changed: { path: string; revision: string; before: string; after: string }[] = [];
  let moved = 0, kept = 0;
  for (const path of sources) {
    const note = await host.readNote(path);
    const plan = await core(host.planMoveDone!(note.source, filter, gathered));
    kept += plan.kept;
    if (!plan.moved) continue;
    moved += plan.moved;
    gathered = applyPatches(gathered, [plan.append]);
    changed.push({ path, revision: note.revision, before: note.source, after: applyPatches(note.source, plan.removals) });
  }
  const stays = kept ? ` ${kept} done ${kept === 1 ? "task stays" : "tasks stay"} with an open task under or over ${kept === 1 ? "it" : "them"}.` : "";
  needs(moved, `There are no done tasks to move.${stays}`);
  // Where a new note lands is the vault's choice, so its title promises a name, not a path.
  const title = `Move ${moved} done ${moved === 1 ? "task" : "tasks"} to ${archive ? target : `a new note “${target.split("/").pop()!.replace(/\.md$/i, "")}”`}`;
  const preview = { path: target, before: "",
    after: `From ${changed.map((note) => note.path).join(", ")}:\n${changedLines(archive?.source ?? "", gathered).after}${stays ? `\n${stays.trim()}` : ""}` };
  const said = () => `${moved} moved to ${preview.path}.${stays}`;
  // Many notes at once is asked about in every mode.
  const bulk = !str(args.from).trim() && changed.length > 1 ? { ask: true } : {};
  if (archive) {
    const change = rewriteChange(host, [{ path: target, revision: archive.revision, before: archive.source, after: gathered }, ...changed], title, preview, true);
    return { ...change, ...bulk, said, also: changed.map((note) => note.path) };
  }
  needs(host.createNote, "This vault cannot create notes.");
  const slash = target.lastIndexOf("/");
  const name = target.slice(slash + 1).replace(/\.md$/i, "");
  needs(!/[\\:*?"<>|]/.test(name), "The archive's name has a character a file name cannot hold.");
  return {
    id: changeId(), title, preview, reversible: !!host.deleteNote, creates: true, ...bulk, said,
    also: changed.map((note) => note.path),
    async apply() {
      for (const note of changed) needs((await host.readNote(note.path)).revision === note.revision, `${note.path} changed since this was proposed; nothing was written.`);
      const receipt = await core(host.createNote!({ title: name, ...(slash > 0 ? { folder: target.slice(0, slash) } : {}) }));
      preview.path = receipt.path;
      const made = await host.readNote(receipt.path);
      const full = atEnd(made.source, gathered);
      // The tasks are in the new note before they leave the old ones.
      const written = await host.editNote({ path: receipt.path, revision: made.revision, patches: wholeNotePatches(made.source, full) });
      const remove = removeCreated(host, receipt.path, written.revision);
      let takeBack: (() => Promise<void>) | null;
      try { takeBack = await rewriteChange(host, changed, title, preview).apply(); } catch (error) {
        if (record(error).restored) await remove?.();
        throw error;
      }
      return remove && takeBack ? async () => { await takeBack!(); await remove(); } : null;
    },
  };
}

// ---------- One task to another place ----------

/** The task is where it should go: nothing to do, and no failure either. */
const alreadyThere = (what: string) => Object.assign(new Error(`${what} is there already; nothing was changed.`), { code: "already_there" });

/** A task with what is under it, to another note or under a heading; a task that is a note goes to another project. */
async function moveTask(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const { path, note, task } = await taskAt(host, args);
  const heading = str(args.heading).trim();
  needs(str(args.to).trim() || heading, "Say where the task goes: `to`, a note, or `heading`.");
  const target = str(args.to).trim() ? await noteNamed(host, args.to) : path;
  const title = `Move “${task.text}” to ${target === path ? heading : target}`;
  if (target === path && !heading) throw alreadyThere(`“${task.text}”`);
  if (task.object) {
    needs(!heading, `“${task.text}” is a note of its own; it stands under no heading.`);
    const goal = await host.readNote(target);
    needs(await isProject(host, goal.source), `“${task.text}” is a note of its own, so it can go to a project, and ${target} is none. Use move_note to put the file elsewhere.`);
    const patch = await core(host.planPropertyEdit(note.source, { set: { project: await noteLink(host, target) }, remove: [] }));
    if (!patch) throw alreadyThere(`“${task.text}”`);
    const after = applyPatches(note.source, [patch]);
    return rewriteChange(host, [{ path, revision: note.revision, before: note.source, after }], title, { path, ...changedLines(note.source, after) });
  }
  needs(!isDrawingPath(target), "A task cannot go into a drawing.");
  const goal = target === path ? null : await host.readNote(target);
  const plan = await core(host.planMoveTask!(note.source, task.start_byte, goal?.source ?? null, heading || undefined));
  const text = sliceBytes(note.source, plan.removal.startByte, plan.removal.endByte) ?? "";
  if (!goal) {
    const after = applyPatches(note.source, [plan.removal, plan.insert].sort((a, b) => a.startByte - b.startByte || a.endByte - b.endByte));
    return rewriteChange(host, [{ path, revision: note.revision, before: note.source, after }], title, { path, ...changedLines(note.source, after) });
  }
  // The task is in its new note before it leaves the old one.
  const change = rewriteChange(host, [
    { path: target, revision: goal.revision, before: goal.source, after: applyPatches(goal.source, [plan.insert]) },
    { path, revision: note.revision, before: note.source, after: applyPatches(note.source, [plan.removal]) },
  ], title, { path: target, before: "", after: `From ${path}:\n${text}` }, true);
  const under = plan.moved - 1;
  return { ...change, said: () => `It is in ${target} now${under > 0 ? `, with ${under} ${under === 1 ? "task" : "tasks"} under it` : ""}.` };
}

// ---------- Changing a note's type ----------

async function changeType(host: NoteHost, args: Record<string, unknown>): Promise<ProposedChange> {
  const path = await noteNamed(host, args.path);
  const { types } = await core(host.objectTypes!());
  const type = types.find((item) => item.name.toLowerCase() === str(args.type).trim().toLowerCase());
  needs(type, `There is no type “${str(args.type)}”. The types are: ${types.map((item) => item.name).join(", ") || "none"}.`);
  const note = await host.readNote(path);
  const properties = (await host.properties(note.source)).properties ?? [];
  needs(properties.some(([key, value]) => key === "type" && str(value)), `${path} has no type yet, so there is nothing to carry over: give it one with set_properties, {"path": ${JSON.stringify(path)}, "set": {"type": ${JSON.stringify(type.name)}}}, together with the properties it should have (${type.properties.map((property) => property.key).join(", ") || "none"}).`);
  let rows = carryRows([properties], type);
  for (const [from, to] of Object.entries(record(args.map))) {
    needs(rows.some((row) => row.from === from), `${path} has no property “${from}”.`);
    needs(to === null || type.properties.some((property) => property.key === to), `${type.name} has no property “${str(to)}”. It has: ${type.properties.map((property) => property.key).join(", ") || "none"}.`);
    rows = carryTo(rows, from, to as string | null);
  }
  const mode = carryMode(rows, properties);
  const plan = await core(host.previewTypeChange!(path, type.name, mode));
  const was = str(properties.find(([key]) => key === "type")?.[1]) || "no type";
  const links = [...new Set(plan.links.map((link) => link.path))];
  const preview = { path, before: `${path}\ntype: ${was}`, after: [
    plan.to, `type: ${type.name}`, ...(plan.kept.length ? [`Kept as they are: ${plan.kept.join(", ")}`] : []),
    ...(links.length ? [`Links updated in: ${links.slice(0, 10).join(", ")}`] : []),
    ...(plan.unwritten?.length ? [`A link in the properties cannot be updated in: ${[...new Set(plan.unwritten.map((link) => companionOwner(link.path) ?? link.path))].slice(0, 10).join(", ")}`] : []),
  ].join("\n") };
  return {
    id: changeId(), title: `Make ${path} a ${type.name}`, preview, reversible: !!host.undoTypeChange, also: links,
    said: () => `It is at ${preview.path}.`,
    async apply() {
      needs((await host.readNote(path)).revision === note.revision, `${path} changed since this was proposed; nothing was written.`);
      const done = await changeTypes(host, [path], type.name, () => mode);
      if (done.problem) throw new Error(problem(done.problem));
      preview.path = done.moved[0]?.to ?? path;
      return host.undoTypeChange ? done.undo : null;
    },
  };
}

export const read: AreaModule["read"] = async (call, { host, daily, report, whole }: AreaContext) => {
  switch (call.name) {
    case "read_daily_note": {
      const day = dayAsked(call.args.date);
      const path = await dailyPath(host, day, daily);
      if (!path) return `There is no daily note for ${day}. create_daily_note makes it.`;
      const { source } = await host.readNote(path);
      report?.({ kind: "read", label: "Read the daily note", paths: [path] });
      return `${path}\n\n${!whole && source.length > 20_000 ? `${source.slice(0, 20_000)}\n\n[…cut: it is longer]` : source}`;
    }
    case "list_inbox": {
      const groups = await core(host.listInbox!());
      const notes = groups.flatMap((group) => group.notes);
      report?.({ kind: "read", label: "Looked in the Inbox", paths: notes.slice(0, 20).map((note) => note.path) });
      return notes.length ? JSON.stringify((whole ? notes : notes.slice(0, 100)).map(({ path, title, source, created, preview }) => ({ path, title, source, created, preview }))) : "The Inbox is empty.";
    }
    case "list_templates": {
      const { templates } = await core(host.listTemplates!());
      report?.({ kind: "read", label: "Listed the templates", paths: [] });
      return templates.length ? JSON.stringify(templates) : "The vault has no templates.";
    }
  }
  return null;
};

export const propose: AreaModule["propose"] = async (call, context) => {
  const { host, daily } = context;
  const { args } = call;
  switch (call.name) {
    case "move_task": return moveTask(host, args);
    case "move_done_tasks": return moveDoneTasks(host, args);
    case "change_note_type": return changeType(host, args);
    case "convert_task_to_note": {
      const { path, note, task } = await taskAt(host, args);
      needs(!task.object, "That task already has a note of its own.");
      // With the text under it: that moves into the new note, and Undo has to bring it back.
      const line = sliceBytes(note.source, task.start_byte, taskEnd(task));
      let made = "";
      return {
        id: changeId(), title: `Make a note of the task “${task.text}”`, reversible: !!host.deleteNote, creates: true,
        preview: { path, before: line, after: `A note for “${task.text}”, with a link to it in this line` },
        said: () => `The task's note is ${made}.`,
        async apply() {
          const done = await core(host.convertTask!(task, newId()));
          made = done.path;
          if (!host.deleteNote) return null;
          return async () => {
            // The new note first: if it was written in since, its words would be lost.
            needs((await host.readNote(done.path)).revision === done.revision, `${done.path} changed since; the task stays a note.`);
            needs((await host.readNote(done.note)).revision === done.note_revision, `${done.note} changed since; the task stays a note.`);
            await host.editNote({ path: done.note, revision: done.note_revision, patches: [{ startByte: done.start_byte, endByte: done.end_byte, replacement: line }] });
            await host.deleteNote!({ path: done.path, expectedRevision: done.revision });
          };
        },
      };
    }
    case "create_daily_note": {
      const day = dayAsked(args.date);
      const there = await dailyPath(host, day, daily);
      needs(!there, `The daily note for ${day} already exists: ${there}. Write in it with append_to_note or replace_in_note.`);
      const preview = { path: `the daily note for ${day}`, before: "", after: `A new daily note for ${day}` };
      return {
        id: changeId(), title: `Create the daily note for ${day}`, preview, reversible: !!host.deleteNote, creates: true,
        said: () => `It is at ${preview.path}.`,
        async apply() {
          const made = await core(host.dailyNote!(day, daily));
          preview.path = made.path;
          return made.created ? removeCreated(host, made.path, (await host.readNote(made.path)).revision) : null;
        },
      };
    }
    case "capture_to_inbox": {
      const title = str(args.title).replace(/\s+/g, " ").trim();
      needs(title, "A capture needs a title.");
      const tags = list(args.tags).map((tag) => str(tag).replace(/^#/, "")).filter(Boolean);
      const preview = { path: "the Inbox", before: "", after: [title, str(args.body), tags.map((tag) => `#${tag}`).join(" ")].filter(Boolean).join("\n") };
      return {
        id: changeId(), title: `Put “${title}” in the Inbox`, preview, reversible: !!host.deleteNote, creates: true,
        said: () => `It is at ${preview.path}.`,
        async apply() {
          const made = await core(host.captureNote!({ title, body: str(args.body), source: "agent", ...(tags.length ? { tags } : {}) }));
          preview.path = made.path;
          return removeCreated(host, made.path, made.revision ?? (await host.readNote(made.path)).revision);
        },
      };
    }
    case "process_inbox": {
      const path = await noteNamed(host, args.path);
      const waiting = (await core(host.listInbox!())).flatMap((group) => group.notes);
      needs(waiting.some((note) => note.path === path), `${path} is not waiting in the Inbox. list_inbox says what is.`);
      const action = str(args.action);
      const device = context.inbox ?? { inboxProcessing: DEFAULT_INBOX_SETTINGS.processing, inboxFolder: DEFAULT_INBOX_SETTINGS.folder, objects: await host.notebookKind?.() === "objects" };
      let how: InboxDone;
      if (action === "done") how = inboxDone(await host.vaultRules?.() ?? null, device, device.objects);
      else if (action === "trash") how = { to: "trash" };
      else {
        needs(action === "move", `There is no Inbox action “${action}”. Use done, move or trash.`);
        const folder = str(args.folder).trim().replace(/^\/+|\/+$/g, "");
        needs(folder, "Which folder?");
        how = { to: "folder", folder };
      }
      const read = await host.readNote(path);
      const after = how.to === "trash" ? "In the Trash" : [...(how.set ? [`${how.set.property}: ${how.set.value}`] : []), ...(how.to === "folder" ? [`Moved to ${how.folder}`] : [])].join("\n");
      const preview = { path, before: path, after };
      return {
        id: changeId(), title: how.to === "trash" ? `Move ${path} to the Trash` : how.to === "folder" ? `File ${path} in ${how.folder}` : `Mark ${path} done`,
        preview, reversible: true, ...(how.to === "trash" ? { ask: true, noOpen: true } : {}),
        said: () => how.to === "folder" ? `It is at ${preview.path}.` : "",
        async apply() {
          const made = await finishCapture(host, path, how, read);
          preview.path = made.path;
          return made.undo;
        },
      };
    }
    case "insert_template": {
      const path = await noteNamed(host, args.path);
      const { templates } = await core(host.listTemplates!());
      needs(templates.length, "The vault has no templates.");
      const wanted = str(args.template).trim().toLowerCase();
      const template = templates.find((item) => item.path.toLowerCase() === wanted || item.name.toLowerCase() === wanted)?.path
        ?? oneFile(templates.map((item) => item.path), str(args.template), "template");
      const note = await host.readNote(path);
      const head = /^\uFEFF?---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(note.source)?.[0] ?? "";
      const atByte = args.at === "start" ? bytes(head) : bytes(note.source);
      return {
        id: changeId(), title: `Add the template ${template} to ${path}`, reversible: true,
        preview: { path, before: "", after: (await host.readNote(template)).source },
        async apply() {
          needs((await host.readNote(path)).revision === note.revision, `${path} changed since this was proposed; nothing was written.`);
          await core(host.insertTemplate!({ path, revision: note.revision, atByte, templatePath: template }));
          const written = await host.readNote(path);
          return async () => {
            needs((await host.readNote(path)).revision === written.revision, `${path} changed after the AI edit; undo it in the note's history instead.`);
            await host.editNote({ path, revision: written.revision, patches: wholeNotePatches(written.source, note.source) });
          };
        },
      };
    }
  }
  return null;
};
