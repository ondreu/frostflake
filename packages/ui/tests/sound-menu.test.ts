import { test } from "node:test";
import assert from "node:assert/strict";
import { soundMenu } from "../src/sound-menu.ts";

const menu = (host: Parameters<typeof soundMenu>[0]["host"]) => soundMenu({ host, path: "Attachments/a.ogg", speed: 1, setSpeed: () => undefined,
  file: [{ id: "open", label: "Open file" }], run: (action) => () => void action() }).flatMap((item) => item === "-" ? [] : [item]);

test("writing down what is said has its place, and nobody sees it before an app can do it", () => {
  assert.deepEqual(menu({}).map(({ id }) => id), ["speed", "open"]);
  const asked: string[] = [];
  const entry = menu({ transcribe: async (path) => { asked.push(path); } }).find(({ id }) => id === "transcribe");
  entry?.run?.();
  assert.deepEqual(asked, ["Attachments/a.ogg"]);
});
