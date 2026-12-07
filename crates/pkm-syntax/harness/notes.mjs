import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
export const notes = [];
for (const name of ["fixtures", "agreement"]) {
  const dir = join(here, name);
  for (const file of readdirSync(dir).filter((file) => file.endsWith(".json"))) {
    for (const { id, source } of JSON.parse(readFileSync(join(dir, file), "utf8"))) notes.push([id, source]);
  }
}
const a0 = join(here, "../spike/corpus");
for (const file of readdirSync(a0)) notes.push([`a0-${file}`, readFileSync(join(a0, file))]);

const scratch = mkdtempSync(join(tmpdir(), "pkm-syntax-probe-"));
const input = join(scratch, "source");
process.once("exit", () => rmSync(scratch, { recursive: true, force: true }));

export function runNative(binary, mode, source) {
  writeFileSync(input, source);
  const fd = openSync(input, "r");
  try {
    return spawnSync(binary, [mode], { stdio: [fd, "pipe", "pipe"], timeout: 5_000 });
  } finally {
    closeSync(fd);
  }
}
