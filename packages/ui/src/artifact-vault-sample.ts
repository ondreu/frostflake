// A small made-up vault for trying a page before the user lets it into the
// real one. The answers have the shape artifact-vault-calls.ts gives; changes
// are kept in memory, so that what a page draws after them is tried too.
import { list, record, str } from "./ai-change.ts";
import { checkArguments, toolSpec } from "./ai-tools.ts";
import { vaultArguments } from "./artifact-vault-calls.ts";
import { changesVault, vaultToolName } from "./artifact-vault-names.ts";

type Row = Record<string, any>;
const title = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

export function vaultSample(day: (offset: number) => string) {
  const notes: Row[] = [
    ["Projects/Winter trip.md", { type: "Project", status: "active" }, "Two weeks in the mountains."], ["Projects/Greenhouse.md", { type: "Project", status: "active" }, "Rebuild it before spring."],
    ["Projects/Reading list.md", { type: "Project", status: "planned" }, "Books for the year. #books"], ["Notes/Garden plan.md", { tags: ["garden"] }, "Beds, paths and the pond. See [[Greenhouse]]."],
  ].map(([path, properties, text]) => ({ path, title: title(path as string), properties, text, revision: "1" }));
  const tasks: Row[] = ([["Projects/Winter trip.md", "Book the hut", 1], ["Projects/Winter trip.md", "Wax the skis", 2], ["Projects/Greenhouse.md", "Order larch beams", 4], ["Projects/Greenhouse.md", "Water the seedlings", 0],
    ["Projects/Reading list.md", "Return the library books", -1], ["Notes/Garden plan.md", "Draw the beds", null]] as [string, string, number | null][])
    .map(([path, text, due], at) => ({ path, line: at + 3, text, status: "open", due: due === null ? null : day(due), scheduled: null, priority: at === 0 ? "high" : null, repeat: null, ...(path.startsWith("Projects/") ? { project: path } : {}), revision: "1" }));
  const named = (value: unknown) => {
    const wanted = str(record(value).path ?? value).replace(/^\[\[|\]\]$/g, "").replace(/\.md$/i, "").toLowerCase();
    const found = notes.find((note) => [note.path.replace(/\.md$/, ""), note.title].some((name) => name.toLowerCase() === wanted));
    if (!found) throw new Error(`No note matches “${str(record(value).path ?? value)}”.`);
    return found;
  };
  const taskOf = (args: Row) => {
    const path = named(args.path).path, found = tasks.find((task) => task.path === path && task.text === str(args.task).trim());
    if (!found) throw new Error(`${path} has no task “${str(args.task)}”. List the tasks again and use the text exactly.`);
    return found;
  };
  const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const whole = (note: Row) => ({ ...note, tags: note.properties.tags ?? [], tasks: tasks.filter((task) => task.path === note.path) });
  const read = (name: string, args: Row): unknown => {
    switch (name) {
      case "search_notes": return notes.slice(0, 3).map(({ path, title, text }) => ({ path, title, excerpt: text }));
      case "read_note": return whole(named(args.path));
      case "read_daily_note": return whole({ path: `Daily/${day(0)}.md`, title: day(0), properties: {}, text: "A made-up daily note.", revision: "1" });
      case "list_folder": return args.folder ? notes.filter((note) => note.path.startsWith(`${str(args.folder).replace(/\/$/, "")}/`)).map(({ path, title }) => ({ kind: "note", path, title }))
        : ["Notes", "Projects"].map((path) => ({ kind: "folder", path, title: path }));
      case "note_links": return { backlinks: ["Notes/Garden plan.md"], links: ["Projects/Greenhouse.md"] };
      case "list_tags": return [{ tag: "books", notes: 1 }, { tag: "garden", notes: 1 }];
      case "notes_with_tag": return ["Notes/Garden plan.md"];
      case "count_notes_by_day": return { total: 4, days: { [day(-1)]: 1, [day(0)]: 3 }, folders: { Projects: 3, Notes: 1 } };
      case "list_tasks": return tasks.filter((task) => args.include_done || task.status !== "done");
      case "query_tasks": return tasks.filter((task) => !/not done/.test(str(args.query)) || task.status !== "done");
      case "list_object_types": return [{ name: "Project", folder: "Projects", properties: [{ key: "status", kind: "text", choices: ["planned", "active", "done"] }] }, { name: "Task", folder: "Tasks", properties: [{ key: "project", kind: "link", target: "Project" }] }];
      case "list_objects": return /^project$/i.test(str(args.type)) ? notes.filter((note) => note.properties.type === "Project").map(({ path, title, properties }) => ({ path, title, properties })) : [];
      case "list_files": return { canvases: ["Plan.canvas"], tables: ["Budget.csv"], views: ["Projects.base"] };
      case "query_base": { const columns = list<string>(args.columns); return { view: "Table", views: ["Table"], total: notes.length, rows: notes.map((note) => ({ path: note.path, "file.name": note.title, status: note.properties.status ?? null, ...Object.fromEntries(columns.map((key) => [key, key === "file.name" ? note.title : note.properties[key] ?? null])) })) }; }
      case "read_table": return { path: args.path, table: 1, of: 1, kind: "csv", header: ["Item", "Cost"], rows: [{ row: 1, cells: ["Rent", "100"] }, { row: 2, cells: ["Food", "50"] }] };
      case "read_canvas": return { path: args.path, nodes: [{ id: "a", type: "text", text: "Idea", x: 0, y: 0, width: 260, height: 80 }], edges: [] };
      case "read_drawing": return { path: args.path, elements: [] };
      case "read_diagram": return { path: args.path, diagrams: [] };
      case "read_version": return { text: "An earlier text." };
      default: return [];
    }
  };
  const change = (name: string, args: Row): string => {
    switch (name) {
      case "complete_task": { const task = taskOf(args); task.status = args.done === false ? "open" : "done"; return task.path; }
      case "edit_task": { const task = taskOf(args); if (args.text) task.text = str(args.text); for (const key of ["due", "scheduled", "priority", "repeat"]) if (args[key] !== undefined) task[key] = args[key] || null; return task.path; }
      case "move_task": { const task = taskOf(args); if (args.to !== undefined) { task.path = named(args.to).path; if (task.path.startsWith("Projects/")) task.project = task.path; else delete task.project; } return task.path; }
      case "add_task": { const path = args.path === undefined ? `Daily/${day(0)}.md` : named(args.path).path; tasks.push({ path, line: 20 + tasks.length, text: str(args.text), status: "open", due: args.due ?? null, scheduled: null, priority: args.priority ?? null, repeat: null, ...(path.startsWith("Projects/") ? { project: path } : {}), revision: "1" }); return path; }
      case "create_note": case "create_object": {
        const folder = name === "create_object" ? `${str(args.type)}s` : str(args.folder).replace(/\/$/, ""), path = `${folder ? `${folder}/` : ""}${str(args.title)}.md`;
        notes.push({ path, title: title(path), properties: name === "create_object" ? { type: args.type, ...record(args.properties) } : {}, text: str(args.body), revision: "1" });
        return path;
      }
      case "replace_in_note": { const note = named(args.path); if (note.text.split(str(args.find)).length !== 2) throw new Error("The passage was not found in the note. Read the note again and quote it exactly."); note.text = note.text.replace(str(args.find), () => str(args.replace)); return note.path; }
      case "append_to_note": { const note = named(args.path); note.text += `\n\n${str(args.text)}`; return note.path; }
      case "set_properties": { const note = named(args.path); Object.assign(note.properties, record(args.set)); for (const key of list<string>(args.remove)) delete note.properties[key]; return note.path; }
      case "move_note": { const note = named(args.path), to = str(args.new_path).replace(/(\.md)?$/i, ".md"); for (const task of tasks) if (task.path === note.path) task.path = to; note.path = to; note.title = title(to); return to; }
      case "trash_file": { const note = named(args.path); notes.splice(notes.indexOf(note), 1); return note.path; }
      default: return str(args.path ?? args.title ?? args.from);
    }
  };
  return (method: string, given: unknown[]): unknown => {
    const name = vaultToolName(method), spec = toolSpec(name)!;
    const properties = Object.keys(record(spec.parameters.properties));
    const { args } = vaultArguments(name, given, properties);
    const call = `frostflake.${method.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())}()`;
    const missing = list<string>(spec.parameters.required).filter((key) => args[key] === undefined && !(name === "create_note" && key === "body"));
    if (missing.length) throw new Error(`${call} needs ${missing.join(" and ")}. It takes: ${properties.join(", ")}.`);
    checkArguments({ id: "", name: call, args }, spec);
    return copy(changesVault(method) ? { changed: true, path: change(name, args) } : read(name, args));
  };
}
