//! Texts: parts of them, finding, and turning into numbers and back.

use crate::ast::Expr;
use crate::criteria::Pattern;
use crate::eval::{Evaluation, Outcome, to_bool};
use crate::maths::or;
use crate::number::{self, NumberFormat};
use crate::stats::made;
use crate::value::{ErrorKind, Show, Value};

/// The longest text a cell may hold in a spreadsheet.
const LONGEST: usize = 32_767;

fn text(text: impl Into<String>) -> Outcome<Value> {
    let text = text.into();
    if text.len() > LONGEST && text.chars().count() > LONGEST {
        return Err(ErrorKind::Value);
    }
    Ok(Value::Text(text))
}

fn of(at: &Evaluation<'_>, values: &[Value], place: usize) -> Outcome<String> {
    at.text(&values[place])
}

/// A count of letters: whole, and none is below 0.
fn count(at: &Evaluation<'_>, values: &[Value], place: usize, default: f64) -> Outcome<usize> {
    let count = or(at, values, place, default)?.trunc();
    if count < 0.0 {
        return Err(ErrorKind::Value);
    }
    Ok(count.min(1e9) as usize)
}

pub(crate) fn concat(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let mut out = String::new();
    at.each(args, |value, _| {
        out.push_str(&at.text(&value)?);
        Ok(())
    })?;
    text(out)
}

pub(crate) fn textjoin(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let between = at.text(&at.value(&args[0])?)?;
    let skip = to_bool(&at.value(&args[1])?)?;
    let mut parts = Vec::new();
    at.each(&args[2..], |value, _| {
        let part = at.text(&value)?;
        if !(skip && part.is_empty()) {
            parts.push(part);
        }
        Ok(())
    })?;
    text(parts.join(&between))
}

pub(crate) fn len(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    Ok(Value::Number(of(at, values, 0)?.chars().count() as f64))
}

pub(crate) fn left(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let count = count(at, values, 1, 1.0)?;
    text(of(at, values, 0)?.chars().take(count).collect::<String>())
}

pub(crate) fn right(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let count = count(at, values, 1, 1.0)?;
    let whole = of(at, values, 0)?;
    let skip = whole.chars().count().saturating_sub(count);
    text(whole.chars().skip(skip).collect::<String>())
}

pub(crate) fn mid(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (start, count) = (count(at, values, 1, 1.0)?, count(at, values, 2, 0.0)?);
    if start == 0 {
        return Err(ErrorKind::Value);
    }
    let whole = of(at, values, 0)?;
    text(
        whole
            .chars()
            .skip(start - 1)
            .take(count)
            .collect::<String>(),
    )
}

pub(crate) fn trim(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let whole = of(at, values, 0)?;
    let words: Vec<&str> = whole.split(' ').filter(|word| !word.is_empty()).collect();
    text(words.join(" "))
}

pub(crate) fn clean(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let whole = of(at, values, 0)?;
    text(whole.chars().filter(|c| *c >= ' ').collect::<String>())
}

pub(crate) fn upper(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    text(of(at, values, 0)?.to_uppercase())
}

pub(crate) fn lower(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    text(of(at, values, 0)?.to_lowercase())
}

pub(crate) fn proper(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let mut out = String::new();
    let mut inside = false;
    for letter in of(at, values, 0)?.chars() {
        if inside {
            out.extend(letter.to_lowercase());
        } else {
            out.extend(letter.to_uppercase());
        }
        inside = letter.is_alphabetic();
    }
    text(out)
}

pub(crate) fn exact(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    Ok(Value::Bool(of(at, values, 0)? == of(at, values, 1)?))
}

/// Where a text starts in another, from 1; `found` looks from a letter on.
fn position(
    at: &Evaluation<'_>,
    values: &[Value],
    found: impl Fn(&str, &str, usize) -> Option<usize>,
) -> Outcome<Value> {
    let (wanted, whole) = (of(at, values, 0)?, of(at, values, 1)?);
    let start = count(at, values, 2, 1.0)?;
    if start == 0 || start > whole.chars().count() + 1 {
        return Err(ErrorKind::Value);
    }
    found(&wanted, &whole, start - 1)
        .map(|place| Value::Number(place as f64 + 1.0))
        .ok_or(ErrorKind::Value)
}

pub(crate) fn find(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    position(at, values, |wanted, whole, from| {
        let skipped: usize = whole.chars().take(from).map(char::len_utf8).sum();
        let place = whole[skipped..].find(wanted)?;
        Some(from + whole[skipped..][..place].chars().count())
    })
}

pub(crate) fn search(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    position(at, values, |wanted, whole, from| {
        Pattern::new(wanted).find(whole, from)
    })
}

pub(crate) fn substitute(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let whole = of(at, values, 0)?;
    let (old, new) = (of(at, values, 1)?, of(at, values, 2)?);
    let nth = match values.get(3) {
        None => None,
        Some(_) => match count(at, values, 3, 1.0)? {
            0 => return Err(ErrorKind::Value),
            nth => Some(nth),
        },
    };
    if old.is_empty() {
        return text(whole);
    }
    match nth {
        None => {
            // Counted before it is built: a long text put in often is refused.
            let times = whole.matches(old.as_str()).count();
            if times.saturating_mul(new.chars().count()) > LONGEST {
                return Err(ErrorKind::Value);
            }
            text(whole.replace(&old, &new))
        }
        Some(nth) => match whole.match_indices(old.as_str()).nth(nth - 1) {
            Some((place, _)) => {
                let after = &whole[place + old.len()..];
                text(format!("{}{new}{after}", &whole[..place]))
            }
            None => text(whole),
        },
    }
}

pub(crate) fn replace(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let whole = of(at, values, 0)?;
    let (start, taken) = (count(at, values, 1, 1.0)?, count(at, values, 2, 0.0)?);
    if start == 0 {
        return Err(ErrorKind::Value);
    }
    let before: String = whole.chars().take(start - 1).collect();
    let after: String = whole.chars().skip(start - 1).skip(taken).collect();
    text(before + &of(at, values, 3)? + &after)
}

pub(crate) fn rept(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (part, times) = (of(at, values, 0)?, count(at, values, 1, 0.0)?);
    if part.chars().count().saturating_mul(times) > LONGEST {
        return Err(ErrorKind::Value);
    }
    text(part.repeat(times))
}

/// What a text says as a number; a number stays one, with its look.
pub(crate) fn value(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    match &values[0] {
        Value::Bool(_) => Err(ErrorKind::Value),
        Value::Text(text) => number::read_number(text.trim(), at.format()).ok_or(ErrorKind::Value),
        Value::Empty => Ok(Value::Number(0.0)),
        number => Ok(number.clone()),
    }
}

pub(crate) fn numbervalue(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let mark = |place: usize, default: char| -> Outcome<char> {
        match values.get(place) {
            Some(value) => at.text(value)?.chars().next().ok_or(ErrorKind::Value),
            None => Ok(default),
        }
    };
    let decimal = mark(1, at.format().decimal)?;
    let group = mark(2, if decimal == ',' { '.' } else { ',' })?;
    let bare: String = of(at, values, 0)?
        .chars()
        .filter(|c| !c.is_whitespace() && *c != group)
        .map(|c| if c == decimal { '.' } else { c })
        .collect();
    let digits = bare.trim_end_matches('%');
    if digits.is_empty() {
        return Ok(Value::Number(0.0));
    }
    let number = number::parse(digits, &NumberFormat::default()).ok_or(ErrorKind::Value)?;
    made(
        number / libm::pow(100.0, (bare.len() - digits.len()) as f64),
        None,
    )
}

pub(crate) fn as_text(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let code = of(at, values, 1)?;
    text(crate::text_format::text(&values[0], &code, at.format()).ok_or(ErrorKind::Value)?)
}

pub(crate) fn fixed(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = at.to_number(&values[0])?;
    let digits = or(at, values, 1, 2.0)?.trunc().clamp(-127.0, 127.0) as i32;
    let mut format = *at.format();
    if values.get(2).map_or(Ok(false), to_bool)? {
        format.group = None;
    } else if format.group.is_none() {
        format.group = Some(if format.decimal == ',' { ' ' } else { ',' });
    }
    let places = digits.max(0) as u8;
    let rounded = number::round_digits(number, digits);
    text(number::format_decimals(rounded, places, places, &format).ok_or(ErrorKind::Value)?)
}

/// What Windows writes for the numbers 128 to 159, as `CHAR` has them.
const WINDOWS: &str = "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8d}Ž\u{8f}\u{90}‘’“”•–—˜™š›œ\u{9d}žŸ";

pub(crate) fn char_(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let code = at.to_number(&values[0])?.trunc();
    if !(1.0..=255.0).contains(&code) {
        return Err(ErrorKind::Value);
    }
    let code = code as u8;
    let letter = match code {
        128..=159 => WINDOWS.chars().nth(usize::from(code) - 128),
        code => Some(char::from(code)),
    };
    text(letter.ok_or(ErrorKind::Value)?.to_string())
}

pub(crate) fn code(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let letter = of(at, values, 0)?.chars().next().ok_or(ErrorKind::Value)?;
    let code = match WINDOWS.chars().position(|known| known == letter) {
        Some(place) => place as u32 + 128,
        None if u32::from(letter) < 256 => u32::from(letter),
        None => u32::from('?'),
    };
    Ok(Value::Number(f64::from(code)))
}

pub(crate) fn unichar(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let code = at.to_number(&values[0])?.trunc();
    if !(1.0..=1_114_111.0).contains(&code) {
        return Err(ErrorKind::Value);
    }
    text(
        char::from_u32(code as u32)
            .ok_or(ErrorKind::NotAvailable)?
            .to_string(),
    )
}

pub(crate) fn unicode(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let letter = of(at, values, 0)?.chars().next().ok_or(ErrorKind::Value)?;
    Ok(Value::Number(f64::from(u32::from(letter))))
}

/// The text of a text, nothing of anything else.
pub(crate) fn t(_: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    Ok(match &values[0] {
        Value::Text(text) => Value::Text(text.clone()),
        _ => Value::Text(String::new()),
    })
}

pub(crate) fn n(_: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    Ok(match &values[0] {
        Value::Number(number) | Value::Shown(number, _) => Value::Number(*number),
        Value::Bool(value) => Value::Number(f64::from(u8::from(*value))),
        _ => Value::Number(0.0),
    })
}

/// The text before or after the nth place of another, from the end when the
/// number is negative.
fn beside(at: &Evaluation<'_>, values: &[Value], before: bool) -> Outcome<Value> {
    let (whole, mark) = (of(at, values, 0)?, of(at, values, 1)?);
    let nth = or(at, values, 2, 1.0)?.trunc();
    if nth == 0.0 {
        return Err(ErrorKind::Value);
    }
    if mark.is_empty() {
        let at_start = nth > 0.0;
        return text(if at_start == before {
            String::new()
        } else {
            whole
        });
    }
    let skip = nth.abs().min(1e9) as usize - 1;
    let place = if nth > 0.0 {
        whole.match_indices(mark.as_str()).nth(skip)
    } else {
        whole.rmatch_indices(mark.as_str()).nth(skip)
    };
    let (place, _) = place.ok_or(ErrorKind::NotAvailable)?;
    text(if before {
        &whole[..place]
    } else {
        &whole[place + mark.len()..]
    })
}

pub(crate) fn textbefore(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    beside(at, values, true)
}

pub(crate) fn textafter(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    beside(at, values, false)
}

/// A date's day or a time's part of one, from a text.
pub(crate) fn datevalue(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    match value(at, values)? {
        Value::Shown(number, Show::Date(look) | Show::DateTime(look)) => {
            Ok(Value::Shown(number.floor(), Show::Date(look)))
        }
        _ => Err(ErrorKind::Value),
    }
}

pub(crate) fn timevalue(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    match value(at, values)? {
        Value::Shown(number, Show::Date(_) | Show::DateTime(_) | Show::Time) => {
            Ok(Value::Shown(number - number.floor(), Show::Time))
        }
        _ => Err(ErrorKind::Value),
    }
}
