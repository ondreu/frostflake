// Drives the Android WebView over the Chrome DevTools protocol for
// scripts/android_smoke.sh. The shell script owns adb, installation, and the
// byte checks; this file only clicks through the shared UI.
//
//   node scripts/android_smoke_cdp.mjs <port> create-vault <name>
//   node scripts/android_smoke_cdp.mjs <port> edit-note <marker> <replacement>

const [, , portArg, command, ...args] = process.argv;
const port = Number(portArg);
if (!port || !command) {
  console.error("usage: android_smoke_cdp.mjs PORT create-vault NAME | edit-note MARKER REPLACEMENT");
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
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text;
    throw new Error(detail);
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
    (candidate) => candidate.textContent.trim() === ${JSON.stringify(text)}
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
  if (!(await evaluate(clickByText("Create a vault")))) {
    throw new Error("the welcome screen has no Create a vault button");
  }
  await waitFor("document.querySelector('form.welcome-card') !== null", "the create form");
  if (!(await evaluate(setInput("form.welcome-card input", name)))) {
    throw new Error("the create form has no name input");
  }
  await waitFor(
    `(() => {
      const button = [...document.querySelectorAll("form.welcome-card button")].find(
        (candidate) => candidate.textContent.trim() === "Create vault"
      );
      return button && !button.disabled;
    })()`,
    "the Create vault button to become enabled"
  );
  if (!(await evaluate(clickByText("Create vault")))) {
    throw new Error("the create form has no Create vault button");
  }
  // The page reloads after the vault opens.
  await waitFor("document.querySelector('.vault-panel') !== null || document.querySelector('.editor') !== null", "the editor after creating the vault", 120000);
  console.log(JSON.stringify({ vault: name, created: true }));
}

async function editNote(marker, replacement) {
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
  if (!(await evaluate(clickByText("Search")))) {
    throw new Error("the search panel has no Search button");
  }
  await waitFor(
    `[...document.querySelectorAll(".search-results button")].some((button) => button.textContent.includes("Smoke note.md"))`,
    "the seeded note in search results",
    60000
  );
  await evaluate(`(() => {
    const button = [...document.querySelectorAll(".search-results button")].find(
      (candidate) => candidate.textContent.includes("Smoke note.md")
    );
    button.click();
    return true;
  })()`);
  await waitFor(
    `[...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Source")`,
    "the note header"
  );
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

  const replacementSelector = "form.replacement textarea";
  await waitFor(`document.querySelector(${JSON.stringify(replacementSelector)}) !== null`, "the replacement field");
  if (!(await evaluate(setInput(replacementSelector, replacement, "HTMLTextAreaElement")))) {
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
  if (!(await evaluate(clickByText("Save change")))) {
    throw new Error("the editor has no Save change button");
  }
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
} else {
  throw new Error(`unknown command: ${command}`);
}

socket.close();
process.exit(0);
