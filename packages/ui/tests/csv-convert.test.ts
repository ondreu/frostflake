import assert from "node:assert/strict";
import test from "node:test";
import { csvFromTableFence, noteEol } from "../src/csv-fence.ts";

test("CSV extracted from a table fence keeps the note's line ending", () => {
  assert.equal(csvFromTableFence("```csv\nName,Qty\nPump,6\n```\n"), "Name,Qty\nPump,6");
  // The old slice-based extraction left a trailing CR on CRLF notes and put
  // LF between the rows, so the attachment did not match the source bytes.
  assert.equal(csvFromTableFence("```csv\r\nName,Qty\r\nPump,6\r\n```\r\n"), "Name,Qty\r\nPump,6");
  assert.equal(noteEol("| a | b |\r\n| - | - |\r\n"), "\r\n");
  assert.equal(noteEol("| a | b |\n| - | - |\n"), "\n");
});
