// Sound as the browser hands it over (WebM) into an Ogg file. Chromium and its
// relatives record Opus only in WebM, and a WebM made live has no length and
// no index: no player can show how long it is or jump in it, and the app takes
// .webm for a video. Ogg stands in pages that each stand alone, so a file that
// is cut off anywhere plays up to there. The sound itself is not touched.

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index++) {
    let value = index << 24;
    for (let bit = 0; bit < 8; bit++) value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function crc(bytes: Uint8Array): number {
  let value = 0;
  for (const byte of bytes) value = ((value << 8) ^ CRC[((value >>> 24) ^ byte) & 0xff]) >>> 0;
  return value;
}

/** How long a packet plays, in samples at 48 kHz (RFC 6716, 3.1). */
export function opusSamples(packet: Uint8Array): number {
  if (!packet.length) return 0;
  const config = packet[0] >> 3, count = packet[0] & 3;
  const frame = config < 12 ? [480, 960, 1920, 2880][config & 3] : config < 16 ? [480, 960][config & 1] : [120, 240, 480, 960][config & 3];
  return frame * (count === 0 ? 1 : count < 3 ? 2 : (packet[1] ?? 0) & 63);
}

const FIRST = 2, LAST = 4;
/** One page has room for 255 pieces of 255 bytes; a second of speech needs about 50. */
const PIECES = 255;

/** Packs Opus packets into Ogg pages. */
export class OggWriter {
  private page = 0;
  private played = 0n;
  private readonly serial: number;
  constructor(serial: number) { this.serial = serial; }

  /** Both header pages; `head` is the encoder's own OpusHead. */
  start(head: Uint8Array): Uint8Array {
    const name = new TextEncoder().encode("Frostflake");
    const tags = new Uint8Array(8 + 4 + name.length + 4);
    tags.set(new TextEncoder().encode("OpusTags"));
    new DataView(tags.buffer).setUint32(8, name.length, true);
    tags.set(name, 12);
    return joined([this.pageOf([head], FIRST), this.pageOf([tags], 0)]);
  }

  /** The packets as whole pages. */
  add(packets: readonly Uint8Array[]): Uint8Array {
    const pages: Uint8Array[] = [];
    let group: Uint8Array[] = [], pieces = 0;
    const close = () => { if (group.length) pages.push(this.pageOf(group, 0)); group = []; pieces = 0; };
    for (const packet of packets) {
      const needs = Math.floor(packet.length / 255) + 1;
      if (needs > PIECES) continue; // No Opus packet is that long.
      if (pieces + needs > PIECES) close();
      group.push(packet);
      pieces += needs;
      this.played += BigInt(opusSamples(packet));
    }
    close();
    return joined(pages);
  }

  /** The page that says the file is whole. */
  end(): Uint8Array { return this.pageOf([], LAST); }

  private pageOf(packets: readonly Uint8Array[], flags: number): Uint8Array {
    const lengths = packets.flatMap((packet) => [...Array<number>(Math.floor(packet.length / 255)).fill(255), packet.length % 255]);
    const page = new Uint8Array(27 + lengths.length + packets.reduce((sum, packet) => sum + packet.length, 0));
    const view = new DataView(page.buffer);
    page.set([0x4f, 0x67, 0x67, 0x53, 0, flags]);
    view.setBigInt64(6, this.played, true);
    view.setUint32(14, this.serial, true);
    view.setUint32(18, this.page++, true);
    page[26] = lengths.length;
    page.set(lengths, 27);
    let at = 27 + lengths.length;
    for (const packet of packets) { page.set(packet, at); at += packet.length; }
    view.setUint32(22, crc(page), true);
    return page;
  }
}

function joined(parts: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { whole.set(part, at); at += part.length; }
  return whole;
}

const SEGMENT = 0x18538067, CLUSTER = 0x1f43b675, TRACKS = 0x1654ae6b, TRACK = 0xae, GROUP = 0xa0;
const PRIVATE = 0x63a2, SIMPLE = 0xa3, BLOCK = 0xa1;
/** What holds other elements that matter here: only its head is read. */
const HOLDS = new Set([SEGMENT, CLUSTER, TRACKS, TRACK, GROUP]);

/** Takes the Opus packets out of a WebM that arrives piece by piece, cut anywhere. */
export class WebmReader {
  private rest: Uint8Array = new Uint8Array(0);
  /** The encoder's OpusHead, once it was read. */
  head: Uint8Array | null = null;

  add(piece: Uint8Array): Uint8Array[] {
    const bytes = this.rest.length ? joined([this.rest, piece]) : piece;
    const packets: Uint8Array[] = [];
    let at = 0;
    for (;;) {
      const id = number(bytes, at, true);
      const size = id && number(bytes, at + id.length, false);
      if (!id || !size) break;
      const body = at + id.length + size.length;
      if (HOLDS.has(id.value)) { at = body; continue; }
      if (size.value === null) throw new Error("This recording has a form the app does not know.");
      const end = body + size.value;
      if (end > bytes.length) break;
      if (id.value === PRIVATE) this.head = bytes.slice(body, end);
      else if (id.value === SIMPLE || id.value === BLOCK) {
        const track = number(bytes, body, false)!;
        // Two bytes of time and one of flags stand before the packet.
        if (end > body + track.length + 3) packets.push(bytes.slice(body + track.length + 3, end));
      }
      at = end;
    }
    this.rest = bytes.slice(at);
    return packets;
  }
}

/** An element's id, with its marker, or a size without; `null` as the size stands for "not known". */
function number(bytes: Uint8Array, at: number, marker: true): { value: number; length: number } | null;
function number(bytes: Uint8Array, at: number, marker: false): { value: number | null; length: number } | null;
function number(bytes: Uint8Array, at: number, marker: boolean): { value: number | null; length: number } | null {
  if (at >= bytes.length) return null;
  const length = Math.clz32(bytes[at]) - 23;
  if (length > 8) throw new Error("This recording has a form the app does not know.");
  if (at + length > bytes.length) return null;
  let value = marker ? bytes[at] : bytes[at] & (0xff >> length);
  let unknown = value === 0xff >> length;
  for (let index = 1; index < length; index++) {
    unknown &&= bytes[at + index] === 0xff;
    value = value * 256 + bytes[at + index];
  }
  return { value: !marker && unknown ? null : value, length };
}

/** WebM in, Ogg out, piece by piece: what it returned so far is always a file that plays. */
export function webmToOgg(serial = Math.floor(Math.random() * 2 ** 32)): { add(piece: Uint8Array): Uint8Array; end(): Uint8Array } {
  const reader = new WebmReader(), writer = new OggWriter(serial);
  let started = false;
  return {
    add(piece) {
      const packets = reader.add(piece);
      if (!packets.length) return new Uint8Array(0);
      if (!reader.head) throw new Error("This recording has a form the app does not know.");
      const head = started ? new Uint8Array(0) : writer.start(reader.head);
      started = true;
      return joined([head, writer.add(packets)]);
    },
    end: () => started ? writer.end() : new Uint8Array(0),
  };
}
