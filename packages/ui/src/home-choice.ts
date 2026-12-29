export { readPhoneHome, writePhoneHome } from "./settings-store.ts";

/** Which home surface the shell shows. */
export type HomePreference = "auto" | "hearth" | "quick";
export type HomeView = "hearth" | "quick";

/** Hearth wins the default; an explicit Quick access choice wins when valid. */
export function resolveHomeView(preference: HomePreference, hearthAvailable: boolean): HomeView {
  return preference === "quick" || !hearthAvailable ? "quick" : "hearth";
}
