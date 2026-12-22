// One start: node windows.mjs EXE -> milliseconds until the welcome screen's
// first button exists and the page has painted, asked over DevTools.
import { spawn, execSync } from "node:child_process";
const t = Date.now(); const port = 9333; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = spawn(process.argv[2], { stdio: "ignore", env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` } });
let gone = false; app.on("exit", () => { gone = true; });
const ask = `(() => { const b = document.querySelector('button[aria-label="New notebook"]'); const p = performance.getEntriesByName("first-contentful-paint")[0]; return b && p ? 1 : 0; })()`;
let ws, ready = null, id = 0, last = "no page";
while (Date.now() - t < 30000 && ready === null) {
  if (!ws) { const page = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((l) => l.find((x) => x.type === "page" && !x.url.startsWith("about:"))).catch(() => null);
    if (page) { last = page.url; ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; ws.onerror = r; }); ws.onmessage = (m) => { if (JSON.parse(m.data).result?.result?.value === 1) ready ??= Date.now() - t; }; } }
  else ws.send(JSON.stringify({ id: ++id, method: "Runtime.evaluate", params: { expression: ask } }));
  await sleep(15);
}
console.log(ready ?? `none (${last})`);
ws?.close(); try { execSync(`taskkill /pid ${app.pid}`, { stdio: "ignore" }); } catch { /* already closed */ }
for (let i = 0; i < 80 && !gone; i += 1) await sleep(100);
if (!gone) execSync(`taskkill /T /F /pid ${app.pid}`, { stdio: "ignore" });
await sleep(1000); process.exit(0);
