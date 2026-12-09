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
// opt-level "s" would give about 495,000 but is not yet measured against the
// parser's per-keystroke budget (docs/tags.md, web module size cap).
// Raised to 540,000 on December 9, 2026 (coding session): the web server
// mode's full-text index export brought the module to 529,292 and emoji tags
// (Obsidian parity, user decision) add about 1,650 bytes (530,950). The next
// step is measuring opt-level "s" against the keystroke budget, not another
// raise.
const WEB_BROTLI_CAP = 540_000;

const path = process.argv[2] ?? "target/wasm32-unknown-unknown/wasm/pkm_web.wasm";
const bytes = readFileSync(path);
const brotli = brotliCompressSync(bytes, {
  params: {
    [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_GENERIC,
    [constants.BROTLI_PARAM_QUALITY]: 11,
  },
});
const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).length;
const report = [
  "| Release module | Raw bytes | Brotli bytes (quality 11) | WASM imports |",
  "| --- | ---: | ---: | ---: |",
  `| ${basename(path)} | ${bytes.length} | ${brotli.length} | ${imports} |`,
].join("\n");
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + "\n");
}
if (basename(path) === "pkm_web.wasm") {
  if (brotli.length > WEB_BROTLI_CAP) {
    console.error(`pkm_web.wasm is ${brotli.length} Brotli bytes; the cap is ${WEB_BROTLI_CAP}.`);
    process.exitCode = 1;
  }
  if (imports !== 0) {
    console.error(`pkm_web.wasm has ${imports} WASM imports; the module must have none.`);
    process.exitCode = 1;
  }
}
