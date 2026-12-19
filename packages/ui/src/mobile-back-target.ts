// R12 finding 3: the pure model of where the phone's Back button leads from
// an open note. The shell captures this when the note opens; both the header
// button and browser/Android history use it, so Back returns to the screen
// the note was opened from instead of falling through to Hearth.
export type MobileScreen = { view: "list" | "note" | "panel"; panel: string | null; tab: string };

/**
 * A note opened from a list returns to that list. A note opened from a panel
 * replaces the panel, so Back returns to the list that hosted the panel — the
 * same screen the user was on before the note. The dock tab is preserved: a
 * note opened from Explorer goes back to Explorer, not to the Home tab.
 */
export function noteBackTarget(origin: MobileScreen): MobileScreen {
  return { view: "list", panel: null, tab: origin.tab };
}
