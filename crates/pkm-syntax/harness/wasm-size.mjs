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
const WEB_BROTLI_CAP = 570_000;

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
