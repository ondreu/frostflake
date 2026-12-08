#!/usr/bin/env node
// Refuses assert.deepEqual/deepStrictEqual on plain arrays of bytes in the
// browser and desktop check scripts. When such an assertion fails, Node
// renders a diff of every element: one failing comparison of a 70 KB file
// grew the Node process past 15 GB and made the build desktop unreachable
// (December 8). Compare Buffers with Buffer.equals or assert on Buffers.
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = process.argv[2] ?? dirname(fileURLToPath(import.meta.url));
const offending = /\bdeep(?:Strict)?Equal\s*\(.*\bArray\.from\s*\(/;
const found = [];
for (const name of (await readdir(dir)).filter((file) => file.endsWith(".mjs")).sort()) {
  const lines = (await readFile(join(dir, name), "utf8")).split("\n");
  lines.forEach((line, index) => {
    if (offending.test(line)) found.push(`${name}:${index + 1}: ${line.trim()}`);
  });
}
if (found.length) {
  console.error("deepEqual on a plain byte array (compare Buffers instead):\n" + found.join("\n"));
  process.exit(1);
}
console.log("assert lint: no deepEqual on plain byte arrays");
