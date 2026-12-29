import assert from "node:assert/strict";
import { test } from "node:test";
import type { NoteHost } from "../src/host.ts";
import { importFiles } from "../src/file-upload.ts";

/** A notebook that keeps what was asked of it; `refused` is a name it does not take. */
function notebook(refused = "") {
  const asked: string[] = [];
  const host = {
    async importAttachment({ name, bytes }: { name: string; bytes: Uint8Array }) {
      if (name === refused) throw new Error("The file is too large.");
      asked.push(`import ${name} ${new TextDecoder().decode(bytes)}`);
      return { path: `Files/${name}`, embed: `![[${name}]]` };
    },
    async findFileWrapper(path: string) { return path.replace(/\.\w+$/, ".md"); },
    async createObject() { asked.push("an empty wrapper"); return { path: "" }; },
  } as unknown as NoteHost;
  return { host, asked };
}
const say = (failure: unknown) => (failure as Error).message;
const file = (name: string, text = "body") => new File([text], name);

test("New in Files adds the chosen files, each shown as its File object, and never makes an empty one", async () => {
  const { host, asked } = notebook();
  const one = await importFiles(host, [file("Plan.pdf")], say);
  assert.deepEqual(one.paths, ["Files/Plan.md"]);
  assert.equal(one.message, "Added Plan.");
  const two = await importFiles(host, [file("a.png", "a"), file("b.png", "b")], say);
  assert.deepEqual(two.paths, ["Files/a.md", "Files/b.md"]);
  assert.equal(two.message, "Added 2 files.");
  assert.deepEqual(asked, ["import Plan.pdf body", "import a.png a", "import b.png b"]);
});

test("a file that is refused is named, and the others are still added", async () => {
  const { host } = notebook("big.mov");
  const done = await importFiles(host, [file("big.mov"), file("a.png")], say);
  assert.deepEqual(done.paths, ["Files/a.md"]);
  assert.match(done.problem, /^big\.mov: The file is too large/);
});

test("a file over 64 MB is handed over as it is, and never read whole", async () => {
  const long = new File(["x"], "Film.mp4");
  Object.defineProperty(long, "size", { value: 70 * 2 ** 20 });
  long.arrayBuffer = async () => { throw new Error("read whole"); };
  let given: unknown;
  const host = { async importAttachment(asked: { bytes: unknown }) { given = asked.bytes; return { path: "Film.mp4", embed: "" }; } } as unknown as NoteHost;
  assert.equal((await importFiles(host, [long], say)).problem, "");
  assert.equal(given, long);
});
