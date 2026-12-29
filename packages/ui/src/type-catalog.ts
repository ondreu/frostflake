// Ready-made types of objects: a name, an icon and the properties people
// usually keep about such a thing, added in one click. The core makes the
// views from the properties: a picture gives a gallery, a choice a board, a
// date a calendar.

import type { CreateObjectTypeRequest, ObjectProperty, ObjectType } from "./host";
import { t } from "./i18n.ts";
import { propertyLabel } from "./object-props.ts";

export type ReadyGroup = "work" | "home" | "media" | "self";
export type ReadyType = { name: string; plural: string; icon: string; color?: string; group: ReadyGroup; properties: ObjectProperty[]; sections?: string[];
  /** What stands under the last section. */
  end?: string;
  /** How its files are named, when it is more than the title. */
  file_name?: string;
  /** The property its views are sorted by, the latest first. */
  latest?: string };

export const READY_GROUPS: { id: ReadyGroup; label: () => string }[] = [
  { id: "work", label: () => t("ready.work", "Work and people") },
  { id: "home", label: () => t("ready.home", "Home and going out") },
  { id: "media", label: () => t("ready.media", "Read, watch and listen") },
  { id: "self", label: () => t("ready.self", "Health and learning") },
];

const text = (key: string): ObjectProperty => ({ key, kind: "text" });
const number = (key: string): ObjectProperty => ({ key, kind: "number" });
const date = (key: string): ObjectProperty => ({ key, kind: "date" });
const list = (key: string): ObjectProperty => ({ key, kind: "list" });
const link = (key: string, target: string): ObjectProperty => ({ key, kind: "link", target });
const links = (key: string, target: string): ObjectProperty => ({ key, kind: "link", target, many: true });
const choice = (key: string, ...choices: string[]): ObjectProperty => ({ key, kind: "text", choices, default: choices[0] });
/** A choice that says something of the thing itself: empty until somebody knows. */
const fact = (key: string, ...choices: string[]): ObjectProperty => ({ key, kind: "text", choices });
/** The day it is made. */
const today = (key: string): ObjectProperty => ({ key, kind: "date", default: "{{date}}" });
const stars: ObjectProperty = { key: "rating", kind: "number", stars: 5 };

/** What the core's own picture properties are called; one of them makes the gallery. */
const cover = text("cover"), picture = text("picture"), photo = text("photo"), logo = text("logo");

export const READY_TYPES: readonly ReadyType[] = [
  { name: "Person", plural: "People", icon: "user", group: "work", properties: [text("organization"), list("roles"), text("email"), text("phone"), date("birthday"), photo], sections: ["Notes"] },
  { name: "Organization", plural: "Organizations", icon: "briefcase", group: "work", properties: [text("url"), text("address"), link("contact", "Person"), list("tags"), logo], sections: ["Notes"] },
  { name: "Project", plural: "Projects", icon: "folder", group: "work", properties: [choice("status", "Todo", "In progress", "On hold", "Done"), date("due"), link("lead", "Person")], sections: ["Goal", "Tasks"] },
  { name: "Meeting", plural: "Meetings", icon: "calendar", group: "work", properties: [today("held_on"), links("attendees", "Person"), text("location")], sections: ["Agenda", "Notes", "Actions"], end: "- [ ] ", file_name: "{{date}} {{title}}", latest: "held_on" },
  { name: "Goal", plural: "Goals", icon: "star", group: "work", properties: [choice("status", "Planned", "In progress", "Reached"), date("due"), text("measure")], sections: ["Why", "Steps"] },
  { name: "Decision", plural: "Decisions", icon: "spark", group: "work", properties: [choice("status", "Open", "Decided", "Changed"), date("decided_on"), link("decided_by", "Person")], sections: ["Options", "What we chose and why"] },
  { name: "Idea", plural: "Ideas", icon: "lightbulb", group: "work", properties: [choice("status", "New", "Exploring", "Done"), list("tags")], sections: ["What it is", "Why it matters"] },
  { name: "Invoice", plural: "Invoices", icon: "file", group: "work", properties: [choice("status", "To pay", "Paid"), number("amount"), text("currency"), date("issued"), date("due"), text("from"), text("invoice_number")] },

  { name: "Recipe", plural: "Recipes", icon: "food", group: "home", properties: [picture, choice("status", "To try", "Tried", "Favourite"), number("minutes"), number("servings"), stars, text("url"), list("tags")], sections: ["Ingredients", "Steps"] },
  { name: "Place", plural: "Places", icon: "place", group: "home", properties: [picture, choice("status", "To visit", "Visited"), text("address"), date("visited"), stars, text("url")] },
  { name: "Restaurant", plural: "Restaurants", icon: "food", color: "orange", group: "home", properties: [picture, choice("status", "To try", "Been there"), text("cuisine"), text("address"), date("visited"), stars, text("url")] },
  { name: "Trip", plural: "Trips", icon: "place", color: "blue", group: "home", properties: [picture, choice("status", "Idea", "Booked", "Done"), date("starts"), date("ends"), links("people", "Person")], sections: ["Plan", "To pack"] },
  { name: "Event", plural: "Events", icon: "calendar", color: "violet", group: "home", properties: [date("starts"), date("ends"), text("location"), links("people", "Person"), text("url")], sections: ["Notes"] },
  { name: "Gift", plural: "Gifts", icon: "heart", group: "home", properties: [photo, choice("status", "Idea", "Bought", "Given"), link("for_whom", "Person"), text("occasion"), number("price"), text("url")] },
  { name: "Thing", plural: "Things", icon: "home", group: "home", properties: [photo, text("kept_in"), date("bought"), number("price"), date("warranty_until"), text("serial_number")] },
  { name: "Plant", plural: "Plants", icon: "heart", color: "green", group: "home", properties: [picture, text("kept_in"), number("water_every_days"), date("watered_on"), fact("light", "Sun", "Half shade", "Shade")], sections: ["Care"] },
  { name: "Pet", plural: "Pets", icon: "heart", color: "amber", group: "home", properties: [picture, text("species"), text("breed"), date("birthday"), text("vet")], sections: ["Health", "Notes"] },
  { name: "Vehicle", plural: "Vehicles", icon: "key", group: "home", properties: [photo, text("plate"), date("inspection_due"), date("insurance_until"), number("mileage")], sections: ["Repairs"] },

  { name: "Book", plural: "Books", icon: "book", group: "media", properties: [cover, link("author", "Person"), choice("status", "To read", "Reading", "Read"), stars, date("finished")], sections: ["Summary", "Notes"] },
  { name: "Movie", plural: "Movies", icon: "film", group: "media", properties: [text("poster"), choice("status", "To watch", "Watched"), text("director"), number("release_year"), stars, date("watched_on")] },
  { name: "Series", plural: "Series", icon: "film", color: "violet", group: "media", properties: [text("poster"), choice("status", "To watch", "Watching", "Finished"), number("season"), number("episode"), stars] },
  { name: "Album", plural: "Albums", icon: "music", group: "media", properties: [cover, text("artist"), number("release_year"), stars, list("tags")] },
  { name: "Podcast", plural: "Podcasts", icon: "music", color: "teal", group: "media", properties: [cover, text("host"), choice("status", "To hear", "Following", "Stopped"), text("url")] },
  { name: "Game", plural: "Games", icon: "device", group: "media", properties: [cover, choice("status", "To play", "Playing", "Finished"), text("console"), stars] },
  { name: "Bookmark", plural: "Bookmarks", icon: "link", group: "media", properties: [text("url"), choice("status", "To read", "Read"), list("tags")] },
  { name: "Quote", plural: "Quotes", icon: "chat", group: "media", properties: [text("said_by"), text("source"), list("tags")] },
  { name: "Artwork", plural: "Artworks", icon: "palette", group: "media", properties: [picture, text("artist"), number("release_year"), text("seen_at")] },

  { name: "Course", plural: "Courses", icon: "book", color: "teal", group: "self", properties: [choice("status", "To take", "Taking", "Finished"), text("teacher"), date("starts"), text("url")], sections: ["Lessons", "Notes"] },
  { name: "Habit", plural: "Habits", icon: "tasks", group: "self", properties: [choice("status", "Active", "Paused"), text("how_often"), date("since")], sections: ["Why"] },
  { name: "Workout", plural: "Workouts", icon: "heart", color: "orange", group: "self", properties: [today("done_on"), fact("sport", "Run", "Strength", "Bike", "Swim", "Other"), number("minutes"), number("kilometres")], file_name: "{{date}} {{type}}", latest: "done_on" },
  { name: "Medicine", plural: "Medicines", icon: "shield", group: "self", properties: [text("dose"), text("when_to_take"), date("since"), date("runs_out"), link("doctor", "Person")] },
  { name: "Checkup", plural: "Checkups", icon: "shield", color: "rose", group: "self", properties: [date("visited_on"), link("doctor", "Person"), text("reason")], sections: ["What was said", "What to do"], latest: "visited_on" },
];

/** What is written to make it. A link to a type that is not there is a plain text until somebody makes one of it, several links a list. */
export function readyRequest(ready: ReadyType, types: readonly Pick<ObjectType, "name">[]): CreateObjectTypeRequest {
  return {
    name: ready.name, plural: ready.plural, icon: ready.icon, ...(ready.color ? { color: ready.color } : {}),
    properties: ready.properties.map((property) => (property.kind === "link" && !types.some((type) => type.name === property.target)
      ? { key: property.key, kind: property.many ? "list" : "text" } : { ...property })),
    ...(ready.sections ? { body: `# {{title}}\n\n${ready.sections.map((section) => `## ${section}\n\n`).join("")}${ready.end ?? ""}` } : {}),
    ...(ready.file_name ? { file_name: ready.file_name } : {}),
    ...(ready.latest ? { view: { kind: "table", columns: [], sort: [{ property: ready.latest, descending: true }] } } : {}),
  };
}

export const hasReady = (ready: ReadyType, types: readonly Pick<ObjectType, "name" | "folder">[]): boolean =>
  types.some((type) => type.name.toLowerCase() === ready.name.toLowerCase() || type.folder.toLowerCase() === ready.plural.toLowerCase());

export const readyDetail = (ready: ReadyType): string => ready.properties.map((property) => propertyLabel(property.key)).join(", ");
