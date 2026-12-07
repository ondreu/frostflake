const { readFileSync } = require("node:fs");
let playwright;
try {
  playwright = require("playwright-core");
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND") throw error;
  playwright = require("playwright");
}

async function main() {
  const request = JSON.parse(readFileSync(0, "utf8"));
  const browser = await playwright.chromium.launch({ executablePath: process.argv[2] });
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(({ wasm: wasmBase64, sources, runs }) => {
      const decode = (value) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
      const wasm = new WebAssembly.Module(decode(wasmBase64));
      const results = {};
      for (const [name, data] of Object.entries(sources)) {
        const source = decode(data);
        const { exports: probe } = new WebAssembly.Instance(wasm);
        const ptr = probe.probe_alloc(source.length);
        new Uint8Array(probe.memory.buffer, ptr, source.length).set(source);
        const times = [];
        let tokens;
        for (let i = 0; i < runs; i++) {
          const start = performance.now();
          const count = probe.probe_parse(ptr, source.length);
          times.push(performance.now() - start);
          if (i > 0 && tokens !== count) throw new Error(`Unstable token count: ${name}`);
          tokens = count;
        }
        probe.probe_free(ptr, source.length);
        const warm = times.slice(1).sort((a, b) => a - b);
        results[name] = {
          tokens,
          cold_ms: times[0],
          warm_median_ms: (warm[4] + warm[5]) / 2,
          wasm_memory_bytes: probe.memory.buffer.byteLength,
        };
      }
      return { imports: WebAssembly.Module.imports(wasm), results };
    }, request);
    console.log(JSON.stringify({ version: browser.version(), ...result }));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
