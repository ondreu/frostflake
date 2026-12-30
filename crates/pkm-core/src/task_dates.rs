//! Natural-language dates and recurrence planning for tasks: the one
//! parser every capture and edit surface shares. Pure and clock-free:
//! `today` (`YYYY-MM-DD`) is injected by the caller, exactly like the
//! query evaluator in `tasks_query`.
//!
//! This module lives outside the shipped browser module on purpose (see
//! `docs/design/flows/tasks.md`): it is consumed natively by the vault
//! and MCP crates, and by the web only through the lazily loaded
//! `pkm-tasks-web` module (`pkm_tasks.wasm`), so nothing here is linked
//! into the size-capped `pkm_web.wasm`.

use serde::{Deserialize, Serialize};

/// One parsed natural date: the `YYYY-MM-DD` it resolves to today.
pub type NaturalDate = String;

/// The furthest a natural interval may reach (100 years): a single form
/// field must not overflow the date arithmetic or wrap a calendar year.
const MAX_INTERVAL_DAYS: i64 = 36_500;
const MAX_INTERVAL_MONTHS: i64 = 1_200;

/// Parses `text` as a date relative to `today` (`YYYY-MM-DD`): strict
/// ISO dates, `today`/`tomorrow`/`yesterday`, weekday names (`fri`,
/// `friday`, `next friday`, `last monday` - a bare weekday is the next
/// occurrence, today when it matches), `in N day(s)|week(s)|month(s)`,
/// `next/last week|month|year`, and `YYYY-MM-DD` with an optional time
/// suffix (`2026-12-20 14:00`, the time is dropped: task dates are days).
/// Returns `None` for anything else, including unreal calendar dates.
pub fn parse_natural_date(text: &str, today: &str) -> Option<NaturalDate> {
    let today_parts = date_parts(today)?;
    let base = day_number(today_parts);
    let trimmed = text.trim().to_lowercase();
    if trimmed.is_empty() {
        return None;
    }
    // One trailing time after an ISO date is ignored (the day is kept).
    let mut words: Vec<&str> = trimmed.split_whitespace().collect();
    if words.len() == 2 && is_date_shape(words[0]) && is_timeish(words[1]) {
        words.pop();
    }
    if words.len() == 1 {
        let word = words[0];
        if is_date_shape(word) {
            return date_parts(word).map(format_date);
        }
        return match word {
            "today" => Some(format_date(today_parts)),
            "tomorrow" => Some(format_date(date_from_number(base + 1))),
            "yesterday" => Some(format_date(date_from_number(base - 1))),
            _ => weekday_offset(word, base).map(|off| format_date(date_from_number(base + off))),
        };
    }
    let joined = words.join(" ");
    match joined.as_str() {
        "next week" => Some(format_date(date_from_number(base + 7))),
        "last week" => Some(format_date(date_from_number(base - 7))),
        "next month" => add_months(today_parts, 1).map(format_date),
        "last month" => add_months(today_parts, -1).map(format_date),
        "next year" => add_months(today_parts, 12).map(format_date),
        "last year" => add_months(today_parts, -12).map(format_date),
        _ => {
            // `next/last <weekday>`: strict (never today).
            if let Some((modifier, weekday)) = joined.split_once(' ')
                && matches!(modifier, "next" | "last")
            {
                return weekday_offset(weekday, base).map(|off| {
                    let shifted = if modifier == "next" {
                        if off == 0 { 7 } else { off }
                    } else if off == 0 {
                        -7
                    } else if off > 0 {
                        off - 7
                    } else {
                        off
                    };
                    format_date(date_from_number(base + shifted))
                });
            }
            // `in 3 days`, `3 days ago`, with the number as a word or not.
            let interval = match words[..] {
                ["in", count, unit] => Some((count, unit, 1)),
                [count, unit, "ago"] => Some((count, unit, -1)),
                _ => None,
            };
            if let Some((count, unit, sign)) = interval
                && let Some(n) = count_word(count)
                && (0..=MAX_INTERVAL_DAYS).contains(&n)
            {
                let n = n * sign;
                let days = match unit {
                    "day" | "days" => Some(n),
                    "week" | "weeks" => n.checked_mul(7),
                    "month" | "months" => {
                        if n.abs() > MAX_INTERVAL_MONTHS {
                            return None;
                        }
                        return add_months(today_parts, n).map(format_date);
                    }
                    "year" | "years" => {
                        if n.abs() > MAX_INTERVAL_MONTHS / 12 {
                            return None;
                        }
                        return add_months(today_parts, n * 12).map(format_date);
                    }
                    _ => None,
                };
                return days
                    .and_then(|d| base.checked_add(d))
                    .map(|d| format_date(date_from_number(d)));
            }
            None
        }
    }
}

/// A count in digits, or one to twelve as a word (`a` is one).
fn count_word(word: &str) -> Option<i64> {
    const WORDS: [&str; 13] = [
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
        "eleven", "twelve",
    ];
    if matches!(word, "a" | "an") {
        return Some(1);
    }
    word.parse().ok().or_else(|| {
        WORDS
            .iter()
            .position(|known| *known == word)
            .map(|at| at as i64)
    })
}

/// Days from `base` to the next `weekday` (0 when today matches).
/// `None` when `weekday` names no day.
fn weekday_offset(weekday: &str, base: i64) -> Option<i64> {
    let want = weekday_index(weekday)?;
    // day_number 0 = 1970-01-01, a Thursday. Mon=0 .. Sun=6 like queries.
    let have = (base + 3).rem_euclid(7);
    Some((want - have).rem_euclid(7))
}

fn weekday_index(word: &str) -> Option<i64> {
    match word {
        "monday" | "mon" => Some(0),
        "tuesday" | "tue" | "tues" => Some(1),
        "wednesday" | "wed" => Some(2),
        "thursday" | "thu" | "thur" | "thurs" => Some(3),
        "friday" | "fri" => Some(4),
        "saturday" | "sat" => Some(5),
        "sunday" | "sun" => Some(6),
        _ => None,
    }
}

/// A time of day as `HH:MM`: from `9:30`, `15:00`, `15:00:00`, `3pm`, `3:30 PM`.
pub fn parse_clock(text: &str) -> Option<String> {
    let text = text.trim().to_ascii_lowercase();
    let (clock, half) = match (text.strip_suffix("am"), text.strip_suffix("pm")) {
        (Some(clock), _) => (clock.trim_end(), Some(0)),
        (_, Some(clock)) => (clock.trim_end(), Some(12)),
        _ => (text.as_str(), None),
    };
    let mut parts = clock.split(':');
    let number = |part: &str, most: u32| {
        let digits = matches!(part.len(), 1 | 2) && part.bytes().all(|byte| byte.is_ascii_digit());
        part.parse::<u32>()
            .ok()
            .filter(|number| digits && *number <= most)
    };
    let hour = number(parts.next()?, 23)?;
    let minute = match parts.next() {
        Some(part) if part.len() == 2 => number(part, 59)?,
        None if half.is_some() => 0,
        _ => return None,
    };
    if let Some(seconds) = parts.next() {
        number(seconds, 59).filter(|_| seconds.len() == 2)?;
    }
    if parts.next().is_some() {
        return None;
    }
    let hour = match half {
        Some(half) => (1..=12).contains(&hour).then_some(hour % 12 + half)?,
        None => hour,
    };
    Some(format!("{hour:02}:{minute:02}"))
}

fn is_timeish(word: &str) -> bool {
    // HH:MM or HH:MM:SS with ASCII digits.
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit()) && !s.is_empty();
    let parts: Vec<&str> = word.split(':').collect();
    match parts.len() {
        2 => parts[0].len() == 2 && parts[1].len() == 2 && digits(parts[0]) && digits(parts[1]),
        3 => {
            parts[0].len() == 2
                && parts[1].len() == 2
                && parts[2].len() == 2
                && digits(parts[0])
                && digits(parts[1])
                && digits(parts[2])
        }
        _ => false,
    }
}

/// The stored dates of one task line, for recurrence planning.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TaskDates<'a> {
    pub due: Option<&'a str>,
    pub scheduled: Option<&'a str>,
    pub start: Option<&'a str>,
}

/// A parsed recurring rule (`🔁 every week`, `every 2 weeks on Friday
/// when done`, ...). Anything outside the documented shapes is refused
/// with `None` and the caller completes the task without spawning.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RepeatRule {
    /// Advance from today (`when done`) instead of the task's own dates.
    pub when_done: bool,
    /// The interval unit.
    pub unit: RepeatUnit,
    /// `every N <unit>`; 1 for the bare forms. Weekday pins only apply to
    /// weeks; day-of-month pins only to months.
    pub every: u64,
    /// Weekday pins (Mon=0 .. Sun=6) for `on <weekday>[, <weekday>]*`.
    pub weekdays: Vec<i64>,
    /// Day-of-month pins for `on the <n><st|nd|rd|th>` / `on the last`.
    pub month_day: Option<MonthDay>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RepeatUnit {
    Day,
    Week,
    Month,
    Year,
    Weekday,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MonthDay {
    /// The n-th of the month (1-31, clamped to month length).
    Day(u32),
    /// The last day of the month.
    Last,
}

/// Parses a repeat rule's text (the value after `🔁`, or a free-form
/// field value). A leading `every` is required by the plugin syntax;
/// `when done` may end the rule. Returns `None` for anything unparseable
/// (callers then complete without spawning, and say so).
pub fn parse_repeat(text: &str) -> Option<RepeatRule> {
    let mut words: Vec<String> = text
        .trim()
        .to_lowercase()
        .split_whitespace()
        .map(str::to_owned)
        .collect();
    let mut when_done = false;
    if words.len() >= 2 && words[words.len() - 2] == "when" && words[words.len() - 1] == "done" {
        when_done = true;
        words.truncate(words.len() - 2);
    }
    let mut pos = 0usize;
    fn peek(pos: usize, words: &[String]) -> Option<&str> {
        words.get(pos).map(String::as_str)
    }
    if peek(pos, &words) != Some("every") {
        return None;
    }
    pos += 1;
    // `every other <unit>` is `every 2 <unit>`.
    let mut every: u64 = 1;
    if peek(pos, &words) == Some("other") {
        every = 2;
        pos += 1;
    } else if let Some(n) = peek(pos, &words)
        .and_then(|w| w.parse::<u64>().ok())
        .filter(|n| *n > 0)
    {
        every = n;
        pos += 1;
    }
    let unit_word = peek(pos, &words)?.to_owned();
    pos += 1;
    let (unit, weekdays, month_day) = match unit_word.as_str() {
        "day" | "days" => (RepeatUnit::Day, Vec::new(), None),
        "weekday" | "weekdays" => (RepeatUnit::Weekday, Vec::new(), None),
        "week" | "weeks" => {
            let mut days = Vec::new();
            if peek(pos, &words) == Some("on") {
                pos += 1;
                loop {
                    let w = peek(pos, &words)?.to_owned();
                    // `on Tuesday, Friday`: commas ride along the names.
                    let name = w.trim_end_matches(',');
                    days.push(weekday_index(name)?);
                    pos += 1;
                    if !w.ends_with(',') {
                        break;
                    }
                }
            }
            (RepeatUnit::Week, days, None)
        }
        "month" | "months" => {
            let mut pin = None;
            if peek(pos, &words) == Some("on") {
                pos += 1;
                if peek(pos, &words) != Some("the") {
                    return None;
                }
                pos += 1;
                let day_word = peek(pos, &words)?.to_owned();
                pos += 1;
                pin = Some(parse_month_day(&day_word)?);
            }
            (RepeatUnit::Month, Vec::new(), pin)
        }
        "year" | "years" => (RepeatUnit::Year, Vec::new(), None),
        // `every monday|tuesday|...`: a weekly rule pinned to that weekday.
        other => {
            let index = weekday_index(other)?;
            (RepeatUnit::Week, vec![index], None)
        }
    };
    if pos != words.len() {
        return None;
    }
    // Weekday pins need the week unit; day pins need the month unit.
    if !weekdays.is_empty() && !matches!(unit, RepeatUnit::Week) {
        return None;
    }
    if month_day.is_some() && unit != RepeatUnit::Month {
        return None;
    }
    // `every weekday` takes no count (`every 2 weekdays` is meaningless).
    if unit == RepeatUnit::Weekday && every != 1 {
        return None;
    }
    Some(RepeatRule {
        when_done,
        unit,
        every,
        weekdays,
        month_day,
    })
}

fn parse_month_day(word: &str) -> Option<MonthDay> {
    if word == "last" {
        return Some(MonthDay::Last);
    }
    let digits: String = word.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    let suffix = &word[digits.len()..];
    if !matches!(suffix, "st" | "nd" | "rd" | "th") {
        return None;
    }
    let day: u32 = digits.parse().ok()?;
    (1..=31).contains(&day).then_some(MonthDay::Day(day))
}

/// The advanced due/scheduled/start dates of the next occurrence.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct NextDates {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
}

/// The next occurrence's dates (owned). `None` when nothing advances.
pub fn next_dates_owned(rule: &RepeatRule, dates: TaskDates<'_>, today: &str) -> Option<NextDates> {
    let today_parts = date_parts(today)?;
    let today_number = day_number(today_parts);
    let advance = |value: Option<&str>| -> Option<String> {
        let base = if rule.when_done {
            // `when done` advances the task's own dates from today; a
            // date the task does not carry stays absent.
            date_parts(value?).map(|_| today_parts)?
        } else {
            date_parts(value?)?
        };
        // Clamping a short month must not shift the user's day-of-month:
        // keep the original day as the anchor for every later step.
        let day_anchor = base.2;
        let mut candidate = advance_once(rule, base, day_anchor)?;
        if !rule.when_done {
            let mut guard = 0;
            while day_number(candidate) <= today_number && guard < 600 {
                candidate = advance_once(rule, candidate, day_anchor)?;
                guard += 1;
            }
        }
        Some(format_date(candidate))
    };
    let next = NextDates {
        due: advance(dates.due),
        scheduled: advance(dates.scheduled),
        start: advance(dates.start),
    };
    if next.due.is_none() && next.scheduled.is_none() && next.start.is_none() {
        None
    } else {
        Some(next)
    }
}

fn advance_once(
    rule: &RepeatRule,
    base: (i32, u32, u32),
    day_anchor: u32,
) -> Option<(i32, u32, u32)> {
    let number = day_number(base);
    match rule.unit {
        RepeatUnit::Day => Some(date_from_number(number + rule.every as i64)),
        RepeatUnit::Weekday => {
            // Next Mon-Fri day strictly after base (Sat/Sun roll to Monday).
            let weekday = (number + 3).rem_euclid(7); // Mon=0
            let step = match weekday {
                4 => 3, // Friday -> Monday
                5 => 2, // Saturday -> Monday
                _ => 1,
            };
            Some(date_from_number(number + step))
        }
        RepeatUnit::Week => {
            if rule.weekdays.is_empty() {
                return Some(date_from_number(number + 7 * rule.every as i64));
            }
            // Smallest pinned weekday strictly after base, then whole
            // `every`-week jumps from there until it is after today
            // (handled by the caller loop) - one step here.
            let have = (number + 3).rem_euclid(7);
            let mut best: Option<i64> = None;
            for &want in &rule.weekdays {
                let off = (want - have).rem_euclid(7);
                let off = if off == 0 { 7 } else { off };
                best = Some(best.map_or(off, |b: i64| b.min(off)));
            }
            // `every N weeks` skips N-1 whole weeks after the pin.
            let skip = (rule.every.saturating_sub(1) as i64).saturating_mul(7);
            Some(date_from_number(
                number.saturating_add(best?).saturating_add(skip),
            ))
        }
        RepeatUnit::Month => {
            let shifted = add_months(base, rule.every as i64)?;
            Some(match rule.month_day {
                Some(MonthDay::Last) => last_day_of(shifted),
                Some(MonthDay::Day(day)) => clamp_day(shifted, day),
                // No explicit pin: keep the user's day-of-month, clamped
                // to this month's length (Jan 31 -> Feb 28 -> Mar 31).
                None => clamp_day(shifted, day_anchor),
            })
        }
        RepeatUnit::Year => add_months(base, 12 * rule.every as i64),
    }
}

/// `date` moved by whole months, clamped to the month's length.
pub(crate) fn shift_months(date: (i32, u32, u32), shift: i64) -> Option<(i32, u32, u32)> {
    add_months(date, shift)
}

fn add_months((year, month, day): (i32, u32, u32), shift: i64) -> Option<(i32, u32, u32)> {
    let total = year as i64 * 12 + (month as i64 - 1) + shift;
    let y = total.div_euclid(12) as i32;
    let m = total.rem_euclid(12) as u32 + 1;
    Some(clamp_day((y, m, day), day))
}

fn clamp_day((year, month, _): (i32, u32, u32), day: u32) -> (i32, u32, u32) {
    let max = month_length(year, month);
    (year, month, day.min(max))
}

fn last_day_of((year, month, _): (i32, u32, u32)) -> (i32, u32, u32) {
    (year, month, month_length(year, month))
}

fn month_length(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => 30,
    }
}

pub(crate) type DateParts = (i32, u32, u32);

fn is_date_shape(text: &str) -> bool {
    date_parts(text).is_some()
}

/// A real `YYYY-MM-DD` calendar date as `(year, month, day)`.
pub(crate) fn date_parts(text: &str) -> Option<DateParts> {
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i32 = text[..4].parse().ok()?;
    let month: u32 = text[5..7].parse().ok()?;
    let day: u32 = text[8..10].parse().ok()?;
    ((1..=12).contains(&month) && day >= 1 && day <= month_length(year, month))
        .then_some((year, month, day))
}

pub(crate) fn format_date((year, month, day): DateParts) -> String {
    format!("{year:04}-{month:02}-{day:02}")
}

/// Days since an epoch (Howard Hinnant's civil algorithm), so `today`
/// arithmetic needs no date library. Mirrors `tasks_query`.
pub(crate) fn day_number((year, month, day): DateParts) -> i64 {
    let year_adj = if month <= 2 { year - 1 } else { year };
    let era = if year_adj >= 0 {
        year_adj
    } else {
        year_adj - 399
    } / 400;
    let yoe = year_adj - era * 400;
    let mp = if month > 2 { month - 3 } else { month + 9 } as i64;
    let doy = (153 * mp + 2) / 5 + day as i64 - 1;
    let doe = yoe as i64 * 365 + yoe as i64 / 4 - yoe as i64 / 100 + doy;
    era as i64 * 146097 + doe - 719468
}

pub(crate) fn date_from_number(number: i64) -> DateParts {
    let z = number + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { year + 1 } else { year };
    (year as i32, month as u32, day as u32)
}

/// The JSON front door for the natural-date parser (web lazy module):
/// `{"text", "today"}` -> `{"date": "YYYY-MM-DD"}` or
/// `{"error": "invalid_date"}`.
pub fn natural_date_json(request: &str) -> Result<String, &'static str> {
    #[derive(Deserialize)]
    struct Request {
        text: String,
        today: String,
    }
    let request: Request = serde_json::from_str(request).map_err(|_| "invalid_request")?;
    match parse_natural_date(&request.text, &request.today) {
        Some(date) => Ok(serde_json::json!({ "date": date }).to_string()),
        None => Ok(serde_json::json!({ "error": "invalid_date" }).to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 2026-12-11 is a Friday.
    const TODAY: &str = "2026-12-11";

    #[test]
    fn natural_dates_resolve_against_the_injected_today() {
        let cases = [
            ("2026-12-20", "2026-12-20"),
            ("2026-12-20 14:00", "2026-12-20"),
            ("today", "2026-12-11"),
            ("tomorrow", "2026-12-12"),
            ("yesterday", "2026-12-10"),
            ("fri", "2026-12-11"),
            ("friday", "2026-12-11"),
            ("saturday", "2026-12-12"),
            ("next friday", "2026-12-18"),
            ("last monday", "2026-12-07"),
            ("next week", "2026-12-18"),
            ("last week", "2026-12-04"),
            ("next month", "2027-01-11"),
            ("last month", "2026-11-11"),
            ("next year", "2027-12-11"),
            ("in 3 days", "2026-12-14"),
            ("in 2 weeks", "2026-12-25"),
            ("in 1 month", "2027-01-11"),
            ("3 days", ""),
        ];
        for (text, expected) in cases {
            let got = parse_natural_date(text, TODAY);
            if expected.is_empty() {
                assert_eq!(got, None, "{text}");
            } else {
                assert_eq!(got.as_deref(), Some(expected), "{text}");
            }
        }
        assert_eq!(parse_natural_date("2026-02-30", TODAY), None);
        assert_eq!(parse_natural_date("soon", TODAY), None);
        assert_eq!(parse_natural_date("", TODAY), None);
        assert_eq!(parse_natural_date("35/12/2026", TODAY), None);
    }

    #[test]
    fn repeat_rules_parse_the_documented_shapes() {
        assert_eq!(
            parse_repeat("every day").map(|r| (r.unit, r.every, r.when_done)),
            Some((RepeatUnit::Day, 1, false))
        );
        assert_eq!(
            parse_repeat("every 3 days").map(|r| (r.unit, r.every)),
            Some((RepeatUnit::Day, 3))
        );
        assert_eq!(
            parse_repeat("every 10 days when done").map(|r| (r.unit, r.every, r.when_done)),
            Some((RepeatUnit::Day, 10, true))
        );
        assert_eq!(
            parse_repeat("every weekday").map(|r| r.unit),
            Some(RepeatUnit::Weekday)
        );
        assert_eq!(
            parse_repeat("every week on Tuesday, Friday").map(|r| r.weekdays),
            Some(vec![1, 4])
        );
        assert_eq!(
            parse_repeat("every 2 weeks").map(|r| (r.unit, r.every)),
            Some((RepeatUnit::Week, 2))
        );
        assert_eq!(
            parse_repeat("every month on the 1st").map(|r| r.month_day),
            Some(Some(MonthDay::Day(1)))
        );
        assert_eq!(
            parse_repeat("every month on the last").map(|r| r.month_day),
            Some(Some(MonthDay::Last))
        );
        assert_eq!(
            parse_repeat("every other month").map(|r| (r.unit, r.every)),
            Some((RepeatUnit::Month, 2))
        );
        assert_eq!(
            parse_repeat("every monday").map(|r| (r.unit, r.weekdays.clone())),
            Some((RepeatUnit::Week, vec![0]))
        );
        assert_eq!(parse_repeat("weekly"), None);
        assert_eq!(parse_repeat("every someday"), None);
        assert_eq!(parse_repeat("every week on funday"), None);
        assert_eq!(parse_repeat(""), None);
    }

    #[test]
    fn next_occurrence_advances_from_the_task_dates() {
        // Weekly, completed on time: +7 on every date present.
        let rule = parse_repeat("every week").unwrap();
        let dates = TaskDates {
            due: Some("2026-12-11"),
            scheduled: Some("2026-12-10"),
            start: None,
        };
        let next = next_dates_owned(&rule, dates, TODAY).unwrap();
        assert_eq!(next.due.as_deref(), Some("2026-12-18"));
        assert_eq!(next.scheduled.as_deref(), Some("2026-12-17"));
        assert_eq!(next.start, None);

        // Overdue weekly: skip missed cycles, spawn once in the future.
        let late = TaskDates {
            due: Some("2026-11-27"),
            scheduled: None,
            start: None,
        };
        let next = next_dates_owned(&rule, late, TODAY).unwrap();
        assert_eq!(next.due.as_deref(), Some("2026-12-18"));

        // `when done`: advance from today, not the (stale) task dates.
        let rule = parse_repeat("every week when done").unwrap();
        let next = next_dates_owned(&rule, late, TODAY).unwrap();
        assert_eq!(next.due.as_deref(), Some("2026-12-18"));

        // Weekday pins: next pinned weekday strictly after the base.
        let rule = parse_repeat("every week on Tuesday, Friday").unwrap();
        let base = TaskDates {
            due: Some("2026-12-11"), // Friday
            scheduled: None,
            start: None,
        };
        let next = next_dates_owned(&rule, base, TODAY).unwrap();
        assert_eq!(next.due.as_deref(), Some("2026-12-15")); // Tuesday

        // Weekdays skip the weekend.
        let rule = parse_repeat("every weekday").unwrap();
        let friday = TaskDates {
            due: Some("2026-12-11"),
            scheduled: None,
            start: None,
        };
        let next = next_dates_owned(&rule, friday, TODAY).unwrap();
        assert_eq!(next.due.as_deref(), Some("2026-12-14")); // Monday

        // Monthly clamp: Jan 31 -> Feb 28.
        let rule = parse_repeat("every month").unwrap();
        let jan = TaskDates {
            due: Some("2027-01-31"),
            scheduled: None,
            start: None,
        };
        let next = next_dates_owned(&rule, jan, "2027-01-15").unwrap();
        assert_eq!(next.due.as_deref(), Some("2027-02-28"));

        // No dates and no `when done`: nothing to advance.
        let rule = parse_repeat("every week").unwrap();
        assert_eq!(next_dates_owned(&rule, TaskDates::default(), TODAY), None);
        // `when done` with no dates still cannot spawn without an anchor.
        let rule = parse_repeat("every week when done").unwrap();
        assert_eq!(next_dates_owned(&rule, TaskDates::default(), TODAY), None);
    }

    #[test]
    fn a_biweekly_weekday_rule_keeps_the_two_week_interval() {
        // A user asking for `every 2 weeks on Tuesday, Friday` gets an
        // occurrence every week when the interval is ignored. The next
        // pinned day after Tuesday 2026-12-15 is Friday 12-18; skipping
        // the intervening week puts the occurrence on 12-25.
        let rule = parse_repeat("every 2 weeks on Tuesday, Friday").unwrap();
        let dates = TaskDates {
            due: Some("2026-12-15"),
            scheduled: None,
            start: None,
        };
        let next = next_dates_owned(&rule, dates, TODAY).unwrap();
        assert_eq!(next.due.as_deref(), Some("2026-12-25"));
    }

    #[test]
    fn a_monthly_repeat_keeps_the_original_day_of_month() {
        // Eleven months after 2026-01-31 is 2026-12-31. Clamping each
        // candidate from the previous one drifts to February's 28th and
        // never recovers, silently altering the user's date.
        let rule = parse_repeat("every month").unwrap();
        let dates = TaskDates {
            due: Some("2026-01-31"),
            scheduled: None,
            start: None,
        };
        let next = next_dates_owned(&rule, dates, TODAY).unwrap();
        assert_eq!(next.due.as_deref(), Some("2026-12-31"));
    }

    #[test]
    fn natural_dates_refuse_absurd_intervals() {
        // An interval past the supported range must be a plain invalid
        // date, not an overflow panic or a nonsense calendar year.
        assert_eq!(
            parse_natural_date("in 9223372036854775807 days", TODAY),
            None
        );
        assert_eq!(
            parse_natural_date("in 9223372036854775807 months", TODAY),
            None
        );
        assert_eq!(parse_natural_date("in 100000 days", TODAY), None);
    }

    #[test]
    fn natural_date_json_answers_in_words() {
        let ok = natural_date_json(r#"{"text":"tomorrow","today":"2026-12-11"}"#).unwrap();
        assert!(ok.contains("2026-12-12"), "{ok}");
        let bad = natural_date_json(r#"{"text":"whenever","today":"2026-12-11"}"#).unwrap();
        assert!(bad.contains("invalid_date"), "{bad}");
        assert_eq!(natural_date_json("{}"), Err("invalid_request"));
    }

    #[test]
    fn a_time_of_day_is_read_in_the_usual_forms() {
        for (text, time) in [
            ("15:00", "15:00"),
            (" 9:05 ", "09:05"),
            ("08:00:30", "08:00"),
            ("3pm", "15:00"),
            ("3:30 PM", "15:30"),
            ("12am", "00:00"),
            ("12pm", "12:00"),
        ] {
            assert_eq!(parse_clock(text).as_deref(), Some(time), "{text}");
        }
        for text in [
            "", "15", "24:00", "8:60", "8:5", "13pm", "0am", "pm", "1:2:3", "+1:00", "2 hours",
        ] {
            assert_eq!(parse_clock(text), None, "{text}");
        }
    }
}
