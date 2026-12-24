// WebKitWebDriver clicks where an element is right now and refuses when another
// one covers it. Rows glide to their places for a moment (docs/design/FOUNDATIONS.md),
// so every click first lets what moves arrive. What runs forever is left alone.
// The start screen lets clicks through once the app is there, which the driver
// does not take into account: it is over then.
export const ARRIVE = `for (const moving of document.getAnimations()) {
  if (moving.effect && moving.effect.getComputedTiming().endTime !== Infinity) moving.finish();
}
document.querySelector("#boot-shell[inert]")?.setAttribute("hidden", "");`;
