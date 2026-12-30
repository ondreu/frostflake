import { invoke } from "@tauri-apps/api/core";
import { localNow, type ReminderChoices, type ReminderHost } from "../../../packages/ui/src/reminders";
import { TASKS_CHANGED_EVENT } from "../../../packages/ui/src/task-dialog";
import { phoneExact, phoneReminders, phoneReminderSample } from "./phone-shell";

/** Reminders of tasks on this device (src-tauri/src/reminders.rs); none where the app cannot show notifications. */
export function tauriReminders({ mobile, reminders }: { mobile: boolean; reminders: boolean }): ReminderHost | undefined {
  if (!reminders) return undefined;
  return {
    always: mobile,
    load: () => invoke<ReminderChoices>("reminders_load"),
    save: async (choices) => {
      await invoke("reminders_save", { choices, now: localNow() });
      if (mobile) await phoneReminders(false);
    },
    allowed: async (ask) => !mobile || phoneReminders(ask),
    ...(mobile ? { exact: phoneExact } : {}),
    sample: async () => mobile ? phoneReminderSample() : invoke("reminders_try"),
  };
}

/** A computer has no alarm for a closed app: while it runs, the page keeps the time. */
export function startReminders(mobile: boolean): void {
  if (mobile) {
    // The alarm is set for the next time of a task: it follows what was changed here.
    let later: number | undefined;
    const set = () => { clearTimeout(later); void phoneReminders(false); };
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") set(); });
    window.addEventListener(TASKS_CHANGED_EVENT, () => { clearTimeout(later); later = window.setTimeout(set, 3000); });
    return;
  }
  const look = () => void invoke("reminders_tick", { now: localNow() }).catch(() => undefined);
  look();
  setInterval(look, 30_000);
}
