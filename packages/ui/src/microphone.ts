// The microphone of a browser or web view. It is asked for here and nowhere
// else, so only once somebody starts a recording.

import type { CommandError } from "./host";
import { webmToOgg } from "./ogg-opus.ts";

/** How often sound goes to the disk: what a crash can take at most, give or take the writing. */
export const PIECE_MS = 1000;
/** Speech is clear and music pleasant at this rate; an hour is about 21 MB. */
const BITS = 48_000;

export type Microphone = {
  extension: "ogg" | "m4a";
  level(): number;
  pause(): void;
  resume(): void;
  /** Hands over the last of it and lets the microphone go. */
  stop(): Promise<void>;
};

const failed = (code: string, message = ""): CommandError => ({ kind: "failed", code, message });

/** What the browser says about a microphone it did not give, as the app's own codes. */
export function microphoneFailure(error: unknown): CommandError {
  const name = (error as { name?: string } | null)?.name ?? "";
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") return failed("microphone_missing");
  if (name === "NotAllowedError" || name === "SecurityError") return failed("microphone_refused");
  return failed("microphone_failed", name);
}

/** The first form this browser records that plays everywhere: Opus, which goes into an Ogg file, or else AAC. */
export function recordingForm(supported: (type: string) => boolean, plays: (type: string) => boolean = () => true): { type: string; extension: "ogg" | "m4a"; webm: boolean } | null {
  // An older Safari records Opus and cannot play it from an Ogg file.
  if (supported("audio/mp4") && !plays("audio/ogg;codecs=opus")) return { type: "audio/mp4", extension: "m4a", webm: false };
  if (supported("audio/ogg;codecs=opus")) return { type: "audio/ogg;codecs=opus", extension: "ogg", webm: false };
  if (supported("audio/webm;codecs=opus")) return { type: "audio/webm;codecs=opus", extension: "ogg", webm: true };
  return supported("audio/mp4") ? { type: "audio/mp4", extension: "m4a", webm: false } : null;
}

/** 0 to 1 for the loudness of a stretch of sound: -60 dB is nothing, -6 dB is full. */
export function loudness(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  const db = 10 * Math.log10(sum / Math.max(1, samples.length) + 1e-12);
  return Math.min(1, Math.max(0, (db + 60) / 54));
}

/**
 * Opens the microphone. `onPiece` gets the file in order, every second;
 * `onGone` is called once when the microphone goes away by itself, `onAway`
 * when a phone silences it because the page is in the background.
 */
export async function openMicrophone(onPiece: (piece: Uint8Array) => void, onGone: () => void, onAway: () => void = () => undefined): Promise<Microphone> {
  // Browsers give no microphone to a page without https.
  if (!globalThis.isSecureContext) throw failed("microphone_insecure");
  const form = typeof MediaRecorder === "undefined" || !navigator.mediaDevices ? null : recordingForm((type) => MediaRecorder.isTypeSupported(type), (type) => new Audio().canPlayType(type) !== "");
  if (!form) throw failed("microphone_unsupported");
  let stream: MediaStream;
  try {
    // No echo cancelling: it would take the voices of a call out of the recording.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
  } catch (error) { throw microphoneFailure(error); }
  let sound: AudioContext | undefined;
  const release = () => { stream.getTracks().forEach((track) => track.stop()); void sound?.close().catch(() => undefined); };
  try {
    const recorder = new MediaRecorder(stream, { mimeType: form.type, audioBitsPerSecond: BITS });
    sound = new AudioContext();
    void sound.resume().catch(() => undefined);
    const meter = sound.createAnalyser();
    meter.fftSize = 2048;
    sound.createMediaStreamSource(stream).connect(meter);
    const samples = new Float32Array(meter.fftSize);

    const pack = form.webm ? webmToOgg() : null;
    let ended = false, gone = false;
    // A piece is read in its own time; the next one waits for it.
    let pieces: Promise<void> = Promise.resolve();
    const lost = () => { if (!ended && !gone) { gone = true; onGone(); } };
    recorder.ondataavailable = ({ data }) => {
      pieces = pieces.then(async () => {
        const raw = new Uint8Array(await data.arrayBuffer());
        const piece = pack ? pack.add(raw) : raw;
        if (piece.length) onPiece(piece);
      }).catch(lost);
    };
    const finished = new Promise<void>((done) => { recorder.onstop = () => done(); });
    recorder.onerror = lost;
    for (const track of stream.getAudioTracks()) {
      track.onended = lost;
      track.onmute = () => { if (document.hidden) onAway(); };
    }
    recorder.start(PIECE_MS);
    return {
      extension: form.extension,
      level() {
        if (recorder.state !== "recording") return 0;
        meter.getFloatTimeDomainData(samples);
        return loudness(samples);
      },
      pause() { if (recorder.state === "recording") { recorder.requestData(); recorder.pause(); } },
      resume() { if (recorder.state === "paused") recorder.resume(); },
      async stop() {
        ended = true;
        // A recorder that lost its microphone has stopped by itself.
        if (recorder.state !== "inactive") recorder.stop();
        await Promise.race([finished, new Promise<void>((done) => setTimeout(done, 3000))]);
        await pieces;
        const last = pack?.end();
        if (last?.length) onPiece(last);
        release();
      },
    };
  } catch (error) {
    release();
    throw microphoneFailure(error);
  }
}
