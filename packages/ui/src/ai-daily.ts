import { useMemo } from "react";
import type { DailySettings } from "./host";
import { DEFAULT_DAILY_APP_SETTINGS, dailySettings } from "./daily-model.ts";
import { useNotebook } from "./notebook-kind";
import { useSettings } from "./settings";

/** The Daily view's settings as the hosts take them, for the open vault: every part that may make a daily note asks here. */
export function useDailySettings(): DailySettings {
  const { settings } = useSettings();
  const objects = useNotebook() === "objects";
  return useMemo(() => dailySettings({ ...DEFAULT_DAILY_APP_SETTINGS, ...settings }, objects), [settings, objects]);
}
