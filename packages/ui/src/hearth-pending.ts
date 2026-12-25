// A card made elsewhere (a chart in the chat) on its way to Hearth. Hearth
// adds it itself, so it is placed, saved and undone like any other card.
export type PendingCard = { title: string; source: string; /** The artifact file the card follows. */ follows?: string };
let pending: PendingCard | null = null;
const EVENT = "pkm-hearth-card";

export function sendToHearth(card: PendingCard) {
  pending = card;
  window.dispatchEvent(new CustomEvent(EVENT));
}
export function takeHearthCard(): PendingCard | null {
  const card = pending;
  pending = null;
  return card;
}
export function onHearthCard(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
