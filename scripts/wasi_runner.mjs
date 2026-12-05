#!/usr/bin/env node
// Cargo runner for wasm32-wasip1 test binaries, using Node's built-in WASI.
// Example: CARGO_TARGET_WASM32_WASIP1_RUNNER="node scripts/wasi_runner.mjs" \
//   cargo test --target wasm32-wasip1 -p pkm-core -p pkm-web
import { readFile } from "node:fs/promises";
import process from "node:process";
import { WASI } from "node:wasi";

const [module, ...args] = process.argv.slice(2);
const wasi = new WASI({ version: "preview1", args: [module, ...args], env: {}, returnOnExit: true });
const instance = await WebAssembly.instantiate(
  await WebAssembly.compile(await readFile(module)),
  wasi.getImportObject(),
);
process.exitCode = wasi.start(instance);
