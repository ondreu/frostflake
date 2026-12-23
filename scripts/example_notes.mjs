// A new notebook holds no example files, so the browser checks that need some
// notes bring their own: an object notebook with one synthetic note of each of
// a few types, made from the pages a folder notebook starts with.

/** The files of an object notebook for `day` (YYYY-MM-DD), with a few notes in it. */
export function exampleNotebook(page, day) {
  return page.evaluate(async (today) => {
    const { core } = window.pkmSpike;
    const files = await core.seedPlan(today, true, false);
    const held = new Set(files.map((file) => file.path));
    for (const { path, source } of await core.seedPlan(today)) {
      if (path === "Start here.md") files.push({ path: "Notes/Start here.md", source: source.replace("---\n", "---\ntype: Note\n") });
      else if (path.startsWith("Inbox/")) files.push({ path, source: source.replace("inbox: welcome", "type: Inbox item\nprocessed: false\nprocessed_to:") });
      else if (path.startsWith("Daily/")) files.push({ path, source: `---\ntype: Daily\n---\n${source}` });
      else if (/^(Projects|People|Tasks)\//.test(path) && !held.has(path)) files.push({ path, source });
    }
    return files;
  }, day);
}
