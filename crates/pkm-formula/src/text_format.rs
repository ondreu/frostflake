//! `TEXT`'s format codes: `0.00`, `#,##0`, `0 %`, `d mmmm yyyy`, `[h]:mm`,
//! sections for negative numbers and zero.

use crate::date;
use crate::number::{self, NumberFormat};
use crate::value::Value;

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Part {
    Literal(String),
    /// `0`, `#` or `?`
    Digit(char),
    Point,
    Comma,
    Percent,
    /// `E+` with or without its plus.
    Exponent(bool),
    /// A letter of a date and how many of it.
    Date(char, usize),
    /// `[h]`: hours past 24 go on.
    Elapsed(char, usize),
    /// `AM/PM` or `A/P`
    Half(bool),
    Text,
    General,
}

const MONTHS: [&str; 12] = [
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
const DAYS: [&str; 7] = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];

/// The sections of a code, apart by semicolons. None when it has something
/// that is not known.
pub(crate) fn read(code: &str) -> Option<Vec<Vec<Part>>> {
    let letters: Vec<char> = code.chars().collect();
    let mut sections = vec![Vec::new()];
    let mut at = 0;
    while at < letters.len() {
        let letter = letters[at];
        let rest: String = letters[at..]
            .iter()
            .take(7)
            .collect::<String>()
            .to_uppercase();
        let run = letters[at..]
            .iter()
            .take_while(|next| next.eq_ignore_ascii_case(&letter))
            .count();
        let mut taken = 1;
        let part = match letter {
            ';' => {
                sections.push(Vec::new());
                at += 1;
                continue;
            }
            '"' => {
                let text: String = letters[at + 1..]
                    .iter()
                    .take_while(|c| **c != '"')
                    .collect();
                taken = text.chars().count() + 2;
                Part::Literal(text)
            }
            '\\' | '!' => {
                taken = 2;
                Part::Literal(letters.get(at + 1).map(char::to_string).unwrap_or_default())
            }
            // A space as wide as the next letter, and a letter to fill with.
            '_' => {
                taken = 2;
                Part::Literal(" ".to_owned())
            }
            '*' => {
                taken = 2;
                Part::Literal(String::new())
            }
            '[' => {
                let inner: String = letters[at + 1..]
                    .iter()
                    .take_while(|c| **c != ']')
                    .collect();
                taken = inner.chars().count() + 2;
                let small = inner.to_lowercase();
                let first = small.chars().next()?;
                if matches!(first, 'h' | 'm' | 's') && small.chars().all(|c| c == first) {
                    Part::Elapsed(first, small.len())
                } else if let Some(symbol) = inner.strip_prefix('$') {
                    // `[$€-407]`: a currency and whose it is.
                    Part::Literal(symbol.split('-').next().unwrap_or_default().to_owned())
                } else if matches!(first, '<' | '>' | '=') {
                    return None;
                } else {
                    // A colour.
                    Part::Literal(String::new())
                }
            }
            _ if rest.starts_with("GENERAL") => {
                taken = 7;
                Part::General
            }
            _ if rest.starts_with("AM/PM") => {
                taken = 5;
                Part::Half(true)
            }
            _ if rest.starts_with("A/P") => {
                taken = 3;
                Part::Half(false)
            }
            _ if rest.starts_with("E+") || rest.starts_with("E-") => {
                taken = 2;
                Part::Exponent(rest.starts_with("E+"))
            }
            '0' | '#' | '?' => Part::Digit(letter),
            '.' => Part::Point,
            ',' => Part::Comma,
            '%' => Part::Percent,
            '@' => Part::Text,
            'y' | 'Y' | 'm' | 'M' | 'd' | 'D' | 'h' | 'H' | 's' | 'S' => {
                taken = run;
                Part::Date(letter.to_ascii_lowercase(), run)
            }
            other => Part::Literal(other.to_string()),
        };
        sections.last_mut()?.push(part);
        at += taken;
    }
    (sections.len() <= 4).then_some(sections)
}

/// `value` written by `code`; None when the code cannot be used.
pub(crate) fn text(value: &Value, code: &str, format: &NumberFormat) -> Option<String> {
    let sections = read(code)?;
    let Some(number) = value.as_number().or_else(|| match value {
        Value::Empty => Some(0.0),
        Value::Text(text) => number::read_number(text.trim(), format)?.as_number(),
        _ => None,
    }) else {
        let shown = crate::render(value, format);
        // The fourth section is for texts, or one that names the text.
        let section = sections
            .get(3)
            .or_else(|| sections.last().filter(|parts| parts.contains(&Part::Text)));
        return Some(match section {
            Some(parts) => parts.iter().map(|part| plain(part, &shown)).collect(),
            None => shown,
        });
    };
    let has = |parts: &[Part], test: fn(&Part) -> bool| parts.iter().any(test);
    let is_date = |part: &Part| matches!(part, Part::Date(..) | Part::Elapsed(..) | Part::Half(_));
    // A section of its own writes its sign itself.
    let (parts, number, sign) = match sections.as_slice() {
        [_, negative, ..] if number < 0.0 => (negative, -number, false),
        [_, _, zero, ..] if number == 0.0 => (zero, number, false),
        sections => (&sections[0], number, number < 0.0),
    };
    if has(parts, is_date) {
        return moment(number, parts, format);
    }
    if has(parts, |part| matches!(part, Part::Digit(_))) {
        return digits(number.abs(), sign, parts, format);
    }
    let shown = number::format(number, format)?;
    Some(parts.iter().map(|part| plain(part, &shown)).collect())
}

/// A part that is written as it is, or stands for the whole value.
fn plain(part: &Part, whole: &str) -> String {
    match part {
        Part::Literal(text) => text.clone(),
        Part::Text | Part::General => whole.to_owned(),
        Part::Percent => "%".to_owned(),
        Part::Point => ".".to_owned(),
        Part::Comma => ",".to_owned(),
        _ => String::new(),
    }
}

fn digits(number: f64, sign: bool, parts: &[Part], format: &NumberFormat) -> Option<String> {
    let is_digit = |part: &Part| matches!(part, Part::Digit(_));
    let exponent = parts
        .iter()
        .position(|part| matches!(part, Part::Exponent(_)));
    let mantissa = &parts[..exponent.unwrap_or(parts.len())];
    let point = mantissa.iter().position(|part| *part == Part::Point);
    let (left, right) = mantissa.split_at(point.unwrap_or(mantissa.len()));
    let decimals = right.iter().filter(|part| is_digit(part)).count().min(30);
    let places = left.iter().filter(|part| is_digit(part)).count();
    let last_left = left.iter().rposition(is_digit);
    let commas = |parts: &[Part]| parts.iter().filter(|part| **part == Part::Comma).count();
    // Commas after the last digit divide by a thousand each; one between
    // digits groups them.
    let trailing = |parts: &[Part]| {
        let last = parts.iter().rposition(is_digit);
        last.map_or(0, |last| {
            let after = parts[last + 1..].iter();
            after.take_while(|part| **part == Part::Comma).count()
        })
    };
    let thousands = trailing(left) + trailing(right);
    let grouped = last_left.is_some_and(|last| commas(&left[..last]) > 0);
    let percents = parts.iter().filter(|part| **part == Part::Percent).count();
    let mut number =
        number * libm::pow(100.0, percents as f64) / libm::pow(1_000.0, thousands as f64);
    let mut power = 0i32;
    if exponent.is_some() && number != 0.0 {
        let step = places.max(1) as i32;
        power = libm::floor(libm::log10(number)) as i32;
        power -= power.rem_euclid(step);
        let scaled = |power: i32| number / libm::pow(10.0, f64::from(power));
        // 9.99 may round to 10.
        if number::round_digits(scaled(power), decimals as i32) >= libm::pow(10.0, f64::from(step))
        {
            power += step;
        }
        number = scaled(power);
    }
    let rounded = number::round_digits(number, decimals as i32);
    if !rounded.is_finite() {
        return None;
    }
    let written = format!("{rounded:.decimals$}");
    let (whole, fraction) = written.split_once('.').unwrap_or((&written, ""));
    let whole = whole.trim_start_matches('0');
    let group = format
        .group
        .unwrap_or(if format.decimal == ',' { ' ' } else { ',' });

    // The whole part from its last digit; what is left goes with the first.
    let mut out: Vec<String> = Vec::new();
    let mut rest: Vec<char> = whole.chars().collect();
    let mut written_digits = 0;
    let mut left_places = places;
    for part in left.iter().rev() {
        match part {
            Part::Digit(kind) => {
                left_places -= 1;
                let mut count = if left_places == 0 {
                    rest.len().max(1)
                } else {
                    1
                };
                while count > 0 {
                    let digit = match (rest.pop(), kind) {
                        (Some(digit), _) => digit,
                        (None, '0') => '0',
                        (None, '?') => ' ',
                        _ => break,
                    };
                    if grouped && written_digits > 0 && written_digits % 3 == 0 && digit != ' ' {
                        out.push(group.to_string());
                    }
                    out.push(digit.to_string());
                    written_digits += 1;
                    count -= 1;
                }
            }
            Part::Comma => {}
            other => out.push(plain(other, "")),
        }
    }
    // `.00`: no place for a whole part, but it is not dropped.
    out.extend(rest.iter().rev().map(char::to_string));
    if sign && (rounded != 0.0) {
        out.push("-".to_owned());
    }
    out.reverse();
    let mut text = out.concat();

    let shown = fraction.trim_end_matches('0').len();
    let mut place = 0;
    for part in right {
        match part {
            Part::Point if place == 0 => text.push(format.decimal),
            Part::Digit(kind) => {
                match (place < shown, kind) {
                    (true, _) | (false, '0') => {
                        text.push_str(fraction.get(place..=place).unwrap_or("0"));
                    }
                    (false, '?') => text.push(' '),
                    _ => {}
                }
                place += 1;
            }
            Part::Comma => {}
            other => text.push_str(&plain(other, "")),
        }
    }
    if let Some(at) = exponent {
        let digits = parts[at..].iter().filter(|part| is_digit(part)).count();
        let sign = match (&parts[at], power < 0) {
            (_, true) => "-",
            (Part::Exponent(true), false) => "+",
            _ => "",
        };
        text.push_str(&format!("E{sign}{:0>digits$}", power.abs()));
        for part in &parts[at..] {
            if !matches!(part, Part::Digit(_) | Part::Exponent(_)) {
                text.push_str(&plain(part, ""));
            }
        }
    }
    Some(text)
}

fn moment(number: f64, parts: &[Part], format: &NumberFormat) -> Option<String> {
    if parts.iter().any(|part| matches!(part, Part::Digit(_))) {
        // Parts of a second.
        return None;
    }
    let (mut day, mut seconds) = (number.floor(), date::seconds(number));
    if seconds == 86_400 {
        (day, seconds) = (day + 1.0, 0);
    }
    let (year, month, day_of_month) = date::civil(day)?;
    let total = day as i64 * 86_400 + seconds;
    let half = parts.iter().any(|part| matches!(part, Part::Half(_)));
    // The date letters without what stands between: `m` next to `h` or `s`
    // is minutes.
    let letters: Vec<(usize, char)> = parts
        .iter()
        .enumerate()
        .filter_map(|(index, part)| match part {
            Part::Date(letter, _) | Part::Elapsed(letter, _) => Some((index, *letter)),
            _ => None,
        })
        .collect();
    let is_minutes = |index: usize| {
        let place = letters.iter().position(|(at, _)| *at == index);
        place.is_some_and(|place| {
            (place > 0 && letters[place - 1].1 == 'h')
                || letters.get(place + 1).is_some_and(|(_, next)| *next == 's')
        })
    };
    let two = |number: i64, count: usize| {
        if count == 1 {
            number.to_string()
        } else {
            format!("{number:02}")
        }
    };
    let name = |name: &str, count: usize| match count {
        3 => name[..3].to_owned(),
        5 => name[..1].to_owned(),
        _ => name.to_owned(),
    };
    let mut text = String::new();
    for (index, part) in parts.iter().enumerate() {
        text.push_str(&match part {
            Part::Date('y', count) if *count <= 2 => format!("{:02}", year % 100),
            Part::Date('y', _) => format!("{year:04}"),
            Part::Date('m', count) if is_minutes(index) => two(seconds / 60 % 60, *count),
            Part::Date('m', count) if *count <= 2 => two(i64::from(month), *count),
            Part::Date('m', count) => name(MONTHS[month as usize - 1], *count),
            Part::Date('d', count) if *count <= 2 => two(i64::from(day_of_month), *count),
            Part::Date('d', count) => name(DAYS[date::weekday(day) as usize], *count),
            Part::Date('h', count) => {
                let hour = seconds / 3_600;
                two(if half { (hour + 11) % 12 + 1 } else { hour }, *count)
            }
            Part::Date(_, count) => two(seconds % 60, *count),
            Part::Elapsed('h', count) => two(total / 3_600, *count),
            Part::Elapsed('m', count) => two(total / 60, *count),
            Part::Elapsed(_, count) => two(total, *count),
            Part::Half(long) => match (seconds < 43_200, long) {
                (true, true) => "AM".to_owned(),
                (false, true) => "PM".to_owned(),
                (true, false) => "A".to_owned(),
                (false, false) => "P".to_owned(),
            },
            other => plain(other, &number::format(number, format)?),
        });
    }
    Some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_write_numbers_as_a_spreadsheet_does() {
        let format = NumberFormat::default();
        for (number, code, expected) in [
            (1234.567, "0", "1235"),
            (1234.567, "0.00", "1234.57"),
            (1234.567, "#,##0.00", "1,234.57"),
            (0.5, "#.##", ".5"),
            (5.0, "0.0#", "5.0"),
            (0.256, "0%", "26%"),
            (0.256, "0.0 %", "25.6 %"),
            (5.0, "000", "005"),
            (1_234_567.0, "#,##0,", "1,235"),
            (1_234_567.0, "0.0,,\"M\"", "1.2M"),
            (-5.0, "0.0", "-5.0"),
            (-5.0, "0;(0)", "(5)"),
            (0.0, "0;-0;\"none\"", "none"),
            (12_345.0, "0.00E+00", "1.23E+04"),
            (0.000_123, "0.0E+0", "1.2E-4"),
            (999.9, "0.0E+0", "1.0E+3"),
            (5_551_234.0, "000-0000", "555-1234"),
            (12.0, "\"No. \"0", "No. 12"),
            (12.0, "[$€-407] 0.00", "€ 12.00"),
            (12.5, "General", "12.5"),
            (12.5, "$0.00", "$12.50"),
            (-0.001, "0.0", "0.0"),
        ] {
            let written = text(&Value::Number(number), code, &format);
            assert_eq!(written.as_deref(), Some(expected), "{number} {code}");
        }
        let comma = NumberFormat {
            decimal: ',',
            group: Some(' '),
        };
        assert_eq!(
            text(&Value::Number(1234.5), "#,##0.00", &comma).as_deref(),
            Some("1 234,50")
        );
    }

    #[test]
    fn codes_write_dates() {
        let format = NumberFormat::default();
        let number = 46_381.0 + 14.0 / 24.0 + 5.0 / 1_440.0;
        for (code, expected) in [
            ("yyyy-mm-dd", "2026-12-25"),
            ("d.m.yyyy", "25.12.2026"),
            ("d mmmm yyyy", "25 December 2026"),
            ("ddd d mmm yy", "Fri 25 Dec 26"),
            ("dddd", "Friday"),
            ("hh:mm", "14:05"),
            ("h:mm AM/PM", "2:05 PM"),
            ("mm:ss", "05:00"),
            ("yyyy-mm-dd hh:mm:ss", "2026-12-25 14:05:00"),
        ] {
            let written = text(&Value::Number(number), code, &format);
            assert_eq!(written.as_deref(), Some(expected), "{code}");
        }
        assert_eq!(
            text(&Value::Number(1.25), "[h]:mm", &format).as_deref(),
            Some("30:00")
        );
        assert_eq!(text(&Value::Number(-1.0), "yyyy", &format), None);
        assert_eq!(
            text(&Value::Text("abc".into()), "0.00", &format).as_deref(),
            Some("abc")
        );
        assert_eq!(
            text(&Value::Text("abc".into()), "@!!", &format).as_deref(),
            Some("abc!")
        );
    }
}
