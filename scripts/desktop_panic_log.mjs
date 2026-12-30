#!/usr/bin/env node
// Verifies that a panic in a blocking worker is still diagnosable when
// stderr is lost (as with a desktop launcher): the hook writes a private,
// timestamped log and the command returns the step-aware worker_failed code.
//
//   node scripts/desktop_panic_log.mjs PKM_DESKTOP
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [desktopBinary] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(desktopBinary, "usage: desktop_panic_log.mjs PKM_DESKTOP");
const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

class Window {
  constructor(id) { this.id = id; }
  call(method, path, body) { return webdriver(method, `/session/${this.id}${path}`, body); }
  invoke(command, args = {}) {
    return this.call("POST", "/execute/async", {
      script: `const done = arguments[arguments.length - 1];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then((ok) => done({ ok }), (error) => done({ error }));`,
      args: [command, args],
    });
  }
}

const workspace = await mkdtemp(join(tmpdir(), "pkm-desktop-panic-log-"));
let session;
try {
  const logDir = join(workspace, "logs");
  const wrapper = join(workspace, "pkm-desktop-panic");
  await writeFile(wrapper, `#!/bin/sh\nexport PKM_CONFIG_DIR='${join(workspace, "config")}'\n`
    + `export PKM_TEST_PANIC_LOG_DIR='${logDir}'\nexec '${desktopBinary}'\n`);
  await chmod(wrapper, 0o755);
  session = (await webdriver("POST", "/session", {
    capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } },
  })).sessionId;
  const window = new Window(session);

  // A synthetic step name; no vault, note, token or path is passed to the log.
  const result = await window.invoke("panic_worker", { step: "create_seed" });
  assert.equal(result.ok, undefined, JSON.stringify(result));
  const error = result.error;
  assert.equal(error.code, "worker_failed", JSON.stringify(error));
  assert.equal(error.step, "create_seed", "the step reaches the UI");
  assert.match(error.message, /create_seed/, "the message names the step");
  assert.match(error.message, /log/i, "the message points at the log");
  assert.doesNotMatch(error.message, /panicked|JoinError/i, "no runtime dump in the UI");

  const log = join(logDir, "panic.log");
  const text = await readFile(log, "utf8");
  assert.ok(text.length > 0, "a panic log was written");
  for (const line of text.trimEnd().split("\n")) {
    const fields = line.split("\t");
    assert.equal(fields.length, 5, `one record per line: ${line}`);
    assert.match(fields[0], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "UTC timestamp");
    assert.ok(fields[1] === "panic" || fields[1] === "worker_failed", fields[1]);
    assert.ok(fields[2].length > 0, `thread name is recorded: ${line}`);
  }
  assert.match(text, /synthetic worker panic for create_seed/, "panic payload survives");
  assert.match(text, /lib\.rs:\d+:\d+/, "panic location survives");
  assert.match(text, /worker_failed\t[^\t]+\tcreate_seed\t/, "JoinError carries the step");

  if (process.platform !== "win32") {
    const mode = (await stat(log)).mode & 0o777;
    assert.equal(mode, 0o600, "the panic log is private");
  }
  console.log("Desktop panic-log checks passed: panic payload, location, thread, UTC time and "
    + "the JoinError step survive in a 0600 log; the UI keeps the generic step-aware code.");
} finally {
  if (session) await webdriver("DELETE", `/session/${session}`).catch(() => {});
  await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
