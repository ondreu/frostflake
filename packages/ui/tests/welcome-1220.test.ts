import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sampleNotebook, WELCOME_COPY } from "../src/welcome-copy.ts";
import { nearest } from "../src/welcome-keys.ts";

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
  assert.match(welcome, /<FirstChoice cover=\{OBJECTS_COVER\}[\s\S]*?primary/, "a notebook of objects is the primary way to the first one");
  assert.match(welcome, /<FirstChoice cover=\{OWN_WAY_COVER\}[\s\S]*?quiet/, "the person's own way is there, drawn smaller");
});

test("Open a folder opens existing Markdown files", () => {
  assert.equal(WELCOME_COPY.openFolder, "Open a folder");
  assert.match(WELCOME_COPY.openDescription, /Markdown/i);
  const welcome = source("welcome.tsx");
  assert.match(welcome, /host\.openExternalFolder\s*\n?\s*\?\s*await host\.openExternalFolder\(\)/,
    "the secondary choice uses the host's existing folder flow");
  assert.doesNotMatch(body(welcome, "async function openOther(told = false)", "async function forget("), /seedPlan|createVault/,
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
  assert.match(welcome, /start = "objects"[\s\S]*useState<NotebookStyle>\(start\)/, "objects are chosen to begin with");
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
  assert.match(welcome, /className: "welcome-vault"/, "each recent notebook opens from the list");
});

test("The example files are in Snowbox only, which is made once and opened after that", () => {
  assert.equal(WELCOME_COPY.snowbox, "Snowbox");
  const welcome = source("welcome.tsx");
  const sample = body(welcome, "async function openSample()", "async function openOther(told = false)");
  assert.match(sample, /sampleNotebook\(vaults \?\? \[\]\)[\s\S]*await open\(there\.location\)[\s\S]*guide: true/, "one that is there opens; else it is made");
  const web = readFileSync(new URL("../../../apps/web/src/vault-host.ts", import.meta.url), "utf8");
  assert.match(web, /core\.seedPlan\(today, true, [^)]*guide/, "only Snowbox asks the core for its files");
});

test("A sample notebook made under its earlier name, Guide, still opens", () => {
  const vault = (name: string, more = {}) => ({ name, kind: "app", writable: true, ...more });
  assert.equal(sampleNotebook([vault("Notes")]), undefined);
  assert.equal(sampleNotebook([vault("Notes"), vault("Guide")])?.name, "Guide");
  assert.equal(sampleNotebook([vault("Guide"), vault("Snowbox")])?.name, "Snowbox", "the one of today comes first");
  assert.equal(sampleNotebook([vault("Guide", { kind: "external" }), vault("Snowbox", { writable: false })]), undefined, "a folder of the person's own is not the sample");
});

test("The arrow keys go to what stands next, straight ahead first", () => {
  const at = (left: number, top: number, width = 100, height = 40) => ({ left, top, right: left + width, bottom: top + height });
  // A notebook, its menu, the next notebook, and a way in beside them.
  const places = [at(0, 0), at(110, 0, 40), at(0, 50), at(300, 60)];
  assert.equal(nearest("ArrowDown", places[0], places), 2);
  assert.equal(nearest("ArrowRight", places[0], places), 1);
  assert.equal(nearest("ArrowRight", places[2], places), 3);
  assert.equal(nearest("ArrowUp", places[2], places), 0);
  assert.equal(nearest("ArrowLeft", places[0], places), -1);
});

test("An import ends in the imported notebook also when it began in Settings", () => {
  const settings = body(source("settings.tsx"), "<ImportWizard", "/>");
  assert.match(settings, /onDone=/, "Settings goes on with the notebook the import opened");
  assert.match(settings, /mayOpen=\{mayLeave\}/, "after asking about what is not saved in the one at hand");
});
