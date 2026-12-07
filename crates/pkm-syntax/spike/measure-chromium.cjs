const { readFileSync } = require("node:fs");
const { chromium } = require("playwright-core");

async function main() {
  const request = JSON.parse(readFileSync(0, "utf8"));
  const browser = await chromium.launch({ executablePath: process.argv[2] });
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(({ wasm: wasmBase64, sources, runs }) => {
      const decode = (value) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
      const wasm = new WebAssembly.Module(decode(wasmBase64));
      const results = {};
      for (const [name, data] of Object.entries(sources)) {
        const source = decode(data);
        const { exports: probe } = new WebAssembly.Instance(wasm);
        const ptr = probe.spike_alloc(source.length);
        new Uint8Array(probe.memory.buffer, ptr, source.length).set(source);
        const times = [];
        let hash;
        for (let i = 0; i < (source.length >= 1000000 ? runs : 1); ++i) {
          const start = performance.now();
          const value = probe.spike_fingerprint(ptr, source.length);
          times.push(performance.now() - start);
          const current = BigInt.asUintN(64, value).toString(16).padStart(16, "0");
          if (hash && hash !== current) throw new Error("Unstable WASM fingerprint");
          hash = current;
        }
        probe.spike_free(ptr, source.length);
        const warm = times.slice(1).sort((a, b) => a - b);
        results[name] = {
          hash,
          cold_ms: times[0],
          warm_median_ms: warm.length ? (warm[4] + warm[5]) / 2 : null,
          wasm_memory_bytes: probe.memory.buffer.byteLength,
        };
      }
      return { imports: WebAssembly.Module.imports(wasm), results };
    }, request);
    console.log(JSON.stringify(result));
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
