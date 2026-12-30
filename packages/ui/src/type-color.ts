import type { ObjectType } from "./host";

/** The colours a type of object can have, by the name its template keeps. */
export const TYPE_COLORS = ["blue", "teal", "green", "amber", "orange", "rose", "violet", "gray"] as const;
export type TypeColor = (typeof TYPE_COLORS)[number];

// The everyday types get a colour that fits them; any other gets one by its name, the same on every device.
const BY_ICON: Record<string, TypeColor> = {
  user: "violet", folder: "blue", calendar: "rose", check: "green", tasks: "green", book: "amber", lightbulb: "orange", heart: "rose", file: "gray", inbox: "gray",
  project: "blue", people: "rose", receipt: "gray", gift: "rose", repeat: "green",
};

export function typeColor(type: Pick<ObjectType, "name" | "icon" | "color">): TypeColor {
  if ((TYPE_COLORS as readonly string[]).includes(type.color ?? "")) return type.color as TypeColor;
  // Meetings have the calendar too.
  const own = type.name === "Daily" ? "teal" : BY_ICON[type.icon];
  if (own) return own;
  let sum = 0;
  for (const letter of type.name) sum = (sum * 31 + letter.codePointAt(0)!) % 9973;
  return TYPE_COLORS[sum % (TYPE_COLORS.length - 1)];
}
