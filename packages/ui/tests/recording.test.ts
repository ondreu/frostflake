import { test } from "node:test";
import assert from "node:assert/strict";
import type { ImportedAttachment, NoteHost, RecordingStore } from "../src/host.ts";
import { loudness, microphoneFailure, recordingForm } from "../src/microphone.ts";
import { Recorder, putRecording, recordingName, type RecordingPlace } from "../src/recording.ts";

const file = (name: string): ImportedAttachment => ({ path: `Attachments/${name}`, embed: `![[Attachments/${name}]]` }) as ImportedAttachment;

/** A device whose microphone and disk do what the test says. */
function device(options: { add?: (count: number) => void; keep?: () => void; refuse?: unknown; wait?: Promise<void> } = {}) {
  const log: string[] = [], said: string[] = [], put: string[] = [];
  let piece: (bytes: Uint8Array) => void = () => undefined, gone = () => undefined as void, count = 0, clock = 0;
  const store: RecordingStore = {
    lasting: true,
    async begin({ extension }) { log.push(`begin ${extension}`); return "one"; },
    async add(_, bytes) { options.add?.(++count); log.push(`add ${bytes[0]}`); },
    async keep(_, { name }) { options.keep?.(); log.push("keep"); return file(`${name}.ogg`); },
    async drop() { log.push("drop"); },
    left: async () => [],
  };
  const recorder = new Recorder(async () => async (onPiece, onGone) => {
    log.push("microphone");
    await options.wait;
    if (options.refuse) throw options.refuse;
    piece = onPiece; gone = onGone;
    return { extension: "ogg", level: () => 0.5, pause: () => { log.push("pause"); }, resume: () => { log.push("resume"); },
      stop: async () => { log.push("stop"); onPiece(new Uint8Array([99])); } };
  }, (text) => said.push(text), () => clock);
  const place: RecordingPlace = { note: "Note.md", put: async (kept) => { put.push(kept.path); return "here"; } };
  return { recorder, host: { recordings: store } as NoteHost, place, log, said, put,
    sound: (value: number) => piece(new Uint8Array([value])), unplug: () => gone(), pass: (ms: number) => { clock += ms; } };
}
const settled = () => new Promise((done) => setTimeout(done, 5));

test("a recording goes to the disk as it comes in and is let go of only by the vault", async () => {
  const { recorder, host, place, log, put, said, sound } = device();
  assert.equal(log.length, 0, "nobody is asked for the microphone before");
  assert.equal(await recorder.start(host, place), true);
  sound(1); sound(2);
  await settled();
  assert.deepEqual(log, ["microphone", "begin ogg", "add 1", "add 2"]);
  await recorder.stop();
  assert.deepEqual(log.slice(4), ["stop", "add 99", "keep"]);
  assert.equal(put.length, 1);
  assert.deepEqual(said, ["here"]);
  assert.equal(recorder.read().phase, "none");
});

test("the time stands still in a pause", async () => {
  const { recorder, host, place, pass } = device();
  await recorder.start(host, place);
  pass(2000);
  await recorder.pause();
  pass(5000);
  assert.equal(recorder.seconds(), 2);
  assert.equal(recorder.level(), 0);
  await recorder.resume();
  pass(1000);
  assert.equal(recorder.seconds(), 3);
});

test("cancelling leaves nothing, in the vault or on the device", async () => {
  const { recorder, host, place, log, put, sound } = device();
  await recorder.start(host, place);
  sound(1);
  await recorder.cancel();
  assert.equal(log.at(-1), "drop");
  assert.ok(!log.includes("keep"));
  assert.equal(put.length, 0);
});

test("one that is called off while the microphone is asked for never starts", async () => {
  let allow = () => undefined as void;
  const { recorder, host, place, log } = device({ wait: new Promise<void>((done) => { allow = done; }) });
  const starting = recorder.start(host, place);
  await recorder.cancel();
  allow();
  assert.equal(await starting, false);
  assert.equal(recorder.read().phase, "none");
  assert.deepEqual(log.slice(-2), ["add 99", "drop"]);
});

test("no microphone and a refusal are said in words, and nothing is written", async () => {
  for (const [name, words] of [["NotFoundError", /No microphone was found/], ["NotAllowedError", /may not use the microphone/]] as const) {
    const { recorder, host, place, log } = device({ refuse: microphoneFailure({ name }) });
    await recorder.start(host, place);
    assert.equal(recorder.read().phase, "failed");
    assert.match(recorder.read().message, words);
    assert.deepEqual(log, ["microphone"]);
    await recorder.again();
    assert.deepEqual(log, ["microphone", "microphone"], "trying again asks again");
  }
});

test("a microphone that is unplugged ends the recording and saves what there is", async () => {
  const { recorder, host, place, log, said, sound, unplug } = device();
  await recorder.start(host, place);
  sound(1);
  unplug();
  await settled();
  assert.ok(log.includes("keep"));
  assert.match(said[0], /microphone went away.*here/);
});

test("a full disk ends the recording and keeps what was written", async () => {
  const { recorder, host, place, log, put, sound } = device({ add: (count) => { if (count === 2) throw { kind: "failed", code: "storage_full", message: "No room." }; } });
  await recorder.start(host, place);
  sound(1); sound(2); sound(3);
  await settled();
  assert.equal(recorder.read().phase, "failed");
  assert.ok(!log.includes("add 3"), "nothing is written after a gap");
  assert.ok(!log.includes("drop") && !log.includes("keep"));
  await recorder.again();
  assert.equal(put.length, 1);
});

test("what could not be saved stays, and is not saved twice", async () => {
  let refuse = true;
  const { recorder, host, place, log, put } = device({ keep: () => { if (refuse) throw { kind: "failed", code: "too_large", message: "Too large." }; } });
  await recorder.start(host, place);
  await recorder.stop();
  assert.equal(recorder.read().phase, "failed");
  assert.ok(!log.includes("drop"));
  refuse = false;
  await recorder.again();
  assert.deepEqual([log.filter((line) => line === "keep").length, put.length], [1, 1]);
});

test("only one at a time, and a vault that closes leaves it on the device", async () => {
  const { recorder, host, place, log } = device();
  await recorder.start(host, place);
  assert.equal(await recorder.start(host, place), false);
  (globalThis as { window?: unknown }).window = new EventTarget();
  await recorder.leave();
  assert.equal(recorder.read().phase, "none");
  assert.ok(log.includes("stop") && !log.includes("drop") && !log.includes("keep"));
});

test("in quick capture it waits for the capture, and for the next try when that fails", async () => {
  const { recorder, host, log, put } = device();
  await recorder.start(host, { note: null, form: true, put: async () => { put.push("no"); return ""; } });
  await recorder.stop();
  assert.equal(recorder.read().phase, "ready");
  assert.ok(!log.includes("keep"));
  const first = await recorder.save();
  recorder.captured(false);
  assert.equal(recorder.read().phase, "ready");
  assert.equal(await recorder.save(), first);
  recorder.captured(true);
  assert.equal(log.filter((line) => line === "keep").length, 1);
  assert.equal(recorder.read().phase, "none");
  assert.equal(put.length, 0);
});

test("the end of the note, else the Inbox, else the folder takes it", async () => {
  const edits: unknown[] = [];
  const host = {
    readNote: async () => ({ source: "é\n", revision: "r" }),
    editNote: async (edit: unknown) => { edits.push(edit); return {}; },
    captureNote: async () => ({ path: "Inbox/a.md" }),
  } as unknown as NoteHost;
  assert.match(await putRecording(host, "A/Note.md", file("a.ogg")), /end of Note/);
  assert.deepEqual((edits[0] as { patches: unknown }).patches, [{ startByte: 3, endByte: 3, replacement: "\n![[Attachments/a.ogg]]\n" }]);
  const gone = { ...host, readNote: async () => { throw { kind: "not_found" }; } } as unknown as NoteHost;
  assert.match(await putRecording(gone, "A/Note.md", file("a.ogg")), /Inbox/);
  assert.match(await putRecording({} as NoteHost, null, file("a.ogg")), /Attachments\/a\.ogg/);
});

test("the form that plays everywhere comes first", () => {
  assert.deepEqual(recordingForm((type) => type.includes("webm")), { type: "audio/webm;codecs=opus", extension: "ogg", webm: true });
  assert.equal(recordingForm((type) => type.includes("ogg") || type.includes("webm"))?.webm, false);
  assert.equal(recordingForm((type) => type === "audio/mp4")?.extension, "m4a");
  assert.equal(recordingForm(() => false), null);
});

test("silence shows nothing and a loud voice fills the level", () => {
  assert.equal(loudness(new Float32Array(100)), 0);
  assert.equal(loudness(new Float32Array(100).fill(0.9)), 1);
  const quiet = loudness(new Float32Array(100).fill(0.02));
  assert.ok(quiet > 0.3 && quiet < 0.7, String(quiet));
});

test("the name sorts by time", () => {
  assert.equal(recordingName(new Date(2027, 0, 5, 9, 7, 3).getTime()), "Recording 20270105090703");
});

test("a browser that cannot play Ogg records what it can play", () => {
  assert.equal(recordingForm(() => true, () => false)?.extension, "m4a");
  assert.equal(recordingForm((type) => type.includes("webm"), () => false)?.extension, "ogg", "better than nothing: other devices play it");
});

test("an open note is read again when the recording went to its end", async () => {
  const seen: string[] = [], page = new EventTarget();
  (globalThis as { window?: unknown }).window = page;
  page.addEventListener("frostflake:tasks-changed", (event) => seen.push((event as CustomEvent<{ path: string }>).detail.path));
  await putRecording({ readNote: async () => ({ source: "", revision: "r" }), editNote: async () => ({}) } as unknown as NoteHost, "Note.md", file("a.ogg"));
  assert.deepEqual(seen, ["Note.md"]);
});

test("a recording that went to its place in the open note needs no notice", async () => {
  const { recorder, host, place, said } = device();
  await recorder.start(host, { ...place, put: async () => "" });
  await recorder.stop();
  assert.deepEqual(said, []);
});

test("a recording as long as the vault takes ends by itself, says why and is saved", async () => {
  const { recorder, host, place, log, said, sound } = device({ add: (count) => { if (count === 3) throw { kind: "failed", code: "recording_long", message: "It ended there." }; } });
  await recorder.start(host, place);
  for (const value of [1, 2, 3, 4]) sound(value);
  await settled();
  // Nothing after the refused piece: a hole would be in the sound.
  assert.deepEqual(log.slice(2), ["add 1", "add 2", "stop", "keep"]);
  assert.deepEqual(said, ["It ended there. here"]);
  assert.equal(recorder.read().phase, "none");
});
