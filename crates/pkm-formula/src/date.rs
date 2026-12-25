//! Dates as spreadsheets count them: days since the end of 1899, the time of
//! day as the fraction. Excel's calendar has a February 29, 1900 that never
//! was; it is kept, so every serial number means the same day here and there.

use crate::value::{DateLook, Show, Value};

/// 1899-12-30 in days since 1970-01-01.
const EPOCH: i64 = -25_569;
/// 9999-12-31.
pub const LAST: f64 = 2_958_465.0;

/// Days since 1970-01-01 (Howard Hinnant's algorithm). `month` may be any
/// number: 13 is January of the next year, as `DATE` wants it.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = year + (month - 1).div_euclid(12);
    let month = (month - 1).rem_euclid(12) + 1;
    let shifted = if month <= 2 { year - 1 } else { year };
    let era = shifted.div_euclid(400);
    let of_era = shifted.rem_euclid(400);
    let of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5;
    era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + of_year + day - 1 - 719_468
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let of_era = shifted.rem_euclid(146_097);
    let year_of_era = (of_era - of_era / 1_460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let part = (5 * of_year + 2) / 153;
    let day = (of_year - (153 * part + 2) / 5 + 1) as u32;
    let month = (if part < 10 { part + 3 } else { part - 9 }) as u32;
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// The serial number of a day; months and days past their end run on.
pub fn serial(year: i64, month: i64, day: i64) -> f64 {
    let days = days_from_civil(year, month, day) - EPOCH;
    // Before the February 29 that never was, Excel is one day behind.
    (if days <= 60 { days - 1 } else { days }) as f64
}

/// Year, month and day of a serial number; None before 1900 and after 9999.
pub fn civil(serial: f64) -> Option<(i64, u32, u32)> {
    let day = serial.floor();
    if !(0.0..=LAST).contains(&day) {
        return None;
    }
    match day as i64 {
        // As Excel shows them.
        0 => Some((1900, 1, 0)),
        60 => Some((1900, 2, 29)),
        day => Some(civil_from_days(EPOCH + day + i64::from(day < 60))),
    }
}

/// Seconds of the day, to the nearest whole one.
pub fn seconds(serial: f64) -> i64 {
    ((serial - serial.floor()) * 86_400.0).round() as i64
}

/// 0 for Sunday, as Excel counts from its day 1.
pub fn weekday(serial: f64) -> i64 {
    (serial.floor() as i64 - 1).rem_euclid(7)
}

fn digits(text: &str, len: std::ops::RangeInclusive<usize>) -> Option<i64> {
    (len.contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit()))
        .then(|| text.parse().ok())
        .flatten()
}

/// `H:MM` or `H:MM:SS` as a part of a day; hours may pass 24.
fn read_time(text: &str) -> Option<f64> {
    let mut parts = text.split(':');
    let hours = digits(parts.next()?, 1..=4)?;
    let minutes = digits(parts.next()?, 2..=2)?;
    let seconds = parts.next().map_or(Some(0), |text| digits(text, 2..=2))?;
    if parts.next().is_some() || minutes > 59 || seconds > 59 {
        return None;
    }
    Some((hours * 3_600 + minutes * 60 + seconds) as f64 / 86_400.0)
}

fn read_day(text: &str) -> Option<(f64, DateLook)> {
    let (year, month, day, look) = if text.contains('-') {
        let mut parts = text.split('-');
        let year = digits(parts.next()?, 4..=4)?;
        let month = digits(parts.next()?, 2..=2)?;
        let day = digits(parts.next()?, 2..=2)?;
        parts.next().is_none().then_some(())?;
        (year, month, day, DateLook::Iso)
    } else {
        let mut parts = text.split('.');
        let day = parts.next()?;
        let month = parts.next()?;
        let year = parts.next()?;
        parts.next().is_none().then_some(())?;
        let spaced = month.starts_with([' ', '\u{a0}']);
        if spaced != year.starts_with([' ', '\u{a0}']) {
            return None;
        }
        let look = if spaced {
            DateLook::SpacedDots
        } else {
            DateLook::Dots
        };
        let bare = |text: &'_ str| text.trim_start_matches([' ', '\u{a0}']).to_owned();
        (
            digits(&bare(year), 4..=4)?,
            digits(&bare(month), 1..=2)?,
            digits(day, 1..=2)?,
            look,
        )
    };
    let number = serial(year, month, day);
    // Only days there are, and only those a spreadsheet can count.
    (number >= 1.0 && civil(number) == Some((year, month as u32, day as u32)))
        .then_some((number, look))
}

/// A date (`2026-12-25`, `25.12.2026`), a time (`14:30`) or both. Dates with
/// slashes are text: which number is the month depends on who wrote them.
pub fn read(text: &str) -> Option<Value> {
    if !text.as_bytes().first()?.is_ascii_digit() {
        return None;
    }
    if let Some(time) = read_time(text) {
        return Some(Value::Shown(time, Show::Time));
    }
    if let Some((day, look)) = read_day(text) {
        return Some(Value::Shown(day, Show::Date(look)));
    }
    let (day, time) = text.rsplit_once([' ', 'T'])?;
    let (day, look) = read_day(day)?;
    let time = read_time(time)?;
    (time < 1.0).then_some(Value::Shown(day + time, Show::DateTime(look)))
}

fn day_text(serial: f64, look: DateLook) -> Option<String> {
    let (year, month, day) = civil(serial)?;
    Some(match look {
        DateLook::Iso => format!("{year:04}-{month:02}-{day:02}"),
        DateLook::Dots => format!("{day}.{month}.{year:04}"),
        DateLook::SpacedDots => format!("{day}. {month}. {year:04}"),
    })
}

fn clock(seconds: i64) -> String {
    let (hours, minutes, rest) = (seconds / 3_600, seconds % 3_600 / 60, seconds % 60);
    if rest == 0 {
        format!("{hours}:{minutes:02}")
    } else {
        format!("{hours}:{minutes:02}:{rest:02}")
    }
}

/// A number as the date or time it stands for; None when there is no such day.
pub fn write(number: f64, show: Show) -> Option<String> {
    match show {
        Show::Date(look) => day_text(number, look),
        Show::DateTime(look) => {
            // 23:59:59.7 is midnight of the next day.
            let (mut day, mut time) = (number.floor(), seconds(number));
            if time == 86_400 {
                (day, time) = (day + 1.0, 0);
            }
            let zero = if time < 36_000 { "0" } else { "" };
            Some(format!("{} {zero}{}", day_text(day, look)?, clock(time)))
        }
        Show::Time => {
            let total = (number * 86_400.0).round();
            (total.abs() < 1e12).then(|| {
                let sign = if total < 0.0 { "-" } else { "" };
                format!("{sign}{}", clock(total.abs() as i64))
            })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serials_are_excels() {
        for (year, month, day, expected) in [
            (1900, 1, 1, 1.0),
            (1900, 2, 28, 59.0),
            (1900, 3, 1, 61.0),
            (1970, 1, 1, 25_569.0),
            (2024, 2, 29, 45_351.0),
            (2026, 12, 25, 46_381.0),
            (9999, 12, 31, LAST),
        ] {
            let number = serial(year, month, day);
            assert_eq!(number, expected, "{year}-{month}-{day}");
            assert_eq!(civil(number), Some((year, month as u32, day as u32)));
        }
        assert_eq!(civil(60.0), Some((1900, 2, 29)));
        // Months and days run on.
        assert_eq!(serial(2025, 13, 1), serial(2026, 1, 1));
        assert_eq!(serial(2026, 3, 0), serial(2026, 2, 28));
        assert_eq!(serial(2026, 0, 31), serial(2025, 12, 31));
        // December 25, 2026 is a Friday.
        assert_eq!(weekday(46_381.0), 5);
    }

    #[test]
    fn a_date_reads_back_as_it_was_written() {
        for text in [
            "2026-12-25",
            "25.12.2026",
            "5. 1. 2026",
            "2026-12-25 14:30",
            "2026-12-25 04:05:06",
            "14:30",
            "0:00",
            "26:15",
            "8:05:09",
        ] {
            let Some(Value::Shown(number, show)) = read(text) else {
                panic!("{text} is no date");
            };
            assert_eq!(write(number, show).as_deref(), Some(text));
        }
        for text in [
            "2026-02-29",
            "2026-13-01",
            "12/25/2026",
            "1.2",
            "1.2.3",
            "25.12.26",
            "10:5",
            "10:60",
            "1899-12-31",
            "2026-12",
            "a 10:00",
            "",
        ] {
            assert_eq!(read(text), None, "{text}");
        }
    }
}
