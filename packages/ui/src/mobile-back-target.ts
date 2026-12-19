// R12 finding 3: the pure model of where the phone's Back button leads from
// an open note. The shell captures this when the note opens; both the header
// button and browser/Android history use it, so Back returns to the screen
// the note was opened from instead of falling through to Hearth.
export type MobileScreen = { view: "list" | "note" | "panel"; panel: string | null; tab: string };
