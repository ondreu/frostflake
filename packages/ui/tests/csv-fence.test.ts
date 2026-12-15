import assert from "node:assert/strict";
import { test } from "node:test";
import { csvFenceIndex } from "../src/csv-fence.ts";

/** The rich editor passes byte offsets from the core's block scan. */
function byteAt(source: string, needle: string): number {
  return Buffer.byteLength(source.slice(0, source.indexOf(needle)), "utf8");
}

test("a CSV fence is found by byte offset even after multibyte text", () => {
  // Ten four-byte characters put the fence's byte offset 30 bytes past its
  // character offset - beyond the end of this short note in character space.
  const unicode = `${"🚰".repeat(10)}\n\`\`\`csv\nA,B\n1,2\n\`\`\`\n`;
  assert.equal(csvFenceIndex(unicode, byteAt(unicode, "```")), 0);
});

test("byte offsets still select the second CSV or TSV fence", () => {
  const source = `Příliš žluťoučký kůň 🚰\n\`\`\`csv\nA,B\n1,2\n\`\`\`\n\n\`\`\`tsv\nX\tY\n3\t4\n\`\`\`\n`;
  assert.equal(csvFenceIndex(source, byteAt(source, "```csv")), 0);
  const second = source.indexOf("```tsv");
  assert.equal(csvFenceIndex(source, Buffer.byteLength(source.slice(0, second), "utf8")), 1);
});

test("CRLF notes and plain ASCII keep the same fence index", () => {
  const source = "Intro\r\n\r\n```csv\r\nA,B\r\n1,2\r\n```\r\n";
  assert.equal(csvFenceIndex(source, byteAt(source, "```")), 0);
});
