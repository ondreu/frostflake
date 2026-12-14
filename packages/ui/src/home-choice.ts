/** Which home surface the shell shows. Stub for the RED proof. */
export type HomePreference = "auto" | "hearth" | "quick";
export type HomeView = "hearth" | "quick";

/** Hearth wins the default; an explicit Quick access choice wins when valid. */
export function resolveHomeView(_preference: HomePreference, _hearthAvailable: boolean): HomeView {
  return "quick";
}
