//! Number formats per table: inference, override, parsing, formatting.
//! See docs/table-formulas.md, "Numbers".

use crate::ast::BinaryOp;
use crate::value::{ErrorKind, Money, Show, Value};

const NBSP: char = '\u{a0}';

/// The currencies a number may be written with, before or after it.
pub const CURRENCIES: [&str; 29] = [
    "$", "€", "£", "¥", "₹", "₽", "₺", "₴", "₩", "₪", "Kč", "zł", "Ft", "kr", "CHF", "USD", "EUR",
    "GBP", "CZK", "PLN", "HUF", "SEK", "NOK", "DKK", "JPY", "CNY", "INR", "AUD", "CAD",
];

/// A table's number format.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NumberFormat {
    /// `'.'` or `','`.
    pub decimal: char,
    /// `None`, `' '`, `'\u{a0}'`, `','` or `'.'`; never equal to `decimal`.
    pub group: Option<char>,
}

impl Default for NumberFormat {
    fn default() -> Self {
        Self {
            decimal: '.',
            group: None,
        }
    }
}

/// The format a header comment sets, from the comment's text between the
/// `%%` markers (outer spaces allowed): `numbers: 1 234,5`. None when the
/// comment is not an override or its sample is not one of the six.
pub fn parse_override(comment: &str) -> Option<NumberFormat> {
    let sample = comment.trim().strip_prefix("numbers:")?;
    let sample = sample.trim_start_matches([' ', NBSP]);
    let (decimal, group) = match sample {
        "1234.5" => ('.', None),
        "1234,5" => (',', None),
        "1 234.5" => ('.', Some(' ')),
        "1\u{a0}234.5" => ('.', Some(NBSP)),
        "1 234,5" => (',', Some(' ')),
        "1\u{a0}234,5" => (',', Some(NBSP)),
        "1,234.5" => ('.', Some(',')),
        "1.234,5" => (',', Some('.')),
        _ => return None,
    };
    Some(NumberFormat { decimal, group })
}

/// The format inferred from plain body cells' shown texts (never formula
/// cells' values).
pub fn infer<'a>(plain_cells: impl IntoIterator<Item = &'a str>) -> NumberFormat {
    let evidence: Vec<Evidence> = plain_cells
        .into_iter()
        .filter_map(|text| {
            let text = text.trim();
            match affix(text) {
                Some((bare, _)) => cell_evidence(&bare),
                None => cell_evidence(text),
            }
        })
        .collect();
    let comma = evidence.iter().filter(|e| e.comma).count();
    let point = evidence.iter().filter(|e| e.point).count();
    let decimal = if comma > point { ',' } else { '.' };
    // The first grouping evidence fixes the group; it is dropped when it
    // would equal the decimal separator.
    let group = evidence
        .iter()
        .find_map(|e| e.group)
        .filter(|&g| g != decimal);
    NumberFormat { decimal, group }
}

/// What is written around a number.
#[derive(Clone, Copy)]
enum Affix {
    Percent {
        spaced: bool,
    },
    Money {
        symbol: u8,
        before: bool,
        spaced: bool,
    },
}

/// A text with `%` or a currency taken off: the bare number's text and what
/// stood around it. None when there is neither.
fn affix(text: &str) -> Option<(String, Affix)> {
    // The bare text, and whether one space stood between.
    let unspaced = |text: &str, before: bool| {
        let bare = if before {
            text.strip_prefix([' ', NBSP])
        } else {
            text.strip_suffix([' ', NBSP])
        };
        (bare.unwrap_or(text).to_owned(), bare.is_some())
    };
    let (first, last) = (text.chars().next()?, text.chars().next_back()?);
    if last == '%' {
        let (bare, spaced) = unspaced(&text[..text.len() - 1], false);
        return Some((bare, Affix::Percent { spaced }));
    }
    let (sign, unsigned) = match text.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", text),
    };
    let after = first.is_ascii_digit() || (first == '-' && !last.is_ascii_digit());
    if after == last.is_ascii_digit() {
        return None;
    }
    CURRENCIES.iter().enumerate().find_map(|(symbol, name)| {
        let rest = if after {
            unsigned.strip_suffix(name)
        } else {
            unsigned.strip_prefix(name)
        }?;
        let (bare, spaced) = unspaced(rest, !after);
        let money = Affix::Money {
            symbol: symbol as u8,
            before: !after,
            spaced,
        };
        Some((format!("{sign}{bare}"), money))
    })
}

/// A plain cell's text as a number in `format`, or None when it is not one.
pub fn parse(text: &str, format: &NumberFormat) -> Option<f64> {
    parse_decimals(text, format).map(|(number, _)| number)
}

/// The number and how many decimals it is written with.
fn parse_decimals(text: &str, format: &NumberFormat) -> Option<(f64, u8)> {
    let accepted =
        |c: char| c != format.decimal && (c == ' ' || c == NBSP || Some(c) == format.group);
    let scanned = scan(text, accepted, Some(format.decimal))?;
    let mut number = String::with_capacity(text.len() + 1);
    if scanned.negative {
        number.push('-');
    }
    number.push_str(&scanned.int);
    let mut decimals = 0;
    if let Some((_, digits)) = &scanned.fraction {
        number.push('.');
        number.push_str(digits);
        decimals = u8::try_from(digits.len()).unwrap_or(u8::MAX);
    }
    let value: f64 = number.parse().ok()?;
    if !value.is_finite() {
        return None;
    }
    // `-0` reads as zero.
    Some((if value == 0.0 { 0.0 } else { value }, decimals))
}

/// A plain cell's text as a value: empty, number (also a percentage, an
/// amount of money, a date or a time), boolean, a spreadsheet's error, or text.
pub fn read_plain(text: &str, format: &NumberFormat) -> Value {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Value::Empty;
    }
    if let Some(value) = read_number(trimmed, format) {
        return value;
    }
    if trimmed.eq_ignore_ascii_case("TRUE") {
        Value::Bool(true)
    } else if trimmed.eq_ignore_ascii_case("FALSE") {
        Value::Bool(false)
    } else if let Some(error) = ErrorKind::written(trimmed) {
        Value::Error(error)
    } else {
        Value::Text(trimmed.to_owned())
    }
}

/// A trimmed text as a numeric value, with the look it is written in.
pub fn read_number(text: &str, format: &NumberFormat) -> Option<Value> {
    if let Some(number) = parse(text, format) {
        return Some(Value::Number(number));
    }
    let Some((bare, affix)) = affix(text) else {
        return crate::date::read(text);
    };
    let (number, decimals) = parse_decimals(&bare, format)?;
    Some(match affix {
        Affix::Percent { spaced } => {
            Value::Shown(number / 100.0, Show::Percent { decimals, spaced })
        }
        Affix::Money {
            symbol,
            before,
            spaced,
        } => Value::Shown(
            number,
            Show::Money(Money {
                symbol,
                before,
                spaced,
                decimals,
            }),
        ),
    })
}

/// A number in the look it has, as a cell would hold it: read again it is the
/// same number, but for the decimals a percentage or an amount leaves out.
pub fn format_shown(number: f64, show: Show, format: &NumberFormat) -> Option<String> {
    match show {
        Show::Percent { decimals, spaced } => {
            let text = format_decimals(number * 100.0, decimals, decimals.max(2), format)?;
            Some(format!("{text}{}%", if spaced { " " } else { "" }))
        }
        Show::Money(money) => {
            // Once there are cents, both their digits are written: `$4.50`.
            let cents = round_digits(number, 2).fract() != 0.0;
            let least = money.decimals.max(if cents { 2 } else { 0 });
            let text = format_decimals(number, least, least, format)?;
            let symbol = CURRENCIES[money.symbol as usize % CURRENCIES.len()];
            let space = if money.spaced { " " } else { "" };
            Some(if !money.before {
                format!("{text}{space}{symbol}")
            } else if let Some(text) = text.strip_prefix('-') {
                format!("-{symbol}{space}{text}")
            } else {
                format!("{symbol}{space}{text}")
            })
        }
        Show::Date(_) | Show::DateTime(_) | Show::Time => crate::date::write(number, show),
    }
}

/// The one look of two that are alike, with the more decimals; None when
/// they are not alike.
fn alike(a: Show, b: Show) -> Option<Show> {
    match (a, b) {
        (
            Show::Percent { decimals, spaced },
            Show::Percent {
                decimals: other, ..
            },
        ) => Some(Show::Percent {
            decimals: decimals.max(other),
            spaced,
        }),
        (Show::Money(a), Show::Money(b)) if a.symbol == b.symbol => Some(Show::Money(Money {
            decimals: a.decimals.max(b.decimals),
            ..a
        })),
        (Show::Date(_), Show::Date(_))
        | (Show::DateTime(_), Show::DateTime(_))
        | (Show::Time, Show::Time) => Some(a),
        _ => None,
    }
}

/// The look that the numbers of a list share.
#[derive(Default)]
pub struct Looks {
    look: Option<Show>,
    plain: bool,
    mixed: bool,
}

impl Looks {
    pub fn add(&mut self, show: Option<Show>) {
        match (self.look, show) {
            (_, None) => self.plain = true,
            (None, show) => self.look = show,
            (Some(look), Some(show)) => match alike(look, show) {
                Some(both) => self.look = Some(both),
                None => self.mixed = true,
            },
        }
    }

    /// Plain numbers among amounts of money are money; among percentages or
    /// dates it is not known what they are.
    pub fn shared(&self) -> Option<Show> {
        self.look
            .filter(|look| !self.mixed && (!self.plain || matches!(look, Show::Money(_))))
    }
}

/// The look of a number with its sign turned; a date has none.
pub fn negated(show: Option<Show>) -> Option<Show> {
    show.filter(|show| !matches!(show, Show::Date(_) | Show::DateTime(_)))
}

/// The look of what an operator makes of two numbers.
pub fn combined(op: BinaryOp, left: Option<Show>, right: Option<Show>) -> Option<Show> {
    use Show::{Date, DateTime, Money, Percent, Time};
    match op {
        BinaryOp::Add | BinaryOp::Sub => match (left, right) {
            (Some(Date(_) | DateTime(_)), Some(Date(_) | DateTime(_))) => None,
            (Some(Date(look)), Some(Time)) => Some(DateTime(look)),
            (Some(Date(_) | DateTime(_)), _) => left,
            (_, Some(Date(_) | DateTime(_))) if op == BinaryOp::Add => combined(op, right, left),
            (Some(a), Some(b)) => alike(a, b),
            (Some(Money(_) | Time), None) => left,
            (None, Some(Money(_) | Time)) => right,
            _ => None,
        },
        BinaryOp::Mul => match (left, right) {
            (Some(Money(_)), None | Some(Percent { .. })) => left,
            (None | Some(Percent { .. }), Some(Money(_))) => right,
            _ => None,
        },
        BinaryOp::Div => match (left, right) {
            (Some(Money(_)), None | Some(Percent { .. })) | (Some(Percent { .. }), None) => left,
            _ => None,
        },
        _ => None,
    }
}

/// `number` rounded to `most` decimals and written with `least` at the least.
pub fn format_decimals(number: f64, least: u8, most: u8, format: &NumberFormat) -> Option<String> {
    let mut text = self::format(round_digits(number, i32::from(most)), format)?;
    let decimals = text
        .rsplit_once(format.decimal)
        .map_or(0, |(_, digits)| digits.len());
    if decimals < usize::from(least) {
        if decimals == 0 {
            text.push(format.decimal);
        }
        text.extend(std::iter::repeat_n('0', usize::from(least) - decimals));
    }
    Some(text)
}

/// `number` rendered in `format`; None when it is not finite (also when it
/// is finite but rounds to infinity).
pub fn format(number: f64, format: &NumberFormat) -> Option<String> {
    if !number.is_finite() {
        return None;
    }
    let rounded = round15(number);
    if !rounded.is_finite() {
        return None;
    }
    if rounded == 0.0 {
        return Some("0".to_owned());
    }
    // Display never uses an exponent for f64 and gives the shortest text
    // that reads back as the same double.
    let shown = format!("{}", rounded.abs());
    let (int_part, frac_part) = match shown.split_once('.') {
        Some((int_part, frac_part)) => (int_part, Some(frac_part)),
        None => (shown.as_str(), None),
    };
    let mut out = String::with_capacity(shown.len() + 4);
    if rounded < 0.0 {
        out.push('-');
    }
    match format.group {
        Some(group) => {
            let len = int_part.len();
            for (i, digit) in int_part.chars().enumerate() {
                if i > 0 && (len - i) % 3 == 0 {
                    out.push(group);
                }
                out.push(digit);
            }
        }
        None => out.push_str(int_part),
    }
    if let Some(frac_part) = frac_part {
        out.push(format.decimal);
        out.push_str(frac_part);
    }
    Some(out)
}

/// `number` rounded to 15 significant digits.
pub fn round15(number: f64) -> f64 {
    if !number.is_finite() {
        return number;
    }
    format!("{number:.14e}").parse::<f64>().unwrap_or(number)
}

/// `ROUND(number, digits)`: half away from zero on the 15-significant-digit
/// decimal of `number`; `digits` may be negative.
pub fn round_digits(number: f64, digits: i32) -> f64 {
    if !number.is_finite() {
        return number;
    }
    if number == 0.0 {
        return 0.0;
    }
    let digits = digits.clamp(-308, 308);
    // `d.dddddddddddddd e EXP`: 15 significant digits and a decimal exponent.
    let scientific = format!("{:.14e}", number.abs());
    let Some((mantissa, exponent)) = scientific.split_once('e') else {
        return number;
    };
    let Ok(exponent) = exponent.parse::<i32>() else {
        return number;
    };
    let all_digits: Vec<u8> = mantissa.bytes().filter(u8::is_ascii_digit).collect();
    // Digits kept: those at or above 10^-digits.
    let keep = exponent + digits + 1;
    if keep < 0 {
        return 0.0;
    }
    let keep = keep as usize;
    let kept_len = keep.min(all_digits.len());
    let mut kept = all_digits[..kept_len].to_vec();
    if keep < all_digits.len() && all_digits[keep] >= b'5' {
        increment_digits(&mut kept);
    }
    if kept.is_empty() {
        return 0.0;
    }
    // The last kept digit has exponent `exponent - (kept_len - 1)`, which an
    // increment that carries out of the top digit keeps.
    let scale = exponent - kept_len as i32 + 1;
    let digit_text: String = kept.iter().map(|&b| char::from(b)).collect();
    let magnitude: f64 = format!("{digit_text}e{scale}")
        .parse()
        .unwrap_or(number.abs());
    if number < 0.0 { -magnitude } else { magnitude }
}

/// Parts of a numeric-looking text under one reading of its separators.
#[derive(Debug, Clone, PartialEq)]
struct Scanned {
    negative: bool,
    /// Integer digits, group separators removed.
    int: String,
    /// The group separator, when the integer part has groups.
    group: Option<char>,
    /// Group separators in the integer part.
    separators: usize,
    /// The decimal separator and the fraction digits.
    fraction: Option<(char, String)>,
}

/// What one numeric-looking cell shows for inference.
#[derive(Debug, Default, Clone, Copy)]
struct Evidence {
    comma: bool,
    point: bool,
    group: Option<char>,
}

impl Scanned {
    fn evidence(&self) -> Evidence {
        let space_group = matches!(self.group, Some(' ' | NBSP));
        let mut evidence = Evidence::default();
        if let Some((separator, digits)) = &self.fraction {
            // A fraction of three digits is only evidence next to a space group
            // (`1 250,500`): elsewhere `1,234` is ambiguous.
            let decimal_evidence = digits.len() != 3 || space_group;
            match separator {
                ',' => evidence.comma = decimal_evidence,
                '.' => evidence.point = decimal_evidence,
                _ => {}
            }
        }
        if let Some(group) = self.group {
            // One `,` or `.` group counts only with a fraction after the
            // other separator (`1,234.5`); `1,234` stays ambiguous.
            if space_group || self.separators >= 2 || self.fraction.is_some() {
                evidence.group = Some(group);
            }
        }
        evidence
    }
}

/// The evidence of a cell that looks numeric. None when it does not look
/// numeric. A text with two readings (`1,234`) gives no evidence.
fn cell_evidence(text: &str) -> Option<Evidence> {
    let mut readings = Vec::new();
    for decimal in [None, Some(','), Some('.')] {
        let is_group = |c: char| matches!(c, ' ' | NBSP | ',' | '.') && Some(c) != decimal;
        if let Some(reading) = scan(text, is_group, decimal) {
            // Without a fraction, the decimal separator does not change the reading.
            if decimal.is_none() || reading.fraction.is_some() {
                readings.push(reading);
            }
        }
    }
    match readings.as_slice() {
        [] => None,
        [reading] => Some(reading.evidence()),
        _ => Some(Evidence::default()),
    }
}

/// Splits `text` into sign, integer digits with groups, and an optional
/// fraction after `decimal`. Groups are runs of digits separated by one
/// kind of character accepted by `is_group`: the first run has 1 to 3
/// digits, every later run exactly 3. None when the text has another shape.
fn scan(text: &str, is_group: impl Fn(char) -> bool, decimal: Option<char>) -> Option<Scanned> {
    let (negative, body) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let (int_text, fraction) = match decimal {
        Some(separator) => match body.split_once(separator) {
            Some((int_text, digits)) => (int_text, Some((separator, digits))),
            None => (body, None),
        },
        None => (body, None),
    };
    if let Some((_, digits)) = fraction
        && (digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let mut int = String::new();
    let mut group: Option<char> = None;
    let mut separators = 0usize;
    let mut run = 0usize;
    for c in int_text.chars() {
        if c.is_ascii_digit() {
            int.push(c);
            run += 1;
        } else if is_group(c) && (group.is_none() || group == Some(c)) {
            let run_ok = if separators == 0 {
                (1..=3).contains(&run)
            } else {
                run == 3
            };
            if !run_ok {
                return None;
            }
            group = Some(c);
            separators += 1;
            run = 0;
        } else {
            return None;
        }
    }
    if run == 0 || (separators > 0 && run != 3) {
        return None;
    }
    Some(Scanned {
        negative,
        int,
        group,
        separators,
        fraction: fraction.map(|(separator, digits)| (separator, digits.to_owned())),
    })
}

/// Adds one to a digit string in place; a carry out of the top digit
/// inserts a leading `1`.
fn increment_digits(digits: &mut Vec<u8>) {
    for digit in digits.iter_mut().rev() {
        if *digit == b'9' {
            *digit = b'0';
        } else {
            *digit += 1;
            return;
        }
    }
    digits.insert(0, b'1');
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(test)]
    use proptest::prelude::*;

    const DOT: NumberFormat = NumberFormat {
        decimal: '.',
        group: None,
    };
    const CZ: NumberFormat = NumberFormat {
        decimal: ',',
        group: Some(' '),
    };
    const CZ_NBSP: NumberFormat = NumberFormat {
        decimal: ',',
        group: Some(NBSP),
    };

    fn all_formats() -> [NumberFormat; 8] {
        [
            DOT,
            NumberFormat {
                decimal: ',',
                group: None,
            },
            NumberFormat {
                decimal: '.',
                group: Some(' '),
            },
            CZ,
            NumberFormat {
                decimal: '.',
                group: Some(NBSP),
            },
            CZ_NBSP,
            NumberFormat {
                decimal: '.',
                group: Some(','),
            },
            NumberFormat {
                decimal: ',',
                group: Some('.'),
            },
        ]
    }

    #[test]
    fn override_accepts_the_six_samples() {
        assert_eq!(parse_override("numbers: 1234.5"), Some(DOT));
        assert_eq!(
            parse_override("numbers: 1234,5"),
            Some(NumberFormat {
                decimal: ',',
                group: None
            })
        );
        assert_eq!(
            parse_override("numbers: 1 234.5"),
            Some(NumberFormat {
                decimal: '.',
                group: Some(' ')
            })
        );
        assert_eq!(parse_override("numbers: 1 234,5"), Some(CZ));
        assert_eq!(
            parse_override("numbers: 1,234.5"),
            Some(NumberFormat {
                decimal: '.',
                group: Some(',')
            })
        );
        assert_eq!(
            parse_override("numbers: 1.234,5"),
            Some(NumberFormat {
                decimal: ',',
                group: Some('.')
            })
        );
    }

    #[test]
    fn override_nbsp_sample_selects_nbsp() {
        assert_eq!(parse_override("numbers: 1\u{a0}234,5"), Some(CZ_NBSP));
        assert_eq!(
            parse_override("numbers: 1\u{a0}234.5"),
            Some(NumberFormat {
                decimal: '.',
                group: Some(NBSP)
            })
        );
    }

    #[test]
    fn override_allows_outer_and_keyword_spacing() {
        assert_eq!(parse_override(" numbers: 1 234,5 "), Some(CZ));
        assert_eq!(
            parse_override("numbers:1234,5"),
            Some(NumberFormat {
                decimal: ',',
                group: None
            })
        );
        assert_eq!(parse_override("numbers:   1234.5"), Some(DOT));
    }

    #[test]
    fn override_rejects_anything_else() {
        for comment in [
            "",
            "numbers:",
            "numbers: ",
            "number: 1234.5",
            "Numbers: 1234.5",
            "numbers: 1234",
            "numbers: 1.5",
            "numbers: 1 234.56",
            "numbers: 1,234",
            "numbers: 1234.5 extra",
            "numbers: 1 234 567,5",
            "numbers: 1234,5,",
            "numbers: 1 234;5",
            "1234.5",
        ] {
            assert_eq!(parse_override(comment), None, "{comment:?}");
        }
    }

    #[test]
    fn infer_defaults_without_evidence() {
        assert_eq!(infer([]), DOT);
        assert_eq!(
            infer(["abc", "", "TRUE", "5 %", "12 Kč", "1,2,3", "1.5 kg"]),
            DOT
        );
        assert_eq!(infer(["1,234"]), DOT);
    }

    #[test]
    fn infer_czech_cells() {
        assert_eq!(infer(["22 140", "22 140,5", "1 250,75", "2,5"]), CZ);
        // The first grouped cell decides the group: here a no-break space.
        assert_eq!(infer(["1\u{a0}250,75", "22 140"]), CZ_NBSP);
    }

    #[test]
    fn infer_decimal_comma_wins_over_point() {
        assert_eq!(
            infer(["2,5", "1,5", "2.5"]),
            NumberFormat {
                decimal: ',',
                group: None
            }
        );
    }

    #[test]
    fn infer_tie_goes_to_point() {
        assert_eq!(infer(["2,5", "2.5"]), DOT);
    }

    #[test]
    fn infer_ambiguous_three_digits_is_no_evidence() {
        assert_eq!(infer(["1,234", "1.5"]), DOT);
        assert_eq!(
            infer(["1,234", "2,5"]),
            NumberFormat {
                decimal: ',',
                group: None
            }
        );
        assert_eq!(
            infer(["1.234", "2,5"]),
            NumberFormat {
                decimal: ',',
                group: None
            }
        );
    }

    #[test]
    fn infer_comma_group_evidence() {
        assert_eq!(
            infer(["1,234,567", "2.5"]),
            NumberFormat {
                decimal: '.',
                group: Some(',')
            }
        );
        assert_eq!(
            infer(["1,234.5"]),
            NumberFormat {
                decimal: '.',
                group: Some(',')
            }
        );
    }

    #[test]
    fn infer_point_group_evidence() {
        assert_eq!(
            infer(["1.234.567", "2,5"]),
            NumberFormat {
                decimal: ',',
                group: Some('.')
            }
        );
        assert_eq!(
            infer(["1.234,5"]),
            NumberFormat {
                decimal: ',',
                group: Some('.')
            }
        );
    }

    #[test]
    fn infer_group_never_equals_decimal() {
        // Point wins two to one; the `.` group would be the decimal, so none.
        assert_eq!(infer(["1.234.567", "2.5", "3.5"]), DOT);
    }

    #[test]
    fn infer_space_group_with_three_digit_comma_fraction_is_comma_evidence() {
        assert_eq!(infer(["1 250,500"]), CZ);
    }

    #[test]
    fn infer_negative_cells_count() {
        assert_eq!(
            infer(["-2,5"]),
            NumberFormat {
                decimal: ',',
                group: None
            }
        );
    }

    #[test]
    fn parse_space_groups_are_always_accepted() {
        assert_eq!(parse("22 140", &DOT), Some(22140.0));
        assert_eq!(parse("22\u{a0}140", &DOT), Some(22140.0));
        assert_eq!(parse("22 140,5", &CZ), Some(22140.5));
        assert_eq!(parse("1 250,75", &CZ_NBSP), Some(1250.75));
        // A space group also accepts NBSP, and the reverse.
        assert_eq!(parse("1\u{a0}250,75", &CZ), Some(1250.75));
        assert_eq!(parse("1 250,75", &CZ_NBSP), Some(1250.75));
    }

    #[test]
    fn parse_only_the_format_group() {
        assert_eq!(
            parse(
                "1,234.5",
                &NumberFormat {
                    decimal: '.',
                    group: Some(',')
                }
            ),
            Some(1234.5)
        );
        assert_eq!(parse("1,234.5", &DOT), None);
        assert_eq!(
            parse(
                "1.234,5",
                &NumberFormat {
                    decimal: ',',
                    group: Some('.')
                }
            ),
            Some(1234.5)
        );
        assert_eq!(
            parse(
                "1.234",
                &NumberFormat {
                    decimal: ',',
                    group: Some('.')
                }
            ),
            Some(1234.0)
        );
        assert_eq!(parse("1.234", &DOT), Some(1.234));
        assert_eq!(parse("1,234", &CZ), Some(1.234));
        assert_eq!(
            parse(
                "1,234",
                &NumberFormat {
                    decimal: '.',
                    group: Some(',')
                }
            ),
            Some(1234.0)
        );
    }

    #[test]
    fn parse_decimal_separator_must_match_the_format() {
        assert_eq!(parse("1.5", &CZ), None);
        assert_eq!(parse("2,5", &DOT), None);
        assert_eq!(
            parse(
                "2,5",
                &NumberFormat {
                    decimal: ',',
                    group: None
                }
            ),
            Some(2.5)
        );
        assert_eq!(
            parse(
                "1234,567",
                &NumberFormat {
                    decimal: ',',
                    group: None
                }
            ),
            Some(1234.567)
        );
    }

    #[test]
    fn parse_group_shapes() {
        assert_eq!(parse("-1 234", &CZ), Some(-1234.0));
        assert_eq!(parse("1 234 567", &DOT), Some(1234567.0));
        assert_eq!(parse("12 345", &DOT), Some(12345.0));
        assert_eq!(parse("1234", &DOT), Some(1234.0));
        assert_eq!(parse("1 2345", &DOT), None);
        assert_eq!(parse("12 34", &DOT), None);
        assert_eq!(parse("1 234 56", &DOT), None);
        assert_eq!(parse("1  234", &DOT), None);
        assert_eq!(parse("1 234\u{a0}567", &DOT), None);
        assert_eq!(parse("1234 567", &DOT), None);
    }

    #[test]
    fn parse_zero_is_positive() {
        let zero = parse("-0", &DOT).expect("number");
        assert_eq!(zero, 0.0);
        assert!(zero.is_sign_positive());
        assert!(parse("-0,0", &CZ).expect("number").is_sign_positive());
    }

    #[test]
    fn parse_rejects_other_text() {
        for text in [
            "", "-", "+5", "1e5", "1E5", "5 %", "12 Kč", ".5", "5.", "5,", ",5", "-,5", " 5", "5 ",
            "NaN", "inf", "1..5", "1,,5", "1 ,234", "٣", "1e400", "0x1F", "--5",
        ] {
            assert_eq!(parse(text, &DOT), None, "{text:?}");
            assert_eq!(parse(text, &CZ), None, "{text:?}");
        }
    }

    #[test]
    fn parse_rejects_non_finite_results() {
        let long = format!("1{}", "0".repeat(400));
        assert_eq!(parse(&long, &DOT), None);
    }

    #[test]
    fn read_plain_kinds() {
        assert_eq!(read_plain("", &CZ), Value::Empty);
        assert_eq!(read_plain("   ", &CZ), Value::Empty);
        assert_eq!(read_plain("\u{a0}", &CZ), Value::Empty);
        assert_eq!(read_plain("22 140,5", &CZ), Value::Number(22140.5));
        assert_eq!(read_plain("  2,5  ", &CZ), Value::Number(2.5));
        assert_eq!(read_plain("TRUE", &DOT), Value::Bool(true));
        assert_eq!(read_plain("true", &DOT), Value::Bool(true));
        assert_eq!(read_plain("False", &DOT), Value::Bool(false));
        assert_eq!(read_plain("**5**", &DOT), Value::Text("**5**".to_owned()));
        assert_eq!(read_plain("  hi  ", &DOT), Value::Text("hi".to_owned()));
        assert_eq!(read_plain("#REF!", &DOT), Value::Error(ErrorKind::Ref));
        assert_eq!(read_plain("#ref", &DOT), Value::Text("#ref".to_owned()));
        assert_eq!(read_plain("1.5", &CZ), Value::Text("1.5".to_owned()));
        assert_eq!(read_plain("5 %", &CZ).as_number(), Some(0.05));
        assert_eq!(read_plain("1 250,50 Kč", &CZ).as_number(), Some(1250.5));
        assert_eq!(read_plain("-$4.50", &DOT).as_number(), Some(-4.5));
        assert_eq!(read_plain("25.12.2026", &CZ).as_number(), Some(46_381.0));
        // Which of the two is the month is not known.
        assert_eq!(
            read_plain("12/25/2026", &DOT),
            Value::Text("12/25/2026".to_owned())
        );
    }

    #[test]
    fn format_czech_examples() {
        assert_eq!(format(22140.5, &CZ).as_deref(), Some("22 140,5"));
        assert_eq!(format(22140.5, &CZ_NBSP).as_deref(), Some("22\u{a0}140,5"));
        assert_eq!(format(-1250.75, &CZ).as_deref(), Some("-1 250,75"));
        assert_eq!(format(2.5, &CZ).as_deref(), Some("2,5"));
        assert_eq!(format(0.1, &CZ).as_deref(), Some("0,1"));
    }

    #[test]
    fn format_float_noise_is_rounded_away() {
        let cz = NumberFormat {
            decimal: ',',
            group: Some(' '),
        };
        assert_eq!(format(-0.1 + 0.2, &cz).as_deref(), Some("0,1"));
        assert_eq!(format(0.1 + 0.2, &cz).as_deref(), Some("0,3"));
        assert_eq!(format(999.9999999999999, &DOT).as_deref(), Some("1000"));
    }

    #[test]
    fn format_large_and_tiny() {
        assert_eq!(
            format(
                1e21,
                &NumberFormat {
                    decimal: ',',
                    group: Some(' ')
                }
            )
            .as_deref(),
            Some("1 000 000 000 000 000 000 000")
        );
        assert_eq!(
            format(1e-20, &DOT).as_deref(),
            Some("0.00000000000000000001")
        );
        assert_eq!(
            format(-1e-20, &DOT).as_deref(),
            Some("-0.00000000000000000001")
        );
    }

    #[test]
    fn format_zero_and_signs() {
        assert_eq!(format(0.0, &CZ).as_deref(), Some("0"));
        assert_eq!(format(-0.0, &CZ).as_deref(), Some("0"));
        // round15 keeps tiny values; only exact zero renders as "0".
        assert_eq!(
            format(-0.0000000000000001, &CZ).as_deref(),
            Some("-0,0000000000000001")
        );
        assert_eq!(format(-2.0, &DOT).as_deref(), Some("-2"));
    }

    #[test]
    fn format_group_and_decimal_chars() {
        assert_eq!(format(1234.5, &DOT).as_deref(), Some("1234.5"));
        assert_eq!(
            format(
                1234.5,
                &NumberFormat {
                    decimal: '.',
                    group: Some(',')
                }
            )
            .as_deref(),
            Some("1,234.5")
        );
        assert_eq!(
            format(
                1234.5,
                &NumberFormat {
                    decimal: ',',
                    group: Some('.')
                }
            )
            .as_deref(),
            Some("1.234,5")
        );
        assert_eq!(
            format(
                1234567.0,
                &NumberFormat {
                    decimal: '.',
                    group: Some(NBSP)
                }
            )
            .as_deref(),
            Some("1\u{a0}234\u{a0}567")
        );
    }

    #[test]
    fn format_non_finite_is_none() {
        for x in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX] {
            assert_eq!(format(x, &CZ), None, "{x:?}");
        }
    }

    #[test]
    fn round15_rounds_float_noise() {
        assert_eq!(round15(0.1 + 0.2), 0.3);
        assert_eq!(round15(1.0 / 3.0), 0.333_333_333_333_333);
        assert_eq!(round15(-0.0).to_bits(), 0.0f64.to_bits() | (1 << 63));
        assert!(round15(f64::NAN).is_nan());
        assert_eq!(round15(f64::INFINITY), f64::INFINITY);
    }

    #[test]
    fn round_digits_spec_examples() {
        assert_eq!(round_digits(1.005, 2), 1.01);
        assert_eq!(round_digits(1250.0, -2), 1300.0);
        assert_eq!(round_digits(-2.5, 0), -3.0);
        assert_eq!(round_digits(2.345, 2), 2.35);
        assert_eq!(round_digits(0.285, 2), 0.29);
    }

    #[test]
    fn round_digits_half_away_and_carry() {
        assert_eq!(round_digits(0.5, 0), 1.0);
        assert_eq!(round_digits(-0.5, 0), -1.0);
        assert_eq!(round_digits(9.5, 0), 10.0);
        assert_eq!(round_digits(999.5, 0), 1000.0);
        assert_eq!(round_digits(1.23456789, 3), 1.235);
        assert_eq!(round_digits(5.0, -1), 10.0);
        assert_eq!(round_digits(4.9, -1), 0.0);
        assert_eq!(round_digits(1e300, -300), 1e300);
    }

    #[test]
    fn round_digits_zero_sign_and_bounds() {
        assert!(round_digits(-0.4, 0).is_sign_positive());
        assert_eq!(round_digits(-0.4, 0), 0.0);
        assert_eq!(round_digits(0.0, 5), 0.0);
        assert_eq!(round_digits(1.5, 500), 1.5);
        assert_eq!(round_digits(1.5, -500), 0.0);
        assert_eq!(round_digits(f64::INFINITY, 2), f64::INFINITY);
        assert!(round_digits(f64::NAN, 2).is_nan());
    }

    #[test]
    fn parse_and_format_round_trip_examples() {
        for text in ["22 140,5", "-0,1", "1 000 000 000 000 000 000 000"] {
            let value = parse(text, &CZ).expect("number");
            assert_eq!(format(value, &CZ).as_deref(), Some(text));
        }
    }

    fn zero_as_positive(x: f64) -> f64 {
        if x == 0.0 { 0.0 } else { x }
    }

    proptest! {
        #[test]
        fn format_parse_round_trip(x in any::<f64>().prop_filter("finite", |x| x.is_finite())) {
            for nf in all_formats() {
                let text = format(x, &nf);
                prop_assume!(text.is_some());
                let text = text.unwrap_or_default();
                let back = parse(&text, &nf);
                prop_assert_eq!(back.map(zero_as_positive), Some(zero_as_positive(round15(x))));
                prop_assert_eq!(back.and_then(|v| format(v, &nf)), Some(text));
            }
        }

        #[test]
        fn parse_and_read_plain_never_panic(text in ".*") {
            for nf in all_formats() {
                let _ = parse(&text, &nf);
                let _ = read_plain(&text, &nf);
            }
        }

        #[test]
        fn parse_and_read_plain_never_panic_on_numeric_alphabet(text in "[0-9 ,.\u{a0}-]{0,20}") {
            for nf in all_formats() {
                let _ = parse(&text, &nf);
                let _ = read_plain(&text, &nf);
            }
            let _ = infer([text.as_str()]);
        }

        #[test]
        fn round_digits_never_panics(x in any::<f64>(), digits in -400i32..400) {
            let _ = round_digits(x, digits);
        }
    }
}
