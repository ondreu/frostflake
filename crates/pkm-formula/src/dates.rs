//! Days, times and what lies between them.

use crate::ast::Expr;
use crate::date::{LAST, civil, seconds, serial, weekday as day_of_week};
use crate::eval::{Evaluation, Outcome};
use crate::maths::or;
use crate::value::{ErrorKind, Show, Value};

/// A day in the look the sheet writes its days in.
fn day(at: &Evaluation<'_>, number: f64) -> Outcome<Value> {
    if !(0.0..=LAST).contains(&number) {
        return Err(ErrorKind::Num);
    }
    Ok(Value::Shown(number, Show::Date(at.date_look())))
}

/// The day an argument stands for, without its time.
fn whole(at: &Evaluation<'_>, value: &Value) -> Outcome<f64> {
    let number = at.to_number(value)?.floor();
    if (0.0..=LAST).contains(&number) {
        Ok(number)
    } else {
        Err(ErrorKind::Num)
    }
}

/// The look of a day worked out from another.
fn like(at: &Evaluation<'_>, from: &Value, number: f64) -> Outcome<Value> {
    match (day(at, number)?, from.show()) {
        (Value::Shown(number, _), Some(Show::Date(look) | Show::DateTime(look))) => {
            Ok(Value::Shown(number, Show::Date(look)))
        }
        (value, _) => Ok(value),
    }
}

pub(crate) fn today(at: &Evaluation<'_>, _: &[Expr]) -> Outcome<Value> {
    day(at, crate::now().ok_or(ErrorKind::NotAvailable)?.floor())
}

pub(crate) fn now(at: &Evaluation<'_>, _: &[Expr]) -> Outcome<Value> {
    let now = crate::now().ok_or(ErrorKind::NotAvailable)?;
    Ok(Value::Shown(now, Show::DateTime(at.date_look())))
}

/// A number small enough to count days, months or years with.
fn counted(number: f64) -> Outcome<i64> {
    let number = number.floor();
    if number.abs() < 1e7 {
        Ok(number as i64)
    } else {
        Err(ErrorKind::Num)
    }
}

pub(crate) fn date(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let part = |place: usize| counted(at.to_number(&values[place])?);
    let (year, month, number) = (part(0)?, part(1)?, part(2)?);
    // As a spreadsheet has it, the year 26 is 1926.
    let year = if (0..1900).contains(&year) {
        year + 1900
    } else {
        year
    };
    day(at, serial(year, month, 1) + number as f64 - 1.0)
}

pub(crate) fn time(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let part = |place: usize| counted(at.to_number(&values[place])?);
    let total = part(0)? * 3_600 + part(1)? * 60 + part(2)?;
    if total < 0 {
        return Err(ErrorKind::Num);
    }
    Ok(Value::Shown((total % 86_400) as f64 / 86_400.0, Show::Time))
}

fn calendar(
    at: &Evaluation<'_>,
    values: &[Value],
    part: fn((i64, u32, u32)) -> i64,
) -> Outcome<Value> {
    let parts = civil(whole(at, &values[0])?).ok_or(ErrorKind::Num)?;
    Ok(Value::Number(part(parts) as f64))
}

pub(crate) fn year(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    calendar(at, values, |(year, _, _)| year)
}

pub(crate) fn month(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    calendar(at, values, |(_, month, _)| i64::from(month))
}

pub(crate) fn day_(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    calendar(at, values, |(_, _, day)| i64::from(day))
}

fn clock(at: &Evaluation<'_>, values: &[Value], part: fn(i64) -> i64) -> Outcome<Value> {
    let number = at.to_number(&values[0])?;
    if number < 0.0 {
        return Err(ErrorKind::Num);
    }
    Ok(Value::Number(part(seconds(number) % 86_400) as f64))
}

pub(crate) fn hour(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    clock(at, values, |seconds| seconds / 3_600)
}

pub(crate) fn minute(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    clock(at, values, |seconds| seconds / 60 % 60)
}

pub(crate) fn second(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    clock(at, values, |seconds| seconds % 60)
}

/// The day a week begins with, 0 for Sunday, for the numbers `WEEKDAY` and
/// `WEEKNUM` share.
fn first_day(kind: f64) -> Option<i64> {
    match kind as i64 {
        1 | 17 => Some(0),
        2 | 11 => Some(1),
        kind @ 12..=16 => Some(kind - 10),
        _ => None,
    }
}

pub(crate) fn weekday(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let day = day_of_week(whole(at, &values[0])?);
    let kind = or(at, values, 1, 1.0)?.trunc();
    let number = if kind == 3.0 {
        (day - 1).rem_euclid(7)
    } else {
        let first = first_day(kind).ok_or(ErrorKind::Num)?;
        (day - first).rem_euclid(7) + 1
    };
    Ok(Value::Number(number as f64))
}

fn iso_week(day: f64) -> Outcome<f64> {
    // The week belongs to the year its Thursday is in.
    let thursday = day - (day_of_week(day) - 1).rem_euclid(7) as f64 + 3.0;
    let (year, _, _) = civil(thursday).ok_or(ErrorKind::Num)?;
    Ok(((thursday - serial(year, 1, 1)) / 7.0).floor() + 1.0)
}

pub(crate) fn weeknum(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let day = whole(at, &values[0])?;
    let kind = or(at, values, 1, 1.0)?.trunc();
    if kind == 21.0 {
        return iso_week(day).map(Value::Number);
    }
    let first = first_day(kind).ok_or(ErrorKind::Num)?;
    let (year, _, _) = civil(day).ok_or(ErrorKind::Num)?;
    let january = serial(year, 1, 1);
    let before = (day_of_week(january) - first).rem_euclid(7) as f64;
    Ok(Value::Number(
        ((day - january + before) / 7.0).floor() + 1.0,
    ))
}

pub(crate) fn isoweeknum(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    iso_week(whole(at, &values[0])?).map(Value::Number)
}

/// The day `months` later: the last one of a month too short for it.
fn later(day: f64, months: i64) -> Outcome<f64> {
    let (year, month, date) = civil(day).ok_or(ErrorKind::Num)?;
    let month = i64::from(month) + months;
    let last = serial(year, month + 1, 0);
    Ok((serial(year, month, 1) + f64::from(date.max(1)) - 1.0).min(last))
}

fn months(at: &Evaluation<'_>, values: &[Value]) -> Outcome<i64> {
    counted(at.to_number(&values[1])?.trunc())
}

pub(crate) fn edate(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let day = whole(at, &values[0])?;
    like(at, &values[0], later(day, months(at, values)?)?)
}

pub(crate) fn eomonth(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (year, month, _) = civil(whole(at, &values[0])?).ok_or(ErrorKind::Num)?;
    let last = serial(year, i64::from(month) + months(at, values)? + 1, 0);
    like(at, &values[0], last)
}

pub(crate) fn days(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    Ok(Value::Number(
        whole(at, &values[0])? - whole(at, &values[1])?,
    ))
}

pub(crate) fn datedif(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (start, end) = (whole(at, &values[0])?, whole(at, &values[1])?);
    if start > end {
        return Err(ErrorKind::Num);
    }
    let from = civil(start).ok_or(ErrorKind::Num)?;
    let to = civil(end).ok_or(ErrorKind::Num)?;
    let months =
        (to.0 - from.0) * 12 + i64::from(to.1) - i64::from(from.1) - i64::from(to.2 < from.2);
    Ok(Value::Number(
        match at.text(&values[2])?.to_uppercase().as_str() {
            "Y" => months.div_euclid(12) as f64,
            "M" => months as f64,
            "D" => end - start,
            "YM" => (months % 12) as f64,
            "MD" => {
                // Since the same day of the month before.
                let day = f64::from(to.2) - f64::from(from.2);
                if day >= 0.0 {
                    day
                } else {
                    end - (serial(to.0, i64::from(to.1) - 1, 1) + f64::from(from.2) - 1.0)
                }
            }
            "YD" => {
                let same = |year: i64| serial(year, i64::from(from.1), i64::from(from.2));
                let this = same(to.0);
                end - if this <= end { this } else { same(to.0 - 1) }
            }
            _ => return Err(ErrorKind::Num),
        },
    ))
}

fn holidays(at: &Evaluation<'_>, arg: Option<&Expr>) -> Outcome<Vec<f64>> {
    let mut days = Vec::new();
    if let Some(arg) = arg {
        at.each(std::slice::from_ref(arg), |value, _| {
            if value != Value::Empty {
                days.push(whole(at, &value)?);
            }
            Ok(())
        })?;
    }
    days.sort_by(f64::total_cmp);
    days.dedup();
    Ok(days)
}

fn is_workday(day: f64) -> bool {
    !matches!(day_of_week(day), 0 | 6)
}

pub(crate) fn networkdays(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let start = whole(at, &at.value(&args[0])?)?;
    let end = whole(at, &at.value(&args[1])?)?;
    let (first, last) = (start.min(end), start.max(end));
    let length = last - first + 1.0;
    let weeks = (length / 7.0).floor();
    let rest = (length - weeks * 7.0) as i64;
    let mut days = weeks * 5.0;
    for step in 0..rest {
        days += f64::from(u8::from(is_workday(first + step as f64)));
    }
    let free = holidays(at, args.get(2))?;
    days -= free
        .into_iter()
        .filter(|day| (first..=last).contains(day) && is_workday(*day))
        .count() as f64;
    Ok(Value::Number(if start <= end { days } else { -days }))
}

pub(crate) fn workday(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let from = at.value(&args[0])?;
    let mut day = whole(at, &from)?;
    let mut left = counted(at.number(&args[1])?.trunc())?;
    let free = holidays(at, args.get(2))?;
    let step = if left < 0 { -1.0 } else { 1.0 };
    left = left.abs();
    while left > 0 {
        day += step;
        if !(0.0..=LAST).contains(&day) {
            return Err(ErrorKind::Num);
        }
        if is_workday(day) && free.binary_search_by(|free| free.total_cmp(&day)).is_err() {
            left -= 1;
        }
    }
    like(at, &from, day)
}
