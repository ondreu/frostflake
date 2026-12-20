// Floating comments (editor polish, finding 9): each card sits level with its
// anchor in the text, pushed down only as far as needed so cards never
// overlap, as in Google Docs. Pure geometry for the Node unit tests.

export type CardBox = { top: number | null; height: number };

/**
 * The top of every card, in input order. Cards are placed in anchor order;
 * one whose anchor is unknown (`top` null) follows the previous card. The
 * `focus` card (an edited or new one) keeps its anchor top when it can and
 * earlier cards move up to make room, never above zero.
 */
export function stackCards(cards: readonly CardBox[], gap = 8, focus = -1): number[] {
  const order = cards.map((card, index) => ({ ...card, index }))
    .sort((a, b) => (a.top ?? Infinity) - (b.top ?? Infinity) || a.index - b.index);
  const tops = new Array<number>(cards.length).fill(0);
  let bottom = -gap;
  for (const card of order) {
    const wanted = card.top ?? bottom + gap;
    const top = Math.max(wanted, bottom + gap, 0);
    tops[card.index] = top;
    bottom = top + card.height;
  }
  if (focus >= 0 && focus < cards.length && cards[focus].top !== null) {
    const at = order.findIndex((card) => card.index === focus);
    const shift = tops[focus] - (cards[focus].top as number);
    if (shift > 0) {
      // Move the focused card and those above it up together, as far as the top allows.
      let room = shift;
      let ceiling = Infinity;
      for (let k = at; k >= 0; k -= 1) ceiling = Math.min(ceiling, tops[order[k].index]);
      room = Math.min(room, ceiling);
      for (let k = at; k >= 0; k -= 1) tops[order[k].index] -= room;
    }
  }
  return tops;
}
