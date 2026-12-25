/**
 * What a card's own code cannot know: the sandbox has the time but no time
 * zones and no locale. Answered on the device; nothing is looked up anywhere.
 */

/** Cities people look for that are not the name of a time zone. */
const ALSO: Record<string, string> = {
  "Abu Dhabi": "Asia/Dubai", "Atlanta": "America/New_York", "Auckland": "Pacific/Auckland", "Bangalore": "Asia/Kolkata", "Barcelona": "Europe/Madrid",
  "Beijing": "Asia/Shanghai", "Boston": "America/New_York", "Bratislava": "Europe/Bratislava", "Brno": "Europe/Prague", "Cape Town": "Africa/Johannesburg",
  "Cologne": "Europe/Berlin", "Dallas": "America/Chicago", "Delhi": "Asia/Kolkata", "Edinburgh": "Europe/London", "Frankfurt": "Europe/Berlin",
  "Geneva": "Europe/Zurich", "Hamburg": "Europe/Berlin", "Hanoi": "Asia/Ho_Chi_Minh", "Houston": "America/Chicago", "Kolkata": "Asia/Kolkata",
  "Kraków": "Europe/Warsaw", "Kyiv": "Europe/Kyiv", "Kyoto": "Asia/Tokyo", "Las Vegas": "America/Los_Angeles", "Lyon": "Europe/Paris", "Manchester": "Europe/London",
  "Miami": "America/New_York", "Milan": "Europe/Rome", "Montreal": "America/Toronto", "Mumbai": "Asia/Kolkata", "Munich": "Europe/Berlin", "Osaka": "Asia/Tokyo",
  "Philadelphia": "America/New_York", "Porto": "Europe/Lisbon", "Rio de Janeiro": "America/Sao_Paulo", "San Diego": "America/Los_Angeles",
  "San Francisco": "America/Los_Angeles", "Seattle": "America/Los_Angeles", "Shenzhen": "Asia/Shanghai", "Tel Aviv": "Asia/Jerusalem",
  "Washington": "America/New_York", "Wellington": "Pacific/Auckland",
};
const MAX_ZONES = 8;
const MAX_FOUND = 6;
const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

let known: { name: string; zone: string; plain: string }[] | null = null;
function all() {
  if (known) return known;
  const cities = new Map<string, string>();
  // Not every browser lists its zones; the ones above are there in any case.
  for (const zone of (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? []) {
    if (zone.includes("/") && !zone.startsWith("Etc/")) cities.set(zone.split("/").pop()!.replaceAll("_", " "), zone);
  }
  for (const [name, zone] of Object.entries(ALSO)) cities.set(name, zone);
  known = [...cities].map(([name, zone]) => ({ name, zone, plain: plain(name) })).sort((a, b) => a.name.localeCompare(b.name));
  return known;
}

/** Minutes ahead of UTC at `at`, or null for a zone this device does not know. */
function offset(zone: string, at: number): number | null {
  try {
    const part = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
      .formatToParts(at).map(({ type, value }) => [type, Number(value)]));
    return Math.round((Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute) - Math.floor(at / 60_000) * 60_000) / 60_000);
  } catch { return null; }
}

/** Whether this device writes 2:30 PM or 14:30, and how far the zones are from UTC now. */
export function clock(input: unknown, at = Date.now()): { hour12: boolean; offsets: Record<string, number | null> } {
  const zones = (input as { zones?: unknown } | null)?.zones;
  const asked = Array.isArray(zones) ? zones.filter((zone): zone is string => typeof zone === "string" && zone.length <= 80).slice(0, MAX_ZONES) : [];
  return { hour12: new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12 ?? false,
    offsets: Object.fromEntries(asked.map((zone) => [zone, offset(zone, at)])) };
}

/** Cities whose name starts with the words typed, then those that hold them further on. */
export function cities(input: unknown): { name: string; zone: string }[] {
  const text = (input as { text?: unknown } | null)?.text;
  const words = typeof text === "string" ? plain(text.slice(0, 80)).trim() : "";
  if (!words) return [];
  const first = all().filter((city) => city.plain.startsWith(words)), later = all().filter((city) => city.plain.includes(` ${words}`));
  return [...first, ...later].slice(0, MAX_FOUND).map(({ name, zone }) => ({ name, zone }));
}
