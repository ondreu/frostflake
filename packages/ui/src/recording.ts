// The one recording this window can make. It belongs to the window and not to
// a note, so it goes on while other notes are read and written. The sound goes
// to the disk as it comes in (`RecordingStore`); it is let go of there only
// once it is in the vault, or when somebody says Delete.

import { errorMessage, type ImportedAttachment, type LeftRecording, type NoteHost } from "./host.ts";
import { t } from "./i18n.ts";
import { holdsLeave } from "./leave-safely.ts";
import type { Microphone, openMicrophone } from "./microphone.ts";
import { appendCaptureBody } from "./inbox-model.ts";
import { phoneNative } from "./phone-native.ts";
import { TASKS_CHANGED_EVENT, taskNotice } from "./task-actions.ts";
import { LEFT_EVENT, recordingSignal } from "./recording-signal.ts";

export type RecordingPlace = {
  /** The note it is made in, which also says where the file goes. */
  note: string | null;
  /** Takes the saved file and says in a few words where it is. Never rejects. */
  put: (file: ImportedAttachment) => Promise<string>;
  /** Quick capture keeps what was recorded until the capture is saved: its own row shows the recording then, not the bar. */
  form?: boolean;
};

export type RecordingState = {
  phase: "none" | "starting" | "recording" | "paused" | "saving" | "ready" | "failed";
  form: boolean;
  /** Seconds recorded so far, without the pauses. */
  seconds: number;
  /** Something to know while it goes on, or why it is not saved. */
  message: string;
  /** In memory only: closing the tab loses it. */
  fleeting: boolean;
};

const NONE: RecordingState = { phase: "none", form: false, seconds: 0, message: "", fleeting: false };

/** What went wrong with the microphone, in words that say what to do. */
export function recordingProblem(error: unknown): string {
  switch ((error as { code?: string } | null)?.code) {
    case "microphone_missing": return t("record.missing", "No microphone was found. Connect one, then try again.");
    case "microphone_refused": return t("record.refused", "Frostflake may not use the microphone. Allow it in the settings of your browser or system, then try again.");
    case "microphone_insecure": return t("record.insecure", "Browsers give the microphone only to pages with https. Open your notes through https to record.");
    case "microphone_unsupported": return t("record.unsupported", "This browser cannot record sound. Update it or use another one.");
    case "microphone_failed": return t("record.failed", "The microphone could not be started. Another app may be using it.");
    case "microphone_parts": return t("record.parts", "Sound cannot be recorded here: GStreamer’s base and good plug-ins are not installed.");
    default: return errorMessage(error);
  }
}

const two = (value: number) => String(value).padStart(2, "0");
/** `Recording 20270131142530`, the name Obsidian gives its own: it sorts by time and is free of signs a file system refuses. */
export function recordingName(started: number): string {
  const at = new Date(started);
  return t("record.fileName", "Recording {time}", {
    time: `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`,
  });
}

type Running = {
  host: NoteHost; place: RecordingPlace; started: number; id: string;
  level: () => number; pause: () => Promise<void>; resume: () => Promise<void>; stop: () => Promise<void>;
  /** Settles when all that came in is on the disk; rejects with why not. */
  written: () => Promise<void>;
  kept?: ImportedAttachment;
  ended?: Promise<void>;
};

export class Recorder {
  private state = NONE;
  private listeners = new Set<() => void>();
  private running: Running | null = null;
  private asked: { host: NoteHost; place: RecordingPlace } | null = null;
  /** Counts the starts, so one that was called off while the microphone was asked for ends quietly. */
  private turn = 0;
  private counted = 0;
  /** The microphone went away before the recording had begun. */
  private early = false;
  private release: (() => void) | null = null;
  private since: number | null = null;
  private readonly open: () => Promise<typeof openMicrophone>;
  private readonly now: () => number;
  private readonly say: (text: string) => void;
  constructor(open: () => Promise<typeof openMicrophone> = async () => (await import("./microphone.ts")).openMicrophone,
    say: (text: string) => void = (text) => taskNotice({ text }), now: () => number = () => performance.now()) {
    this.open = open;
    this.say = say;
    this.now = now;
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  read = () => this.state;
  private show(next: Partial<RecordingState>) {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }

  get busy() { return this.state.phase !== "none"; }
  /** Whether closing the page now cuts something off. */
  get live() { return this.state.phase === "recording" || this.state.phase === "paused" || this.state.phase === "saving" || (this.busy && this.state.fleeting); }
  seconds = () => (this.counted + (this.since === null ? 0 : this.now() - this.since)) / 1000;
  level = () => this.state.phase === "recording" ? this.running?.level() ?? 0 : 0;

  /** Starts one. False when another is not done yet; that one stays as it is. */
  async start(host: NoteHost, place: RecordingPlace): Promise<boolean> {
    const store = host.recordings;
    if (this.busy || !store) return false;
    const turn = ++this.turn;
    this.asked = { host, place };
    this.early = false;
    this.counted = 0;
    this.since = null;
    this.show({ ...NONE, phase: "starting", form: !!place.form, fleeting: !store.lasting });
    const started = Date.now();
    try {
      const running = store.record ? await this.byApp(host, place, started) : await this.byPage(host, place, started, turn);
      if (turn !== this.turn) {
        await running.stop().catch(() => undefined);
        await store.drop(running.id).catch(() => undefined);
        return false;
      }
      this.running = running;
      this.since = this.now();
      this.show({ phase: "recording" });
      this.release = stayAwake(() => this.away());
      if (this.early) this.gone();
    } catch (error) {
      // Asked for no more.
      if (turn === this.turn) this.show({ phase: "failed", message: recordingProblem(error) });
    }
    return true;
  }

  private async byApp(host: NoteHost, place: RecordingPlace, started: number): Promise<Running> {
    const device = await host.recordings!.record!({ started, note: place.note });
    let level = 0;
    const timer = setInterval(() => {
      if (this.state.phase !== "recording") { level = 0; return; }
      device.level().then((now) => { level = now; }, (error) => {
        clearInterval(timer);
        if ((error as { code?: string }).code === "recording_full") void this.end(errorMessage(error));
        else this.gone();
      });
    }, 120);
    return { host, place, started, id: device.id, level: () => level, pause: () => device.pause(), resume: () => device.resume(),
      stop: () => { clearInterval(timer); return device.stop(); }, written: async () => undefined };
  }

  private async byPage(host: NoteHost, place: RecordingPlace, started: number, turn: number): Promise<Running> {
    const store = host.recordings!;
    const open = await this.open();
    let id = "", writes: Promise<void> = Promise.resolve(), refused: unknown, long = false;
    const early: Uint8Array[] = [];
    const write = (piece: Uint8Array) => {
      writes = writes.then(() => { if (refused) throw refused; return long ? undefined : store.add(id, piece); }).catch((error) => {
        // As much as the vault takes in one file: that much is saved.
        if ((error as { code?: string } | null)?.code === "recording_long") { long = true; if (turn === this.turn) void this.end("", errorMessage(error)); return; }
        refused = error;
        if (turn === this.turn) void this.end(errorMessage(error));
      });
    };
    // First the microphone: a recording that was not allowed leaves nothing on the disk.
    const microphone: Microphone = await open((piece) => { if (id) write(piece); else early.push(piece); }, () => this.gone(), () => this.away());
    try { id = await store.begin({ started, note: place.note, extension: microphone.extension }); }
    catch (error) { await microphone.stop(); throw error; }
    early.splice(0).forEach(write);
    return { host, place, started, id, level: microphone.level, pause: async () => microphone.pause(), resume: async () => microphone.resume(),
      stop: () => microphone.stop(), written: async () => { await writes; if (refused) throw refused; } };
  }

  async pause(message = ""): Promise<void> {
    const { running } = this;
    if (!running || this.state.phase !== "recording") return;
    this.counted = this.seconds() * 1000;
    this.since = null;
    this.show({ phase: "paused", message });
    await running.pause().catch(() => this.gone());
  }

  async resume(): Promise<void> {
    const { running } = this;
    if (!running || this.state.phase !== "paused") return;
    try { await running.resume(); } catch { this.gone(); return; }
    if (this.running !== running || this.state.phase !== "paused") return;
    this.since = this.now();
    this.show({ phase: "recording", message: "" });
  }

  /** A phone gives an app in the background no sound: it waits, and does not record silence. */
  private away(): void { void this.pause(t("record.away", "Paused while the app was in the background.")); }

  /** The microphone went away by itself: what there is, is saved. */
  private gone(): void { this.early = true; void this.end("", t("record.gone", "The microphone went away, so the recording ended there.")); }

  /** Ends the recording and saves it; in quick capture it waits for the capture. */
  stop(): Promise<void> { return this.end("", ""); }

  private end(problem: string, said = ""): Promise<void> {
    const { running } = this;
    if (!running) return Promise.resolve();
    return running.ended ??= (async () => {
      this.release?.();
      this.release = null;
      if (this.since !== null) this.counted = this.seconds() * 1000;
      this.since = null;
      this.show({ phase: "saving", message: said });
      await running.stop().catch(() => undefined);
      const lost = problem || await running.written().then(() => "", errorMessage);
      if (this.running !== running) return;
      // A full disk: what was written is there, and the user decides once there is room.
      if (lost) this.show({ phase: "failed", message: lost });
      else if (running.place.form) this.show({ phase: "ready", message: said });
      else await this.save();
    })();
  }

  /**
   * Brings the ended recording into the vault and into its place; null when
   * that did not work, and then it can be tried again. Quick capture writes the
   * note itself and answers with `captured`.
   */
  async save(): Promise<ImportedAttachment | null> {
    const { running } = this;
    if (!running) return null;
    const said = this.state.phase === "failed" ? "" : this.state.message;
    this.show({ phase: "saving", message: said });
    const { host, place, id, started } = running;
    try {
      // Not twice, when only the note could not be written.
      running.kept ??= await host.recordings!.keep(id, { name: recordingName(started), ...(place.note ? { notePath: place.note } : {}) });
    } catch (error) {
      if (this.running !== running) return null;
      if ((error as { code?: string }).code === "recording_empty") {
        await host.recordings!.drop(id).catch(() => undefined);
        this.done();
        this.say(t("record.empty", "Nothing was recorded."));
      } else this.show({ phase: "failed", message: errorMessage(error) });
      return null;
    }
    if (place.form) return running.kept;
    const where = await place.put(running.kept);
    if (this.running === running) this.done();
    const words = [said, where].filter(Boolean).join(" ");
    if (words) this.say(words);
    return running.kept;
  }

  /** The capture with the recording was saved, or could not be: then it waits on. */
  captured(saved: boolean): void { if (saved) this.done(); else if (this.running) this.show({ phase: "ready" }); }

  /** Starts again after a start that failed, or saves again what could not be saved. */
  async again(): Promise<void> {
    if (this.state.phase !== "failed") return;
    if (this.running) { await (this.running.place.form ? this.show({ phase: "ready", message: "" }) : this.save()); return; }
    const asked = this.asked;
    this.show(NONE);
    if (asked) await this.start(asked.host, asked.place);
  }

  /** Throws it away for good: the user said so. */
  async cancel(): Promise<void> {
    const { running } = this;
    this.done();
    if (!running) return;
    await running.stop().catch(() => undefined);
    await running.written().catch(() => undefined);
    await running.host.recordings!.drop(running.id).catch(() => undefined);
  }

  /** Ends it without saving and without losing it: its vault or its form was closed. It is offered from then on. */
  async leave(): Promise<void> {
    const { running } = this;
    this.done();
    if (!running) return;
    await running.stop().catch(() => undefined);
    await running.written().catch(() => undefined);
    if (running.kept) this.say(t("record.inFiles", "The recording is in {path}.", { path: running.kept.path }));
    else window.dispatchEvent(new Event(LEFT_EVENT));
  }

  private done(): void {
    this.release?.();
    this.release = null;
    this.turn++;
    this.running = null;
    this.since = null;
    this.counted = 0;
    this.show(NONE);
  }
}

/**
 * On a phone the screen stays on while it records: a dark screen puts the app
 * in the background, and there the Android app hears nothing. Ends with the
 * returned call.
 */
function stayAwake(away: () => void): () => void {
  if (typeof document === "undefined" || !matchMedia("(pointer: coarse)").matches) return () => undefined;
  const phone = phoneNative();
  let lock: WakeLockSentinel | undefined, over = false;
  const ask = () => void navigator.wakeLock?.request("screen").then((got) => { if (over) void got.release(); else lock = got; }, () => undefined);
  const look = () => {
    if (!document.hidden) { if (!phone) ask(); }
    else if (phone) away();
  };
  if (phone) phone.awake?.(true); else ask();
  document.addEventListener("visibilitychange", look);
  return () => {
    over = true;
    document.removeEventListener("visibilitychange", look);
    phone?.awake?.(false);
    void lock?.release().catch(() => undefined);
  };
}

/** A recording was left on the device: whoever offers those looks again. */
export const recorder = new Recorder();
recorder.subscribe(() => recordingSignal.tell(recorder.busy));
holdsLeave(() => recorder.busy ? t("record.leave", "A recording is not saved yet. Stop it, then restart.") : null);

/**
 * Puts a saved recording where it belongs once the editor it was started in
 * cannot take it: at the end of its note, else into the Inbox. In words,
 * where it is; the file is in the vault in any case.
 */
export async function putRecording(host: NoteHost, note: string | null, file: ImportedAttachment, started = Date.now()): Promise<string> {
  if (note && /\.md$/i.test(note)) try {
    // Somebody may be writing in it right now: then once more, from what it is by then.
    for (let tries = 0; ; tries++) try {
      const { source, revision } = await host.readNote(note);
      const at = new TextEncoder().encode(source).length;
      await host.editNote({ path: note, revision, patches: [{ startByte: at, endByte: at, replacement: appendCaptureBody(source, file.embed) }] });
      globalThis.window?.dispatchEvent(new CustomEvent(TASKS_CHANGED_EVENT, { detail: { path: note } }));
      return t("record.inNote", "The recording is at the end of {note}.", { note: note.split("/").pop()!.replace(/\.md$/i, "") });
    } catch (error) { if (tries === 2 || (error as { kind?: string }).kind !== "conflict") throw error; }
  } catch { /* gone or locked: the Inbox takes it */ }
  if (host.captureNote) try {
    const { path } = await host.captureNote({ title: recordingName(started), body: file.embed, source: "app" });
    // The Inbox may be open.
    globalThis.window?.dispatchEvent(new CustomEvent(TASKS_CHANGED_EVENT, { detail: { path } }));
    return t("record.inInbox", "The recording is in your Inbox.");
  } catch { /* the file itself is saved */ }
  return t("record.inFiles", "The recording is in {path}.", { path: file.path });
}

/** Saves a recording an earlier run of the app left. */
export async function keepLeft(host: NoteHost, left: LeftRecording): Promise<string> {
  const file = await host.recordings!.keep(left.id, { name: recordingName(left.started), ...(left.note ? { notePath: left.note } : {}) });
  return putRecording(host, left.note, file, left.started);
}
