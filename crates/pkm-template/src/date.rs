//! Moment-style date formats, in one place: the daily-note paths and the
//! `{{date:FMT}}` template variable use these tokens.
//!
//! The supported tokens are `YYYY`, `YY`, `MM`, `M`, `DD`, `D`, `ddd`, `dddd`,
//! `MMM`, `MMMM`, and `WW` (the ISO week); a time has `HH`, `H`, `hh`, `h`,
//! `mm`, and `A` ([`format_time`]). Any other letter is refused, and so are brackets: moment reads
//! `[text]` as a literal, and a format that means something else there would
//! silently write the wrong path or text.

/// One piece of a format: a literal character run or one date token.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DatePart {
    Literal(String),
    Year,
    Month,
    Day,
    WeekdayShort,
    WeekdayLong,
    MonthShort,
    MonthLong,
    /// The last two digits of the year, of this century when read back.
    YearShort,
    /// The month without a leading zero.
    MonthNumber,
    /// The day without a leading zero.
    DayNumber,
    /// The ISO week with two digits.
    Week,
}

/// Why a date or a format cannot be used.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DateFormatError {
    /// Not a calendar date in `YYYY-MM-DD` form.
    InvalidDate(String),
    /// A format with an unknown token, brackets, or no year/month/day where
    /// the caller needs one.
    InvalidFormat(String),
}

impl DateFormatError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidDate(_) => "invalid_date",
            Self::InvalidFormat(_) => "invalid_settings",
        }
    }
}

impl std::fmt::Display for DateFormatError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidDate(date) => write!(
                formatter,
                "{date:?} is not a calendar date in YYYY-MM-DD form"
            ),
            Self::InvalidFormat(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for DateFormatError {}

const MONTHS_SHORT: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const MONTHS_LONG: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
/// Sunday first, as moment numbers its weekdays.
const WEEKDAYS_SHORT: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_LONG: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

/// The date tokens, longest first, so `MMMM` wins over `MMM` and `MM`.
const TOKENS: [&str; 11] = [
    "YYYY", "MMMM", "dddd", "MMM", "ddd", "YY", "MM", "DD", "WW", "M", "D",
];

fn part_of(token: &str) -> DatePart {
    match token {
        "YYYY" => DatePart::Year,
        "MMMM" => DatePart::MonthLong,
        "dddd" => DatePart::WeekdayLong,
        "MMM" => DatePart::MonthShort,
        "ddd" => DatePart::WeekdayShort,
        "MM" => DatePart::Month,
        "DD" => DatePart::Day,
        "YY" => DatePart::YearShort,
        "M" => DatePart::MonthNumber,
        "D" => DatePart::DayNumber,
        "WW" => DatePart::Week,
        _ => unreachable!("only tokens are passed"),
    }
}

/// Splits a moment-style format into literal runs and date tokens, longest
/// token first at every position.
pub fn date_parts(format: &str) -> Result<Vec<DatePart>, DateFormatError> {
    if format.is_empty() {
        return Err(DateFormatError::InvalidFormat(
            "the date format is empty".into(),
        ));
    }
    let mut parts = Vec::new();
    let mut literal = String::new();
    let mut rest = format;
    while let Some(character) = rest.chars().next() {
        if let Some(token) = TOKENS.iter().find(|token| rest.starts_with(**token)) {
            if !literal.is_empty() {
                parts.push(DatePart::Literal(std::mem::take(&mut literal)));
            }
            parts.push(part_of(token));
            rest = &rest[token.len()..];
        } else if character.is_ascii_alphabetic() {
            return Err(DateFormatError::InvalidFormat(format!(
                "the date format has {rest:?}; only YYYY, YY, MM, M, DD, D, ddd, dddd, MMM, MMMM, and WW are supported"
            )));
        } else if character == '[' || character == ']' {
            return Err(DateFormatError::InvalidFormat(format!(
                "the date format has {rest:?}; bracketed literals are not supported"
            )));
        } else {
            literal.push(character);
            rest = &rest[character.len_utf8()..];
        }
    }
    if !literal.is_empty() {
        parts.push(DatePart::Literal(literal));
    }
    Ok(parts)
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 => 29,
        2 => 28,
        _ => 0,
    }
}

/// The date as `(year, month, day)`, or `None` when it is not a real date
/// written as `YYYY-MM-DD`.
pub fn parse_date(date: &str) -> Option<(i32, u32, u32)> {
    let bytes = date.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let number = |range: std::ops::Range<usize>| -> Option<u32> {
        let text = date.get(range)?;
        if !text.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        text.parse().ok()
    };
    let year = number(0..4)?;
    let month = number(5..7)?;
    let day = number(8..10)?;
    if !(1..=12).contains(&month) || day < 1 || day > days_in_month(year as i32, month) {
        return None;
    }
    Some((year as i32, month, day))
}

/// The weekday of a date, 0 for Sunday (moment numbers its weekdays so).
fn weekday(year: i32, month: u32, day: u32) -> usize {
    const SHIFT: [i32; 12] = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    let year = if month < 3 { year - 1 } else { year };
    let index =
        (year + year / 4 - year / 100 + year / 400 + SHIFT[(month - 1) as usize] + day as i32)
            .rem_euclid(7);
    index as usize
}

/// Days since a fixed day, so that days can be added and weeks counted.
fn day_number(year: i32, month: u32, day: u32) -> i32 {
    let before = if month < 3 { year - 1 } else { year };
    let of_year = (153 * ((month as i32 + 9) % 12) + 2) / 5 + day as i32 - 1;
    365 * before + before.div_euclid(4) - before.div_euclid(100) + before.div_euclid(400) + of_year
}

/// The day after (`1`) or before (`-1`) a date.
pub fn next_to((year, month, day): (i32, u32, u32), forward: bool) -> (i32, u32, u32) {
    if forward {
        if day < days_in_month(year, month) {
            (year, month, day + 1)
        } else if month < 12 {
            (year, month + 1, 1)
        } else {
            (year + 1, 1, 1)
        }
    } else if day > 1 {
        (year, month, day - 1)
    } else if month > 1 {
        (year, month - 1, days_in_month(year, month - 1))
    } else {
        (year - 1, 12, 31)
    }
}

/// The ISO week of a date: weeks start on Monday, and the first one of a year
/// has its first Thursday.
pub fn iso_week((year, month, day): (i32, u32, u32)) -> u32 {
    let number = day_number(year, month, day);
    let thursday = number + 3 - (weekday(year, month, day) as i32 + 6) % 7;
    // The year of that Thursday is the year of the week.
    let own = if thursday < day_number(year, 1, 1) {
        year - 1
    } else if thursday >= day_number(year + 1, 1, 1) {
        year + 1
    } else {
        year
    };
    ((thursday - day_number(own, 1, 1)) / 7 + 1) as u32
}

/// A time written with a moment-style format: `HH`, `H`, `hh`, `h`, `mm`, `A`.
pub fn format_time(hour: u8, minute: u8, format: &str) -> Result<String, DateFormatError> {
    let twelve = if hour.is_multiple_of(12) {
        12
    } else {
        hour % 12
    };
    let mut output = String::new();
    let mut rest = format;
    while let Some(character) = rest.chars().next() {
        let token = ["HH", "hh", "mm", "H", "h", "A"]
            .into_iter()
            .find(|token| rest.starts_with(token));
        match token {
            Some("HH") => output.push_str(&format!("{hour:02}")),
            Some("hh") => output.push_str(&format!("{twelve:02}")),
            Some("mm") => output.push_str(&format!("{minute:02}")),
            Some("H") => output.push_str(&hour.to_string()),
            Some("h") => output.push_str(&twelve.to_string()),
            Some(_) => output.push_str(if hour < 12 { "AM" } else { "PM" }),
            None if character.is_ascii_alphabetic() || matches!(character, '[' | ']') => {
                return Err(DateFormatError::InvalidFormat(format!(
                    "the time format has {rest:?}; only HH, H, hh, h, mm, and A are supported"
                )));
            }
            None => output.push(character),
        }
        rest = &rest[token.map_or(character.len_utf8(), str::len)..];
    }
    Ok(output)
}

/// The date written with `parts`.
pub fn format_parts(date: (i32, u32, u32), parts: &[DatePart]) -> String {
    let (year, month, day) = date;
    let mut output = String::with_capacity(24);
    for part in parts {
        match part {
            DatePart::Literal(text) => output.push_str(text),
            DatePart::Year => output.push_str(&format!("{year:04}")),
            DatePart::Month => output.push_str(&format!("{month:02}")),
            DatePart::Day => output.push_str(&format!("{day:02}")),
            DatePart::WeekdayShort => output.push_str(WEEKDAYS_SHORT[weekday(year, month, day)]),
            DatePart::WeekdayLong => output.push_str(WEEKDAYS_LONG[weekday(year, month, day)]),
            DatePart::MonthShort => output.push_str(MONTHS_SHORT[(month - 1) as usize]),
            DatePart::MonthLong => output.push_str(MONTHS_LONG[(month - 1) as usize]),
            DatePart::YearShort => output.push_str(&format!("{:02}", year.rem_euclid(100))),
            DatePart::MonthNumber => output.push_str(&month.to_string()),
            DatePart::DayNumber => output.push_str(&day.to_string()),
            DatePart::Week => output.push_str(&format!("{:02}", iso_week(date))),
        }
    }
    output
}

fn take_digits(text: &str, count: usize) -> Option<(&str, u32)> {
    let head = text.get(..count)?;
    if !head.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some((&text[count..], head.parse().ok()?))
}

fn take_name<'a>(text: &'a str, names: &[&str]) -> Option<&'a str> {
    names
        .iter()
        .find(|name| text.starts_with(**name))
        .map(|name| &text[name.len()..])
}

/// The date a name stands for: every token and literal must match, and the
/// names have to agree with the numbers.
pub fn parse_parts(name: &str, parts: &[DatePart]) -> Option<(i32, u32, u32)> {
    let mut rest = name;
    let mut year = None;
    let mut month = None;
    let mut day = None;
    for part in parts {
        match part {
            DatePart::Literal(text) => rest = rest.strip_prefix(text.as_str())?,
            DatePart::Year => {
                let (left, value) = take_digits(rest, 4)?;
                year = Some(value as i32);
                rest = left;
            }
            DatePart::Month => {
                let (left, value) = take_digits(rest, 2)?;
                month = Some(value);
                rest = left;
            }
            DatePart::Day => {
                let (left, value) = take_digits(rest, 2)?;
                day = Some(value);
                rest = left;
            }
            DatePart::WeekdayShort => rest = take_name(rest, &WEEKDAYS_SHORT)?,
            DatePart::WeekdayLong => rest = take_name(rest, &WEEKDAYS_LONG)?,
            DatePart::MonthShort => rest = take_name(rest, &MONTHS_SHORT)?,
            DatePart::MonthLong => rest = take_name(rest, &MONTHS_LONG)?,
            DatePart::YearShort => {
                let (left, value) = take_digits(rest, 2)?;
                year = year.or(Some(2000 + value as i32));
                rest = left;
            }
            DatePart::MonthNumber => {
                let (left, value) = take_digits(rest, 2).or_else(|| take_digits(rest, 1))?;
                month = Some(value);
                rest = left;
            }
            DatePart::DayNumber => {
                let (left, value) = take_digits(rest, 2).or_else(|| take_digits(rest, 1))?;
                day = Some(value);
                rest = left;
            }
            DatePart::Week => rest = take_digits(rest, 2)?.0,
        }
    }
    if !rest.is_empty() {
        return None;
    }
    let date = (year?, month?, day?);
    parse_date(&format!("{:04}-{:02}-{:02}", date.0, date.1, date.2))?;
    Some(date)
}

/// `date` (a calendar date in `YYYY-MM-DD` form) written with a moment-style
/// format.
pub fn format_date(date: &str, format: &str) -> Result<String, DateFormatError> {
    let parts = date_parts(format)?;
    let Some(date) = parse_date(date) else {
        return Err(DateFormatError::InvalidDate(date.to_owned()));
    };
    Ok(format_parts(date, &parts))
}
