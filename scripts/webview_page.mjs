// The page of an app in a Chromium webview (Android, Windows), over the
// DevTools protocol: just enough for the update checks.
import { pause } from "./update_release.mjs";

export async function openPage(port, patience = 60_000) {
  const until = Date.now() + patience;
  for (;;) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json();
      const target = list.find((one) => one.type === "page" && one.webSocketDebuggerUrl);
      if (target) {
        const socket = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((open, failed) => { socket.onopen = open; socket.onerror = failed; });
        return new Page(socket);
      }
    } catch { /* not there yet */ }
    if (Date.now() > until) throw new Error(`no page on port ${port}`);
    await pause(300);
  }
}

class Page {
  waiting = new Map();
  constructor(socket) {
    this.socket = socket;
    socket.onmessage = ({ data }) => {
      const { id, result, error } = JSON.parse(data), waiter = this.waiting.get(id);
      this.waiting.delete(id);
      if (error) waiter?.failed(new Error(error.message)); else waiter?.done(result);
    };
    socket.onclose = () => { for (const { failed } of this.waiting.values()) failed(new Error("the page is gone")); this.waiting.clear(); };
  }
  close() { this.socket.close(); }
  send(method, params = {}) {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("the page is gone"));
    const id = this.last = (this.last ?? 0) + 1;
    return new Promise((done, failed) => { this.waiting.set(id, { done, failed }); this.socket.send(JSON.stringify({ id, method, params })); });
  }
  /** The value of a function's body, with `args` as its arguments. */
  async run(body, ...args) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression: `(async function () { ${body} }).apply(null, ${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  async until(body, ...args) {
    for (let i = 0; i < 300; i++) {
      const value = await this.run(body, ...args).catch((error) => { if (/page is gone/.test(error.message)) throw error; });
      if (value) return value;
      await pause(200);
    }
    const [state, text] = await Promise.all([this.state().catch(String), this.run("return document.body.innerText.slice(0, 400)").catch(String)]);
    throw new Error(`timed out waiting for ${body} ${JSON.stringify(args)}; updates: ${JSON.stringify(state)}; page: ${text}`);
  }
  invoke(command, args = {}) { return this.run("return window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).catch((error) => { throw new Error(`${arguments[0]}: ${JSON.stringify(error)}`); })", command, args); }
  state() { return this.invoke("update_state"); }
  async settled() {
    await this.until("return !!window.__TAURI_INTERNALS__ && document.readyState === 'complete'");
    for (let i = 0; i < 600; i++) { const state = await this.state(); if (state.phase === "idle" && (state.ready || state.trouble || state.newest)) return state; await pause(200); }
    throw new Error(`the look did not end: ${JSON.stringify(await this.state())}`);
  }
  notice(text) { return this.until("return document.querySelector('.update-notice')?.textContent.includes(arguments[0])", text); }
  press(text, where) {
    return this.until("const b = [...document.querySelectorAll(arguments[1] + ' button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === arguments[0] && !b.disabled); b?.click(); return !!b", text, where);
  }
  async type(text) {
    await this.until("const text = document.querySelector('.preview .ProseMirror'); text?.focus(); return !!text && document.activeElement === text");
    // WebView2 ignores the first way, Android's page at times the second.
    const there = () => this.run("return document.querySelector('.preview .ProseMirror').textContent.includes(arguments[0])", text.trim());
    for (let i = 0; i < 10 && !await there(); i++) {
      if (i % 2) await this.run("document.querySelector('.preview .ProseMirror').focus(); document.execCommand('insertText', false, arguments[0])", text);
      else await this.send("Input.insertText", { text });
      await pause(700);
    }
    // What never reached the note cannot be lost by it: tell the two apart.
    await this.until("return document.querySelector('.preview .ProseMirror').textContent.includes(arguments[0])", text.trim());
  }
  async shot() { return Buffer.from((await this.send("Page.captureScreenshot", { format: "png" })).data, "base64"); }
}
