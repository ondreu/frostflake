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
      const wasmBytes = decode(wasmBase64);
      let imports;
      const results = {};
      for (const [name, data] of Object.entries(sources)) {
        const source = decode(data);
        let start = performance.now();
        const module = new WebAssembly.Module(wasmBytes);
        const compile = performance.now() - start;
        imports ??= WebAssembly.Module.imports(module);
        start = performance.now();
        const { exports: probe } = new WebAssembly.Instance(module);
        const instantiate = performance.now() - start;
        start = performance.now();
        const ptr = probe.probe_alloc(source.length);
        const allocation = performance.now() - start;
        start = performance.now();
        new Uint8Array(probe.memory.buffer, ptr, source.length).set(source);
        const copy = performance.now() - start;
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
        const { exports: primed } = new WebAssembly.Instance(new WebAssembly.Module(wasmBytes));
        const primedPtr = primed.probe_alloc(source.length);
        new Uint8Array(primed.memory.buffer, primedPtr, source.length).set(source);
        start = performance.now();
        primed.probe_parse(primedPtr, 0);
        const emptyParse = performance.now() - start;
        start = performance.now();
        const primedCount = primed.probe_parse(primedPtr, source.length);
        const firstAfterEmpty = performance.now() - start;
        primed.probe_free(primedPtr, source.length);
        if (primedCount !== tokens) throw new Error(`Unstable primed token count: ${name}`);
        results[name] = {
          compile_ms: compile,
          instantiate_ms: instantiate,
          input_alloc_ms: allocation,
          input_copy_ms: copy,
          empty_parse_ms: emptyParse,
          first_after_empty_ms: firstAfterEmpty,
          tokens,
          cold_ms: times[0],
          warm_median_ms: (warm[4] + warm[5]) / 2,
          wasm_memory_bytes: probe.memory.buffer.byteLength,
        };
      }
      return { imports, results };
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
