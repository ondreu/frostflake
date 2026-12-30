#!/usr/bin/env node
// Exercise the folder command contract in a real Tauri window. The Explorer
// deliberately has no folder-operation controls until its follow-up.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [binary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(binary, "usage: desktop_folder_operations.mjs PKM_DESKTOP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const workspace = await mkdtemp(join(tmpdir(), "ff-desktop-folders-"));

async function request(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

let session;
try {
  const vault = join(workspace, "vault");
  const state = join(workspace, "state");
  const wrapper = join(workspace, "launch");
  await mkdir(join(vault, "Old/Sub"), { recursive: true });
  await mkdir(join(vault, "Dest"));
  await mkdir(state, { mode: 0o700 });
  const inbound = Buffer.from("\uFEFF[[Old/Sub/Child|label]]\r\n");
  const child = Buffer.from("\uFEFF[home](../../Home.md)\r\n");
  const attachment = Buffer.from([0, 255, 7]);
  await writeFile(join(vault, "Home.md"), inbound);
  await writeFile(join(vault, "Old/Sub/Child.md"), child);
  await writeFile(join(vault, "Old/Sub/file.bin"), attachment);
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  await writeFile(wrapper, `#!/bin/sh
export PKM_BATCH_STATE=${quote(state)}
export XDG_DATA_HOME=${quote(join(workspace, "app-data"))}
export XDG_CONFIG_HOME=${quote(join(workspace, "app-config"))}
export XDG_CACHE_HOME=${quote(join(workspace, "cache"))}
exec ${quote(binary)} ${quote(vault)} --allow-write
`);
  await chmod(wrapper, 0o700);

  session = (await request("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": {
      application: wrapper,
    } } },
  })).sessionId;
  assert.ok(session);
  const invoke = async (command, args = {}) => {
    const result = await request("POST", `/session/${session}/execute/async`, {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then(value => done({ value }), error => done({ error }));`,
      args: [command, args],
    });
    if (result.error) throw new Error(JSON.stringify(result.error));
    return result.value;
  };

  let writable = false;
  for (let attempt = 0; attempt < 50 && !writable; attempt += 1) {
    try { writable = await invoke("can_batch"); } catch { /* Window startup. */ }
    if (!writable) await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(writable, true);
  const plan = await invoke("plan_folder", { action: { kind: "move", path: "Old", new_path: "Dest/New" } });
  assert.equal(plan.entries.length, 4);
  assert.equal(plan.links.length, 2);
  assert.deepEqual(await readFile(join(vault, "Home.md")), inbound);
  const moved = await invoke("apply_folder", { plan });
  assert.deepEqual(await readFile(join(vault, "Dest/New/Sub/file.bin")), attachment);
  assert.equal(await readFile(join(vault, "Home.md"), "utf8"), "\uFEFF[[Dest/New/Sub/Child|label]]\r\n");
  assert.equal(await readFile(join(vault, "Dest/New/Sub/Child.md"), "utf8"), "\uFEFF[home](../../../Home.md)\r\n");
  await invoke("undo_folder", { id: moved.id });
  assert.deepEqual(await readFile(join(vault, "Home.md")), inbound);
  assert.deepEqual(await readFile(join(vault, "Old/Sub/Child.md")), child);

  const trash = await invoke("plan_folder", { action: { kind: "delete", path: "Old" } });
  const deleted = await invoke("apply_folder", { plan: trash });
  await assert.rejects(stat(join(vault, "Old")), { code: "ENOENT" });
  assert.deepEqual(await readFile(join(vault, deleted.to, "Sub/file.bin")), attachment);
  await invoke("undo_folder", { id: deleted.id });
  assert.deepEqual(await readFile(join(vault, "Old/Sub/file.bin")), attachment);
  console.log("Desktop folder preview, move, Trash and Undo passed.");
} finally {
  if (session) await request("DELETE", `/session/${session}`).catch(() => undefined);
  // WebKit can still write its shader cache just after the WebDriver session
  // closes. Retry the same removal so a race in teardown cannot fail a
  // scenario whose assertions all passed.
  for (let attempt = 0; ; attempt += 1) {
    try { await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); break; }
    catch (error) {
      if (error?.code !== "ENOTEMPTY" || attempt >= 9) throw error;
      await new Promise((done) => setTimeout(done, 250));
    }
  }
}
