// What a capture is about, read from its own words: a likely type, a title and
// the properties the text says. Rules only, in English and Czech; no model, no
// network. It would rather say nothing than something false: a value is taken
// as it is written, a type only on clear signs, and two types that fit equally
// well give none. No React: node --test covers it.

import type { ObjectProperty, ObjectType } from "./host";

export type Recognised = {
  /** The type it is; null when nothing says so clearly. */
  type: string | null;
  title: string;
  /** As the window's fields take them: plain text, a list between commas, a link in its brackets. */
  properties: Record<string, string>;
};

type Kind = Pick<ObjectType, "name" | "properties">;
type Values = Record<string, string>;
type Guess = { type: string; score: number; title?: string; values?: Values };

/** Lower case without accents: the words below are written so. One letter stays one letter. */
const plain = (text: string): string => [...text].map((letter) => {
  const bare = letter.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return bare.length === letter.length ? bare : letter;
}).join("");
const has = (text: string, words: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "u").test(text);
const squeeze = (text: string): string => text.replace(/\s+/g, " ").trim();
/** Without the marks around a title: quotes, a full stop or a dash at an end. */
const trimmed = (text: string): string => squeeze(squeeze(text).replace(/^[\s\-–—:,;.•*#>]+|[\s\-–—:,;.]+$/g, "")).replace(/^["“„'‚](.+)["“”'‘]$/, "$1").trim();

// ---------- Values ----------

const URL_AT = /\bhttps?:\/\/[^\s<>()"“”]+[^\s<>()"“”.,;:!?]/i;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/u;
// A number of a phone, not a date, a price or an invoice: it has a prefix, or three threes.
const PHONE = /(?<![\d/.-])(?:\+\d{1,3}[\s-]?(?:\(\d{1,4}\)[\s-]?)?\d(?:[\s-]?\d){6,11}|\d{3} \d{3} \d{3})(?![\d/])/;

const MONTHS: Record<string, number> = {};
["january jan|ledna leden", "february feb|unora unor", "march mar|brezna brezen", "april apr|dubna duben", "may|kvetna kveten", "june jun|cervna cerven",
  "july jul|cervence cervenec", "august aug|srpna srpen", "september sept sep|zari", "october oct|rijna rijen", "november nov|listopadu listopad", "december dec|prosince prosinec",
].forEach((names, index) => { for (const name of names.split(/[ |]/)) MONTHS[name] = index + 1; });
const MONTH = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");

type Day = { iso: string; at: number; to: number };
const two = (value: number) => String(value).padStart(2, "0");
function iso(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1000 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? `${year}-${two(month)}-${two(day)}` : null;
}
const DAY_NEAR: Record<string, number> = { today: 0, dnes: 0, dneska: 0, tomorrow: 1, zitra: 1, yesterday: -1, vcera: -1 };

/**
 * The days a text names in full. A day without its year, a weekday and
 * 5/6/2027 could each be another day, so they are none. "Tomorrow" counts from
 * the day the capture was made.
 */
export function daysIn(source: string, made: string | null = null): Day[] {
  const text = plain(source);
  const found: Day[] = [];
  const add = (match: RegExpMatchArray, value: string | null) => {
    if (value && !found.some((day) => match.index! < day.to && match.index! + match[0].length > day.at)) found.push({ iso: value, at: match.index!, to: match.index! + match[0].length });
  };
  // "5.–9. 1. 2027": the first day has its month and year from the second.
  for (const match of text.matchAll(/(?<![\d.])(\d{1,2})\.?\s?(?:(\d{1,2})\.\s?)?[-–]\s?(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})(?!\d)/g)) {
    const [from, to] = [iso(+match[5], +(match[2] ?? match[4]), +match[1]), iso(+match[5], +match[4], +match[3])];
    if (from && to && from < to) { const at = match.index!; found.push({ iso: from, at, to: at + 1 }, { iso: to, at: at + 1, to: at + match[0].length }); }
  }
  for (const match of text.matchAll(/(?<![\d-])(\d{4})-(\d\d)-(\d\d)(?![\d-])/g)) add(match, iso(+match[1], +match[2], +match[3]));
  for (const match of text.matchAll(/(?<![\d.])(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})(?!\d)/g)) add(match, iso(+match[3], +match[2], +match[1]));
  for (const match of text.matchAll(new RegExp(`(?<!\\d)(\\d{1,2})(?:\\.|st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH})\\.?,?\\s+(\\d{4})(?!\\d)`, "g"))) add(match, iso(+match[3], MONTHS[match[2]], +match[1]));
  for (const match of text.matchAll(new RegExp(`(?<!\\p{L})(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})(?!\\d)`, "gu"))) add(match, iso(+match[3], MONTHS[match[1]], +match[2]));
  // 25/12/2027 can be one day only.
  for (const match of text.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/])/g)) {
    const [first, second] = [+match[1], +match[2]];
    if (first > 12) add(match, iso(+match[3], second, first)); else if (second > 12 || first === second) add(match, iso(+match[3], first, second));
  }
  if (made && /^\d{4}-\d\d-\d\d/.test(made)) {
    for (const match of text.matchAll(/(?<!\p{L})(today|tomorrow|yesterday|dneska|dnes|zitra|vcera)(?!\p{L})/gu)) {
      const day = new Date(`${made.slice(0, 10)}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() + DAY_NEAR[match[1]]);
      add(match, day.toISOString().slice(0, 10));
    }
  }
  return found.sort((a, b) => a.at - b.at);
}
/** The one day a text names; two different ones say nothing for sure. */
const onlyDay = (text: string, made: string | null): string | undefined => {
  const all = new Set(daysIn(text, made).map((day) => day.iso));
  return all.size === 1 ? [...all][0] : undefined;
};

const numberIn = (text: string): string | undefined => {
  const match = /^[^\d-]*(-?\d{1,3}(?:[ \u00a0]\d{3})+(?:[.,]\d+)?|-?\d+(?:[.,]\d+)?)(?!\s?[\d:/])/.exec(text);
  return match?.[1].replace(/[ \u00a0]/g, "").replace(",", ".");
};

const CURRENCY: [RegExp, string][] = [[/€|\beur\b/, "EUR"], [/\$|\busd\b/, "USD"], [/£|\bgbp\b/, "GBP"], [/(?<!\p{L})kc(?!\p{L})|\bczk\b|(?<=\d),-/u, "CZK"]];
/** The one sum of money in a text. */
function moneyIn(source: string): { amount: string; currency?: string } | null {
  const text = plain(source);
  const sum = "\\d{1,3}(?:[ \\u00a0]\\d{3})+(?:[.,]\\d{1,2})?|\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?";
  const all = [...text.matchAll(new RegExp(`(?:[€$£]|\\b(?:eur|usd|gbp|czk)\\b)\\s?(?:${sum})(?!\\d)|(?<![\\d.,])(?:${sum})\\s?(?:€|\\$|£|,-|(?:kc|eur|usd|gbp|czk)(?!\\p{L}))`, "gu"))].map((match) => match[0]);
  if (new Set(all.map((one) => one.replace(/\s/g, ""))).size !== 1) return null;
  const digits = all[0].match(new RegExp(sum))![0].replace(/[ \u00a0]/g, "").replace(/,(?=\d{3}(?!\d))/g, "").replace(",", ".");
  return { amount: digits.replace(/\.0+$/, ""), currency: CURRENCY.find(([sign]) => sign.test(all[0]))?.[1] };
}

// Words that begin with a capital and are no part of a name.
const NOT_NAMES = new Set(("the a an and or with for from to in on at of by my our your new old call email mail meet met ask buy get pay send write read see watch visit book try note notes idea meeting project hello hi dear thanks "
  + "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december street road avenue room office hotel cafe restaurant bar "
  + "s se na do od pro pri u v ve z ze k ke a i o po muj moje nas nova novy nove zavolat napsat koupit zaplatit poslat potkal potkala schuzka porada napad projekt kniha film recept faktura dobry den ahoj dekuji "
  + "pondeli utery streda ctvrtek patek sobota nedele ulice namesti restaurace kavarna hospoda hotel praha brno ostrava plzen").split(" "));
/** Two to four words that can only be somebody's name as it is called: "Jana Nováková", "Dr. Ada van Dyke". */
export function isName(text: string): boolean {
  const words = squeeze(text).replace(/^(?:(?:Mr|Mrs|Ms|Dr|Prof|Ing|Mgr|Bc|MUDr|JUDr|RNDr|PhDr|MVDr)\.?\s+)+/i, "").replace(/,?\s+(?:Ph\.?D\.?|CSc\.?|MBA|Jr\.?)$/i, "").split(" ");
  const own = words.filter((word) => /^\p{Lu}[\p{L}'’.-]*$/u.test(word) && !(word.length > 3 && word === word.toUpperCase()));
  const small = words.filter((word) => /^(?:van|von|de|der|den|da|di|del|la|le)$/.test(word));
  return own.length >= 2 && own.length + small.length === words.length && words.length <= 4 && !words.some((word) => NOT_NAMES.has(plain(word).replace(/\.$/, "")));
}

// ---------- Lines that say what they hold: "Phone: 777…" ----------

/** What the ready types' properties are called in a text. */
const CALLED: Record<string, string> = {
  organization: "organization|organisation|company|employer|firma|spolecnost|organizace|zamestnavatel", roles: "role|roles|position|job|pozice|funkce|profese",
  email: "email|e-mail|mail", phone: "phone|tel|telephone|mobile|cell|telefon|mobil", birthday: "birthday|born|date of birth|narozeniny|narozen|narozena|datum narozeni|nar",
  address: "address|adresa", url: "url|web|website|link|odkaz|webova stranka", location: "location|place|where|venue|room|misto|kde|mistnost",
  attendees: "attendees|participants|present|people|ucastnici|pritomni|ucast", people: "with|people|who|s kym|lide|kdo|ucastnici", held_on: "date|when|datum|kdy|termin",
  starts: "date|when|from|start|starts|datum|kdy|zacatek|od", ends: "until|end|ends|konec|do", due: "due|due date|deadline|pay by|termin|deadline|splatnost|datum splatnosti|splatne do|uhradit do", issued: "issued|issue date|invoice date|vystaveno|datum vystaveni",
  author: "author|writer|autor|autorka|napsal|napsala", director: "director|directed by|rezie|reziser|reziserka", artist: "artist|interpret|umelec|autor|malir", host: "host|moderator|moderuje",
  amount: "amount|total|amount due|castka|celkem|k uhrade", price: "price|cost|cena", from: "from|supplier|vendor|dodavatel|vystavil|od",
  minutes: "time|total time|cook time|duration|cas|doba|doba pripravy|trvani", servings: "servings|serves|portions|porce|pocet porci", cuisine: "cuisine|kuchyne",
  tags: "tags|stitky|tagy", rating: "rating|hodnoceni", lead: "lead|leader|owner|vede|vedouci|zodpovida", measure: "measure|meritko", dose: "dose|davka|davkovani", when_to_take: "when to take|kdy brat|uzivani",
  doctor: "doctor|lekar|lekarka|doktor|doktorka", reason: "reason|duvod", said_by: "said by|author|autor|rekl|rekla", source: "source|zdroj", invoice_number: "invoice number|invoice no|cislo faktury|variabilni symbol|vs",
  plate: "plate|license plate|spz|rz", serial_number: "serial number|serial|s/n|seriove cislo|vyrobni cislo", kept_in: "kept in|ulozeno|ulozeno v|misto", breed: "breed|plemeno", vet: "vet|veterinar|veterinarka",
  teacher: "teacher|lecturer|instructor|lektor|lektorka|ucitel|ucitelka", console: "platform|console|platforma|konzole", occasion: "occasion|prilezitost", mileage: "mileage|najeto|stav tachometru", contact: "contact|kontakt",
  decided_by: "decided by|rozhodl|rozhodla", done_on: "date|datum", visited_on: "date|datum", visited: "visited|navstiveno", bought: "bought|purchased|koupeno|zakoupeno", warranty_until: "warranty until|warranty|zaruka do|zaruka",
  runs_out: "runs out|expires|expirace|spotrebovat do", finished: "finished|docteno", release_year: "year|rok", sport: "sport", kilometres: "distance|vzdalenost",
};
const typeLabels = (property: ObjectProperty): string[] => {
  const own = plain(property.key).replace(/[_-]+/g, " ").trim();
  return [own, ...(CALLED[property.key]?.split("|") ?? [])];
};

type Line = { text: string; label: string | null; value: string };
const readLine = (line: string): Line => {
  const text = squeeze(line.replace(/^\s*(?:[-*•>]|#{1,6})\s+/, "").replace(/\*\*|__/g, ""));
  const match = /^([\p{L}][\p{L}\p{N} ./-]{0,28}?)\s*:\s+(\S.*)$/u.exec(text) ?? /^([\p{L}][\p{L}\p{N} .-]{0,28}?):(\S.*)$/u.exec(text);
  return match && !/^\/\//.test(match[2]) && !/^\d+$/.test(match[1]) ? { text, label: plain(match[1]).replace(/\.$/, "").trim(), value: match[2].trim() } : { text, label: null, value: "" };
};

/** The value as this property may hold it, or nothing: a word is no number and no day. */
export function fits(property: ObjectProperty, value: string, made: string | null): string | undefined {
  // "s.r.o." keeps its last dot.
  const text = trimmed(value.replace(/^\[\[|\]\]$/g, "")) + (/\.\p{L}\.$/u.test(value.trim()) ? "." : "");
  if (!text) return undefined;
  if (property.kind === "date") return onlyDay(value, made);
  if (property.kind === "number") {
    if (property.key === "minutes") return minutesIn(value) ?? (/^\d+$/.test(text) ? text : undefined);
    if (property.key === "kilometres") return kilometres(value) ?? (/^\d+(?:[.,]\d+)?$/.test(text) ? text.replace(",", ".") : undefined);
    if (property.key === "amount" || property.key === "price") return moneyIn(value)?.amount ?? (/^\d+(?:[.,]\d+)?$/.test(text) ? text.replace(",", ".") : undefined);
    const found = numberIn(value);
    if (found === undefined || property.stars && !(+found >= 0 && +found <= property.stars && new RegExp(`^\\D*[\\d.,]+(?:\\s?\\/\\s?${property.stars})?\\D*$`).test(value))) return undefined;
    // "3 to 4" is two numbers.
    return (value.match(/\d+(?:[.,]\d+)?/g) ?? []).length === 1 || property.stars || /\d[ \u00a0]\d{3}/.test(value) ? found : undefined;
  }
  if (property.kind === "checkbox") return has(plain(text), "yes|true|ano") ? "true" : has(plain(text), "no|false|ne") ? "false" : undefined;
  if (property.kind === "link" && property.many) {
    // Each one its own link: "Ada, Ben and Eva" is no note.
    const links = value.split(/\s*[,;&]\s*|\s+(?:and|a)\s+/i).filter((one) => one.trim()).map((one) => fits({ ...property, many: false }, one, made));
    return links.length && links.every(Boolean) ? [...new Set(links)].join(", ") : undefined;
  }
  if (property.kind === "link") return /[[\]|#]/.test(text) || text.length > 80 ? undefined : `[[${text}]]`;
  if (property.choices?.length) return property.choices.find((choice) => plain(choice) === plain(text));
  if (property.key === "email") return EMAIL.exec(value)?.[0];
  if (property.key === "phone") return PHONE.exec(value)?.[0].trim() ?? (/^[+\d][\d\s()-]{5,}$/.test(text) ? text : undefined);
  if (property.key === "url") return URL_AT.exec(value)?.[0] ?? (/^(?:www\.)?[\w-]+(?:\.[\w-]+)+(?:\/\S*)?$/.test(text) ? text : undefined);
  return text.length <= 200 ? text : undefined;
}

const minutesIn = (source: string): string | undefined => {
  const text = plain(source);
  const both = /(\d+)\s?(?:h|hr|hrs|hours?|hod|hodin[ay]?)\.?(?:\s?(?:and|a)?\s?(\d+)\s?(?:m|min|mins|minutes?|minut[ay]?))?(?![\p{L}\d])/u.exec(text);
  const all = [...text.matchAll(/(?<![\d.,–-])(\d+)\s?(?:min|mins|minutes?|minut[ay]?)(?!\p{L})/gu)];
  if (both && all.length <= (both[2] ? 1 : 0)) return String(+both[1] * 60 + +(both[2] ?? 0));
  return !both && all.length === 1 ? all[0][1] : undefined;
};
const kilometres = (source: string): string | undefined => {
  const all = [...plain(source).matchAll(/(?<![\d.,])(\d+(?:[.,]\d+)?)\s?(?:km|kilometres|kilometers|kilometru|kilometry)(?!\p{L}|\/)/gu)];
  return all.length === 1 ? all[0][1].replace(",", ".") : undefined;
};
const servingsIn = (text: string): string | undefined =>
  (/(?:serves|servings:?|porce:|porci:|pro)\s?(\d+)(?!\s?[-–\d])(?=\s*(?:$|[.,;)]|osob|lid))/mu.exec(text) ?? /(?<![\d–-])(\d+)\s?(?:servings|portions|porce|porci)(?!\p{L})/u.exec(text))?.[1];

// ---------- What it is ----------

/** What the first words call it, with a colon after them. A person's own types are called by their name. */
const LABELS: Record<string, string> = {
  Person: "person|contact|osoba|kontakt|clovek", Organization: "company|organization|organisation|firma|organizace|spolecnost", Project: "project|projekt", Meeting: "meeting|meeting notes|minutes|schuzka|porada|zapis|zapis z porady|zapis ze schuzky|jednani",
  Goal: "goal|cil", Decision: "decision|decided|rozhodnuti", Idea: "idea|napad|myslenka", Invoice: "invoice|faktura", Recipe: "recipe|recept", Place: "place|misto|tip na vylet", Restaurant: "restaurant|restaurace",
  Trip: "trip|vylet|dovolena|cesta", Event: "event|akce|udalost|concert|koncert", Gift: "gift|gift idea|present|darek|tip na darek|napad na darek", Thing: "thing|vec", Plant: "plant|rostlina|kytka", Pet: "pet|mazlicek", Vehicle: "vehicle|car|auto",
  Book: "book|to read|kniha|knizka|precist|k precteni", Movie: "movie|film|to watch|watch|k videni", Series: "series|tv series|tv show|serial", Album: "album|deska", Podcast: "podcast", Game: "game|hra", Bookmark: "bookmark|link|odkaz|zalozka",
  Quote: "quote|citat", Artwork: "artwork|painting|obraz", Course: "course|kurz", Habit: "habit|navyk", Workout: "workout|training|trenink|cviceni", Medicine: "medicine|medication|lek", Checkup: "checkup|check-up|prohlidka|kontrola u lekare", Note: "note|poznamka",
};

const HOSTS: [RegExp, string][] = [
  [/(?:^|\.)(?:imdb\.com|csfd\.cz|letterboxd\.com)$/, "Movie"], [/(?:^|\.)(?:goodreads\.com|databazeknih\.cz)$/, "Book"], [/(?:^|\.)(?:maps\.app\.goo\.gl|mapy\.cz|mapy\.com|openstreetmap\.org)$/, "Place"],
];
const hostOf = (url: string): string => { try { return new URL(url).hostname.toLowerCase(); } catch { return ""; } };

const AMOUNT_LINE = /^(?:\d+(?:[.,/]\d+)?|½|¼|¾|jeden|jedna|one|two)\s?(?:-\s?\d+\s?)?(?:g|kg|dkg|dag|ml|l|dl|cl|cups?|tbsp|tsp|tablespoons?|teaspoons?|cloves?|pinch|oz|lb|lzic[ei]?|lzick[ay]|lzicek|hrnk?[uy]?|hrnek|hrnky|strouzk[uy]|strouzek|ks|kus[uy]?|spetka|eggs?|vejce|vajec|onions?|cibul[ei])(?!\p{L})/u;

/** What stands before the first sign of anything else: "Ada Lovelace, +44…". */
const beforeDetails = (line: string): string => trimmed(line.split(/[,;(|•]|\s[-–—]\s|\s?https?:|\s(?=\+?\d)|:\s|\s(?=[^\s@]+@)/)[0] ?? "");

/** "Dune by Frank Herbert", "Frank Herbert: Dune", "Karel Čapek – Válka s mloky". A name in another case ("od Karla Čapka") is not how he is called. */
function work(text: string): { title: string; by?: string } {
  const clean = trimmed(text.replace(URL_AT, " "));
  const by = /^(.+?),?\s+by\s+(.+)$/i.exec(clean);
  if (by && isName(trimmed(by[2]))) return { title: trimmed(by[1]), by: trimmed(by[2]) };
  const od = /^(.+?),?\s+od\s+(?=\p{Lu})(.+)$/u.exec(clean);
  if (od && isName(trimmed(od[2]))) return { title: trimmed(od[1]) };
  const pair = /^(.+?)(?::\s+|\s+[-–—]\s+)(.+)$/.exec(clean);
  if (pair) {
    const [left, right] = [trimmed(pair[1]), trimmed(pair[2])];
    if (isName(left) && !isName(right)) return { title: right, by: left };
    if (isName(right) && !isName(left) && !/:\s/.test(clean)) return { title: left, by: right };
  }
  return { title: clean };
}
const year = (text: string): string | undefined => /\((1[89]\d\d|20\d\d)\)/.exec(text)?.[1];
const withoutYear = (text: string): string => trimmed(text.replace(/\s*\((?:1[89]\d\d|20\d\d)\)/, " "));

/** The line without the days, the times and the addresses in it that a property takes: for a title. */
function named(line: string, made: string | null): string {
  let text = line.replace(URL_AT, " ");
  for (const day of daysIn(text, made).reverse()) text = `${text.slice(0, day.at)}\u0000${text.slice(day.to)}`;
  text = text.replace(/(?:\s|^)(?:(?:at|from|v|ve|od)\s)?\d{1,2}[:.]\d{2}(?:\s?(?:am|pm|h|hod))?(?:\s?[-–]\s?\d{1,2}[:.]\d{2})?(?!\S)[,;.]?/gi, "\u0000");
  if (!text.includes("\u0000")) return trimmed(text);
  text = text.replace(/(?:^|[\s,(])(?:on|at|by|the|dne|v|ve|od|from|do|until|dated|ze dne)?\s*\u0000+\)?/giu, "\u0000 ").replace(/\u0000[\s\u0000]*/g, "\u0000 ");
  // What stood before the day is the title; what stood after it only when nothing did.
  const parts = text.split("\u0000").map(trimmed).filter(Boolean);
  return parts[0] ?? "";
}

type Read = { lines: Line[]; all: string; low: string; first: string; made: string | null; url?: string };

function guesses({ lines, all, low, first, made, url }: Read): Guess[] {
  const out: Guess[] = [];
  const say = (type: string, score: number, title?: string, values?: Values) => out.push({ type, score, title, values });
  const top = plain(first);
  const day = onlyDay(all, made);
  const labelled = (key: string) => lines.some(({ label }) => label !== null && CALLED[key].split("|").includes(label));

  // Somebody: a name that stands by itself, and a way to reach them.
  const mail = EMAIL.exec(all.replace(URL_AT, " "))?.[0], phone = PHONE.exec(all.replace(URL_AT, " "))?.[0];
  const reach = !!mail || !!phone || labelled("phone") || labelled("birthday") || labelled("organization");
  const people = [...new Set([...lines.slice(0, 4).map(({ text }) => beforeDetails(text)), ...lines.filter(({ label }) => label === "name" || label === "jmeno").map(({ value }) => trimmed(value))].filter(isName))];
  // "Ada Example, Ben Sample": whose the number is, nobody says.
  const others = lines.some(({ text }) => text.split(/[,;&]|\s[-–—]\s|\s(?:and|a)\s/).filter((part) => isName(trimmed(part))).length > 1);
  if (reach && people.length === 1 && !others) {
    const words = trimmed(all.replace(URL_AT, " ").replace(EMAIL, " ").replace(PHONE, " ")).split(/\s+/).length;
    // In a long text a name with a number is only mentioned.
    const born = /(?<!\p{L})(?:nar|narozen|narozena|born)\.?(?: on)?\s(.{6,20})/u.exec(low)?.[1];
    if (words <= 45) say("Person", 8, people[0], { birthday: (born && onlyDay(born, null)) ?? "", ...(mail && (all.match(new RegExp(EMAIL, "gu")) ?? []).length === 1 ? { email: mail } : {}), ...(phone && (all.match(new RegExp(PHONE, "g")) ?? []).length === 1 ? { phone: phone.trim() } : {}) });
  }

  // A recipe is a list of amounts, and what to do with them.
  const amounts = lines.filter(({ text }) => AMOUNT_LINE.test(plain(text))).length;
  const parts = has(low, "ingredients|ingredience|suroviny"), steps = has(low, "method|directions|instructions|steps|postup|priprava");
  if (amounts >= 3 || amounts >= 2 && (parts || steps) || parts && steps) say("Recipe", 8, named(first, made), { minutes: minutesIn(all) ?? "", servings: servingsIn(low) ?? "" });

  // Money somebody asks for.
  if (has(low, "invoice|faktura|faktury|fakturu") && (moneyIn(all) || labelled("due") || labelled("amount"))) {
    const money = moneyIn(all), number = /(?:invoice|faktur[ay])\s*(?:no\.?|number|c\.|cislo|#)?\s*:?\s*([a-z]{0,4}-?\d[\d/-]{2,})/.exec(low);
    const until = /(?<!\p{L})(?:by|due(?: on)?|until|do|splatn\p{L}+)\s(.{8,20})/u.exec(low)?.[1];
    say("Invoice", 8, named(first, made), { due: (until && onlyDay(until, null)) ?? "", amount: money?.amount ?? "", currency: money?.currency ?? "", invoice_number: number ? all.slice(number.index + number[0].length - number[1].length, number.index + number[0].length) : "" });
  }

  // A meeting says so in its first line.
  if (/^(?:meeting|call|catch-?up|stand-?up|kick-?off|minutes|meeting notes|schuzka|porada|jednani|zapis z(?:e)? (?:porady|schuzky|jednani))(?!\p{L})/u.test(top) || /^(?!.*\b(?:book|plan|prepare|schedule|cancel|naplanovat|domluvit|pripravit|zrusit)\b)\S+(?:\s\S+)?\s(?:meeting|stand-?up|kick-?off|schuzka|porada)(?!\p{L})/u.test(top)) {
    const strong = day !== undefined || labelled("attendees") || labelled("location") || lines.length > 1 && (labelled("held_on") || has(low, "agenda|attendees|action items|program|ucastnici|ukoly|zaver"));
    const called = /^(?:call|catch-?up)/.test(top);
    if (strong || !called && /^(?:(?:meeting|schuzka|porada|minutes)(?:$|:| (?:with|about|of|notes|s|se|k|ke|o) )|zapis z)/u.test(top)) say("Meeting", strong ? 7 : 6, named(first, made), day ? { held_on: day } : {});
  }

  // Something to go to.
  if (has(top, "concert|koncert|festival|exhibition|vystava|wedding|svatba|premiere|premiera|gig|conference|konference|vernisaz|match|zapas") && (day || daysIn(all, made).length === 2)) {
    const days = daysIn(all, made);
    say("Event", 7, named(first, made), days.length === 2 && days[0].iso < days[1].iso ? { starts: days[0].iso, ends: days[1].iso } : { starts: day ?? "" });
  }
  if (/^(?:trip|holiday|vacation|weekend|vylet|dovolena|vikend) (?:to|in|do|na|v|ve)(?!\p{L})/u.test(top)) {
    const days = daysIn(all, made);
    say("Trip", 7, named(first, made), days.length === 2 && days[0].iso < days[1].iso ? { starts: days[0].iso, ends: days[1].iso } : { starts: day ?? "" });
  }

  // Something to read, watch or hear, with the word for it.
  const cue = (words: string) => new RegExp(`^(?:${words})(?!\\p{L})[:\\s]*`, "u").exec(top)?.[0].length;
  const media = (type: string, at: number | undefined, by: string, score = 7) => {
    if (at === undefined) return;
    const rest = first.slice(at), { title, by: who } = work(withoutYear(rest));
    // "Read the contract" names no book: a title has a capital or stands in quotes.
    if (title && (/^\p{Lu}|^\d/u.test(title) || /^["“„'‚]/.test(rest.trim()))) say(type, score, title, { ...(who ? { [by]: who } : {}), ...(year(rest) ? { release_year: year(rest)! } : {}) });
  };
  media("Book", cue("(?:read|to read|finish reading|precist|docist|chci precist) (?:the )?(?:book|novel|knihu|knizku|roman)|(?:the )?(?:book|novel)(?= [\"“„])|kniha(?= [\"“„])"), "author");
  media("Movie", cue("(?:watch|to watch|see|podivat se na|videt|pustit si|chci videt) (?:the )?(?:movie|film)|film(?= [\"“„])"), "director");
  media("Series", cue("(?:watch|to watch|podivat se na|videt|pustit si) (?:the )?(?:series|tv series|tv show|serial)"), "by");
  if (/\bby\s/i.test(first) && work(first.replace(/^(?:read|to read|reading|finished reading|finished)\s+/i, "")).by) {
    const read = /^(?:read|to read|reading|finished reading|finished)\s+(?=["“„'\p{Lu}])/iu.exec(first);
    if (read) media("Book", read[0].length, "author");
  }
  if (/\bISBN(?:-1[03])?:?\s?[\dX-]{10,17}/i.test(all)) media("Book", 0, "author", 8);
  if (has(low, "directed by|rezie") && year(first)) media("Movie", 0, "director");

  // A place has an address; one to eat at says it.
  const street = /(?:^|[\s,])(\p{Lu}[\p{L}. ]{2,30}\s\d{1,4}(?:\/\d{1,4})?[a-z]?,\s?(?:\d{3} ?\d{2}\s)?\p{Lu}[\p{L} ]+?(?:\s\d{1,2})?)(?=$|[.,;)\n])/mu.exec(all)?.[1]
    ?? /(?:^|[\s,])(\d{1,5}\s(?:\p{Lu}[\p{L}.]+\s){1,3}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Square|Boulevard|Blvd)\b\.?(?:,\s\p{Lu}[\p{L} ]+)?)(?=$|[.,;)\n])/mu.exec(all)?.[1];
  const eat = has(low, "restaurant|restaurace|restauraci|bistro|pizzeria|pizzerie|trattoria|hospoda|hospodu|cafe|kavarna|kavarnu|brunch|dinner at|vecere v");
  if ((street || labelled("address")) && !reach) {
    const name = beforeDetails(first.replace(/^(?:try|visit|zkusit|navštívit)\s+(?:the\s+)?(?:new\s+)?/i, "").replace(/^(?:the\s)?(?:restaurant|restaurace|restauraci|bistro|kavarna|kavárna|kavárnu|hospoda)\s+(?=\p{Lu}|["“„])/iu, ""));
    if (/^\p{Lu}/u.test(name) && !street?.startsWith(name)) say(eat ? "Restaurant" : "Place", 7, name, { address: street ?? "" });
  }

  if (/^(?:what if|co kdyby|co kdybychom)(?!\p{L})/u.test(top)) say("Idea", 6, trimmed(first));

  // Somebody else's words.
  const quote = /^["“„»](.{8,})["”“«]\s*(?:[-–—]|\n)?\s*[-–—]?\s*([^"\n]*)$/su.exec(all.trim());
  if (quote && isName(trimmed(quote[2]))) say("Quote", 7, squeeze(quote[1]), { said_by: trimmed(quote[2]) });

  if (/^(?:run|ran|running|swim|ride|gym|strength training|beh|behani|trenink|posilovna|kolo|plavani)(?!\p{L})/u.test(top) && (minutesIn(all) || kilometres(all))) {
    const sport = /^(?:run|ran|beh)/.test(top) ? "Run" : /^(?:swim|plav)/.test(top) ? "Swim" : /^(?:ride|kolo)/.test(top) ? "Bike" : /^(?:gym|strength|posil)/.test(top) ? "Strength" : "";
    say("Workout", 6, named(first, made), { minutes: minutesIn(all) ?? "", kilometres: kilometres(all) ?? "", sport, done_on: day ?? "" });
  }

  // An address of the web says what it leads to; one that stands nearly alone is a bookmark.
  if (url) {
    const words = trimmed(all.replace(new RegExp(URL_AT, "gi"), " "));
    const only = (all.match(new RegExp(URL_AT, "gi")) ?? []).length === 1;
    const kind = HOSTS.find(([host]) => host.test(hostOf(url)))?.[1];
    if (only && kind && words && words.split(/\s+/).length <= 12) {
      const { title, by } = kind === "Place" ? { title: trimmed(words), by: undefined } : work(withoutYear(words.split("\n")[0]));
      say(kind, 6, title, { url, ...(by ? { [kind === "Book" ? "author" : "director"]: by } : {}), ...(year(words) ? { release_year: year(words)! } : {}) });
    }
    if (only && lines.length <= 3 && words.split(/\s+/).length <= 25) say("Bookmark", 5, trimmed(first.split(URL_AT)[0]) || trimmed(first.replace(URL_AT, " ")) || trimmed(lines.map(({ text }) => text.replace(URL_AT, " ")).join(" ")) || url.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, ""), { url });
  }
  return out;
}

/** "Book: Dune by Frank Herbert": the capture says itself what it is. */
function calledSo({ first, all, made }: Read, types: readonly Kind[], tags: readonly string[]): Guess | null {
  const match = /^([\p{L}][\p{L} -]{1,28}?)\s*(?::|\s[-–—]\s)\s*(.*)$/u.exec(first);
  const word = match ? plain(match[1]).trim() : "";
  const byWord = word ? types.find(({ name }) => plain(name) === word) ?? types.find(({ name }) => LABELS[name]?.split("|").includes(word)) : undefined;
  const byTag = types.filter(({ name }) => tags.some((tag) => plain(tag) === plain(name) || LABELS[name]?.split("|").includes(plain(tag))));
  const type = byWord ?? (byTag.length === 1 ? byTag[0] : undefined);
  if (!type) return null;
  const rest = squeeze(byWord ? match![2] : first), values: Values = {};
  if (!rest) return { type: type.name, score: 10 };
  const by = { Book: "author", Movie: "director", Album: "artist", Artwork: "artist", Podcast: "host", Series: "", Game: "" }[type.name];
  if (by !== undefined) {
    const found = work(withoutYear(rest));
    if (found.by && by) values[by] = found.by;
    if (year(rest)) values.release_year = year(rest)!;
    return { type: type.name, score: 10, title: found.by && !by ? withoutYear(rest) : found.title, values };
  }
  if (type.name === "Quote") return { type: type.name, score: 10, title: rest };
  const day = onlyDay(all, made), own = type.properties.filter(({ kind, auto, key }) => kind === "date" && !auto && !["birthday", "bought", "since"].includes(key));
  if (day && own.length === 1) values[own[0].key] = day;
  return { type: type.name, score: 10, title: type.name === "Person" ? beforeDetails(rest) : named(rest, made) || trimmed(rest), values };
}

function readAll(source: string, made: string | null): Read {
  const lines = source.split(/\r\n|\n/).map((line) => line.trim()).filter(Boolean).map(readLine);
  const all = lines.map(({ text }) => text).join("\n");
  return { lines, all, low: plain(all), first: lines[0]?.text ?? "", made, url: URL_AT.exec(all)?.[0] };
}
const hashes = (all: string): string[] => [...all.matchAll(/(?:^|\s)#([\p{L}][\p{L}\p{N}/_-]*)/gu)].map((match) => match[1]);

/** What a text says of the properties of a type somebody chose for it. */
export function saidOf(source: string, type: Kind, made: string | null = null): Values {
  const read = readAll(source, made);
  return fill(read, type, guesses(read).find((guess) => guess.type === type.name)?.values ?? {}, false, hashes(read.all));
}

/**
 * The type, the title and the values of a capture. `source` is all its text,
 * its title first; `made` is when it was captured. Only `types` that are there
 * are named, and only values their properties can hold.
 */
export function recognise(source: string, types: readonly Kind[], { made = null, title, tags = [] }: { made?: string | null; title?: string; tags?: readonly string[] } = {}): Recognised {
  const read = readAll(source, made), { all, first } = read;
  const nothing: Recognised = { type: null, title: title ?? first, properties: {} };
  if (!first) return nothing;
  const written = [...tags, ...hashes(all)];
  const there = (guess: Guess) => types.some(({ name }) => name === guess.type);
  // Two signs of one type are one guess, the stronger one's.
  const every = guesses(read).sort((a, b) => b.score - a.score).filter(({ type }, at, all) => all.findIndex((one) => one.type === type) === at);
  const own = calledSo(read, types, written);
  const fitting = every.filter(there);
  // What the text would be first is not a type here: the next best one is not what it is.
  const strongest = every.length ? Math.max(...every.map(({ score }) => score)) : 0;
  let best: Guess | null = own;
  if (!best && fitting[0] && fitting[0].score >= Math.min(strongest, 6) - (fitting[0].type === "Bookmark" ? 1 : 0) && fitting[1]?.score !== fitting[0].score) best = fitting[0];
  if (!best) return nothing;
  const same = every.find(({ type }) => type === best!.type);
  const type = types.find(({ name }) => name === best!.type)!;
  const properties = fill(read, type, { ...same?.values, ...best.values }, !!own, written.filter((tag) => !tags.includes(tag)));
  const called = squeeze((best.title ?? same?.title ?? "").replace(/(?:^|\s)#[\p{L}][\p{L}\p{N}/_-]*/gu, " "));
  return { type: type.name, title: called || nothing.title, properties };
}

/** What the text says of the properties of `type`; `values` is what was read from it as a whole. */
function fill({ lines, all, made, url: link }: Read, type: Kind, values: Values, own: boolean, written: readonly string[]): Values {
  const url = link && (all.match(new RegExp(URL_AT, "gi")) ?? []).length === 1 ? link : undefined;
  const properties: Values = {};
  for (const property of type.properties) {
    if (property.auto || property.key === "type") continue;
    // A line that names the property says more than any guess. Two such lines say two things.
    const labels = typeLabels(property);
    const said = lines.filter(({ label }, at) => label !== null && !(at === 0 && own) && labels.includes(label)).map(({ value }) => value);
    const from = said.length === 1 ? said[0] : said.length ? "" : values[property.key] || (property.key === "url" ? url : undefined);
    const value = from ? fits(property, from, made) : undefined;
    if (value) properties[property.key] = value;
  }
  const mine = property(type, "tags");
  const hash = written.filter((tag, at) => written.indexOf(tag) === at && plain(tag) !== plain(type.name));
  if (mine && !properties.tags && hash.length) properties.tags = hash.join(", ");
  return properties;
}
const property = (type: Kind, key: string) => type.properties.find((one) => one.key === key && one.kind === "list");
