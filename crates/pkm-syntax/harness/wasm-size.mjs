import { appendFileSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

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
