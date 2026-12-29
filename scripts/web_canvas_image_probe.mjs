// scripts/run_heavy.sh --exclusive --wait -- node scripts/web_canvas_image_probe.mjs
// Exercise CanvasView with a read-only synthetic host, without building any WASM.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { chromium } = require("playwright");
const out = resolve("test-results/canvas-image");
await mkdir(out, { recursive: true });
await require("esbuild").build({
  stdin: { resolveDir: resolve("packages/ui/src"), loader: "tsx", contents: `
    import { createRoot } from "react-dom/client";
    import "./tokens.css";
    import "./ui.css";
    import "./workspace.css";
    import "./phone.css";
    import { saveCanvasImage } from "./canvas-export";
    window.saveCanvasImage = saveCanvasImage;
    import { CanvasView } from "./canvas-view";
    const host = { blocks: () => new Promise(() => {}) };
    window.showBoard = source => createRoot(document.querySelector("main")).render(
      <CanvasView host={host} note={{path:"Trip.canvas", source}} canWrite={false}
        onStatus={message => document.querySelector("output").textContent = message} />);
  ` },
  plugins: [{ name: "unused-workers", setup(build) { build.onLoad({ filter: /worker.min.mjs$/ }, () => ({ contents: "export default null" })); } }],
  nodePaths: [resolve("apps/web/node_modules")], bundle: true, minify: true, jsx: "automatic", format: "esm",
  loader: { ".html": "text", ".woff2": "dataurl", ".svg": "dataurl" }, outfile: out + "/board.js",
  define: { "process.env.NODE_ENV": '"production"' },
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
try {
  for (const wide of [false, true]) for (const phone of [false, true]) {
    const theme = wide === phone ? "light" : "dark";
    const name = (wide ? "wide" : "small") + (phone ? "-phone" : "-desktop");
    const page = await browser.newPage({ viewport: phone ? { width: 412, height: 915 } : { width: 1440, height: 900 }, hasTouch: phone });
    page.setDefaultTimeout(30_000);
    const external = [];
    await page.route("**/*", route => { external.push(new URL(route.request().url()).hostname); return route.abort(); });
    page.on("pageerror", console.error);
    await page.route("http://localhost/**", route => route.fulfill({ contentType: "text/html",
      body: `<!doctype html><html data-theme="${theme}" data-density="${phone ? "compact" : "comfortable"}"><main class="glacier-shell" style="height:90vh"></main><output></output></html>` }));
    await page.route("http://localhost/board.js", route => route.fulfill({ path: out + "/board.js" }));
    await page.goto("http://localhost/");
    await page.addStyleTag({ path: out + "/board.css" });
    await page.addScriptTag({ url: "/board.js", type: "module" });
    await page.waitForFunction(() => window.showBoard);
    const span = wide ? 30000 : 960;
    const cards = ["Trailhead", "Lake & forest", "Summit"].map((text, i) => ({
      id: String(i), type: "text", text, x: (span - 240) * i / 2 - span / 2, y: -60, width: 240, height: 120, color: ["4","5","6"][i],
    }));
    const nodes = [{ type: "group", id: "g", x: -160, y: -100, width: 320, height: 200, label: "Day two", color: "5" }, ...cards];
    const edges = ["Walk along the river until the old bridge", "Climb"].map((label, i) => ({ id: label, fromNode: String(i), toNode: String(i+1), label }));
    await page.evaluate(source => window.showBoard(source), JSON.stringify({ nodes, edges }));
    await page.locator(".canvas-frame").waitFor();
    await page.evaluate(() => document.fonts.ready);
    if (wide) {
      await page.getByRole("button", { name: "Reset zoom" }).click();
      await page.waitForFunction(() => document.querySelector('[data-id="0"]').getBoundingClientRect().right < -10000
        && document.querySelector('[data-id="2"]').getBoundingClientRect().left > 10000);
    }
    const warnings = [];
    page.on("dialog", async dialog => { warnings.push(dialog.message()); await dialog.accept(); });
    for (const format of ["svg", "png"]) {
      await page.locator(".canvas-frame").click({ button: "right", position: { x: 70, y: 120 } });
      await page.getByText("Export as image", { exact: true }).click();
      if (format === "svg") await page.screenshot({ path: out + "/" + name + "-menu.png" });
      const downloading = page.waitForEvent("download");
      await page.getByText(format.toUpperCase(), { exact: true }).click();
      const download = await downloading;
      assert.equal(download.suggestedFilename(), "Trip." + format);
      const file = out + "/" + name + "." + format;
      await download.saveAs(file);
      if (format === "svg") {
        const svg = await readFile(file, "utf8");
        assert.doesNotMatch(svg, /foreignObject|var\(/i);
        const texts = await page.evaluate(svg => Array.from(new DOMParser().parseFromString(svg, "image/svg+xml").querySelectorAll("text"), el => el.textContent), svg);
        for (const word of [...cards.map(card => card.text), "Day two", "Climb", "Walk along the river until", "the old bridge"]) assert.ok(texts.includes(word), word);
      } else {
        const pixels = await page.evaluate(async data => {
          const image = new Image();
          image.src = "data:image/png;base64," + data;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(image, 0, 0);
          const pixel = x => ctx.getImageData(x, canvas.height / 2, 1, 1).data.join(",");
          const inset = Math.round(canvas.width * 120 / (canvas.width > 3000 ? 30000 : 960));
          return [canvas.width, pixel(0), pixel(inset), pixel(canvas.width / 2), pixel(canvas.width - inset)];
        }, (await readFile(file)).toString("base64"));
        assert.ok(wide ? pixels[0] <= 8000 : pixels[0] >= 1920);
        assert.equal(new Set(pixels.slice(1)).size, 4, pixels.join(" "));
      }
    }
    assert.equal(warnings.length, wide ? 1 : 0);
    if (wide) assert.match(warnings[0], /SVG/);
    if (!phone && !wide) {
      const result = await page.evaluate(async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 600;
        canvas.height = 300;
        canvas.getContext("2d").fillRect(0, 0, 600, 300);
        const data = canvas.toDataURL();
        const bytes = Uint8Array.from(atob(data.split(",")[1]), ch => ch.charCodeAt(0));
        const shape = { id: "shape", type: "rectangle", x: 0, y: 0, width: 80, height: 40, angle: 0,
          strokeColor: "#000000", backgroundColor: "#00ff00", fillStyle: "solid", strokeWidth: 2,
          strokeStyle: "solid", roughness: 0, opacity: 100, groupIds: [], seed: 1 };
        const saves = [];
        const host = {
          readNote: async (path) => path === "Notes/Lake.md" ? { source: "---\ntype: Place\nsecret: 1\n---\n# Lake\n\n## Way in\nBy **boat**.\n" } : ({ source: JSON.stringify({ elements: [shape] }) }),
          readDrawing: async (_, source) => ({ scene: source }),
          readAttachment: async (path, options) => {
            if (!options.localOnly || path !== "photo.png") throw new Error("unavailable");
            return { bytes };
          },
          saveFile: async (name, bytes) => { saves.push({ name, bytes }); return true; },
        };
        const nodes = ["photo.png", "missing.jpg", "map.excalidraw", "movie.mp4", "Notes/Lake.md"].map((file, i) =>
          ({ id: String(i), type: "file", x: 200 * i, y: 0, width: 190, height: 100, file }));
        const style = getComputedStyle(document.querySelector(".canvas-frame"));
        const save = format => window.saveCanvasImage(host, "Cards.canvas", { nodes, edges: [] }, style, format);
        await save("svg");
        const svg = new TextDecoder().decode(saves[0].bytes);
        await save("png");
        const png = await createImageBitmap(new Blob([saves[1].bytes]));
        const ctx = canvas.getContext("2d");
        ctx.drawImage(png, 0, 0, 600, 300);
        const photo = [...ctx.getImageData(70, 150, 1, 1).data];
        const draw = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = () => {};
        try { await save("png"); } catch { /* a silent browser failure must reject */ }
        finally { CanvasRenderingContext2D.prototype.drawImage = draw; }
        const note = [...new DOMParser().parseFromString(svg, "image/svg+xml").querySelectorAll("text")].map((one) => one.textContent).filter(Boolean).slice(-3);
        return { note, original: svg.includes(data), drawing: svg.includes("<path"), photo,
          fallback: svg.includes("missing.jpg") && svg.includes("movie.mp4"), names: saves.map(save => save.name) };
      });
      assert.deepEqual(result, { note: ["Lake", "Way in", "By boat."], original: true, drawing: true, photo: [0,0,0,255], fallback: true, names: ["Cards.svg", "Cards.png"] });
    }
    assert.deepEqual(external, []);
    await page.close();
    console.log("PASS", name);
  }
} finally { await browser.close(); }
