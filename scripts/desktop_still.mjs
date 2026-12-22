// WebKitWebDriver clicks where an element is right now and refuses when another
// one covers it. Rows glide to their places for a moment (docs/design/FOUNDATIONS.md),
// so every click first lets what moves arrive. What runs forever is left alone.
export const ARRIVE = `for (const moving of document.getAnimations()) {
  if (moving.effect && moving.effect.getComputedTiming().endTime !== Infinity) moving.finish();
}`;
