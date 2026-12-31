// What the recorder of movements writes (movement-recorder.ts). It holds times
// and kinds, never a word of a note: each kind is one of the words below, not a
// name or a class that is read from the page.

/** Names a thing that moves, by the app's own classes; the first that fits. */
const KINDS: [selector: string, kind: string][] = [
  [".app[data-moving]", "side panel"],
  ["dialog", "dialog"],
  [".app-context-menu, .block-menu, .explorer-new-menu, .new-object-menu, .format-menu, .slash-menu, .bv-pop, .canvas-popover, [popover], details > :not(summary)", "menu"],
  [".phone-sheet, .phone-sheet-layer, .note-sheet", "phone sheet"],
  [".phone-tools", "writing tools"],
  [".phone-tab, .phone-list, .phone-doc", "phone page"],
  [".workspace-tabs, .workspace-tabs *, .tab-flight *", "tabs"],
  [".canvas-frame, .canvas-frame *", "canvas"],
  [".glacier-graph, .glacier-graph *", "graph"],
  [".hearth, .hearth *", "Hearth"],
  [".doc-scroll", "note"],
  [".doc-scroll *", "in the note"],
  [".side, .side *", "left panel"],
  [".right-col, .right-col *", "right panel"],
];
export const kindOf = (element: Element): string => KINDS.find(([selector]) => element.matches(selector))?.[1] ?? "other";

/** `until` is when it will be there: a page that is late sees neither its end nor most of its way. */
export type Sight = { at: number; kind: string; until?: number };
export type Recording = {
  seconds: number;
  /** When the page was asked for a picture. */
  frames: number[];
  /** When the window got a picture; only the Linux app can tell. */
  pictures?: number[];
  /** Something was on its way at this time. */
  moving: Sight[];
  /** Clicks, keys and turns of the wheel: that one was made, not which. */
  acts: number[];
  /** The page answered this late, and for how long it had not. */
  busy: { at: number; ms: number }[];
  about: [name: string, value: string][];
};

/** Nothing on its way for this long ends a movement. */
const REST = 120;
const middle = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

export type Movement = { kind: string; from: number; to: number; gaps: number[]; lost: number; waited: number | null };

/** The time between two pictures when nothing is late. */
export const beat = (times: number[]): number => {
  const gaps = times.slice(1).map((at, index) => at - times[index]!).filter((gap) => gap > 2 && gap < 40);
  return gaps.length > 20 ? middle(gaps) : 1000 / 60;
};

/** Cuts the recording into movements, each with the times between its pictures. */
export function movementsOf({ frames, pictures, moving, acts }: Recording): Movement[] {
  const runs: { kinds: Map<string, number>; from: number; to: number }[] = [];
  for (const { at, kind, until = at } of moving) {
    let run = runs.at(-1);
    if (!run || at - run.to > REST) runs.push(run = { kinds: new Map(), from: at, to: at });
    run.to = Math.max(run.to, until);
    run.kinds.set(kind, (run.kinds.get(kind) ?? 0) + 1);
  }
  const every = beat(frames), seen = pictures?.length ? pictures : frames;
  return runs.map(({ kinds, from, to }) => {
    const inside = seen.filter((at) => at >= from - 1 && at <= to + every);
    const gaps = inside.slice(1).map((at, index) => at - inside[index]!);
    const act = acts.filter((at) => at <= from).at(-1);
    return {
      kind: [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([kind]) => kind).join(" + "), from, to, gaps,
      lost: gaps.reduce((sum, gap) => sum + Math.max(0, Math.round(gap / every) - 1), 0),
      waited: act !== undefined && from - act < 3000 ? from - act : null,
    };
  });
}

/** The file, as text for a person. */
export function reportText(recording: Recording): string {
  const { frames, pictures, busy, about, seconds } = recording;
  const start = frames[0] ?? 0, movements = movementsOf(recording), every = beat(frames);
  const ms = (value: number) => String(Math.round(value));
  const lines = [
    "Frostflake: a recording of movements",
    "It holds times only: no text, names or paths.",
    "",
    ...about.map(([name, value]) => `${name}: ${value}`),
    `Recorded: ${seconds.toFixed(1)} s, ${frames.length} page frames${pictures ? `, ${pictures.length} pictures in the window` : ""}`,
    `One frame: ${every.toFixed(1)} ms (${Math.round(1000 / every)} a second)`,
    `Times below are between ${pictures?.length ? "pictures the window got" : "frames of the page"}, in ms.`,
    "",
    `Movements: ${movements.length}`,
  ];
  for (const { kind, from, to, gaps, lost, waited } of movements) {
    lines.push("", `${((from - start) / 1000).toFixed(2)} s  ${kind}`,
      `  took ${ms(to - from)} ms, ${gaps.length + 1} pictures, ${lost} lost, longest wait ${ms(Math.max(0, ...gaps))} ms${waited === null ? "" : `, began ${ms(waited)} ms after a click, key or wheel`}`,
      `  ${gaps.map(ms).join(" ")}`);
  }
  lines.push("", `Page busy for over 50 ms: ${busy.length}`);
  for (const { at, ms: long } of busy) {
    const during = movements.find(({ from, to }) => at + long >= from && at <= to);
    lines.push(`  ${((at - start) / 1000).toFixed(2)} s  ${ms(long)} ms${during ? `  during: ${during.kind}` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}
