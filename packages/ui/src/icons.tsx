// A small stroke icon set in the draft's style (24 px grid, 1.7 px stroke).
// Decorative by default: give the button around an icon an accessible name.

const paths = {
  arrowDown: "M12 5v14 M6 13l6 6 6-6",
  arrowLeft: "M19 12H5 M11 6l-6 6 6 6",
  arrowRight: "M5 12h14 M13 6l6 6-6 6",
  filter: "M4 5h16l-6 7v5l-4 2v-7z",
  cut: "M6 3.5l9.5 12.2 M18 3.5L8.5 15.7 M4 17.8a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0 M14.8 17.8a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0",
  copy: "M9 8h11v12H9z M15 8V4H4v12h5",
  paste: "M9 5H5v15h14V5h-4 M9 3h6v5H9z",
  upload: "M5 15v5h14v-5 M12 16V4 M7 9l5-5 5 5",
  download: "M5 15v5h14v-5 M12 4v12 M7 11l5 5 5-5",
  resize: "M3 8v8 M21 8v8 M6 12h12 M9 9l-3 3 3 3 M15 9l3 3-3 3",
  arrowUp: "M12 19V5 M6 11l6-6 6 6",
  chat: "M4 5h16v12H9l-5 4z M8 10h8 M8 13h5",
  minus: "M6 12h12",
  expand: "M14 4h6v6 M10 20H4v-6 M20 4l-7 7 M4 20l7-7",
  external: "M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6",
  play: "M8 5l11 7-11 7z",
  pause: "M8 5v14 M16 5v14",
  square: "M6 6h12v12H6z",
  panel: "M4 5h16v14H4z M9 5v14",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20 20l-4-4",
  plus: "M12 5v14 M5 12h14",
  x: "M6 6l12 12 M18 6L6 18",
  file: "M7 3h7l5 5v13H7z M14 3v5h5",
  folder: "M3 6h6l2 2h10v11H3z",
  sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M12 2v2 M12 20v2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M2 12h2 M20 12h2 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4",
  moon: "M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z",
  sidebar: "M4 5h16v14H4z M15 5v14",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  palette: "M12 21a9 9 0 1 1 9-9c0 2.5-2 3.5-3.5 3.5H16a2 2 0 0 0-1.5 3.3A1.4 1.4 0 0 1 12 21z M7.5 11.5h.01 M10.5 7.5h.01 M15 7.5h.01",
  type: "M4 7V5h16v2 M9 19h6 M12 5v14",
  sync: "M20 7h-9a5 5 0 0 0 0 10h1 M17 4l3 3-3 3 M4 17h9a5 5 0 0 0 0-10h-1 M7 20l-3-3 3-3",
  chevron: "M9 6l6 6-6 6",
  book: "M6 4h13v16H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M4 17.5h15 M8.5 8h6",
  lightbulb: "M9 17.5h6 M10 20.5h4 M12 3.5a6 6 0 0 0-3.6 10.8c.5.4.6 1 .6 1.7h6c0-.7.1-1.3.6-1.7A6 6 0 0 0 12 3.5z",
  star: "M12 4l2.5 5.1 5.5.8-4 3.9.9 5.5L12 16.7l-4.9 2.6.9-5.5-4-3.9 5.5-.8z",
  choice: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17z M8.5 10.8l3.5 3.4 3.5-3.4",
  heart: "M12 20S4 15.2 4 9.3A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.3C20 15.2 12 20 12 20z",
  food: "M7 3v7a2.5 2.5 0 0 0 5 0V3 M9.5 3v18 M17 21v-7h-2V7c0-2.5 1-4 2-4z",
  film: "M4 5h16v14H4z M8 5v14 M16 5v14 M4 9.5h4 M4 14.5h4 M16 9.5h4 M16 14.5h4",
  place: "M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21z M12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  briefcase: "M4 8h16v11H4z M9 8V5h6v3 M4 13h16",
  music: "M9 18V6l10-2v12 M6.5 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M16.5 18.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  table: "M4 5h16v14H4z M4 10h16 M4 15h16 M10 5v14",
  canvas: "M3 4h7v6H3z M14 14h7v6h-7z M10 7h4a3 3 0 0 1 3 3v4",
  artifact: "M4 5h16v14H4z M4 9h16 M10 11.5l4.500 2.500-4.500 2.500z",
  drawing: "M4 20l1-4L15 5l3 3L8 19z M13 7l3 3 M4 20h4",
  graph: "M6 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M18 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M10 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M7 16.3l2.3-8.5 M11.8 7l4.4 2 M7.7 17l8.6-6",
  inbox: "M3 12h5l2 3h4l2-3h5 M5 5h14l2 7v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5l2-7Z",
  tasks: "M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z M8 12l3 3 5-6",
  list: "M9 6h11 M9 12h11 M9 18h11 M4.5 6h.01 M4.5 12h.01 M4.5 18h.01",
  board: "M4 5h4.5v14H4z M9.8 5h4.5v9H9.8z M15.5 5H20v12h-4.5z",
  formula: "M12.5 5.5c-2.6-1-4 .3-4.5 3L6 18.5 M5.5 10.5h6 M13.5 11.5l6 7 M19.5 11.5l-6 7",
  footnote: "M4 7h9 M4 12h7 M4 17h12 M16.5 5.5L19 4v7",
  matrix: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z",
  home: "M4 10.5L12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z",
  calendar: "M7 5h10a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3z M8 3v4 M16 3v4 M4 10h16",
  spark: "M12 3v4 M12 17v4 M3 12h4 M17 12h4 M6.3 6.3l2.8 2.8 M14.9 14.9l2.8 2.8 M17.7 6.3l-2.8 2.8 M9.1 14.9l-2.8 2.8",
  check: "M5 12.5l4.5 4.5L19 7.5",
  dots: "M5 12h.01 M12 12h.01 M19 12h.01",
  grip: "M9 8h.01 M15 8h.01 M9 12h.01 M15 12h.01 M9 16h.01 M15 16h.01",
  pin: "M8 3h8l-1 6 3 3v2H6v-2l3-3-1-6z M12 14v7",
  bold: "M7 4h6a4 4 0 0 1 0 8H7z M7 12h7a4 4 0 0 1 0 8H7z",
  italic: "M13 4h6 M5 20h6 M15 4 9 20",
  strike: "M4 12h16 M17 6a9 9 0 0 0-5-2c-4 0-6 2-6 4m12 7c0 3-2 5-6 5a8 8 0 0 1-6-2",
  highlighter: "m9 11-4 4v4h4l4-4M9 11l7-7 4 4-7 7M9 11l4 4M14 20h7",
  eraser: "M7 20 3 16a2 2 0 0 1 0-3l9-9a2 2 0 0 1 3 0l5 5a2 2 0 0 1 0 3l-8 8M7 20h14M8 8l8 8",
  checkbox: "M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11 M8 11l4 4 9-10",
  code: "M8 6 2 12l6 6m8-12 6 6-6 6m-2-15-4 18",
  camera: "M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z M12 9.75a3.5 3.5 0 1 0 0 7 3.5 3.5 0 1 0 0-7z",
  image: "M4 5h16v14H4z M4 16l5-5 4 4 3-2 4 4 M15.5 9h.01",
  link: "M10 13.5l4-4 M8.7 15l-1 1a3 3 0 0 1-4.2-4.2l3-3a3 3 0 0 1 4.2 0 M15.3 9l1-1a3 3 0 0 1 4.2 4.2l-3 3a3 3 0 0 1-4.2 0",
  comment: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  refresh: "M20 11a8 8 0 0 0-14.3-4.9L4 8 M4 4v4h4 M4 13a8 8 0 0 0 14.3 4.9L20 16 M20 20v-4h-4",
  undo: "M9 14 4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "m15 14 5-5-5-5 M20 9H10a6 6 0 0 0 0 12h3",
  history: "M4 5v5h5 M4.5 10a8 8 0 1 1 1.8 7.5 M12 8v5l3 2",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0",
  objects: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M15.5 13l4.5 3.5-4.5 3.5-4.5-3.5z",
  shield: "M12 3l8 3v6c0 5-3.4 8.2-8 9-4.6-.8-8-4-8-9V6z M9 12l2 2 4-4",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  keyboard: "M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z M7 10h.01 M10.3 10h.01 M13.7 10h.01 M17 10h.01 M8 14h8",
  alert: "M12 4 2.8 20h18.4z M12 10v4.5 M12 17.2h.01",
  device: "M5 5h14v10H5z M3 19h18",
  devices: "M4 5h12v3 M4 5v9h7 M2.5 18H11 M14 10h6.5v10H14z M17.2 17.5h.01",
  server: "M4 4h16v7H4z M4 13h16v7H4z M7.5 7.5h.01 M7.5 16.5h.01",
  key: "M8 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M10.8 12.2 19 4 M15.5 7.5l3 3",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 11v5 M12 8h.01",
  sort: "M8 5v14 M4.5 15.5 8 19l3.5-3.5 M16 19V5 M12.5 8.5 16 5l3.5 3.5",
  columns: "M4 5h16v14H4z M9.3 5v14 M14.7 5v14",
  timeline: "M4 6h9 M8 12h10 M13 18h7",
  hash: "M5 9h15 M4 15h15 M10 4 8 20 M16 4l-2 16",
  eyeOff: "M4 4l16 16 M9.5 5.9A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.500 9.500 6.500a17 17 0 0 1-3 3.700 M6.300 7.700A17 17 0 0 0 2.500 12S6 18.500 12 18.500c1.500 0 2.900-.4 4.100-1 M10 10a3 3 0 0 0 4 4",
  flag: "M5 21V4 M5 4.500c4-2 7 2 14 0v9c-7 2-10-2-14 0",
  hourglass: "M6 3h12 M6 21h12 M7.5 3v3.5c0 2.5 4.5 4 4.5 5.5s-4.5 3-4.5 5.5V21 M16.5 3v3.5c0 2.5-4.5 4-4.5 5.5s4.5 3 4.5 5.5V21",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2",
  lock: "M6 11h12v9H6z M9 11V8a3 3 0 0 1 6 0v3",
  start: "M5 5v14 M9 12h11 M15 7l5 5-5 5",
  down: "M6 9l6 6 6-6",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M3 12h18 M12 3c3.4 3 3.4 15 0 18 M12 3c-3.4 3-3.4 15 0 18",
  arrowMark: "M5 19L19 5 M10 5h9v9",
  box: "M4 6h16v12H4z",
  blur: "M12 3.5s6.5 6.7 6.5 11a6.5 6.5 0 0 1-13 0c0-4.3 6.5-11 6.5-11z M9 15a3 3 0 0 0 3 3",
  crop: "M7 2v15h15 M2 7h15v15",
  pointer: "M5 3.5l14.5 7-6.2 2.3-2.5 6.2z",
  quote: "M5 17c2.5-1 3.5-3 3.5-6V7H4v5h4.5 M14.5 17c2.5-1 3.5-3 3.5-6V7h-4.5v5H18",
  marks: "M4 20l1-4L15 5l3 3L8 19z M13 7l3 3 M13 20c2-2.5 3.5 1.5 7-1",
  trash: "M4 7h16 M10 11v6 M14 11v6 M6 7l1 13h10l1-13 M9 7V4h6v3",
} as const;

export type IconName = keyof typeof paths;

/** Every icon name, for pickers. */
export const ICON_NAMES = Object.keys(paths) as IconName[];

/** The icons offered for a type of object; any other name still works. */
export const TYPE_ICONS: IconName[] = ["file", "user", "book", "folder", "calendar", "lightbulb", "star", "heart", "food", "film", "music", "place",
  "briefcase", "home", "spark", "tasks", "chat", "image", "key", "device", "palette", "shield", "pin", "link"];

/** The icon a type names by token, or a plain file icon for an unknown token. */
export function iconFor(token: string): IconName {
  return (ICON_NAMES as string[]).includes(token) ? (token as IconName) : "file";
}

export function Icon({ name, className, color }: { name: IconName; className?: string; /** The colour of a type of object. */ color?: string }) {
  return (
    <svg className={className ? `icon ${className}` : "icon"} data-type-color={color} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={paths[name]} />
    </svg>
  );
}
