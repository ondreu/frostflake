//! Loans, savings and what a series of payments is worth. Money paid out is
//! negative, money received positive.

use crate::ast::Expr;
use crate::eval::{Evaluation, Outcome};
use crate::maths::or;
use crate::stats::made;
use crate::value::{ErrorKind, Show, Value};

fn money<'a>(mut values: impl Iterator<Item = &'a Value>) -> Option<Show> {
    values.find_map(|value| match value.show() {
        // An instalment has cents where the loan is written without them.
        Some(Show::Money(mut money)) => {
            money.decimals = 2;
            Some(Show::Money(money))
        }
        _ => None,
    })
}

/// What one unit grows to, and what one unit paid each period grows to.
fn growth(rate: f64, periods: f64, at_start: bool) -> (f64, f64) {
    if rate == 0.0 {
        return (1.0, periods);
    }
    let whole = libm::pow(1.0 + rate, periods);
    let each = (whole - 1.0) / rate;
    (whole, if at_start { each * (1.0 + rate) } else { each })
}

fn at_start(at: &Evaluation<'_>, values: &[Value], place: usize) -> Outcome<bool> {
    Ok(or(at, values, place, 0.0)? != 0.0)
}

fn payment(rate: f64, periods: f64, present: f64, future: f64, start: bool) -> f64 {
    let (whole, each) = growth(rate, periods, start);
    -(present * whole + future) / each
}

fn future(rate: f64, periods: f64, payment: f64, present: f64, start: bool) -> f64 {
    let (whole, each) = growth(rate, periods, start);
    -(present * whole + payment * each)
}

pub(crate) fn pmt(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = |place: usize| or(at, values, place, 0.0);
    if number(1)? == 0.0 {
        return Err(ErrorKind::Num);
    }
    let start = at_start(at, values, 4)?;
    made(
        payment(number(0)?, number(1)?, number(2)?, number(3)?, start),
        money(values.iter()),
    )
}

pub(crate) fn fv(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = |place: usize| or(at, values, place, 0.0);
    let start = at_start(at, values, 4)?;
    made(
        future(number(0)?, number(1)?, number(2)?, number(3)?, start),
        money(values.iter()),
    )
}

pub(crate) fn pv(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = |place: usize| or(at, values, place, 0.0);
    let (whole, each) = growth(number(0)?, number(1)?, at_start(at, values, 4)?);
    made(
        -(number(3)? + number(2)? * each) / whole,
        money(values.iter()),
    )
}

pub(crate) fn nper(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = |place: usize| or(at, values, place, 0.0);
    let (rate, payment, present, future) = (number(0)?, number(1)?, number(2)?, number(3)?);
    if rate == 0.0 {
        if payment == 0.0 {
            return Err(ErrorKind::Num);
        }
        return made(-(present + future) / payment, None);
    }
    let each = if at_start(at, values, 4)? {
        payment * (1.0 + rate)
    } else {
        payment
    } / rate;
    let share = (each - future) / (present + each);
    if share <= 0.0 {
        return Err(ErrorKind::Num);
    }
    made(libm::log(share) / libm::log(1.0 + rate), None)
}

/// The part of one instalment that is interest.
fn interest(at: &Evaluation<'_>, values: &[Value]) -> Outcome<(f64, f64)> {
    let number = |place: usize| or(at, values, place, 0.0);
    let (rate, period, periods) = (number(0)?, number(1)?, number(2)?);
    let (present, last) = (number(3)?, number(4)?);
    if period < 1.0 || period > periods {
        return Err(ErrorKind::Num);
    }
    let start = at_start(at, values, 5)?;
    let payment = payment(rate, periods, present, last, start);
    let interest = if start && period == 1.0 {
        0.0
    } else {
        let owed = future(rate, period - 1.0, payment, present, start);
        let interest = owed * rate;
        if start {
            interest / (1.0 + rate)
        } else {
            interest
        }
    };
    Ok((interest, payment))
}

pub(crate) fn ipmt(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    made(interest(at, values)?.0, money(values.iter()))
}

pub(crate) fn ppmt(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let (interest, payment) = interest(at, values)?;
    made(payment - interest, money(values.iter()))
}

/// Where `value` is 0, by Newton's steps from `guess` and, when they run
/// off, by halving the widest usual span.
fn zero(value: impl Fn(f64) -> f64, guess: f64) -> Outcome<f64> {
    let close = |a: f64, b: f64| (a - b).abs() < 1e-12 * (1.0 + b.abs());
    let mut rate = guess;
    for _ in 0..50 {
        let here = value(rate);
        let width = 1e-6 * (1.0 + rate.abs());
        let slope = (value(rate + width) - value(rate - width)) / (2.0 * width);
        let next = rate - here / slope;
        if !next.is_finite() || next <= -1.0 {
            break;
        }
        if close(next, rate) {
            return Ok(next);
        }
        rate = next;
    }
    let (mut low, mut high) = (-0.999_999, 10.0);
    let (at_low, at_high) = (value(low), value(high));
    if !at_low.is_finite() || !at_high.is_finite() || at_low * at_high > 0.0 {
        return Err(ErrorKind::Num);
    }
    for _ in 0..200 {
        let middle = f64::midpoint(low, high);
        if value(middle) * at_low > 0.0 {
            low = middle;
        } else {
            high = middle;
        }
    }
    Ok(f64::midpoint(low, high))
}

const RATE: Show = Show::Percent {
    decimals: 0,
    spaced: false,
};

pub(crate) fn rate(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let number = |place: usize| or(at, values, place, 0.0);
    let (periods, payment, present, last) = (number(0)?, number(1)?, number(2)?, number(3)?);
    let start = at_start(at, values, 4)?;
    if periods <= 0.0 {
        return Err(ErrorKind::Num);
    }
    let found = zero(
        |rate| future(rate, periods, payment, present, start) - last,
        or(at, values, 5, 0.1)?,
    )?;
    made(found, Some(RATE))
}

/// What a series is worth one period before its first payment.
fn worth(rate: f64, payments: &[f64]) -> f64 {
    payments
        .iter()
        .rev()
        .fold(0.0, |worth, payment| (worth + payment) / (1.0 + rate))
}

pub(crate) fn npv(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let rate = at.number(&args[0])?;
    if rate == -1.0 {
        return Err(ErrorKind::Div0);
    }
    let (payments, show) = at.numbers(&args[1..])?;
    made(worth(rate, &payments), show)
}

pub(crate) fn irr(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (payments, _) = at.numbers(&args[..1])?;
    let guess = args.get(1).map_or(Ok(0.1), |arg| at.number(arg))?;
    let has = |test: fn(&f64) -> bool| payments.iter().any(test);
    if !has(|payment| *payment > 0.0) || !has(|payment| *payment < 0.0) {
        return Err(ErrorKind::Num);
    }
    let found = zero(|rate| worth(rate, &payments) * (1.0 + rate), guess)?;
    made(found, Some(RATE))
}
