// Reminders of tasks: the choices of this device, and the clock they go by.
// Deciding what is due and showing it is native (apps/desktop/src-tauri/src/reminders.rs).

export type ReminderChoices = {
  on: boolean;
  /** The dates that count. */
  due: boolean;
  scheduled: boolean;
  start: boolean;
  /** One notification for the day, at `HH:MM`. */
  summary: boolean;
  summaryAt: string;
  /** One for each task whose date has come, at `HH:MM`. */
  each: boolean;
  eachAt: string;
  /** One at the time of each task that has a time. */
  timed: boolean;
};

/** What an app that can show notifications gives the settings. */
export type ReminderHost = {
  load(): Promise<ReminderChoices>;
  save(choices: ReminderChoices): Promise<void>;
  /** Whether the system lets the app show them; `ask` may bring up its question. */
  allowed(ask: boolean): Promise<boolean>;
  /** Shows one now. */
  sample(): Promise<void>;
  /** Phones: whether they may come to the minute; `ask` opens the system's settings for it. */
  exact?(ask: boolean): Promise<boolean>;
  /** They come with the app closed, too. */
  always: boolean;
};

/** This device's clock as the core takes it: `2026-12-31 08:05`. */
export function localNow(now = new Date()): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${String(now.getFullYear()).padStart(4, "0")}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}`;
}

/** Why nothing would be sent although it is on. */
export function sendsNothing(choices: ReminderChoices): "dates" | "kinds" | null {
  if (!choices.on) return null;
  if (!choices.due && !choices.scheduled && !choices.start) return "dates";
  return choices.summary || choices.each || choices.timed ? null : "kinds";
}
