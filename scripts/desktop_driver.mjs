// The desktop app's window through tauri-driver, for the checks that need no
// more than to open a vault, look, click and run a script in the page.
import { ARRIVE } from "./desktop_still.mjs";
import { chmod, readFile, readdir, readlink, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const driver = process.env.TAURI_DRIVER_URL ?? "http://127.0.0.1:4444";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
export const pause = (time) => new Promise((done) => setTimeout(done, time));

async function webdriver(method, path, body) {
  const response = await fetch(`${driver}${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body),
    // An app that ends at once would be waited for without an end.
    signal: AbortSignal.timeout(45_000) });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(value)}`);
  return value;
}

/** Opens `vault` in the app; `workspace` holds what the app writes for itself. `settings` replace the page's stored ones; `write` lets it change the vault. */
export async function openApp(binary, workspace, vault, { settings = {}, write = false, before = "" } = {}) {
  const wrapper = join(workspace, "pkm-desktop-check");
  // Its own state: nothing of another run, and nothing of the person whose machine this is.
  await writeFile(wrapper, `#!/bin/sh\nexport XDG_DATA_HOME='${workspace}/data' XDG_CONFIG_HOME='${workspace}/config' XDG_CACHE_HOME='${workspace}/cache'\n${before}\nexec '${binary}' '${vault}'${write ? " --allow-write" : ""}\n`);
  await chmod(wrapper, 0o755);
  const { sessionId } = await webdriver("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: wrapper } } } });
  const app = new App(sessionId, vault);
  await app.until(`return document.querySelector('nav[aria-label="Files"] button[title]') !== null`);
  await app.run(`localStorage.setItem("pkm-settings", JSON.stringify(arguments[0]))`, settings);
  await app.reload();
  return app;
}

class App {
  constructor(id, vault) { this.id = id; this.vault = vault; }
  call(method, path, body) { return webdriver(method, `/session/${this.id}${path}`, body); }
  run(script, ...args) { return this.call("POST", "/execute/sync", { script, args }); }
  runAsync(script, ...args) { return this.call("POST", "/execute/async", { script, args }); }
  async until(script, ...args) {
    let last;
    for (const end = Date.now() + 20_000; Date.now() < end;) {
      // A page that is being loaded again answers with an error: not yet.
      const value = await this.run(script, ...args).catch((error) => { last = error; });
      if (value) return value;
      await pause(50);
    }
    throw new Error(`Timed out waiting for ${script}${last ? ` (${last.message})` : ""}`);
  }
  async reload() {
    await this.call("POST", "/refresh", {});
    await this.until(`return document.querySelector('nav[aria-label="Files"] button[title]') !== null`);
    await this.run(`window.__errors = [];
      addEventListener("error", (event) => window.__errors.push(String(event.message)));
      addEventListener("unhandledrejection", (event) => window.__errors.push("unhandled: " + String(event.reason)));`);
  }
  errors() { return this.run("return window.__errors.slice()"); }
  async click(selector) {
    const found = await this.call("POST", "/element", { using: "css selector", value: selector });
    await this.call("POST", "/execute/sync", { script: `${ARRIVE} arguments[0].scrollIntoView({ block: "center", inline: "nearest" });`, args: [found] });
    await this.call("POST", `/element/${found[ELEMENT]}/click`, {});
  }
  /** Opens a file from the explorer. */
  open(path) { return this.click(`nav[aria-label="Files"] button[title="${path}"]`); }
  /** Presses keys where the focus is; WebDriver's codes for the special ones. */
  async keys(...keys) {
    await this.call("POST", "/actions", { actions: [{ type: "key", id: "keys", actions: [
      ...keys.map((value) => ({ type: "keyDown", value })), ...keys.reverse().map((value) => ({ type: "keyUp", value }))] }] });
    // WebKitWebDriver now and then keeps Ctrl held for the next press of the mouse.
    await this.call("DELETE", "/actions");
  }
  /** The mouse goes through `points`, pressed from the first to the last. */
  async drag(points, { hold = true, step = 40, button = 0 } = {}) {
    const move = ([x, y], duration = 0) => ({ type: "pointerMove", duration, x: Math.round(x), y: Math.round(y), origin: "viewport" });
    await this.call("POST", "/actions", { actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [
      move(points[0]), ...(hold ? [{ type: "pointerDown", button }] : []), ...points.slice(1).map((point) => move(point, step)),
      ...(hold ? [{ type: "pointerUp", button }] : [])] }] });
  }
  /** The processes of this app: the one that has the vault open, and what it started. */
  async processes() {
    const all = await Promise.all((await readdir("/proc")).filter((name) => /^\d+$/.test(name)).map(async (id) => {
      const [line, state] = await Promise.all([readFile(`/proc/${id}/cmdline`, "utf8").catch(() => ""), readFile(`/proc/${id}/stat`, "utf8").catch(() => "")]);
      return { id, line, parent: state.slice(state.lastIndexOf(")") + 4).split(" ")[0] };
    }));
    const found = all.filter(({ line }) => line.split("\0").includes(this.vault));
    for (let at = 0; at < found.length; at++) found.push(...all.filter((one) => one.parent === found[at].id && !found.includes(one)));
    return found.map(({ id }) => id);
  }
  /** What the app holds, in MB: memory, and files without a name that WebKit writes what it plays into. */
  async held() {
    let [memory, hidden] = [0, 0];
    for (const id of await this.processes()) {
      const rollup = await readFile(`/proc/${id}/smaps_rollup`, "utf8").catch(() => "");
      memory += Number(/^Pss:\s+(\d+)/m.exec(rollup)?.[1] ?? 0) / 1024;
      for (const fd of await readdir(`/proc/${id}/fd`).catch(() => [])) {
        const name = await readlink(`/proc/${id}/fd/${fd}`).catch(() => "");
        if (/WebKit-Media|gstreamer|\/var\/tmp\//i.test(name)) hidden += (await stat(`/proc/${id}/fd/${fd}`).then((file) => file.blocks * 512, () => 0)) / 2 ** 20;
      }
    }
    return { memory: Math.round(memory), hidden: Math.round(hidden) };
  }
  close() { return webdriver("DELETE", `/session/${this.id}`).catch(() => undefined); }
}
