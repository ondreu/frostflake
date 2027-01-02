import { appendFileSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

// The A2 cap for the shipped browser module, set from the release measurement
// on the Bazzite desktop on December 7, 2026: 2,082,555 raw and 472,741 Brotli
// bytes with zero imports. The cap leaves about 10% for small growth and still
// catches a new dependency (the full GFM and Obsidian parser cost 472 KB, and
// the earlier A0 probe only 134 KB).
// Raised to 530,000 on December 8, 2026 (coding session, after the nested
// tags review): the core grew towards the old cap through table formulas
// and the tag tree (521,491 Brotli bytes with both and the windowed reparse);
// opt-level "s" was then unmeasured; it is measured below.
// Raised to 540,000 on December 9, 2026 (coding session): the web server
// mode's full-text index export brought the module to 529,292 and emoji tags
// (Obsidian parity, user decision) add about 1,650 bytes (530,950).
// Measured on the Bazzite desktop (Ryzen 5 5500, Chromium 159) on December 9,
// 2026: profile.wasm at the default release opt-level was 2,213,109 raw /
// 531,483 Brotli; opt-level "s" was 2,279,298 raw / 507,195 Brotli; "z" was
// 2,376,171 raw / 486,835 Brotli, with zero imports in all three. Native
// windowed-reparse p95 was 2.498 ms at the default, 3.391 ms at "s" and
// 5.815 ms at "z" (4 ms budget); native normal-1mb parse p95 was 60.553 ms
// and 68.180 ms for the first two. "s" is the selected profile: it leaves
// 0.609 ms of reparse headroom and 532,500 was its measured size plus 4.99%.
// User decision, December 9, 2026: with daily notes and task fields the module
// measured 542,445; the cap is that plus 5% (570,000, rounded down). The
// per-keystroke latency budget stays the guard against a slower parser.
// Headroom restored December 13, 2026 (iris/wasm-headroom): Bases, daily
// notes/planners, object types, conventions, tags, graph/similar,
// conflicts, and table recalculation moved out to the lazily loaded
// pkm_workflows module, bringing pkm_web back under 545,000 Brotli bytes
// on the same measurement. The 570,000 cap above is unchanged (user
// decision); the workflows module carries its own cap below.
// The cap stays 570,000 (user decision, December 9, 2026). The task
// completion planner and the natural-date/recurrence rules live in the
// lazily loaded pkm-tasks-web module instead of raising this cap.
const WEB_BROTLI_CAP = 570_000;

const path = process.argv[2] ?? "target/wasm32-unknown-unknown/wasm/pkm_web.wasm";
const bytes = readFileSync(path);
// The model runtime is some 20 MB; quality 11 takes minutes on it and 9 seconds.
const quality = basename(path) === "pkm_model.wasm" ? 9 : 11;
const brotli = brotliCompressSync(bytes, {
  params: {
    [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_GENERIC,
    [constants.BROTLI_PARAM_QUALITY]: quality,
  },
});
const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).length;
const report = [
  `| Release module | Raw bytes | Brotli bytes (quality ${quality}) | WASM imports |`,
  "| --- | ---: | ---: | ---: |",
  `| ${basename(path)} | ${bytes.length} | ${brotli.length} | ${imports} |`,
].join("\n");
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n");
}
// Per-module Brotli caps (each measured module plus headroom; see the
// measurement notes above). Every shipped module must have no imports.
// The mermaid module measured 103,119 Brotli bytes (462,195 raw) on the
// Bazzite desktop; the cap is that plus ~5%, mirroring WEB_BROTLI_CAP.
// Raised to 120,000 on December 11, 2026 (coding session decision): the
// state/class lossless parsers and edit ops (iris/mermaid-kinds) brought
// the module to 119,380 Brotli bytes (559,615 raw, opt-level "z", NAS
// fallback build; origin/main's flow+seq-only module measures 96,235).
// The overage is real code mass (section analysis: +668 functions, code
// section 360,505 -> 507,994 bytes), not serde/string bloat: removing the
// Operation Serialize derive changed nothing (identical wasm), and new
// literal strings total only ~5.7 KB. This is a lazily loaded module
// (fetched by apps/web only when a Mermaid block is read or edited), so
// 120,000 is accepted for its 4 diagram kinds.
const MERMAID_BROTLI_CAP = 120_000;
// The sheets module is lazily loaded like Mermaid. Two additions share it:
// the Bases evaluator (filters, grouping, view-definition planning, saving an
// automatic view as a .base file) and the CSV-table plus compact
// object-definition ABI. Measured separately: 283,410 and 156,760 Brotli
// bytes; the cap covered their combined footprint in one module.
// December 25, 2026: CSV tables have a module of their own, because Excel's
// functions, XLSX exchange and references across sheets brought the shared one
// to 431,866, over its 420,000. Object types and Bases alone measure 322,327
// Brotli (1,211,553 raw) and tables 308,455 (1,177,334 raw); each cap is that
// plus about 5%, and a note with a CSV table loads less than before.
const SHEETS_BROTLI_CAP = 340_000;
const TABLES_BROTLI_CAP = 325_000;
// The tasks module is lazily loaded like Mermaid and Sheets (fetched by
// apps/web when a note with checkboxes, the task overview or a query block
// first needs it). Raised from 190,000 on December 22, 2026: listing,
// editing, adding and converting tasks, Task objects and the whole Tasks
// query language, with its interpreter for JavaScript filters, live here now
// instead of in pkm_web, which got smaller by it. Measured at 1,541,808 raw
// / 406,567 Brotli bytes with zero imports; the cap is that plus ~4%.
// Raised from 420,000 on December 24, 2026: a module of the very same
// 1,601,612 raw bytes measured 417,705 and 421,260 Brotli bytes, as a change
// elsewhere in the shared core puts its functions in another order.
// Raised from 426,000 on December 29, 2026: links in properties follow a move
// and keep their note when another gets its name, in the shared link code.
// Measured at 1,614,961 raw / 426,080 Brotli bytes in CI; the rest is the
// spread of about 3,500 seen above.
// Raised from 430,000 on December 29, 2026: a link in a property is written as
// its YAML value is quoted and read again, and names compare in any Unicode
// form. Measured in a session container: 431,110 Brotli bytes, plus that spread.
const TASKS_BROTLI_CAP = 435_000;
// The workflows module is lazily loaded like Mermaid (fetched only when a
// Bases view, daily note, object type, tag tree, graph, conflict, or table
// recalculation is used). Measured after the split from pkm_web
// (December 13, 2026): 1,615,799 raw / 411,183 Brotli bytes on the Bazzite
// desktop and 1,615,663 raw / 409,062 Brotli bytes in CI, zero imports.
// The cap was that measurement plus about 10%. Raised from 450,000 on
// December 22, 2026: Bases now evaluates every function in Obsidian's
// reference (dates, durations, lists, regular expressions, custom
// summaries) and edits every view setting in place, measured at 1,970,856
// raw / 470,578 Brotli bytes. Raised from 480,000 the same day: a type of
// object now carries options, stars and own templates, and renaming, moving
// or removing one follows through every object with Undo, measured at
// 2,080,861 raw / 490,377 Brotli bytes. Raised from 500,000 the same day:
// types are split and merged, two objects become one with every link
// following, and objects keep their dates, measured at 2,410,372 raw /
// 548,179 Brotli bytes. Raised from 560,000 on December 23, 2026: a property
// is renamed or gets another kind in every note, a type's default template can
// be chosen, and the pages of the Guide vault come from the core as on the
// desktop, measured at 2,475,519 raw / 564,904 Brotli bytes. Raised from
// 576,000 the same day: the user's own rules for the Inbox and daily notes are
// decided by the same core as on the desktop, measured together
// with the bulk changes at 2,611,439 raw / 590,128 Brotli bytes. A
// copy of the rules in the app would be smaller and could disagree. Fetched
// only in a vault that has rules, or for their settings. Raised from 602,000 on
// December 26, 2026: the rows of a base stay packed in this module, which
// filters, sorts, groups and searches them and gives the window only those it
// shows, so a large vault no longer fills the page's memory; measured at
// 2,859,022 raw / 637,809 Brotli bytes. The cap was that
// plus 2%. WEB_BROTLI_CAP above is unchanged.
// Raised from 650,500 on December 29, 2026: the template variables of every
// type and links that keep their note, measured in a session container at
// 2,904,378 raw / 651,583 Brotli bytes; the cap is that plus ~1.3%.
const WORKFLOWS_BROTLI_CAP = 660_000;
// The lazy template module is fetched on first create or template use. It
// now carries the typed-create planners, the note-template renderer (Knap),
// the insert planner and the profile/menu surface. Measured on the Bazzite
// desktop (December 14, 2026, release wasm profile, CI-style regenerated
// lockfile): 366,117 raw / 111,263 Brotli bytes with zero imports. The cap
// is that measurement plus ~8% for CI lock/compiler variance.
const TEMPLATE_BROTLI_CAP = 120_000;
// The Hearth module is lazily loaded like Mermaid and Sheets (fetched by
// apps/web only when a Hearth layout is read or written). Measured on the
// Bazzite desktop (December 13, 2026, release wasm profile): 177,788 raw
// / 54,561 Brotli bytes with zero imports. The cap is that plus ~5%,
// mirroring the other modules.
const HEARTH_BROTLI_CAP = 57_500;
/** Spelling: Hunspell's rules without a dictionary, loaded when a language is chosen. */
const SPELL_BROTLI_CAP = 72_000;
// The attachments module is lazily loaded like Mermaid and Sheets: the two
// import planners moved here (December 13) rather than raising the main
// module's cap, which the folder merge had pushed 757 bytes over 570,000.
// Measured on the Bazzite desktop (opt-level "z", with the locked
// lockfile): 256,750 raw / 90,386 Brotli bytes with zero imports. The cap
// is that plus ~5%, mirroring the other modules.
const ATTACHMENTS_BROTLI_CAP = 95_000;
// The import module is lazily loaded like Mermaid and Sheets: the shared
// planner and the bounded ZIP reader live here instead of in pkm_web.
// Measured on the Bazzite desktop (release wasm profile, locked lockfile):
// 241,159 raw / 76,752 Brotli bytes with zero imports. Raised December 22,
// 2026: turning notes into objects reads properties and links with the real
// Markdown parser, moves links with the app's own link planner and writes
// types with the app's own object schema. Copies of those rules would be
// smaller and wrong. Measured in a session container: 1,551,735 raw /
// 387,098 Brotli bytes, fetched only when someone previews an import. The
// cap is that plus ~5%. WEB_BROTLI_CAP above is unchanged.
// Raised from 407,000 on December 29, 2026: types come with the whole list of
// template variables, and links in properties keep their note. Measured in a
// session container: 1,566,048 raw / 393,539 Brotli bytes before and
// 1,676,210 / 416,711 after; the cap is that plus ~3%.
const IMPORT_BROTLI_CAP = 430_000;
// The runtime of the local embedding model (tract and the tokenizer). It is not
// part of the app: it is fetched only after someone chose to download the model
// for search by meaning, and the size they are told includes it. Measured in a
// session container on December 23, 2026: about 3.02 MB at quality 9. The cap is
// that plus ~5%, so the download can not grow unseen.
const MODEL_BROTLI_CAP = 3_180_000;
// Sync between devices in the browser: iroh with QUIC, TLS and its relay
// protocol, the mesh, pairing and the QR reader. Fetched only by a browser
// that joins a device group. Measured in a session container on December 26,
// 2026 (opt-level "z"): 4,398,590 raw / 1,205,026 Brotli bytes,
// of which iroh alone is 667,870. The cap is that plus ~5%. Unlike the others
// it is loaded through wasm-bindgen, so it has imports. Raised by 1% on
// December 29, 2026: pairing in both directions took the module to 1,260,953
// bytes in CI, and the rule that a canvas's, drawing's or table's properties
// sync exactly when the file does adds about 1,000. It has to be the core's
// own rule here too, or one device would keep half of the two files. Raised on
// December 29, 2026 for the user's own server as a mailbox: sealing, reading
// and tidying the box took the module from 1,268,104 to 1,316,704 bytes. A
// browser has to do that itself, as the server cannot open anything. The cap is
// that plus 1%. Raised on December 30, 2026 for private sessions: letting a guest
// in and answering it, and being one in a tab, took the module from 1,316,704 to
// 1,362,696 bytes. Both sides are here, since a browser can be either. That plus 1%.
// Raised on January 1, 2027 for links to a notebook or a note (docs/links.md):
// knocking and answering, the password (SPAKE2 and Argon2id) and the scope took the
// module from 1,362,696 to 1,401,053 bytes. The browser that shares has to check
// the scope itself, and so does the one that opens a link prove it. That plus 1%.
const MESH_BROTLI_CAP = 1_415_000;
const CAPS = {
  "pkm_mesh_web_bg.wasm": MESH_BROTLI_CAP,
  "pkm_model.wasm": MODEL_BROTLI_CAP,
  "pkm_web.wasm": WEB_BROTLI_CAP,
  "pkm_mermaid_web.wasm": MERMAID_BROTLI_CAP,
  "pkm_sheets_web.wasm": SHEETS_BROTLI_CAP,
  "pkm_sheets.wasm": SHEETS_BROTLI_CAP,
  "pkm_tables_web.wasm": TABLES_BROTLI_CAP,
  "pkm_tables.wasm": TABLES_BROTLI_CAP,
  "pkm_tasks_web.wasm": TASKS_BROTLI_CAP,
  "pkm_workflows_web.wasm": WORKFLOWS_BROTLI_CAP,
  "pkm_workflows.wasm": WORKFLOWS_BROTLI_CAP,
  "pkm_hearth_web.wasm": HEARTH_BROTLI_CAP,
  "pkm_spell_web.wasm": SPELL_BROTLI_CAP,
  "pkm_spell.wasm": SPELL_BROTLI_CAP,
  "pkm_template_web.wasm": TEMPLATE_BROTLI_CAP,
  "pkm_template.wasm": TEMPLATE_BROTLI_CAP,
  "pkm_attachments_web.wasm": ATTACHMENTS_BROTLI_CAP,
  "pkm_import_web.wasm": IMPORT_BROTLI_CAP,
};
// The public/ copies carry short names (pkm_mermaid.wasm, pkm_tasks.wasm);
// enforce the same caps on them so web_checks.sh is not a silent pass.
const PUBLIC_ALIASES = { "pkm_mermaid.wasm": "pkm_mermaid_web.wasm", "pkm_tasks.wasm": "pkm_tasks_web.wasm", "pkm_import.wasm": "pkm_import_web.wasm" };
const name = basename(path);
const capName = PUBLIC_ALIASES[name] ?? name;
if (capName in CAPS) {
  if (brotli.length > CAPS[capName]) {
    console.error(`${name} is ${brotli.length} Brotli bytes; the cap is ${CAPS[capName]}.`);
    process.exitCode = 1;
  }
  if (imports !== 0 && name !== "pkm_mesh_web_bg.wasm") {
    console.error(`${name} has ${imports} WASM imports; the module must have none.`);
    process.exitCode = 1;
  }
}
