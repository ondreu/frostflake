// Drives the Android WebView over the Chrome DevTools protocol for
// scripts/android_smoke.sh. The shell script owns adb, installation, external
// file changes, and byte checks; this file only clicks through the shared UI.
//
//   node scripts/android_smoke_cdp.mjs PORT create-vault NAME
//   node scripts/android_smoke_cdp.mjs PORT edit-note MARKER REPLACEMENT
//   node scripts/android_smoke_cdp.mjs PORT prepare-edit MARKER REPLACEMENT
//   node scripts/android_smoke_cdp.mjs PORT save-change [conflict]
//   node scripts/android_smoke_cdp.mjs PORT reload-note EXPECTED
//   node scripts/android_smoke_cdp.mjs PORT check-draft MARKER EXPECTED

const [, , portArg, command, ...args] = process.argv;
const port = Number(portArg);
if (!port || !command) {
  console.error("usage: android_smoke_cdp.mjs PORT create-vault|edit-note|prepare-edit|save-change|reload-note|check-draft ...");
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function targets() {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!response.ok) throw new Error(`devtools list: HTTP ${response.status}`);
  return response.json();
}

async function connect() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const list = await targets();
      const page = list.find((target) => target.type === "page" && target.webSocketDebuggerUrl);
      if (page) {
        const socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          socket.addEventListener("open", resolve, { once: true });
          socket.addEventListener("error", reject, { once: true });
        });
        return socket;
      }
    } catch {
      // The WebView socket appears a moment after the activity starts.
    }
    await sleep(250);
  }
  throw new Error("the WebView devtools target did not appear");
}

const socket = await connect();
let nextId = 1;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  }
});

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  }
  return result.result?.value;
}

async function waitFor(expression, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      if (await evaluate(expression)) return;
      lastError = "not yet";
    } catch (error) {
      // A page reload destroys the execution context; retry on the new one.
      lastError = error.message;
    }
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${label}: ${lastError}`);
}

const clickByText = (text) => `(() => {
  const button = [...document.querySelectorAll("button")].find(
    (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent.trim()) === ${JSON.stringify(text)}
  );
  if (!button) return false;
  button.click();
  return true;
})()`;

const setInput = (selector, value, prototype = "HTMLInputElement") => `(() => {
  const input = document.querySelector(${JSON.stringify(selector)});
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(window[${JSON.stringify(prototype)}].prototype, "value").set;
  setter.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;

async function createVault(name) {
  await waitFor("document.querySelector('.welcome') !== null", "the welcome screen");
  if (!(await evaluate(clickByText("Create a notebook")))) {
    throw new Error("the welcome screen has no Create a notebook button");
  }
  await waitFor("document.querySelector('form.welcome-card') !== null", "the create form");
  if (!(await evaluate(setInput("form.welcome-card input", name)))) {
    throw new Error("the create form has no name input");
  }
  await waitFor(
    `(() => {
      const button = [...document.querySelectorAll("form.welcome-card button")].find(
        (candidate) => candidate.textContent.trim() === "Create notebook"
      );
      return button && !button.disabled;
    })()`,
    "the Create notebook button to become enabled"
  );
  if (!(await evaluate(clickByText("Create notebook")))) {
    throw new Error("the create form has no Create notebook button");
  }
  // The page reloads after the vault opens; the phone shell has no editor.
  await waitFor(
    "document.querySelector('.vault-panel') !== null || document.querySelector('.editor') !== null || document.querySelector('.phone-shell') !== null",
    "the editor after creating the vault",
    120000
  );
  console.log(JSON.stringify({ vault: name, created: true }));
}

async function openSource(marker) {
  // A cold app starts on the welcome screen even when a vault exists.
  if (await evaluate("document.querySelector('.welcome') !== null")) {
    await waitFor(
      `[...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Smoke")`,
      "the recent Smoke vault",
      30000
    );
    await evaluate(clickByText("Smoke"));
    await waitFor(
      "document.querySelector('.phone-shell') !== null || document.querySelector('.vault-panel') !== null || document.querySelector('.editor') !== null",
      "the vault after opening it",
      60000
    );
  }
  const phone = await evaluate("document.querySelector('.phone-shell') !== null");
  if (phone) {
    // A note already open behind a panel keeps its docPath, so MobileShell
    // will not switch back to it when the same search hit is opened. Reload
    // to the list first; this also exercises the app's external-change path.
    if (await evaluate("document.querySelector('.phone-doc') !== null || document.querySelector('.phone-panel') !== null")) {
      await evaluate("location.reload()");
      await sleep(1500);
      await waitFor("document.querySelector('.phone-list') !== null || document.querySelector('.welcome') !== null || document.querySelector('.phone-dock') !== null", "the phone shell after reload", 30000);
      // A cold reload lands on Recent vaults; open it again before searching.
      if (await evaluate("document.querySelector('.welcome') !== null")) {
        await waitFor(
          `[...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Smoke")`,
          "the recent Smoke vault after reload", 30000
        );
        await evaluate(clickByText("Smoke"));
        await waitFor("document.querySelector('.phone-list') !== null || document.querySelector('.phone-dock') !== null", "the phone shell after reopening the vault", 30000);
      }
      // The dock can reopen on a non-Explorer tab; Search lives in Explorer.
      if (!(await evaluate("document.querySelector('.phone-list') !== null"))) {
        await evaluate(clickByText("Explorer"));
        await waitFor("document.querySelector('.phone-list') !== null", "the Explorer tab after reload", 15000);
      }
    }
    // The dock can open on a different tab (Tasks/Inbox); Search lives in
    // the Explorer header, so switch to that tab first.
    if (!(await evaluate("document.querySelector('button[aria-label=\"Search\"]') !== null"))) {
      await evaluate(clickByText("Explorer"));
      await waitFor("document.querySelector('.phone-list') !== null", "the Explorer tab", 15000);
    }
    if (!(await evaluate("(() => { const button = document.querySelector('button[aria-label=\"Search\"]'); if (!button) return false; button.click(); return true; })()"))) {
      const state = await evaluate(`({ body: document.body.innerText.slice(0, 600), classes: [...document.querySelectorAll('.welcome,.phone-shell,.phone-list,.phone-doc,.phone-panel')].map((n) => n.className) })`);
      throw new Error(`the phone shell has no Search button: ${JSON.stringify(state)}`);
    }
    await waitFor("document.querySelector('.mobile-search input') !== null", "the phone search field");
    if (!(await evaluate(setInput(".mobile-search input", "Smoke")))) {
      throw new Error("the phone search field could not be filled");
    }
    await waitFor(
      `[...document.querySelectorAll(".mobile-search-hit, .mobile-search-fallback button")].some((button) => button.textContent.includes("Smoke-note"))`,
      "the seeded note in phone search results",
      60000
    );
    await evaluate(`(() => {
      const button = [...document.querySelectorAll(".mobile-search-hit, .mobile-search-fallback button")].find(
        (candidate) => candidate.textContent.includes("Smoke-note")
      );
      button.click();
      return true;
    })()`);
    await waitFor("document.querySelector('.phone-doc') !== null", "the phone note view");
  } else {
    await waitFor("document.querySelector('form.open-note input') !== null", "the search form");
    if (!(await evaluate(setInput("form.open-note input", "Smoke")))) {
      throw new Error("the search form has no input");
    }
    await waitFor(
      `(() => {
        const button = [...document.querySelectorAll("button")].find(
          (candidate) => candidate.textContent.trim() === "Search"
        );
        return button && !button.disabled;
      })()`,
      "the Search button to become enabled"
    );
    if (!(await evaluate(clickByText("Search")))) throw new Error("the search panel has no Search button");
    await waitFor(
      `[...document.querySelectorAll(".search-results button")].some((button) => button.textContent.includes("Smoke-note.md"))`,
      "the seeded note in search results",
      60000
    );
    await evaluate(`(() => {
      const button = [...document.querySelectorAll(".search-results button")].find(
        (candidate) => candidate.textContent.includes("Smoke-note.md")
      );
      button.click();
      return true;
    })()`);
  }
  await waitFor(
    `[...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Source")
      || document.querySelector('button[aria-label="More"]') !== null`,
    "the note header",
    30000
  );
  // On the phone shell the view toggle lives in the More menu.
  if (!(await evaluate(`[...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Source")`))) {
    if (!(await evaluate("(() => { const button = document.querySelector('button[aria-label=\"More\"]'); if (!button) return false; button.click(); return true; })()"))) {
      throw new Error("the phone note has no More menu");
    }
    await waitFor(
      `[...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Source")`,
      "the Source menu item", 10000
    );
  }
  await evaluate(clickByText("Source"));
  await waitFor("document.querySelector('.editor textarea') !== null", "the source textarea");
  const selection = await evaluate(`(() => {
    const area = document.querySelector(".editor textarea");
    const start = area.value.indexOf(${JSON.stringify(marker)});
    if (start < 0) return { start, value: area.value };
    area.focus();
    area.setSelectionRange(start, start + ${marker.length});
    area.dispatchEvent(new Event("select", { bubbles: true }));
    area.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "ArrowRight" }));
    return { start, value: area.value };
  })()`);
  if (!selection || selection.start < 0) {
    throw new Error(`the marker ${marker} is not in the note: ${JSON.stringify(selection)}`);
  }
}

async function prepareEdit(marker, replacement) {
  await openSource(marker);
  const selector = "form.replacement textarea";
  await waitFor(`document.querySelector(${JSON.stringify(selector)}) !== null`, "the replacement field");
  if (!(await evaluate(setInput(selector, replacement, "HTMLTextAreaElement")))) {
    throw new Error("the replacement field could not be filled");
  }
  await waitFor(
    `(() => {
      const button = [...document.querySelectorAll("button")].find(
        (candidate) => candidate.textContent.trim() === "Save change"
      );
      return button && !button.disabled;
    })()`,
    "the Save change button to become enabled"
  );
  console.log(JSON.stringify({ prepared: true, marker, replacement }));
}

async function saveChange(expectConflict) {
  if (!(await evaluate(clickByText("Save change")))) {
    throw new Error("the editor has no Save change button");
  }
  await sleep(1000);
  const state = await evaluate(`({
    body: document.body.innerText,
    draft: document.querySelector("form.replacement textarea")?.value ?? null,
    source: document.querySelector(".editor textarea")?.value ?? null,
  })`);
  if (expectConflict && !state.body.includes("changed outside this editor")) {
    throw new Error(`the save was not refused as a conflict: ${JSON.stringify(state.body.slice(-800))}`);
  }
  console.log(JSON.stringify({ saved: !expectConflict, conflict: expectConflict, draft: state.draft, source: state.source }));
}

async function reloadNote(expected) {
  await waitFor(
    `[...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Reload latest version")
      || document.querySelector('button[aria-label="More"]') !== null`,
    "the reload control", 30000
  );
  if (!(await evaluate(`[...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Reload latest version")`))) {
    await evaluate("(() => { const button = document.querySelector('button[aria-label=\"More\"]'); if (button) button.click(); return !!button; })()");
  }
  await waitFor(
    `[...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Reload latest version")`,
    "the reload button", 10000
  );
  if (!(await evaluate(clickByText("Reload latest version")))) throw new Error("the reload button did not click");
  await sleep(1000);
  const source = await evaluate(`document.querySelector(".editor textarea")?.value ?? null`);
  if (source === null || !source.includes(expected)) {
    throw new Error(`reload did not show ${JSON.stringify(expected)}: ${JSON.stringify(source)}`);
  }
  console.log(JSON.stringify({ reloaded: true, expected }));
}

async function checkDraft(marker, expected) {
  await openSource(marker);
  const draft = await evaluate(`document.querySelector("form.replacement textarea")?.value ?? null`);
  if (draft !== expected) {
    throw new Error(`the unsaved draft was not kept across restart: expected ${JSON.stringify(expected)}, got ${JSON.stringify(draft)}`);
  }
  console.log(JSON.stringify({ draftSurvived: true, expected }));
}

async function editNote(marker, replacement) {
  await prepareEdit(marker, replacement);
  await saveChange(false);
  await waitFor(
    `(() => {
      const button = [...document.querySelectorAll("button")].find(
        (candidate) => candidate.textContent.trim() === "Save change"
      );
      return !button || button.disabled;
    })()`,
    "the save to finish",
    60000
  );
  console.log(JSON.stringify({ edited: true, marker, replacement }));
}

if (command === "create-vault") {
  await createVault(args[0] ?? "Smoke");
} else if (command === "edit-note") {
  await editNote(args[0] ?? "MARKER", args[1] ?? "Android smoke edit");
} else if (command === "prepare-edit") {
  await prepareEdit(args[0] ?? "MARKER", args[1] ?? "Draft");
} else if (command === "save-change") {
  await saveChange(args[0] === "conflict");
} else if (command === "reload-note") {
  await reloadNote(args[0] ?? "");
} else if (command === "check-draft") {
  await checkDraft(args[0] ?? "MARKER", args[1] ?? "Draft");
} else {
  throw new Error(`unknown command: ${command}`);
}

socket.close();
process.exit(0);