import assert from "node:assert/strict";
import { test } from "node:test";
import { tryFormula, type CellPlace } from "../../../../packages/ui/src/cell-write.ts";
import { realVault } from "./host.ts";

test("a formula is tried out in its cell with the real engine, and nothing is written", async () => {
  const source = "Text.\n\n```csv\nItem,Qty\nPump,2\nFan,3\n,\n```\n";
  const { host } = await realVault({ "Note.md": source, "Costs.csv": "Item,Qty\nPump,2\nFan,3\n" });
  const block = { note: await host.readNote("Note.md"), blockIndex: 0 } as CellPlace;
  assert.equal(await tryFormula(host, block, { row: 3, column: 1 }, "=SUM(B2:B3)"), "5");
  assert.equal((await host.readNote("Note.md")).source, source);
  const file = { note: await host.readNote("Costs.csv") } as CellPlace;
  assert.equal(await tryFormula(host, file, { row: 5, column: 3 }, '=SUMIF(A2:A3, "Fan", B2:B3)'), "3", "also below and beside the data");
  assert.equal((await host.readNote("Costs.csv")).source, "Item,Qty\nPump,2\nFan,3\n");
});
