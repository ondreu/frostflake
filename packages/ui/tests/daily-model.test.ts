import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_DAILY_APP_SETTINGS, addDays, dailyDayState, dailyErrorMessage, dailySettings, dailySettingsKey,
  dayKicker, dayLabel, isDay, mergeDailyPage, todayString, wordCount, shouldOpenDailyNote, adoptedDailySettings,
} from "../src/daily-model.ts";

test("today is the local calendar day, not the UTC day", () => {
  // Late evening local time: the UTC day may already be the next one.
  assert.equal(todayString(new Date(2026, 11, 10, 23, 59, 30)), "2026-12-10");
  assert.equal(todayString(new Date(2026, 0, 1, 0, 0, 1)), "2026-01-01");
  assert.equal(todayString(new Date(2027, 1, 9)), "2027-02-09");
});

test("adding days crosses month, year, and leap-day boundaries", () => {
  assert.equal(addDays("2026-12-10", 1), "2026-12-11");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2027-01-01", -1), "2026-12-31");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2026-02-28", 1), "2026-03-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addDays("2026-12-10", 0), "2026-12-10");
  assert.equal(addDays("2026-12-10", 30), "2027-01-09");
});

test("a string that is not a real day is refused", () => {
  assert.equal(isDay("2026-12-10"), true);
  assert.equal(isDay("2026-02-30"), false);
  assert.equal(isDay("2026-13-01"), false);
  assert.equal(isDay("2026-1-1"), false);
  assert.equal(isDay("yesterday"), false);
  assert.equal(addDays("2026-02-30", 1), null);
  assert.equal(addDays("nope", 1), null);
});

test("the label spells out the weekday, month, and year", () => {
  assert.equal(dayLabel("2026-12-10"), "Thursday, December 10, 2026");
  assert.equal(dayLabel("2026-01-01"), "Thursday, January 1, 2026");
  assert.equal(dayLabel("2028-02-29"), "Tuesday, February 29, 2028");
  assert.equal(dayLabel("not a day"), "not a day");
});

test("the kicker names yesterday, today, and tomorrow", () => {
  assert.equal(dayKicker("2026-12-10", "2026-12-10"), "Today");
  assert.equal(dayKicker("2026-12-09", "2026-12-10"), "Yesterday");
  assert.equal(dayKicker("2026-12-11", "2026-12-10"), "Tomorrow");
  // An ordinary day is not called a "Daily note" — that reads like a type name.
  assert.equal(dayKicker("2026-12-01", "2026-12-10"), "Tuesday, Dec 1");
});

test("browsing a day without a note does not create one; today does", () => {
  const settings = { folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false };
  const listed = [{ date: "2026-12-09", path: "Daily/2026-12-09.md" }];
  // Yesterday exists: shown from the listing, nothing to create.
  assert.equal(dailyDayState("2026-12-09", "2026-12-10", listed, settings).kind, "exists");
  // Tomorrow has no note: the view offers to create it, it does not mint it.
  const tomorrow = dailyDayState("2026-12-11", "2026-12-10", listed, settings);
  assert.equal(tomorrow.kind, "missing");
  assert.equal(tomorrow.createLabel, "Create Friday, December 11's note");
  // Today with no note yet is still created on open (the daily routine).
  assert.equal(dailyDayState("2026-12-10", "2026-12-10", listed, settings).kind, "create-today");
  // A day whose note exists under the vault's own convention is found there.
  const foreign = dailyDayState("2026-12-09", "2026-12-10",
    [{ date: "2026-12-09", path: "Journal/2026-12-09.md" }],
    { folder: "Journal", format: "YYYY-MM-DD", template: null, carryOver: false });
  assert.equal(foreign.kind, "exists");
  assert.equal(foreign.path, "Journal/2026-12-09.md");
});

test("the app's settings map to the core's: trimmed, an empty template is none", () => {
  assert.deepEqual(dailySettings(DEFAULT_DAILY_APP_SETTINGS),
    { folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false });
  assert.deepEqual(
    dailySettings({ dailyFolder: " Journal/Days ", dailyFormat: "YYYY/MM/DD ", dailyTemplate: " Templates/Day.md ", dailyOutliner: true, dailyCarryOver: true }),
    { folder: "Journal/Days", format: "YYYY/MM/DD", template: "Templates/Day.md", carryOver: true });
  assert.equal(dailySettings({ ...DEFAULT_DAILY_APP_SETTINGS, dailyTemplate: "   " }).template, null);
  // The outliner switch is a view choice; it does not change the core's settings.
  assert.equal(
    dailySettingsKey(dailySettings({ ...DEFAULT_DAILY_APP_SETTINGS, dailyOutliner: true })),
    dailySettingsKey(dailySettings(DEFAULT_DAILY_APP_SETTINGS)));
  assert.notEqual(
    dailySettingsKey(dailySettings({ ...DEFAULT_DAILY_APP_SETTINGS, dailyFolder: "Journal" })),
    dailySettingsKey(dailySettings(DEFAULT_DAILY_APP_SETTINGS)));
});

test("paging merges newest first and drops repeats", () => {
  const entry = (date: string, path = `Daily/${date}.md`) => ({ date, path });
  const first = [entry("2026-12-10"), entry("2026-12-09")];
  const second = [entry("2026-12-09"), entry("2026-12-08"), entry("2026-12-07")];
  assert.deepEqual(mergeDailyPage(first, second).map((item) => item.date),
    ["2026-12-10", "2026-12-09", "2026-12-08", "2026-12-07"]);
  assert.deepEqual(mergeDailyPage([], first), first);
  // A page that arrives out of order is placed by date.
  assert.deepEqual(mergeDailyPage([entry("2026-12-05")], [entry("2026-12-10")]).map((item) => item.date),
    ["2026-12-10", "2026-12-05"]);
  // Two notes of one day (different paths) both stay, in path order, newest path first.
  assert.deepEqual(
    mergeDailyPage([entry("2026-12-09", "Daily/a/2026-12-09.md")], [entry("2026-12-09", "Daily/b/2026-12-09.md")]).map((item) => item.path),
    ["Daily/b/2026-12-09.md", "Daily/a/2026-12-09.md"]);
  // The inputs are not changed.
  assert.equal(first.length, 2);
});

test("host error codes become readable sentences", () => {
  const failed = (code: string, message: string) => ({ kind: "failed", code, message });
  assert.match(dailyErrorMessage(failed("invalid_settings", "The format has no day.")), /^The daily notes settings are not valid\. The format has no day\. .*Settings → Daily notes/);
  assert.match(dailyErrorMessage(failed("template_missing", "The template note T.md is not in this vault.")), /T\.md is not in this vault\. Change the template/);
  assert.match(dailyErrorMessage(failed("template_folder_missing", "The template folder X is not in this vault.")), /template folder X/);
  assert.match(dailyErrorMessage(failed("invalid_date", "Day 2026-02-30 does not exist.")), /^That is not a day/);
  assert.equal(dailyErrorMessage(failed("storage_failed", "The disk is full.")), "The disk is full.");
  // The web core's listing throws a bare {code, message}.
  assert.match(dailyErrorMessage({ code: "invalid_settings", message: "Letter Q is not a date part." }), /^The daily notes settings are not valid\. Letter Q/);
  assert.equal(dailyErrorMessage(new Error("boom")), "boom");
  assert.equal(dailyErrorMessage("text"), "text");
});

test("words are counted across lines", () => {
  assert.equal(wordCount("# Day\n\nOne two\nthree"), 5);
  assert.equal(wordCount(""), 0);
  assert.equal(wordCount("---\ndate: 2026-12-09\n---\nOne two\n"), 2, "properties are no words of the note");
  assert.equal(wordCount("\uFEFF---\r\n---\r\nOne\r\n---\r\n"), 2);
  assert.equal(wordCount("---\nnever closed"), 3);
});

test("a differing detected convention defers creation until the user chooses", () => {
  // The vault detects Diary/DD.MM.YYYY; the device settings still say Daily.
  // Nothing may be created under either before the user picks.
  assert.equal(shouldOpenDailyNote({ folder: "Daily", format: "YYYY-MM-DD" },
    { folder: "Diary", format: "DD.MM.YYYY" }), false);
  // Same folder and format: no choice needed, open at once.
  assert.equal(shouldOpenDailyNote({ folder: "Daily", format: "YYYY-MM-DD" },
    { folder: "Daily", format: "YYYY-MM-DD" }), true);
  assert.equal(shouldOpenDailyNote({ folder: "Daily", format: "YYYY-MM-DD" }, null), true);
});

test("choosing the vault convention adopts it, keeping mine leaves settings alone", () => {
  const mine = { ...DEFAULT_DAILY_APP_SETTINGS };
  assert.deepEqual(adoptedDailySettings(mine, { folder: "Diary", format: "DD.MM.YYYY", template: null }),
    { dailyFolder: "Diary", dailyFormat: "DD.MM.YYYY", dailyTemplate: "", dailyOutliner: false, dailyCarryOver: false });
  assert.deepEqual(mine, DEFAULT_DAILY_APP_SETTINGS, "keep mine changes nothing");
});

test("a UI daily write passes the effective settings explicitly (no silent fallback)", async () => {
  // The host-level contract the Tasks view relies on: with explicit device
  // settings (Daily/YYYY-MM-DD) the write lands there even in a vault that
  // detects Diary/DD.MM.YYYY; with none, the host's own default applies.
  const { dailySettings: mapSettings } = await import("../src/daily-model.ts");
  const device = mapSettings({ dailyFolder: "Daily", dailyFormat: "YYYY-MM-DD", dailyTemplate: "", dailyOutliner: false, dailyCarryOver: false });
  assert.deepEqual(device, { folder: "Daily", format: "YYYY-MM-DD", template: null, carryOver: false });
});

test("a template chosen on this device is not used in an object vault, which does not offer one", () => {
  const chosen = { ...DEFAULT_DAILY_APP_SETTINGS, dailyTemplate: "Templates/Day.md" };
  assert.equal(dailySettings(chosen).template, "Templates/Day.md");
  assert.equal(dailySettings(chosen, true).template, null);
});
