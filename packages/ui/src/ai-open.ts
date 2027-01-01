// Opens the AI workspace on one of its pages, or a small dialog of it, from
// anywhere in the app: a note's line, the slash menu, Hearth or a menu.
import type { PickedText } from "./ai-selection.ts";

export type AiPage = "chat" | "agents" | "skills" | "connections";
export type AiTarget = {
  page?: AiPage; chat?: string; addAgent?: boolean;
  /** Runs this saved instruction on the open note, or on `selection` from it, in the small chat beside the note. */
  skill?: string; selection?: PickedText;
  /** Sends this text with the open note to one of the app's own agents, in the small chat beside the note. */
  ask?: { assistant: string; text: string };
};

const EVENT = "pkm-open-ai", BESIDE = "pkm-open-ai-beside";
let wanted: AiTarget | null = null;

export function openAi(target: AiTarget) {
  if (!target.skill && !target.ask) wanted = target;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: target }));
}

/** The page asked for, once: the workspace may only be mounted after the request. */
export function takeAiTarget(): AiTarget | null {
  const target = wanted;
  wanted = null;
  return target;
}

export function onOpenAi(listener: (target: AiTarget) => void): () => void {
  const hear = (event: Event) => listener((event as CustomEvent<AiTarget>).detail ?? {});
  window.addEventListener(EVENT, hear);
  return () => window.removeEventListener(EVENT, hear);
}

/** Shows the small chat beside the note: the dock on a computer, the sheet on a phone. */
export const openAiBeside = (draft = "") => { wantedDraft = draft; window.dispatchEvent(new CustomEvent(BESIDE)); };
let wantedDraft = "";
/** The text to start the message box with, once; the box may only be mounted after the request. */
export function takeAiDraft(): string { const draft = wantedDraft; wantedDraft = ""; return draft; }
export function onOpenAiBeside(listener: () => void): () => void {
  window.addEventListener(BESIDE, listener);
  return () => window.removeEventListener(BESIDE, listener);
}
