//! What an `.xlsx` file calls things: a formula with the marks and cell
//! addresses Excel wants, and a number format as the text of a CSV cell.

use crate::functions::LATER;
use crate::number::{self, CURRENCIES, NumberFormat};
use crate::parser::{Token, column_letters, tokens};
use crate::text_format::{self, Part};
use crate::value::{DateLook, Money, Show, Value};

/// `formula` with `[Header]` references as addresses and newer functions with
/// their mark. `column` finds a header: its column and the last row there, in
/// the sheet named or in the formula's own.
pub fn to_excel(
    formula: &str,
    row: u32,
    column: impl Fn(Option<&str>, &str) -> Option<(u32, u32)>,
) -> String {
    let Some(tokens) = tokens(formula) else {
        return formula.to_owned();
    };
    let mut out = String::with_capacity(formula.len());
    let mut at = 0;
    for (index, (token, start, end)) in tokens.iter().enumerate() {
        let text = match token {
            Token::Name(name) if matches!(tokens.get(index + 1), Some((Token::LParen, ..))) => {
                let name = name.to_uppercase();
                let name = if name == "AVG" { "AVERAGE" } else { &name };
                let mark = if LATER.contains(&name) { "_xlfn." } else { "" };
                format!("{mark}{name}")
            }
            Token::Header { name, this_row } => {
                let sheet = index.checked_sub(2).and_then(|before| {
                    match (&tokens[before].0, &tokens[before + 1].0) {
                        (Token::Name(sheet) | Token::SheetName(sheet), Token::Bang) => {
                            Some(sheet.as_str())
                        }
                        _ => None,
                    }
                });
                match column(sheet, name) {
                    Some((column, _)) if *this_row => format!("${}{row}", column_letters(column)),
                    Some((column, last)) => {
                        let letters = column_letters(column);
                        format!("{letters}$2:{letters}${last}")
                    }
                    None => "#REF!".to_owned(),
                }
            }
            _ => continue,
        };
        out.push_str(&formula[at..*start]);
        out.push_str(&text);
        at = *end;
    }
    out.push_str(&formula[at..]);
    out
}

/// Whether the formula names a column by its header.
pub fn names_columns(formula: &str) -> bool {
    tokens(formula).is_some_and(|tokens| {
        tokens
            .iter()
            .any(|(token, ..)| matches!(token, Token::Header { .. }))
    })
}

/// A formula of an `.xlsx` file as the app writes it: without the marks of
/// newer functions and on one line.
pub fn from_excel(formula: &str) -> String {
    let mut quoted = false;
    let line: String = formula
        .trim()
        .chars()
        .map(|c| {
            quoted ^= c == '"';
            if !quoted && matches!(c, '\n' | '\r') {
                ' '
            } else {
                c
            }
        })
        .collect();
    let mut out = String::with_capacity(line.len());
    let mut at = 0;
    for (token, start, end) in tokens(&line).unwrap_or_default() {
        let Token::Name(name) = token else { continue };
        let mut bare = name.as_str();
        for mark in ["_xlfn.", "_xlws."] {
            if bare
                .get(..mark.len())
                .is_some_and(|text| text.eq_ignore_ascii_case(mark))
            {
                bare = &bare[mark.len()..];
            }
        }
        if bare.len() < name.len() {
            out.push_str(&line[at..start]);
            out.push_str(bare);
            at = end;
        }
    }
    out.push_str(&line[at..]);
    out
}

/// The formula with every address of its own sheet said to be of `sheet`.
pub fn of_sheet(formula: &str, sheet: &str) -> String {
    let name = format!("'{}'!", sheet.replace('\'', "''"));
    let mut out = String::with_capacity(formula.len());
    let mut at = 0;
    for written in crate::parser::references(formula).unwrap_or_default() {
        if written.sheet.is_none() {
            out.push_str(&formula[at..written.start]);
            out.push_str(&name);
            at = written.start;
        }
    }
    out.push_str(&formula[at..]);
    out
}

/// The number format of a cell that holds `value` and is written as `text`.
pub fn code(value: &Value, text: &str, format: &NumberFormat) -> String {
    let bare = |text: &str| -> String {
        text.chars()
            .filter(|c| c.is_ascii_digit() || *c == format.decimal)
            .collect()
    };
    let digits = bare(text);
    let (whole, fraction) = digits
        .split_once(format.decimal)
        .unwrap_or((digits.as_str(), ""));
    let grouped = format.group.is_some_and(|group| {
        text.trim_matches(|c: char| !c.is_ascii_digit())
            .contains(group)
    });
    let mut number = if grouped {
        "#,##0".to_owned()
    } else if whole.len() > 1 && whole.starts_with('0') {
        "0".repeat(whole.len())
    } else {
        "0".to_owned()
    };
    if !fraction.is_empty() {
        number.push('.');
        number.push_str(&"0".repeat(fraction.len()));
    }
    let clock = |text: &str| {
        let hour = text.split(':').next().map_or(0, str::len);
        let mut code = if hour > 1 { "hh:mm" } else { "h:mm" }.to_owned();
        if text.matches(':').count() > 1 {
            code.push_str(":ss");
        }
        code
    };
    let day = |text: &str, look: DateLook| {
        let mut parts = text.split('.').map(|part| part.trim().len());
        let (days, months) = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
        let twice = |letter: &str, wide: bool| letter.repeat(if wide { 2 } else { 1 });
        let (d, m) = (twice("d", days > 1), twice("m", months > 1));
        match look {
            DateLook::Iso => r"yyyy\-mm\-dd".to_owned(),
            DateLook::Dots => format!(r"{d}\.{m}\.yyyy"),
            DateLook::SpacedDots => format!(r"{d}\.\ {m}\.\ yyyy"),
        }
    };
    let Some(count) = value.as_number() else {
        return "General".to_owned();
    };
    match value.show() {
        None => {
            let plain = number::format(
                count,
                &NumberFormat {
                    group: None,
                    ..*format
                },
            );
            if plain.as_deref() == Some(text.trim()) {
                "General".to_owned()
            } else {
                number
            }
        }
        Some(Show::Percent { spaced, .. }) => {
            format!("{number}{}%", if spaced { r"\ " } else { "" })
        }
        Some(Show::Money(money)) => {
            let symbol = CURRENCIES[usize::from(money.symbol) % CURRENCIES.len()];
            let space = if money.spaced { r"\ " } else { "" };
            if money.before {
                format!("[${symbol}]{space}{number}")
            } else {
                format!("{number}{space}[${symbol}]")
            }
        }
        Some(Show::Date(look)) => day(text.trim(), look),
        Some(Show::DateTime(look)) => {
            let (date, time) = text
                .trim()
                .rsplit_once([' ', 'T'])
                .unwrap_or((text.trim(), ""));
            format!(r"{}\ {}", day(date, look), clock(time))
        }
        Some(Show::Time) if count >= 1.0 => {
            let time = clock(text.trim());
            format!("[h]{}", time.trim_start_matches('h'))
        }
        Some(Show::Time) => clock(text.trim()),
    }
}

/// What a number format says that the text of a cell can say too.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Look {
    show: Option<Show>,
    pub grouped: bool,
    /// Decimals written even when they are zero.
    least: usize,
    /// `000`: digits a whole number has at the least.
    zeros: usize,
    /// Days, months and hours below ten with a zero.
    wide: bool,
    /// `[h]`: hours past a day.
    elapsed: bool,
}

/// Whether a number format shows a day or a time.
pub fn is_time(code: &str) -> bool {
    text_format::read(code)
        .and_then(|all| all.into_iter().next())
        .is_some_and(|parts| {
            let mut parts = parts.iter();
            parts.any(|part| matches!(part, Part::Date(..) | Part::Elapsed(..)))
        })
}

/// The look that a number format gives.
pub fn look(code: &str) -> Look {
    let mut look = Look::default();
    let Some(parts) = text_format::read(code).and_then(|all| all.into_iter().next()) else {
        return look;
    };
    let digits = |part: &Part| matches!(part, Part::Digit(_));
    if parts
        .iter()
        .any(|part| matches!(part, Part::Date(..) | Part::Elapsed(..)))
    {
        let letters: Vec<char> = parts
            .iter()
            .filter_map(|part| match part {
                Part::Date(letter, _) | Part::Elapsed(letter, _) => Some(*letter),
                _ => None,
            })
            .collect();
        let time = letters.iter().any(|letter| matches!(letter, 'h' | 's'));
        let date = letters.iter().any(|letter| matches!(letter, 'y' | 'd'))
            || (!time && letters.contains(&'m'));
        let literal: String = parts
            .iter()
            .map(|part| match part {
                Part::Literal(text) => text.as_str(),
                Part::Point => ".",
                _ => "",
            })
            .collect();
        let named = parts
            .iter()
            .any(|part| matches!(part, Part::Date('m' | 'd', run) if *run > 2));
        let order = |first: char, then: char| {
            let place = |letter| letters.iter().position(|at| *at == letter);
            place(first).is_some_and(|at| place(then).is_some_and(|after| at < after))
        };
        let days = if !named && literal.contains('.') && order('d', 'm') && order('m', 'y') {
            if literal.contains(". ") {
                DateLook::SpacedDots
            } else {
                DateLook::Dots
            }
        } else {
            DateLook::Iso
        };
        look.wide = parts.iter().find_map(|part| match part {
            Part::Date('d' | 'h', run) => Some(*run > 1),
            _ => None,
        }) == Some(true);
        look.elapsed = parts.iter().any(|part| matches!(part, Part::Elapsed(..)));
        look.show = Some(match (date, time) {
            (true, false) => Show::Date(days),
            (true, true) => Show::DateTime(days),
            _ => Show::Time,
        });
        return look;
    }
    let Some(first) = parts.iter().position(digits) else {
        return look;
    };
    let last = parts.iter().rposition(digits).unwrap_or(first);
    let point = parts.iter().position(|part| *part == Part::Point);
    look.grouped = parts[first..=last].contains(&Part::Comma);
    look.least = point.map_or(0, |at| {
        parts[at..]
            .iter()
            .filter(|part| **part == Part::Digit('0'))
            .count()
    });
    if !look.grouped {
        look.zeros = parts[first..point.unwrap_or(parts.len()).max(first)]
            .iter()
            .filter(|part| **part == Part::Digit('0'))
            .count();
    }
    let around = |parts: &[Part]| -> String {
        parts
            .iter()
            .filter_map(|part| match part {
                Part::Literal(text) => Some(text.as_str()),
                _ => None,
            })
            .collect()
    };
    let (before, after) = (around(&parts[..first]), around(&parts[last + 1..]));
    let blank = |c: char| c == ' ' || c == '\u{a0}';
    if parts.contains(&Part::Percent) {
        look.show = Some(Show::Percent {
            decimals: 0,
            spaced: after.starts_with(blank),
        });
        return look;
    }
    let symbol = |text: &str| {
        let text = text.trim_matches(blank);
        CURRENCIES.iter().position(|symbol| *symbol == text)
    };
    let money = symbol(&before)
        .map(|at| (at, true, before.trim_start_matches(blank).ends_with(blank)))
        .or_else(|| symbol(&after).map(|at| (at, false, after.starts_with(blank))));
    if let Some((at, before, spaced)) = money {
        look.show = Some(Show::Money(Money {
            symbol: at as u8,
            before,
            spaced,
            decimals: 0,
        }));
    }
    look
}

/// A number in that look, never with fewer digits than it has. `grouped`
/// says whether thousands may be set apart, with a comma.
pub fn write(count: f64, look: &Look, grouped: bool) -> String {
    let format = NumberFormat {
        decimal: '.',
        group: (look.grouped && grouped).then_some(','),
    };
    let plain = |count: f64| {
        let mut text = number::format(count, &format).unwrap_or_else(|| "0".to_owned());
        let decimals = text.split_once('.').map_or(0, |(_, digits)| digits.len());
        if decimals < look.least {
            if decimals == 0 {
                text.push('.');
            }
            text.push_str(&"0".repeat(look.least - decimals));
        }
        let whole = text.trim_start_matches('-').split('.').next();
        let whole = whole.map_or(0, str::len);
        if look.zeros > whole {
            let at = usize::from(text.starts_with('-'));
            text.insert_str(at, &"0".repeat(look.zeros - whole));
        }
        text
    };
    match look.show {
        None => plain(count),
        Some(Show::Percent { spaced, .. }) => {
            format!("{}{}%", plain(count * 100.0), if spaced { " " } else { "" })
        }
        Some(Show::Money(money)) => {
            let text = plain(count.abs());
            let sign = if count < 0.0 { "-" } else { "" };
            let symbol = CURRENCIES[usize::from(money.symbol) % CURRENCIES.len()];
            let space = if money.spaced { " " } else { "" };
            if money.before {
                format!("{sign}{symbol}{space}{text}")
            } else {
                format!("{sign}{text}{space}{symbol}")
            }
        }
        Some(show) => moment(count, show, look).unwrap_or_else(|| plain(count)),
    }
}

/// A number as a day, a time or both; None before the calendar and after it.
fn moment(count: f64, show: Show, look: &Look) -> Option<String> {
    let part = crate::date::seconds(count) % 86_400 != 0;
    let show = match show {
        Show::Date(days) if part => Show::DateTime(days),
        Show::Time if count >= 1.0 && !look.elapsed => Show::DateTime(DateLook::Iso),
        show => show,
    };
    if count < if matches!(show, Show::Time) { 0.0 } else { 1.0 } {
        return None;
    }
    let text = crate::date::write(count, show)?;
    if !look.wide {
        return Some(text);
    }
    // `5.2.2026` as `05.02.2026`, `9:30` as `09:30`.
    let mut wide = String::with_capacity(text.len() + 2);
    let letters: Vec<char> = text.chars().collect();
    for (at, letter) in letters.iter().enumerate() {
        let alone = letter.is_ascii_digit()
            && !(at > 0 && letters[at - 1].is_ascii_digit())
            && !letters.get(at + 1).is_some_and(char::is_ascii_digit);
        if alone {
            wide.push('0');
        }
        wide.push(*letter);
    }
    Some(wide)
}

/// What Excel shows for the number in that format; None when that is not known.
pub fn shown(count: f64, code: &str) -> Option<String> {
    let format = NumberFormat {
        decimal: '.',
        group: code.contains(',').then_some(','),
    };
    text_format::text(&Value::Number(count), code, &format)
}

/// Whether a function of the formula finds other values in Excel: our
/// `LOOKUP` looks for an equal value first, also where nothing is sorted.
pub fn looks_up(formula: &str) -> bool {
    tokens(formula).is_some_and(|tokens| {
        tokens.windows(2).any(|pair| {
            pair[1].0 == Token::LParen
                && matches!(&pair[0].0, Token::Name(name) if name.eq_ignore_ascii_case("LOOKUP"))
        })
    })
}
