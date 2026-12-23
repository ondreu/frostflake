// Run with the pkm-desktop binary and an active tauri-driver.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

assert.ok(process.argv[2], "usage: object-notebook.mjs PKM_DESKTOP");
const binary = resolve(process.argv[2]);
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const workspace = await mkdtemp(join(tmpdir(), "ff-object-notebook-"));
let session;

async function request(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(value));
  return value;
}

try {
  const vault = join(workspace, "vault");
  const state = join(workspace, "state");
  const launcher = join(workspace, "launch");
  for (const folder of [".frostflake", "Templates", "Notes"]) {
    await mkdir(join(vault, folder), { recursive: true });
  }
  await mkdir(state, { mode: 0o700 });
  const original = "\uFEFF---\r\ntype: Note\r\n---\r\nOriginal body";
  const path = join(vault, "Notes", "One.md");
  await writeFile(path, original);
  await writeFile(join(vault, "Templates", "Note.md"), "---\ntype: Note\n---\n# {{title}}\n");
  await writeFile(join(vault, ".frostflake", "notebook.json"), '{"version":1,"kind":"objects"}');
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  await writeFile(launcher, `#!/bin/sh
export PKM_BATCH_STATE=${quote(state)}
export PKM_CONFIG_DIR=${quote(join(workspace, "config"))}
export XDG_DATA_HOME=${quote(join(workspace, "data"))}
export XDG_CONFIG_HOME=${quote(join(workspace, "config"))}
export XDG_CACHE_HOME=${quote(join(workspace, "cache"))}
exec ${quote(binary)} ${quote(vault)} --allow-write
`);
  await chmod(launcher, 0o700);
  session = (await request("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: launcher } } },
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

  let ready = false;
  for (let attempt = 0; attempt < 50 && !ready; attempt += 1) {
    try { ready = await invoke("can_batch"); } catch { /* Window startup. */ }
    if (!ready) await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(ready, true);
  const args = { typeName: "Note", change: { action: "add", key: "score", kind: "number", preset: 3 } };
  const plan = await invoke("preview_schema_change", args);
  assert.equal(plan.files.length, 2);
  assert.equal(await readFile(path, "utf8"), original);
  const receipt = await invoke("apply_schema_change", { ...args, id: plan.id });
  assert.equal(await readFile(path, "utf8"), original.replace("---\r\nOriginal", "score: 3\r\n---\r\nOriginal"));
  await invoke("undo_schema_change", { id: receipt.id });
  assert.equal(await readFile(path, "utf8"), original);
  const change = { action: "add_dates", types: ["Note"], keys: ["created", "updated"] };
  const bulk = await invoke("preview_bulk_change", { change });
  assert.deepEqual(bulk.objects, ["Notes/One.md"]);
  assert.equal(await readFile(path, "utf8"), original);
  await invoke("apply_bulk_change", { change, id: bulk.id });
  assert.equal(await readFile(path, "utf8"), original.replace("---\r\nOriginal", "created:\r\nupdated:\r\n---\r\nOriginal"));
  await invoke("undo_bulk_change", { id: bulk.id });
  assert.equal(await readFile(path, "utf8"), original);
  console.log("desktop object notebook: schema and bulk preview, apply and byte-exact Undo passed");
} finally {
  if (session) await request("DELETE", `/session/${session}`);
  // WebKit can still be writing its shader cache after the session closes.
  await rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
