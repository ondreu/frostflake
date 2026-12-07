import { appendFileSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

// The A2 cap for the shipped browser module, set from the release measurement
// on the Bazzite desktop on December 7, 2026: 2,082,555 raw and 472,741 Brotli
// bytes with zero imports. The cap leaves about 10% for small growth and still
// catches a new dependency (the full GFM and Obsidian parser cost 472 KB, and
// the earlier A0 probe only 134 KB).
const WEB_BROTLI_CAP = 520_000;

const path = process.argv[2] ?? "target/wasm32-unknown-unknown/release/pkm_web.wasm";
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
