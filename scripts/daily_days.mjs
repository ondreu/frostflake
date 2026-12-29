// Synthetic daily notes for the Daily checks: about forty days that end
// today, full, empty, with tasks, tables, pictures, covers, own titles and own
// properties, for an object notebook or a plain folder vault.
import { deflateSync } from "node:zlib";

const pad = (value) => String(value).padStart(2, "0");
export const local = (at) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
/** The day `back` days before today, by this device's clock. */
export const ago = (back) => { const at = new Date(); at.setHours(12, 0, 0, 0); at.setDate(at.getDate() - back); return local(at); };

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (bytes) => { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** A soft landscape as a PNG. */
export function picture(width = 640, height = 360, tint = [120, 160, 200]) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const hill = y > height * (0.62 + 0.12 * Math.sin(x / width * 7));
    const at = y * (width * 3 + 1) + 1 + x * 3;
    tint.forEach((part, i) => { rows[at + i] = Math.max(0, Math.min(255, hill ? part * 0.55 : part + (1 - y / height) * 60)); });
  }
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

const TEXTS = [
  "Quiet morning. Walked along the river before work and finally fixed the gate.\n\nLunch with [[Ada]], who is back from the coast. We talked about the garden for an hour.\n",
  "- [x] Water the seedlings\n- [ ] Call the plumber\n- [ ] Order more compost\n\nThe plumber can only come on Friday.\n",
  "",
  "## Reading\n\nFinished the chapter on lichens. **Slow growth** is the whole point.\n\n> Patience is also a form of action.\n\n1. Return the book\n2. Ask for the second volume\n",
  "| Bed | Planted | Note |\n| --- | --- | --- |\n| North | Beans | under fleece |\n| South | Kale | slugs again |\n\nTwo beds are done, one to go.\n",
  "The new path by the pond.\n\n![[Files/pond.png]]\n\nThe light was good until four.\n",
  "Short day.\n",
  "",
  "- Bread\n- Oats\n- Apples\n  - the small ones\n\nMarket was half empty because of the rain. Came home soaked, made soup, went to bed early.\n",
  "> [!tip] Frost tonight\n> Cover the lemon tree.\n\nRemember to bring the pots in.\n\n\n\n",
];
/** What a day `back` days ago is like; the first days have the special ones. */
export function body(back) {
  return TEXTS[back % TEXTS.length];
}

/** The files of a vault with its days: `objects` for an object notebook, else a plain folder. Pictures are byte arrays. */
export function dailyVault({ objects = false, days = 40, today = "text" } = {}) {
  const files = {
    "Start.md": "# Start\n", "Ada.md": "# Ada\n\nLives by the coast.\n",
    "Files/pond.png": [...picture()], "Files/hills.png": [...picture(1200, 420, [150, 170, 160])],
  };
  if (objects) {
    files[".frostflake/notebook.json"] = '{"version":1,"kind":"objects"}';
    files["Templates/Daily.md"] = "---\ntype: Daily\nmood: \"\"\nfrostflake:\n  plural: Daily\n  icon: calendar\n  auto:\n    created: true\n    updated: true\n---\n# {{date}}\n\n## Tasks\n\n";
  }
  const skipped = new Set([3, 11, 17, 18, 26]);
  let made = 0;
  for (let back = 0; made < days; back += 1) {
    if (skipped.has(back)) continue;
    made += 1;
    if (back === 0 && today === "none") continue;
    const day = ago(back);
    const own = back === 1 ? "mood: calm\n" : back === 6 ? 'cover: "[[Files/hills.png]]"\n' : "";
    const head = objects ? `---\ntype: Daily\ndate: ${day}\ncreated: ${day}T08:12\nupdated: ${day}T21:40\n${own}---\n` : back % 3 && !own ? "" : `---\ndate: ${day}\n${own}---\n`;
    const title = back === 5 ? "# The day the pond froze\n\n" : objects || back % 4 === 0 ? `# ${day}\n\n` : "";
    files[`Daily/${day}.md`] = `${head}${title}${body(back)}`;
  }
  return files;
}
