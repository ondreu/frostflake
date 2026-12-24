import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { WELCOME_COPY } from "../src/welcome-copy.ts";

/**
 * Slice 2 of docs/design/object-notebook.md: two clear ways in, no presets,
 * and a Welcome screen that needs no WASM before the first click. These
 * assertions read the real copy module and the real source so they fail on
 * the pre-slice tree.
 */
const source = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const body = (text: string, start: string, end: string) => {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `missing ${start}`);
  const to = text.indexOf(end, from);
  assert.ok(to > from, `missing ${end}`);
  return text.slice(from, to);
};

test("New notebook is the primary way in and says what it is in plain words", () => {
  assert.equal(WELCOME_COPY.newNotebook, "New notebook");
  assert.match(WELCOME_COPY.newNotebookDescription, /objects or your own folders/i);
  const welcome = source("welcome.tsx");
  assert.match(welcome, /WELCOME_COPY\.newNotebook/, "the primary choice uses the new copy");
  assert.match(welcome, /primary/, "the primary choice is marked for the renderer");
});

test("Open a folder opens existing Markdown files", () => {
  assert.equal(WELCOME_COPY.openFolder, "Open a folder");
  assert.match(WELCOME_COPY.openDescription, /Markdown/i);
  const welcome = source("welcome.tsx");
  assert.match(welcome, /host\.openExternalFolder\s*\n?\s*\?\s*await host\.openExternalFolder\(\)/,
    "the secondary choice uses the host's existing folder flow");
  assert.doesNotMatch(body(welcome, "async function openOther()", "async function forget("), /seedPlan|createVault/,
    "opening a folder never seeds or creates a notebook");
});

test("The create form keeps a name and a location, and offers no example files", () => {
  const welcome = source("welcome.tsx");
  const form = body(welcome, "function CreateVault(", "function WelcomeChoice(");
  assert.match(form, /value=\{name\}/, "the name field stays");
  assert.match(form, /welcome-vaultName|welcome\.vaultName/, "the Name label stays");
  assert.match(form, /welcome-where/, "the desktop location picker stays");
  assert.match(form, /welcome\.createSubmit", "Create notebook"/, "the plain create button stays");
  assert.doesNotMatch(form, /type="checkbox"|starter/, "a new notebook holds no example files");
  assert.match(form, /host\.onProgress\?\.\("creating"\)/, "creation progress stays");
  assert.match(form, /host\.onProgress\?\.\("error"\)/, "creation failure stays");
});

test("Creating a notebook writes the object marker through the shared seed plan", () => {
  const host = readFileSync(new URL("../../../apps/web/src/vault-host.ts", import.meta.url), "utf8");
  assert.match(host, /core\.seedPlan\(today, true,/, "the web host asks for the object seed");
  const rust = readFileSync(new URL("../../../crates/pkm-vault-fs/src/seed.rs", import.meta.url), "utf8");
  assert.match(rust, /fn seed_object_notebook\(&self, guide: bool\)/, "the native host has the object seed");
});

test("Welcome renders before core or template WASM is loaded", () => {
  const main = readFileSync(new URL("../../../apps/web/src/main.tsx", import.meta.url), "utf8");
  const start = body(main, "async function start(): Promise<void> {", "void start().catch(");
  assert.match(start, /<SettingsProvider>[\s\S]*<Welcome host=\{host\}/, "the welcome screen renders in start()");
  assert.doesNotMatch(start, /loadCoreOnce|import\("\.\/core\.ts"\)/, "start() does not load the core");
  assert.match(main, /seedPlan: async[\s\S]*?loadCoreOnce\(\)\)?\.seedPlan/, "the core loads on Create through seedPlan");
});

test("A new notebook asks how notes are kept: objects first, or the person's own way", () => {
  const welcome = source("welcome.tsx");
  const styles = body(welcome, "const NOTEBOOK_STYLES", "];");
  assert.match(styles, /value: "objects"[\s\S]*recommended: true[\s\S]*value: "folders"/, "objects come first, recommended");
  assert.doesNotMatch(body(styles, 'value: "folders"', "}"), /recommended/);
  assert.match(welcome, /useState<NotebookStyle>\("objects"\)/, "objects are chosen to begin with");
  const web = readFileSync(new URL("../../../apps/web/src/vault-host.ts", import.meta.url), "utf8");
  assert.match(web, /folders \? \[\] : await core\.seedPlan/, "the person's own way writes no files");
});

test("No preset choice and no sliders remain on Welcome", () => {
  const welcome = source("welcome.tsx");
  assert.doesNotMatch(welcome, /welcome-profile|welcome-slider|startFrom|customize/, "no preset or slider controls");
  const copy = source("welcome-copy.ts");
  assert.doesNotMatch(copy, /PRESET_DESCRIPTIONS|presetDescription|welcomeHint/, "no preset copy is left");
});

test("The recent notebooks list stays", () => {
  const welcome = source("welcome.tsx");
  assert.match(welcome, /welcome\.yourNotebooks/, "recent notebooks remain on the welcome screen");
  assert.match(welcome, /className="welcome-vault"/, "each recent notebook opens from the list");
});

test("The example files are in the Guide only, which is made once and opened after that", () => {
  assert.equal(WELCOME_COPY.guide, "Guide");
  const welcome = source("welcome.tsx");
  const guide = body(welcome, "async function openGuide()", "async function openOther()");
  assert.match(guide, /vaults\?\.find\([\s\S]*await open\(there\.location\)[\s\S]*guide: true/, "one that is there opens; else it is made");
  const web = readFileSync(new URL("../../../apps/web/src/vault-host.ts", import.meta.url), "utf8");
  assert.match(web, /core\.seedPlan\(today, true, [^)]*guide/, "only the Guide asks the core for its files");
});
