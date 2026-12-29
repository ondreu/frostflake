// What is really on an X display, read with the X protocol itself, so no tool
// has to be installed. WebDriver's own pictures are painted anew for it and
// always sharp: they do not show what a person sees.
import { connect } from "node:net";
import { deflateSync } from "node:zlib";

const pad = (length) => (4 - (length % 4)) % 4;

/** A connection to $DISPLAY; `grab(x, y, width, height)` returns { width, height, data } with four bytes a pixel, red first. */
export async function openScreen(display = process.env.DISPLAY ?? "") {
  const number = /^(?:unix)?:(\d+)/.exec(display)?.[1];
  if (!number) throw new Error(`No local X display in DISPLAY=${display}`);
  const socket = connect(`/tmp/.X11-unix/X${number}`);
  await new Promise((done, fail) => { socket.once("connect", done); socket.once("error", fail); });
  let [held, want] = [Buffer.alloc(0), null];
  const look = () => { if (want && held.length >= want.length) { const { length, done } = want; want = null; const out = held.subarray(0, length); held = held.subarray(length); done(out); } };
  socket.on("data", (data) => { held = Buffer.concat([held, data]); look(); });
  const take = (length) => new Promise((done) => { want = { length, done }; look(); });
  const hello = Buffer.alloc(12);
  hello.write("l"); hello.writeUInt16LE(11, 2);
  socket.write(hello);
  const answer = await take(8);
  const setup = await take(answer.readUInt16LE(6) * 4);
  if (answer[0] !== 1) { socket.destroy(); throw new Error(`The X display refused: ${setup.subarray(0, answer[1]).toString("latin1")}`); }
  const vendor = setup.readUInt16LE(16);
  const first = 32 + vendor + pad(vendor) + setup[21] * 8;
  const root = setup.readUInt32LE(first);
  const size = { width: setup.readUInt16LE(first + 20), height: setup.readUInt16LE(first + 22) };
  return {
    ...size,
    close: () => socket.destroy(),
    /** Gives the largest window a place and size: without a window manager WebDriver waits for one forever. */
    async fit(x, y, width, height) {
      const ask = (code, id, words = []) => {
        const out = Buffer.alloc(8 + words.length * 4);
        out[0] = code; out.writeUInt16LE(2 + words.length, 2); out.writeUInt32LE(id, 4);
        words.forEach((word, i) => out.writeUInt32LE(word >>> 0, 8 + i * 4));
        socket.write(out);
      };
      const reply = async () => { const head = await take(32); return { head, body: await take(head[0] === 1 ? head.readUInt32LE(4) * 4 : 0) }; };
      ask(15, root);
      const { head, body } = await reply();
      let best = { area: 0, id: 0 };
      for (let i = 0; i < head.readUInt16LE(16); i++) {
        const id = body.readUInt32LE(i * 4);
        ask(3, id);
        const shown = (await reply()).head[26] === 2;
        ask(14, id);
        const place = (await reply()).head;
        const area = place.readUInt16LE(16) * place.readUInt16LE(18);
        if (shown && area > best.area) best = { area, id };
      }
      if (!best.id) throw new Error("No window is on the X display");
      ask(12, best.id, [15, x, y, width, height]);
    },
    async grab(x = 0, y = 0, width = size.width, height = size.height) {
      const ask = Buffer.alloc(20);
      ask[0] = 73; ask[1] = 2; ask.writeUInt16LE(5, 2); ask.writeUInt32LE(root, 4);
      ask.writeInt16LE(x, 8); ask.writeInt16LE(y, 10); ask.writeUInt16LE(width, 12); ask.writeUInt16LE(height, 14); ask.writeUInt32LE(0xffffffff, 16);
      socket.write(ask);
      const head = await take(32);
      if (head[0] !== 1) throw new Error(`The X display gave no picture (error ${head[1]})`);
      const data = Buffer.from(await take(head.readUInt32LE(4) * 4));
      for (let at = 0; at < data.length; at += 4) { [data[at], data[at + 2]] = [data[at + 2], data[at]]; data[at + 3] = 255; }
      return { width, height, data };
    },
  };
}

const TABLE = Array.from({ length: 256 }, (_, value) => { for (let i = 0; i < 8; i++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0; });
/** The picture as a PNG file. */
export function png({ width, height, data }) {
  const chunk = (name, body) => {
    const all = Buffer.concat([Buffer.from(name), body]);
    let sum = 0xffffffff;
    for (const byte of all) sum = TABLE[(sum ^ byte) & 255] ^ (sum >>> 8);
    const [length, check] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(body.length); check.writeUInt32BE((sum ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, all, check]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) data.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
