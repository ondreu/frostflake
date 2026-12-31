// A part that is drawn again, such as a card that comes back into sight or
// goes into an exported picture, has at once what was read of its text before,
// also when the answer was "nothing of that kind".
import assert from "node:assert/strict";
import { test } from "node:test";
import { realVault } from "./host.ts";

const ui = <T>(name: string): Promise<T> => import(`../../../../packages/ui/src/${name}.ts`) as Promise<T>;
const { readOnce, useRead } = await ui<typeof import("../../../../packages/ui/src/use-read.ts")>("use-read");
const { soleFence } = await ui<typeof import("../../../../packages/ui/src/canvas-embed.ts")>("canvas-embed");
const react = "react", server = "react-dom/server";
const { createElement } = await import(react);
const { renderToStaticMarkup } = await import(server);

test("what was read before is there on the first drawing", async () => {
  const { host } = await realVault({});
  const Card = ({ text }: { text: string }) => {
    const sole = useRead(host, text, soleFence);
    return sole === undefined ? "not read" : sole ? sole.kind : "words";
  };
  const drawn = (text: string) => renderToStaticMarkup(createElement(Card, { text }));
  const texts = { "- one\n- two": "words", "```mermaid\ngraph TD\n```": "words", "```tasks\nnot done\n```": "tasks" };
  for (const [text, expected] of Object.entries(texts)) {
    assert.equal(drawn(text), "not read");
    await readOnce(host, text, soleFence);
    assert.equal(drawn(text), expected);
  }
});
