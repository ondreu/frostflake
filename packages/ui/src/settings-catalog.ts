import { t } from "./i18n.ts";
import { THEMES } from "./theme.ts";

// Settings: which pages exist, how they are grouped, and what search finds.
// No React and no storage here, so node --test covers it. A page an app adds
// (Sync, Safety, AI, ...) lands in its group by id; an id this file does not
// know still shows, in the last group before Keyboard and About.

export type PageGroup = { id: string; name: string; pages: readonly string[] };

export const PAGE_GROUPS: readonly PageGroup[] = [
  { id: "look", name: t("settings.group.look", "Look & writing"), pages: ["appearance", "workspace", "editor"] },
  { id: "notes", name: t("settings.group.notes", "Notes"), pages: ["daily", "tasks", "inbox", "objects", "files", "search"] },
  { id: "vault", name: t("settings.group.vault", "This vault"), pages: ["vault", "sync", "safety"] },
  { id: "privacy", name: t("settings.group.privacy", "AI & privacy"), pages: ["ai", "privacy"] },
  { id: "other", name: t("settings.group.other", "More"), pages: [] },
  { id: "app", name: "", pages: ["keyboard", "about"] },
];

/** Pages that moved into another one: links to the old id still open the right place. */
const MOVED: Readonly<Record<string, string>> = { "artifact-permissions": "privacy", "vault-look": "vault", spelling: "editor" };

export function pageFor(id: string): string {
  return MOVED[id] ?? id;
}

/** The pages in their groups, in the order above; empty groups are left out. */
export function groupPages<T extends { id: string }>(pages: readonly T[]): { id: string; name: string; pages: T[] }[] {
  const known = new Set(PAGE_GROUPS.flatMap((group) => group.pages));
  return PAGE_GROUPS.map(({ id, name, pages: ids }) => ({
    id, name,
    pages: id === "other" ? pages.filter((page) => !known.has(page.id))
      : ids.flatMap((wanted) => pages.filter((page) => page.id === wanted)),
  })).filter((group) => group.pages.length > 0);
}

const device = t("settings.scope.device", "On this device, for all vaults");

/** Where settings are kept; `shared` is said instead while the user has another device that has them, too (`own-settings.ts`). */
export type Scope = { text: string; shared?: string };
export const SCOPE = {
  device: { text: device },
  vault: { text: t("settings.scope.vault", "Saved in this vault") },
  travels: { text: device, shared: t("settings.scope.shared", "Shared with your other devices") },
  notebook: { text: t("settings.scope.notebook", "On this device, for this vault"), shared: t("settings.scope.sharedVault", "For this vault, shared with your other devices") },
} satisfies Record<string, Scope>;

/** Where a page's settings are kept; a page whose cards differ says it on the cards. */
export const PAGE_SCOPE: Readonly<Record<string, Scope>> = {
  appearance: SCOPE.travels, editor: SCOPE.travels, files: SCOPE.notebook,
  workspace: { text: device, shared: t("settings.scope.sharedHome", "Home is shared with your other devices") },
  search: SCOPE.device,
  objects: SCOPE.vault,
};

/** A setting search can open: its row's title and other words people use for it. `wide` rows are not on a phone; `rare` ones only where the page says so (`with`). */
export type SettingEntry = { page: string; label: string; words?: string; wide?: boolean; rare?: boolean;
  /** The choice on its page it is behind (settings-parts.tsx). */
  part?: string };

export const SETTING_ENTRIES: readonly SettingEntry[] = [
  { page: "appearance", label: t("settings.own", "Use own settings on this device"), words: "share sync same other devices phone computer" },
  { page: "appearance", label: t("settings.theme", "Theme"), words: "dark light mode night system" },
  { page: "appearance", label: t("settings.scheme", "Color scheme"), words: `palette colours ${THEMES.flatMap(({ light, dark }) => [light?.name, dark?.name]).join(" ").replace(/\b(Light|Dark)\b/g, "")}` },
  { page: "appearance", label: t("settings.accent", "Accent"), words: "color colour highlight links buttons" },
  { page: "appearance", label: t("settings.background", "Background"), words: "color colour canvas" },
  { page: "appearance", label: t("settings.shadows", "Panel shadows"), words: "elevation depth" },
  { page: "appearance", label: t("settings.spacing", "Spacing"), words: "density compact comfortable" },
  { page: "appearance", label: t("settings.dates.short", "Short date"), words: "format day month year locale region" },
  { page: "appearance", label: t("settings.dates.long", "Long date"), words: "format day month year weekday locale region" },
  { page: "appearance", label: t("settings.uiTextSize", "Interface text size"), words: "font zoom bigger smaller" },
  { page: "appearance", label: t("settings.reduceMotion", "Reduce motion"), words: "animation effects accessibility" },
  { page: "workspace", label: t("hearth.settings.home", "Home page"), words: "hearth quick access start" },
  { page: "workspace", label: t("settings.hearthAmbient", "Hearth ambient effects"), words: "embers animation glow" },
  { page: "workspace", label: t("welcome.snowfall", "Snowfall"), words: "welcome animation snow" },
  { page: "workspace", label: t("settings.sidePanelSections", "Side panel sections"), words: "outline backlinks properties similar info hide order inspector" },
  { page: "editor", label: t("settings.textSize", "Text size"), words: "font bigger smaller zoom" },
  { page: "editor", label: t("settings.noteFont", "Note font"), words: "typeface serif mono sans" },
  { page: "editor", label: t("settings.lineSpacing", "Line spacing"), words: "leading height" },
  { page: "editor", label: t("settings.blockSpacing", "Block spacing"), words: "paragraph gap margin" },
  { page: "editor", label: t("settings.caretBlink", "Caret blink"), words: "cursor blinking" },
  { page: "editor", label: t("settings.caretMotion", "Caret movement"), words: "cursor smooth animation" },
  { page: "editor", label: t("settings.lineWidth", "Line width"), words: "column readable full width", wide: true },
  { page: "editor", label: t("properties.placement", "Properties placement"), words: "frontmatter metadata yaml" },
  { page: "editor", label: t("settings.relativeDates", "Relative dates"), words: "today yesterday" },
  { page: "editor", label: t("settings.spellcheck", "Check spelling"), words: "spellcheck spelling dictionary typos language" },
  { page: "editor", label: t("settings.canvasWheel", "Mouse wheel on a canvas"), words: "zoom scroll pan trackpad" },
  { page: "files", label: t("settings.attachmentFolder", "Attachment folder"), words: "images pictures paste upload" },
  { page: "files", label: t("settings.excalidrawFolder", "Excalidraw folder"), words: "drawings sketches" },
  { page: "inbox", label: t("settings.inbox.show", "Show the inbox"), words: "capture hide" },
  { page: "inbox", label: t("rules.doneTrash", "Move to Trash"), words: "inbox capture done process finish delete" },
  { page: "inbox", label: t("rules.doneSet", "Change a property"), words: "inbox capture done process flag replace" },
  { page: "inbox", label: t("rules.doneFolder", "Move to a folder"), words: "inbox capture done process archive" },
  { page: "daily", label: t("settings.daily.format", "File name format"), words: "daily date yyyy-mm-dd journal folder rule" },
  { page: "daily", label: t("settings.daily.template", "Template note"), words: "daily journal" },
  { page: "daily", label: t("settings.daily.timeline", "Timeline"), words: "daily column journal outliner" },
  { page: "daily", label: t("settings.daily.carryOver", "Carry over unfinished tasks"), words: "daily todo" },
  { page: "tasks", label: t("rules.whichTasks", "Which checkboxes are tasks"), words: "tag filter every checkbox rule" },
  { page: "tasks", label: t("rules.taskTag", "Task tag"), words: "filter #task" },
  { page: "tasks", label: t("tasks.newTasks", "A new task is"), words: "object line daily note inline page create" },
  { page: "tasks", label: t("tasks.defaultView", "Default task view"), words: "list board matrix kanban" },
  { page: "tasks", label: t("tasks.defaultGroup", "Group the list by"), words: "tasks due priority note status" },
  { page: "tasks", label: t("tasks.defaultSort", "Sort tasks by"), words: "tasks urgency order due priority" },
  { page: "tasks", label: t("tasks.showCompletedInList", "Show completed tasks in List"), words: "done finished" },
  { page: "tasks", label: t("tasks.urgentWithin", "Matrix urgency in days"), words: "eisenhower due" },
  { page: "tasks", label: t("reminders.on", "Remind me of tasks"), words: "reminder notification alert daily morning summary due scheduled start time" },
  { page: "vault", label: t("vault.nameAndIcon", "Name and icon"), words: "rename vault notebook picture colour letter" },
  { page: "vault", label: t("import.settingsTitle", "Import notes…"), words: "notion obsidian folder migrate" },
  { page: "vault", label: t("vaultExport.row", "One ZIP with every file"), words: "export my vault download save copy backup everything" },
  { page: "vault", label: t("atRest.title", "Encryption at rest"), words: "security disk lost" },
  { page: "vault", label: t("tags.renameHeading", "Rename tag"), words: "tags maintenance" },
  { page: "sync", label: t("backgroundSync.on", "Sync while the app is closed"), words: "background battery wi-fi charging notification", rare: true },
  { page: "sync", label: t("sync.rules.trash", "Sync trash"), words: "deleted", part: "rules" },
  { page: "sync", label: t("sync.rules.exclude", "Extra exclude patterns"), words: "ignore skip files tag property hide not on this device", part: "rules" },
  { page: "sync", label: t("sync.rules.include", "Extra include patterns"), words: "files tag property", part: "rules" },
  { page: "safety", label: t("safety.dailyBackup", "Daily backup"), words: "zip copy" },
  { page: "safety", label: t("restore.title", "Restore a backup"), words: "zip copy bring back recover" },
  { page: "safety", label: t("safety.folder", "Backup folder"), words: "zip location" },
  { page: "safety", label: t("safety.retention", "Keep backups"), words: "retention history" },
  { page: "safety", label: t("storage.keep", "Keep older versions"), words: "history snapshots versions retention trim space" },
  { page: "safety", label: t("storage.title", "Storage on this device"), words: "size disk space vault versions" },
  { page: "safety", label: t("safety.includeTrash", "Include Recently deleted"), words: "trash backup" },
  { page: "ai", label: t("ai.provider", "Provider"), words: "model chat assistant openai anthropic ollama own key", part: "key" },
  { page: "ai", label: t("ai.shared", "Same provider and key in all vaults"), words: "vault share provider key separate", part: "key" },
  { page: "ai", label: t("ai.address", "Address"), words: "server url endpoint", part: "key" },
  { page: "ai", label: t("ai.key", "API key"), words: "token secret password forget", part: "key" },
  { page: "ai", label: t("ai.model", "Model"), words: "llm chat", part: "key" },
  { page: "workspace", label: t("ai.preset", "How much it asks"), words: "confirm consent automatic permission preset" },
  { page: "workspace", label: t("ai.sends", "Sending notes to the model"), words: "consent share privacy local always" },
  { page: "workspace", label: t("ai.writes", "Changing notes"), words: "write edit apply read only permission" },
  { page: "workspace", label: t("ai.searches", "Searching the web"), words: "internet research tavily exa searxng duckduckgo" },
  { page: "workspace", label: t("ai.searcher", "Search service"), words: "tavily exa searxng duckduckgo key" },
  { page: "workspace", label: t("ai.typing", "Show it writing in the note"), words: "cursor caret animation" },
  { page: "workspace", label: t("ai.attach", "Send the open note"), words: "attach context share" },
  { page: "ai", label: t("connected.list", "Connected agents"), words: "ai claude code codex hermes mcp client remove cut off device" },
  { page: "ai", label: t("agents.add", "Connect your agent"), words: "ai claude code codex hermes mcp program outside", part: "mcp" },
  { page: "ai", label: t("ai.mcpOnly", "Use only my own AI app"), words: "mcp claude code codex client connect", part: "mcp" },
  { page: "workspace", label: t("assistants.title", "Agents"), words: "ai frosty instructions memory prompt model assistant" },
  { page: "workspace", label: t("ai.skills", "Skills"), words: "ai prompts saved instructions translate" },
  { page: "workspace", label: t("ai.connections", "Connections"), words: "ai web notes images works" },
  { page: "search", label: t("searchModel.model", "Search model"), words: "meaning semantic local download remove embedding similar deep search" },
  { page: "search", label: t("searchIndex.size", "Saved for search"), words: "search index rebuild size disk space cache reindex" },
  { page: "privacy", label: t("settings.loadRemote", "Load remote content (images and web embeds)"), words: "internet tracking youtube external" },
  { page: "privacy", label: t("artifactPermissions.askAgain", "Ask again when code changes"), words: "artifact permissions grants" },
  { page: "about", label: t("settings.about.source", "Source code"), words: "github license agpl version build number" },
  { page: "about", label: t("settings.about.updates", "Updates"), words: "update upgrade new version download channel nightly beta stable automatic what changed release notes" },
  { page: "about", label: t("settings.about.bug", "Report a bug"), words: "github issue problem error help" },
  { page: "about", label: t("settings.about.feature", "Suggest a feature"), words: "github issue idea request feedback" },
];

export type SearchHit = { page: string; pageName: string; label: string; row: boolean; part?: string };

export const fold = (text: string) => text.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase();

/** Pages and settings matching every typed word; names that match come before other words. */
export function searchSettings(query: string, pages: readonly { id: string; name: string; without?: readonly string[]; with?: readonly string[] }[], phone = false): SearchHit[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const found: { hit: SearchHit; rank: number }[] = [];
  const consider = (hit: SearchHit, label: string, rest: string) => {
    const name = fold(label);
    const all = `${name} ${fold(rest)}`;
    if (!words.every((word) => all.includes(word))) return;
    found.push({ hit, rank: name.startsWith(words[0]!) ? 0 : words.every((word) => name.includes(word)) ? 1 : 2 });
  };
  for (const page of pages) {
    consider({ page: page.id, pageName: page.name, label: page.name, row: false }, page.name, "");
    for (const entry of SETTING_ENTRIES) {
      if (entry.page !== page.id || (phone && entry.wide) || page.without?.includes(entry.label) || (entry.rare && !page.with?.includes(entry.label))) continue;
      consider({ page: page.id, pageName: page.name, label: entry.label, row: true, part: entry.part }, entry.label, `${entry.words ?? ""} ${page.name}`);
    }
  }
  return found.sort((a, b) => a.rank - b.rank).map((item) => item.hit);
}

/** The keyboard shortcuts the app listens for. "Mod" is Ctrl, or ⌘ on a Mac. */
export const SHORTCUTS: readonly { name: string; keys: readonly { label: string; combo: string }[] }[] = [
  { name: t("settings.keys.everywhere", "Everywhere"), keys: [
    { label: t("settings.keys.switcher", "Find a note or run a command"), combo: "Mod K" },
    { label: t("settings.keys.reopen", "Open the last closed tab (desktop app)"), combo: "Mod Shift T" },
    { label: t("settings.keys.back", "Back"), combo: "Alt ←" },
    { label: t("settings.keys.forward", "Forward"), combo: "Alt →" },
  ] },
  { name: t("settings.keys.daily", "Daily"), keys: [
    { label: t("daily.previousDay", "Previous day"), combo: "Alt PageUp" },
    { label: t("daily.nextDay", "Next day"), combo: "Alt PageDown" },
    { label: t("daily.today", "Today"), combo: "Alt Home" },
  ] },
  { name: t("settings.keys.writing", "Writing"), keys: [
    { label: t("find.title", "Find in note"), combo: "Mod F" },
    { label: t("settings.keys.bold", "Bold"), combo: "Mod B" },
    { label: t("settings.keys.italic", "Italic"), combo: "Mod I" },
    { label: t("settings.keys.code", "Inline code"), combo: "Mod E" },
    { label: t("settings.keys.strike", "Strikethrough"), combo: "Mod Shift X" },
    { label: t("settings.keys.clear", "Clear formatting"), combo: "Mod \\" },
    { label: t("settings.keys.undo", "Undo"), combo: "Mod Z" },
    { label: t("settings.keys.redo", "Redo"), combo: "Mod Shift Z" },
    { label: t("settings.keys.indent", "Indent a list item"), combo: "Tab" },
    { label: t("settings.keys.outdent", "Move a list item out"), combo: "Shift Tab" },
  ] },
  { name: t("settings.keys.canvas", "Canvas"), keys: [
    { label: t("settings.keys.copy", "Copy"), combo: "Mod C" },
    { label: t("settings.keys.cut", "Cut"), combo: "Mod X" },
    { label: t("settings.keys.paste", "Paste"), combo: "Mod V" },
    { label: t("settings.keys.selectAll", "Select all"), combo: "Mod A" },
  ] },
  { name: t("settings.keys.files", "File list"), keys: [
    { label: t("settings.keys.rename", "Rename"), combo: "F2" },
    { label: t("settings.keys.delete", "Move to trash"), combo: "Delete" },
  ] },
];

export function comboKeys(combo: string, mac: boolean): string[] {
  return combo.split(" ").map((key) => key === "Mod" ? (mac ? "⌘" : "Ctrl") : key === "Alt" && mac ? "⌥" : key.replace(/^Page/, "Page "));
}
