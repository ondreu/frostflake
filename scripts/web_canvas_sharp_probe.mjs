// Nothing on the board may blur it. In WebKit (the Linux app) anything with a
// layer of its own inside the plane has the whole board painted at 100% and
// enlarged; this looks at a card that is not touched while another one is
// pointed at, chosen, scrolled and written in.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Rig, browserType, root, serve } from "./block_editor_rig.mjs";

const evidence = process.env.FROSTFLAKE_TEST_EVIDENCE ?? join(root, "evidence/web-canvas-sharp");
await mkdir(evidence, { recursive: true });
const long = Array.from({ length: 40 }, (_, at) => `Line ${at + 1} of a long note.\n`).join("\n");
const label = "Sends every change to the office and waits for an answer";
const board = JSON.stringify({
  nodes: [
    { id: "still", type: "text", text: "Nobody touches this card, so every letter of it stays sharp.", x: 0, y: 0, width: 260, height: 160 },
    { id: "text", type: "text", text: long, x: 460, y: 0, width: 260, height: 160 },
    { id: "note", type: "file", file: "Long.md", x: 460, y: 220, width: 260, height: 200 },
  ],
  edges: [{ id: "arrow", fromNode: "still", toNode: "text", label }],
});
const engine = process.argv.includes("--browser") ? process.argv[process.argv.indexOf("--browser") + 1] : "chromium";
const server = await serve();
const browser = await browserType(engine).launch();
try {
  const url = server.url.replace("store=opfs", "store=indexeddb");
  const rig = await Rig.open(browser, url, { "Board.canvas": board, "Long.md": `# Long\n\n${long}` });
  const { page } = rig;
  await page.locator('nav[aria-label="Files"] button[title="Board.canvas"]').click();
  const at = (id) => page.locator(`.canvas-node[data-id="${id}"]`);
  await at("still").waitFor();
  await page.waitForTimeout(600);
  for (let i = 0; i < 2; i += 1) { await page.getByRole("button", { name: "Zoom in" }).click(); await page.waitForTimeout(400); }
  // At rest it is painted at its new size; what is measured before that moves.
  await page.waitForFunction(() => !document.querySelector(".canvas-frame").hasAttribute("data-moving"));
  await page.waitForTimeout(200);
  // The other engines do not keep the board as one layer; here they are told to, so that the same rules hold.
  await page.locator(".canvas-frame").evaluate((frame) => frame.setAttribute("data-layer", ""));
  const box = await at("still").boundingBox();
  const look = async (name) => {
    const shot = await page.screenshot({ clip: { x: box.x + 12, y: box.y + 12, width: box.width - 40, height: box.height - 24 } });
    await writeFile(join(evidence, `${engine}-${name}.png`), shot);
    // Steps between neighbours: a blurred letter has many small ones instead of few large ones.
    return page.evaluate(async (base64) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${base64}`;
      await picture.decode();
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [picture.width, picture.height];
      const context = canvas.getContext("2d");
      context.drawImage(picture, 0, 0);
      const { data, width } = context.getImageData(0, 0, picture.width, picture.height);
      let sum = 0;
      for (let i = 0; i + 4 < data.length; i += 4) if ((i / 4 + 1) % width) sum += (data[i] - data[i + 4]) ** 2;
      return sum;
    }, shot.toString("base64"));
  };
  const rest = await look("rest");
  const same = async (name) => {
    const now = await look(name);
    console.log(`${name}: ${(now / rest).toFixed(2)} of the sharpness at rest`);
    assert.ok(now > rest * 0.9, `${name}: another card of the board is blurred`);
    // The pictures of a headless WebKit are painted anew and always sharp, so what makes the layers is looked for by itself.
    const layers = await page.evaluate(() => Array.from(document.querySelectorAll(".canvas-frame[data-layer] .canvas-plane *"), (part) => {
      const { animationName, transitionDuration, willChange, overflowX, overflowY } = getComputedStyle(part);
      const scrolls = /auto|scroll/.test(overflowY) && part.scrollHeight > part.clientHeight + 1 || /auto|scroll/.test(overflowX) && part.scrollWidth > part.clientWidth + 1;
      const why = animationName !== "none" ? "animation" : /[1-9]/.test(transitionDuration) ? "transition" : willChange !== "auto" ? "will-change" : scrolls ? "scrolls" : "";
      return why && `${part.className?.baseVal ?? part.className} ${why}`;
    }).filter(Boolean));
    assert.deepEqual([...new Set(layers)], [], `${name}: these get a layer of their own, which blurs the board in WebKit`);
  };
  await at("text").hover();
  await page.waitForTimeout(40);
  await same("pointed at");
  await at("note").locator(".canvas-file-head, .canvas-card").first().click({ position: { x: 20, y: 12 } });
  await page.waitForTimeout(500);
  await same("note chosen");
  // The chosen note still scrolls under the wheel, and the board stays.
  await at("note").locator(".canvas-file-body").hover();
  const before = await at("still").boundingBox();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  assert.ok(await at("note").locator(".canvas-file-body").evaluate((body) => body.scrollTop) > 20, "the wheel scrolls the chosen note");
  assert.deepEqual(await at("still").boundingBox(), before, "and not the board");
  await same("note scrolled");
  await at("text").dblclick({ position: { x: 60, y: 60 } });
  await page.locator(".canvas-card-editor .ProseMirror").waitFor();
  await page.waitForTimeout(500);
  await same("card in edit");
  await page.locator(".canvas-card-editor").evaluate((body) => { body.scrollTop = 0; });
  await page.locator(".canvas-card-editor").hover();
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(300);
  assert.ok(await page.locator(".canvas-card-editor").evaluate((body) => body.scrollTop) > 20, "the wheel scrolls the card in edit");
  const lines = await page.locator('.canvas-edge[data-id="arrow"] tspan').allTextContents();
  assert.ok(lines.length > 1 && lines.join(" ") === label, "a long label stands on lines");
  await page.screenshot({ path: join(evidence, `${engine}-board.png`) });
  // A download cut off by the reload that opens the vault is no error of the board.
  assert.deepEqual(rig.errors.filter((error) => !/due to access control checks/.test(error)), []);
  console.log("PASS");
} finally {
  await browser.close();
  await server.close();
}
