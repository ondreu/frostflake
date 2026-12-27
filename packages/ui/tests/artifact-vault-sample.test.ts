import assert from "node:assert/strict";
import { test } from "node:test";
import { previewData } from "../src/ai-card.ts";

const kebab = (name: string) => `vault.${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

test("a page is tried on a made-up vault that remembers what the page did", async () => {
  const answer = previewData();
  const vault = (name: string, ...args: unknown[]) => answer({ method: kebab(name), args }) as Promise<any>;
  const projects = await vault("listObjects", "Project");
  const [task] = (await vault("queryTasks", "not done")).filter((one: any) => one.project === projects[0].path);
  assert.deepEqual(await vault("moveTask", task, projects[1].path), { changed: true, path: projects[1].path });
  const moved = (await vault("queryTasks", "not done")).find((one: any) => one.text === task.text);
  assert.equal(moved.project, projects[1].path);
  await vault("completeTask", moved);
  assert.ok(!(await vault("queryTasks", "not done")).some((one: any) => one.text === task.text));
  await vault("setProperties", projects[0].path, { status: "done" });
  assert.equal((await vault("readNote", projects[0].path)).properties.status, "done");
  await assert.rejects(vault("moveTask", { path: "Nowhere.md", text: "x", line: 1, status: "open" }, projects[0].path), /No note matches/);
  await assert.rejects(vault("editTask", {}), /frostflake\.vault\.editTask\(\) needs path and task/);
});
