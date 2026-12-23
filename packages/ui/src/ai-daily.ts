import type { DailySettings } from "./host";
import { useSettings } from "./settings";

/** The Daily view's settings as the hosts take them, for a task the chat adds to today. */
export function useDailySettings(): DailySettings {
  const { settings } = useSettings();
  return { folder: settings.dailyFolder, format: settings.dailyFormat, template: settings.dailyTemplate || null, carryOver: settings.dailyCarryOver };
}
