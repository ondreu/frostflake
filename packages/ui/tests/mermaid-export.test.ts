import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { KINDS } from "../src/mermaid-kinds.ts";
import { pictureName, plainSvg } from "../src/mermaid-svg-file.ts";

const { render } = createRequire(new URL("../../../apps/web/package.json", import.meta.url))("pele") as { render: (source: string) => { svg: string } };

test("a saved picture needs nothing from the page, in every kind of diagram", () => {
  for (const kind of KINDS) {
    const { text, width, height } = plainSvg(render(kind.template).svg);
    assert.doesNotMatch(text, /var\(|--_|--pele|undefined|NaN/, kind.id);
    assert.match(text, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"[^>]*><rect [^>]*fill="#FFFFFF"/, kind.id);
    assert.ok(text.endsWith("</svg>") && width > 32 && height > 32, kind.id);
  }
});

test("the file is named after the diagram", () => {
  assert.equal(pictureName("pie\n  title Rozpočet 2027: jídlo/bydlení\n"), "Rozpočet 2027 jídlo bydlení");
  assert.equal(pictureName("xychart-beta\n  title \"Sales\"\n"), "Sales");
  assert.equal(pictureName("flowchart LR\n  A --> B\n"), "diagram");
});
