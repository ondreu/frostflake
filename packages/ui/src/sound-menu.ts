// What the menu of a sound offers, in a note, on a canvas and in its own tab.

import type { PopItem } from "./pop-menu";
import type { NoteHost } from "./host";
import { t } from "./i18n.ts";

export const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

/** `file` are the entries every file has; `run` shows what went wrong beside the sound. */
export function soundMenu({ host, path, speed, setSpeed, file, run }: {
  host: Pick<NoteHost, "transcribe">; path: string; speed: number; setSpeed: (speed: number) => void; file: PopItem[];
  run: (action: () => Promise<unknown>) => () => void;
}): PopItem[] {
  return [
    { id: "speed", icon: "clock", label: t("sound.speed", "Speed"), items: SPEEDS.map((value) => ({
      label: `${value}×`, icon: value === speed ? "check" as const : undefined, run: () => setSpeed(value) })) },
    // Writing down what is said comes later; no host can do it yet, so nobody sees this entry.
    ...(host.transcribe ? [{ id: "transcribe", icon: "type" as const, label: t("sound.transcribe", "Write down what is said"), run: run(() => host.transcribe!(path)) }] : []),
    "-", ...file];
}
