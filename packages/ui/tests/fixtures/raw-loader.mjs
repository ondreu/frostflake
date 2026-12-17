// Node loader for Vite's `?raw` imports so a node:test can import the real
// shared UI modules and execute the card scripts they ship, unchanged.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export async function resolve(specifier, context, nextResolve) {
  if (!specifier.endsWith("?raw")) return nextResolve(specifier, context);
  const resolved = await nextResolve(specifier.slice(0, -4), context);
  return { url: `${resolved.url}?raw`, format: "module", shortCircuit: true };
}

export async function load(url, context, nextLoad) {
  if (!url.endsWith("?raw")) return nextLoad(url, context);
  const source = await readFile(fileURLToPath(url.slice(0, -4)), "utf8");
  return { format: "module", shortCircuit: true, source: `export default ${JSON.stringify(source)};` };
}
