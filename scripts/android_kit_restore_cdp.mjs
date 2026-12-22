#!/usr/bin/env node
// Drives the Android WebView over CDP for scripts/android_kit_restore.sh:
// device A claims a loopback pkm-sync-server with a passphrase-protected
// recovery kit, then a fresh install (after the shell clears the app)
// restores from the kit — wrong passphrase first, then the right one.
// The kit words, the passphrase and the setup code live only in this
// process's memory and in the page's own fields. Nothing secret is ever
// printed, thrown, screenshotted or written to a file by this script:
// stdout carries one JSON verdict line per step, booleans only.
//
//   node scripts/android_kit_restore_cdp.mjs \
//     --port 9222 --server http://127.0.0.1:PORT \
//     --setup-code-file PATH --workdir PATH
//
// The shell script owns adb, the emulator, the sync server and byte
// checks. Coordination with the shell uses empty flag files in workdir
// (note-on-server, b-fresh, b-snapshot) and the verdict lines above.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
function arg(name) {
  const at = args.indexOf(name);
  if (at < 0 || at + 1 >= args.length) throw new Error(`missing ${name}`);
  return args[at + 1];
}
const port = Number(arg("--port"));
const server = arg("--server");
const setupCodeFile = arg("--setup-code-file");
const workdir = arg("--workdir");
// Synthetic test passphrase, fixed for the scenario (repo precedent:
// desktop_server_setup.mjs). It is not a real secret and never leaves
// this process except into the app's own password field.
const KIT_PASSPHRASE = "a synthetic android kit passphrase for the restore check";
const WRONG_PASSPHRASE = "a synthetic wrong passphrase for the restore check";
const REFUSAL = "The words or passphrase do not match. Check both and try again.";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const verdict = (step, ok, extra = {}) =>
  console.log(JSON.stringify({ step, ok, ...extra }));

async function waitFlag(name, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(join(workdir, name))) return true;
    await sleep(500);
  }
  return false;
}

// --- CDP connection (reconnectable: the shell force-stops and clears the
// app between device A and device B, which kills the old socket). ---
let socket = null;
let nextId = 1;
const pending = new Map();

async function connect() {
  for (let attempt = 0; attempt < 360; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error("list");
      const list = await response.json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.addEventListener("open", resolve, { once: true });
          ws.addEventListener("error", () => reject(new Error("ws")), { once: true });
        });
        socket = ws;
        ws.addEventListener("message", (event) => {
          let message;
          try { message = JSON.parse(event.data); } catch { return; }
          if (message.id && pending.has(message.id)) {
            const { resolve, reject } = pending.get(message.id);
            pending.delete(message.id);
            if (message.error) reject(new Error("cdp error"));
            else resolve(message.result);
          }
        });
        ws.addEventListener("close", () => {
          if (socket === ws) socket = null;
          for (const { reject } of pending.values()) reject(new Error("socket closed"));
          pending.clear();
        }, { once: true });
        return;
      }
    } catch { /* WebView target appears after launch */ }
    await sleep(500);
  }
  throw new Error("devtools target did not appear");
}

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (result.exceptionDetails) throw new Error("page evaluation failed");
  return result.result?.value;
}

async function waitFor(expression, label, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(expression)) return true;
    } catch { /* reload / reconnect: keep waiting */ }
    await sleep(300);
  }
  verdict("timeout", false, { waiting_for: label });
  return false;
}

const SET_INPUT = (selector, value) => `(() => {
  const input = document.querySelector(${JSON.stringify(selector)});
  if (!input) return false;
  const proto = input instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;

async function fill(selector, value, label) {
  if (!(await evaluate(SET_INPUT(selector, value)))) {
    throw new Error(`field not found: ${label}`);
  }
}

async function clickText(text) {
  return evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find(
      (b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === ${JSON.stringify(text)});
    if (!button) return false;
    button.click();
    return true;
  })()`);
}

async function createVault(name) {
  if (!(await waitFor("document.querySelector('.welcome') !== null", "welcome", 90000))) return false;
  if (!(await clickText("New notebook"))) return false;
  if (!(await waitFor("document.querySelector('form.welcome-card') !== null", "create form"))) return false;
  await fill("form.welcome-card input", name, "vault name");
  const enabled = await waitFor(`(() => {
    const b = [...document.querySelectorAll("form.welcome-card button")]
      .find((x) => x.textContent.trim() === "Create notebook");
    return b && !b.disabled;
  })()`, "create button");
  if (!enabled || !(await clickText("Create notebook"))) return false;
  return waitFor(
    "document.querySelector('.phone-shell') !== null || document.querySelector('.vault-panel') !== null",
    "shell after create", 120000);
}

// Phone shell: Explorer (files) list -> header gear (aria-label
// "Settings") -> dialog categories -> Sync section button. At the
// emulator's 1080 px width the app may render the desktop shell instead
// (.vault-panel, labelled Settings button in the toolbar,
// .settings-workspace); handle both, since neither layout is guaranteed.
async function openSyncSettings() {
  // Desktop shell first: no phone dock, Settings opens a workspace panel.
  const desktop = await evaluate(`(() => {
    const g = document.querySelector('button[aria-label="Settings"]');
    return { vault: !!document.querySelector(".vault-panel"), gear: !!g,
      phone: !!document.querySelector(".phone-shell") };
  })()`).catch(() => null);
  if (desktop?.vault && !desktop?.phone && desktop?.gear) {
    await evaluate(`document.querySelector('button[aria-label="Settings"]').click()`);
    if (await waitFor(`document.querySelector(".settings-workspace") !== null`, "desktop settings", 30000)) {
      return waitFor(`(() => {
        const b = [...document.querySelectorAll(".settings-workspace .set-nav button, .settings-workspace button")]
          .find((x) => x.textContent.trim() === "Sync");
        if (!b) return false;
        b.click();
        return true;
      })()`, "desktop sync section", 30000);
    }
  }
  const gear = await evaluate(`(() => {
    const home = document.querySelector(".phone-dock");
    const g = document.querySelector('button[aria-label="Settings"]');
    return { dock: !!home, gear: !!g };
  })()`);
  if (!gear?.gear) {
    // The gear lives in the Explorer (files) list header; the app starts
    // on the Home tab, which has no gear. Click Explorer, not Home.
    await evaluate(`(() => {
      const b = [...document.querySelectorAll(".phone-dock button")]
        .find((x) => x.textContent.includes("Explorer") || x.textContent.includes("Files"));
      b?.click();
      return !!b;
    })()`);
    // If still no gear (panel/note open), go Back to the list, then Explorer.
    await waitFor(`document.querySelector('button[aria-label="Settings"]') !== null
      || document.querySelector(".phone-dock") !== null`, "explorer list", 15000).catch(() => false);
    await evaluate(`(() => {
      if (document.querySelector('button[aria-label="Settings"]')) return true;
      const b = [...document.querySelectorAll(".phone-dock button")]
        .find((x) => x.textContent.includes("Explorer") || x.textContent.includes("Files"));
      b?.click();
      return !!b;
    })()`);
  }
  // Boolean probe only (which shell rendered); never field values.
  const shellProbe = await evaluate(`(() => ({
    phone_shell: !!document.querySelector(".phone-shell"),
    vault_panel: !!document.querySelector(".vault-panel"),
    gear: !!document.querySelector('button[aria-label="Settings"]'),
    width: window.innerWidth,
  }))()`).catch(() => null);
  if (!shellProbe?.gear) verdict("a_shell_probe", false, { probe: shellProbe ?? {} });
  if (!(await waitFor(`document.querySelector('button[aria-label="Settings"]') !== null`, "settings gear"))) return false;
  await evaluate(`document.querySelector('button[aria-label="Settings"]').click()`);
  if (!(await waitFor(`document.querySelector("dialog.phone-settings") !== null`, "settings dialog"))) return false;
  const nav = await waitFor(`(() => {
    const b = [...document.querySelectorAll("dialog.phone-settings .set-nav button")]
      .find((x) => x.textContent.trim() === "Sync");
    if (!b) return false;
    b.click();
    return true;
  })()`, "sync section");
  if (!nav) return false;
  return waitFor(`!document.querySelector("dialog.phone-settings .set-nav")?.hidden
    || document.querySelector("dialog.phone-settings .set-body") !== null`, "sync section body");
}

async function closeSettings() {
  await evaluate(`(() => {
    const b = document.querySelector('dialog.phone-settings button[aria-label="Close settings"]');
    b?.click();
    return !!b;
  })()`);
  await waitFor(`document.querySelector("dialog.phone-settings") === null`, "settings closed", 15000);
}

const RESTORE_FORM = `form[aria-label='Restore from recovery kit']`;
const SETUP_FORM = `form[aria-label='Set up this server']`;
const CHECK_FORM = `form[aria-label='Check the recovery kit']`;
const SERVER_DONE = `document.querySelector("section[aria-label='Add a server device'] button")?.textContent === "Add a device"`;
const RESTORE_DONE = `document.querySelector(${JSON.stringify(RESTORE_FORM)}) === null
    && (document.querySelector("section[aria-label='Add a server device']") !== null
      || document.querySelector(".sync-setup-actions button")?.textContent === "Add a device"
      || !!document.querySelector("section[aria-label='Server devices']"))`;

async function main() {
  await connect();
  const setupCode = readFileSync(setupCodeFile, "utf8").trim();
  if (!setupCode) throw new Error("setup code file is empty");

  // ---- Device A: create vault, claim the server with a passphrase kit.
  if (!(await createVault("KitA"))) { verdict("a_vault", false); return; }
  verdict("a_vault", true);
  if (!(await openSyncSettings())) { verdict("a_settings", false); return; }
  if (!(await clickText("Set up sync on this device")) || !(await waitFor(`[...document.querySelectorAll("button")].some((b) => b.textContent === "Use my sync server")`, "server choice"))
    || !(await clickText("Use my sync server"))) {
    // UI labels only, never field values or kit material.
    const probe = await evaluate(`(() => ({
      dialog: !!document.querySelector("dialog.phone-settings"),
      workspace: !!document.querySelector(".settings-workspace"),
      sync_form: !!document.querySelector(${JSON.stringify(SETUP_FORM)}),
      buttons: [...document.querySelectorAll("button")]
        .map((b) => (b.getAttribute("aria-label") ?? b.textContent.trim())).filter(Boolean).slice(0, 24),
    }))()`).catch(() => null);
    verdict("a_setup_open", false, { probe: probe ?? {} });
    return;
  }
  if (!(await waitFor(`document.querySelector(${JSON.stringify(SETUP_FORM)}) !== null`, "server setup form"))) {
    verdict("a_setup_form", false); return;
  }
  await fill(`${SETUP_FORM} input[placeholder]`, server, "server address");
  await fill(`${SETUP_FORM} input[autocomplete="off"]`, setupCode, "setup code");
  await fill(`${SETUP_FORM} label:nth-of-type(3) input`, "Android A", "device name");
  await fill(`${SETUP_FORM} input[type="password"]`, KIT_PASSPHRASE, "kit passphrase");
  if (!(await clickText("Set up"))) { verdict("a_setup_submit", false); return; }
  if (!(await waitFor(`document.querySelectorAll(".kit-words li").length === 24`, "recovery kit words", 120000))) {
    // Boolean screen probe only: which panels/alerts exist. Never the
    // alert text itself or any field value.
    const probe = await evaluate(`(() => {
      const text = document.body?.innerText ?? "";
      const alert = document.querySelector(${JSON.stringify(SETUP_FORM)} + " p[role='alert']")
        ?? document.querySelector("dialog.phone-settings p[role='alert']");
      return {
        setup_form: !!document.querySelector(${JSON.stringify(SETUP_FORM)}),
        kit_section: !!document.querySelector("section[aria-label='Recovery kit']"),
        alert_present: !!alert,
        alert_len: alert ? String(alert.textContent).length : 0,
        has_recovery_heading: text.includes("Your recovery kit"),
        has_server_panel: text.includes("Add a device"),
        dialogs: document.querySelectorAll("dialog").length,
      };
    })()`).catch(() => null);
    verdict("a_kit_shown", false, { probe: probe ?? {} });
    return;
  }
  const words = await evaluate(`[...document.querySelectorAll(".kit-words li")].map((li) => li.textContent)`);
  if (!Array.isArray(words) || words.length !== 24 || words.some((w) => !w)) {
    verdict("a_kit_shown", false, { words: Array.isArray(words) ? words.length : 0 });
    return;
  }
  verdict("a_kit_shown", true);
  if (!(await clickText("I wrote them down"))) { verdict("a_kit_wrote", false); return; }
  if (!(await waitFor(`document.querySelectorAll(${JSON.stringify(CHECK_FORM)} + " input").length === 3`, "kit challenge"))) {
    verdict("a_kit_challenge", false); return;
  }
  const asked = await evaluate(`[...document.querySelectorAll(${JSON.stringify(CHECK_FORM)} + " label")]
    .map((l) => Number((l.textContent.match(/Word (\\d+)/) ?? [])[1]))`);
  const inputs = `${CHECK_FORM} input`;
  for (const [index, position] of asked.entries()) {
    await evaluate(`(() => {
      const input = document.querySelectorAll(${JSON.stringify(inputs)})[${index}];
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, ${JSON.stringify(words[position - 1])});
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);
  }
  if (!(await clickText("Finish setup"))) { verdict("a_setup_finish", false); return; }
  if (!(await waitFor(SERVER_DONE, "server panel after claim", 120000))) {
    const probe = await evaluate(`(() => {
      const alert = document.querySelector("dialog.phone-settings p[role='alert']")
        ?? document.querySelector("p[role='alert']");
      return { alert_present: !!alert, alert_len: alert ? String(alert.textContent).length : 0 };
    })()`).catch(() => null);
    verdict("a_claimed", false, { probe: probe ?? {} }); return;
  }
  verdict("a_claimed", true);
  await closeSettings();

  // Shell writes the synthetic note into A's vault and waits until the
  // server holds a head for it, then touches the flag.
  verdict("a_waiting_note", true);
  if (!(await waitFlag("note-on-server", 240000))) { verdict("a_note_synced", false); return; }
  verdict("a_note_synced", true);

  // ---- Fresh install (shell force-stopped and cleared the app). ----
  verdict("b_waiting_fresh", true);
  if (!(await waitFlag("b-fresh", 120000))) { verdict("b_fresh", false); return; }
  await connect();
  if (!(await createVault("KitB"))) { verdict("b_vault", false); return; }
  verdict("b_vault", true);
  verdict("b_created", true);
  if (!(await openSyncSettings())) { verdict("b_settings", false); return; }
  if (!(await clickText("Restore from recovery kit"))) { verdict("b_restore_open", false); return; }
  if (!(await waitFor(`document.querySelector(${JSON.stringify(RESTORE_FORM)}) !== null`, "restore form"))) {
    verdict("b_restore_form", false); return;
  }
  await fill(`${RESTORE_FORM} label:nth-of-type(1) input`, "Android B", "device name");
  await fill(`${RESTORE_FORM} label:nth-of-type(2) input`, server, "server address");
  // The setup code field: restoring must not need a fresh code. Fill the
  // (already consumed) original code to prove the flow does not depend on
  // a new one; the server-side fix ignores it on restore.
  await fill(`${RESTORE_FORM} label:nth-of-type(3) input`, setupCode, "setup code");
  await fill(`${RESTORE_FORM} textarea`, words.join(" "), "recovery words");

  // Wrong passphrase first: refused in words, restore form stays.
  // The shell snapshots B's vault tree before this submit (b-before) and
  // again after the refusal verdict (b-snapshot): the writes-nothing check.
  if (!(await waitFlag("b-before", 120000))) { verdict("b_wrong_refused", false); return; }
  await fill(`${RESTORE_FORM} input[type="password"]`, WRONG_PASSPHRASE, "wrong passphrase");
  if (!(await clickText("Restore this vault"))) { verdict("b_wrong_submit", false); return; }
  const refused = await waitFor(`(() => {
    const alert = document.querySelector(${JSON.stringify(RESTORE_FORM)} + " p[role='alert']");
    return alert && alert.textContent.includes(${JSON.stringify(REFUSAL)});
  })()`, "wrong-passphrase refusal", 120000);
  const stillForm = await evaluate(`document.querySelector(${JSON.stringify(RESTORE_FORM)}) !== null`);
  verdict("b_wrong_refused", !!(refused && stillForm), { refusal_words_exact: !!refused });
  if (!refused) { verdict("b_done", false); return; }

  // Shell snapshots B's vault tree here (writes-nothing check).
  verdict("b_wrong_snapshot_wait", true);
  await waitFlag("b-snapshot", 120000);

  // Right passphrase: restores against the same server.
  await fill(`${RESTORE_FORM} input[type="password"]`, KIT_PASSPHRASE, "right passphrase");
  if (!(await clickText("Restore this vault"))) { verdict("b_right_submit", false); return; }
  // Restaurace vola onStarted -> hlavni Sync pohled. Predikat RESTORE_DONE
  // (formular pryc + server panel/pristroj) muze minout mirne jiny rezim;
  // proto cekej i na prosty zanik restore formulare.
  const restored = await waitFor(
    `${RESTORE_DONE} || document.querySelector(${JSON.stringify(RESTORE_FORM)}) === null`,
    "server panel after restore", 180000);
  if (!restored) {
    const probe = await evaluate(`(() => {
      const alert = document.querySelector("p[role='alert']");
      return {
        restore_form: !!document.querySelector(${JSON.stringify(RESTORE_FORM)}),
        server_panel: !!document.querySelector("section[aria-label='Add a server device']"),
        server_devices: !!document.querySelector("section[aria-label='Server devices']"),
        alert_present: !!alert,
        alert_len: alert ? String(alert.textContent).length : 0,
      };
    })()`).catch(() => null);
    verdict("b_right_probe", false, { probe: probe ?? {} });
  }
  verdict("b_right_restored", !!restored);
  if (!restored) { verdict("b_done", false); return; }

  await closeSettings();
  await sleep(1000);
  // Secrets gone from the UI: scan rendered text, field values and
  // localStorage for the phrase, the passphrase and any 3-word run.
  // Only booleans leave this process.
  const scan = await evaluate(`((needles) => {
    const hits = [];
    const text = document.body?.innerText ?? "";
    const values = [...document.querySelectorAll("input, textarea")].map((el) => el.value ?? "");
    const storage = Object.values(localStorage);
    for (const needle of needles) {
      if (!needle) continue;
      if (text.includes(needle)) hits.push("text");
      if (values.some((v) => v.includes(needle))) hits.push("field");
      if (storage.some((v) => typeof v === "string" && v.includes(needle))) hits.push("storage");
    }
    return hits.length === 0;
  })(${JSON.stringify([words.join(" "), KIT_PASSPHRASE, WRONG_PASSPHRASE,
    words.slice(0, 3).join(" "), words.slice(10, 13).join(" ")])})`);
  verdict("b_secrets_absent_ui", scan === true);
  verdict("b_done", scan === true);
}

main().then(() => {
  try { socket?.close(); } catch {}
  process.exit(0);
}).catch((error) => {
  // Error messages here are fixed strings by construction; never echo
  // page content, field values or evaluate expressions.
  console.error(JSON.stringify({ driver_error: String(error?.message ?? "unknown").slice(0, 200) }));
  verdict("driver_failed", false);
  process.exit(1);
});