/** Which home surface the shell shows. */
export type HomePreference = "auto" | "hearth" | "quick";
export type HomeView = "hearth" | "quick";

/** Hearth wins the default; an explicit Quick access choice wins when valid. */
export function resolveHomeView(preference: HomePreference, hearthAvailable: boolean): HomeView {
  return preference === "quick" || !hearthAvailable ? "quick" : "hearth";
}

const PHONE_KEY = "pkm-phone-home";
type Store = Pick<Storage, "getItem" | "setItem">;

/**
 * The phone's own home page (user, December 22, 2026): Quick access unless
 * Hearth was chosen on the phone. The wide window keeps its own choice, so
 * one device can show Hearth in a window and Quick access on a phone screen.
 */
export function readPhoneHome(store: Store = localStorage): HomeView {
  try { return store.getItem(PHONE_KEY) === "hearth" ? "hearth" : "quick"; } catch { return "quick"; }
}

export function writePhoneHome(view: HomeView, store: Store = localStorage) {
  try { store.setItem(PHONE_KEY, view); } catch { /* device storage unavailable */ }
  if (typeof window !== "undefined") window.dispatchEvent(new Event("pkm-settings-changed"));
}
