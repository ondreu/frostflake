//! Arithmetic on single values.

use crate::ast::Expr;
use crate::eval::{Evaluation, Outcome, power as raised};
use crate::number::{round_digits, round15};
use crate::stats::made;
use crate::value::{ErrorKind, Show, Value};

/// The numbers `made` takes from one argument.
fn one(at: &Evaluation<'_>, values: &[Value], apply: fn(f64) -> f64) -> Outcome<Value> {
    made(apply(at.to_number(&values[0])?), None)
}

/// The argument in `place`, or what stands for it when it is left out.
pub(crate) fn or(
    at: &Evaluation<'_>,
    values: &[Value],
    place: usize,
    default: f64,
) -> Outcome<f64> {
    values
        .get(place)
        .map_or(Ok(default), |value| at.to_number(value))
}

macro_rules! plain {
    ($($name:ident = $apply:expr;)*) => {$(
        pub(crate) fn $name(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
            one(at, values, $apply)
        }
    )*};
}

plain! {
    exp = libm::exp;
    sin = libm::sin;
    cos = libm::cos;
    tan = libm::tan;
    asin = libm::asin;
    acos = libm::acos;
    atan = libm::atan;
    sqrt = f64::sqrt;
    radians = f64::to_radians;
    degrees = f64::to_degrees;
    // `-1`, `0` or `1`; `signum` of 0 is 1.
    sign = |number| if number == 0.0 { 0.0 } else { number.signum() };
    even = |number| away(round15(number / 2.0)) * 2.0;
    odd = |number| match number {
        0.0 => 1.0,
        number => (away(round15((number.abs() + 1.0) / 2.0)) * 2.0 - 1.0).copysign(number),
    };
}

/// To the next whole number away from zero.
fn away(number: f64) -> f64 {
    number.abs().ceil().copysign(number)
}

pub(crate) fn abs(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    made(at.to_number(&values[0])?.abs(), values[0].show())
}

/// The look of a rounded number: an amount rounded to whole ones is still
/// one, a percentage too; a date with its time cut off is a date.
fn rounded_look(value: &Value) -> Option<Show> {
    match value.show() {
        Some(Show::DateTime(look)) => Some(Show::Date(look)),
        Some(Show::Money(mut money)) => {
            money.decimals = money.decimals.min(2);
            Some(Show::Money(money))
        }
        Some(Show::Time) => None,
        show => show,
    }
}

pub(crate) fn int(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = round15(at.to_number(&values[0])?);
    made(number.floor(), rounded_look(&values[0]))
}

fn digits(at: &Evaluation<'_>, values: &[Value]) -> Outcome<i32> {
    Ok(or(at, values, 1, 0.0)?.trunc().clamp(-308.0, 308.0) as i32)
}

pub(crate) fn round(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = at.to_number(&values[0])?;
    made(
        round_digits(number, digits(at, values)?),
        rounded_look(&values[0]),
    )
}

/// Rounds one way, on the number as it is shown.
fn directed(number: f64, digits: i32, to: fn(f64) -> f64) -> f64 {
    let power = libm::pow(10.0, f64::from(digits.abs()));
    let scaled = if digits < 0 {
        number / power
    } else {
        number * power
    };
    if !scaled.is_finite() || scaled.abs() >= 1e15 {
        return number;
    }
    let whole = to(round15(scaled));
    let back = if digits < 0 {
        whole * power
    } else {
        whole / power
    };
    round15(back)
}

pub(crate) fn roundup(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = at.to_number(&values[0])?;
    let digits = digits(at, values)?;
    made(directed(number, digits, away), rounded_look(&values[0]))
}

pub(crate) fn rounddown(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = at.to_number(&values[0])?;
    let digits = digits(at, values)?;
    made(
        directed(number, digits, f64::trunc),
        rounded_look(&values[0]),
    )
}

/// To a multiple of `step`.
fn multiple(number: f64, step: f64, to: fn(f64) -> f64) -> Outcome<f64> {
    if step == 0.0 || number == 0.0 {
        return Ok(0.0);
    }
    Ok(round15(to(round15(number / step)) * step))
}

pub(crate) fn mround(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (number, step) = (at.to_number(&values[0])?, at.to_number(&values[1])?);
    if number * step < 0.0 {
        return Err(ErrorKind::Num);
    }
    made(multiple(number, step, f64::round)?, values[0].show())
}

pub(crate) fn ceiling(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (number, step) = (at.to_number(&values[0])?, or(at, values, 1, 1.0)?);
    if number > 0.0 && step < 0.0 {
        return Err(ErrorKind::Num);
    }
    made(multiple(number, step, f64::ceil)?, values[0].show())
}

pub(crate) fn floor(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (number, step) = (at.to_number(&values[0])?, or(at, values, 1, 1.0)?);
    if number > 0.0 && step < 0.0 {
        return Err(ErrorKind::Num);
    }
    if number != 0.0 && step == 0.0 {
        return Err(ErrorKind::Div0);
    }
    made(multiple(number, step, f64::floor)?, values[0].show())
}

/// What is left after dividing, with the sign of the divisor.
pub(crate) fn modulo(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (number, by) = (at.to_number(&values[0])?, at.to_number(&values[1])?);
    if by == 0.0 {
        return Err(ErrorKind::Div0);
    }
    let rest = number % by;
    let rest = if rest != 0.0 && (rest < 0.0) != (by < 0.0) {
        rest + by
    } else {
        rest
    };
    // The time of a moment is its rest by one day.
    let show = match values[0].show() {
        Some(Show::DateTime(_) | Show::Time) if by == 1.0 => Some(Show::Time),
        Some(show @ Show::Money(_)) => Some(show),
        _ => None,
    };
    made(rest, show)
}

pub(crate) fn quotient(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (number, by) = (at.to_number(&values[0])?, at.to_number(&values[1])?);
    if by == 0.0 {
        return Err(ErrorKind::Div0);
    }
    made(round15(number / by).trunc(), None)
}

pub(crate) fn power(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    made(
        raised(at.to_number(&values[0])?, at.to_number(&values[1])?)?,
        None,
    )
}

pub(crate) fn ln(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = at.to_number(&values[0])?;
    made(
        if number > 0.0 {
            libm::log(number)
        } else {
            f64::NAN
        },
        None,
    )
}

fn log_of(number: f64, base: f64) -> Outcome<Value> {
    if number <= 0.0 || base <= 0.0 {
        return Err(ErrorKind::Num);
    }
    if base == 1.0 {
        return Err(ErrorKind::Div0);
    }
    let log = match base {
        10.0 => libm::log10(number),
        2.0 => libm::log2(number),
        base => libm::log(number) / libm::log(base),
    };
    made(log, None)
}

pub(crate) fn log(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    log_of(at.to_number(&values[0])?, or(at, values, 1, 10.0)?)
}

pub(crate) fn log10(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    log_of(at.to_number(&values[0])?, 10.0)
}

pub(crate) fn atan2(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (x, y) = (at.to_number(&values[0])?, at.to_number(&values[1])?);
    if x == 0.0 && y == 0.0 {
        return Err(ErrorKind::Div0);
    }
    made(libm::atan2(y, x), None)
}

fn whole(number: f64) -> Outcome<f64> {
    let number = number.trunc();
    if (0.0..9_007_199_254_740_992.0).contains(&number) {
        Ok(number)
    } else {
        Err(ErrorKind::Num)
    }
}

fn divisor(a: f64, b: f64) -> f64 {
    if b == 0.0 { a } else { divisor(b, a % b) }
}

fn over_all(
    at: &Evaluation<'_>,
    args: &[Expr],
    start: f64,
    apply: fn(f64, f64) -> f64,
) -> Outcome<Value> {
    let mut result = start;
    for number in at.numbers(args)?.0 {
        result = apply(result, whole(number)?);
    }
    made(result, None)
}

pub(crate) fn gcd(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    over_all(at, args, 0.0, divisor)
}

pub(crate) fn lcm(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    over_all(at, args, 1.0, |a, b| {
        if a == 0.0 || b == 0.0 {
            0.0
        } else {
            a / divisor(a, b) * b
        }
    })
}

pub(crate) fn fact(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = whole(at.to_number(&values[0])?)?;
    if number > 170.0 {
        return Err(ErrorKind::Num);
    }
    made((1..=number as u32).map(f64::from).product(), None)
}

pub(crate) fn combin(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let all = whole(at.to_number(&values[0])?)?;
    let taken = whole(at.to_number(&values[1])?)?;
    if taken > all {
        return Err(ErrorKind::Num);
    }
    let mut result = 1.0f64;
    let mut step = 1.0;
    while step <= taken.min(all - taken) && result.is_finite() {
        result = result * (all - step + 1.0) / step;
        step += 1.0;
    }
    made(result.round(), None)
}
