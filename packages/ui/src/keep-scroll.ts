/**
 * Scrolls `box` to `top`, and again while what is in it still grows to its
 * height (a picture that loads), until the person moves it.
 */
export function keepScroll(box: HTMLElement, top: number): () => void {
  box.scrollTop = top;
  const inner = box.firstElementChild;
  if (!inner || Math.abs(box.scrollTop - top) < 1) return () => {};
  const watch = new ResizeObserver(() => { box.scrollTop = top; if (Math.abs(box.scrollTop - top) < 1) stop(); });
  const timer = window.setTimeout(() => stop(), 2000);
  const events = ["pointerdown", "wheel", "keydown", "touchstart"] as const;
  function stop() {
    watch.disconnect();
    window.clearTimeout(timer);
    for (const event of events) box.removeEventListener(event, stop);
  }
  for (const event of events) box.addEventListener(event, stop, { passive: true });
  watch.observe(inner);
  return stop;
}

/**
 * Brings `item` into sight in a strip that scrolls sideways, and moves nothing
 * else: `scrollIntoView` would also pull the page up to the strip.
 */
export function showInStrip(strip: Pick<HTMLElement, "scrollLeft" | "getBoundingClientRect">, item: Pick<HTMLElement, "getBoundingClientRect">) {
  const [seen, place] = [strip.getBoundingClientRect(), item.getBoundingClientRect()];
  if (place.left < seen.left) strip.scrollLeft += place.left - seen.left;
  else if (place.right > seen.right) strip.scrollLeft += Math.min(place.right - seen.right, place.left - seen.left);
}
