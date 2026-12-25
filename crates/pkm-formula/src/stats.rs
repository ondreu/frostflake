//! Counting, averages, spread and order.

use crate::ast::Expr;
use crate::eval::{Evaluation, Operand, Outcome, to_bool};
use crate::number::round15;
use crate::value::{ErrorKind, Show, Value};

/// A result with its look; one that is no number is `#NUM!`.
pub(crate) fn made(number: f64, show: Option<Show>) -> Outcome<Value> {
    if number.is_finite() {
        Ok(Value::number(number, show))
    } else {
        Err(ErrorKind::Num)
    }
}

pub(crate) fn mean(numbers: &[f64]) -> Outcome<f64> {
    if numbers.is_empty() {
        return Err(ErrorKind::Div0);
    }
    Ok(numbers.iter().sum::<f64>() / numbers.len() as f64)
}

pub(crate) fn sum(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (numbers, show) = at.numbers(args)?;
    // Added days are no day.
    let show = show.filter(|show| !matches!(show, Show::Date(_) | Show::DateTime(_)));
    made(numbers.iter().sum(), show)
}

pub(crate) fn average(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (numbers, show) = at.numbers(args)?;
    made(mean(&numbers)?, show)
}

pub(crate) fn min(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (numbers, show) = at.numbers(args)?;
    made(numbers.into_iter().reduce(f64::min).unwrap_or(0.0), show)
}

pub(crate) fn max(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (numbers, show) = at.numbers(args)?;
    made(numbers.into_iter().reduce(f64::max).unwrap_or(0.0), show)
}

fn counted(
    at: &Evaluation<'_>,
    args: &[Expr],
    subtotals: bool,
    counts: fn(&Evaluation<'_>, &Value, bool) -> bool,
) -> Outcome<Value> {
    let mut count = 0u32;
    at.each_but_subtotals(args, subtotals, |value, in_range| {
        count += u32::from(counts(at, &value, in_range));
        Ok(())
    })?;
    Ok(Value::Number(f64::from(count)))
}

fn is_number(at: &Evaluation<'_>, value: &Value, in_range: bool) -> bool {
    value.as_number().is_some() || (!in_range && at.to_number(value).is_ok())
}

fn is_filled(_: &Evaluation<'_>, value: &Value, _: bool) -> bool {
    !matches!(value, Value::Empty)
}

pub(crate) fn count(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    counted(at, args, false, is_number)
}

pub(crate) fn counta(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    counted(at, args, false, is_filled)
}

pub(crate) fn countblank(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let array = at.array(at.eval(&args[0])?);
    let blank = |value: &Value| match value {
        Value::Empty => true,
        Value::Text(text) => text.is_empty(),
        _ => false,
    };
    let mut count = if blank(array.rest()) {
        array.left_out()
    } else {
        0
    };
    for row in 0..array.height() {
        for column in 0..array.width() {
            count += u64::from(blank(array.get(row, column)));
        }
    }
    Ok(Value::Number(count as f64))
}

/// The numbers of the arguments from the smallest, and their look.
fn sorted(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<(Vec<f64>, Option<Show>)> {
    let (mut numbers, show) = at.numbers(args)?;
    numbers.sort_by(f64::total_cmp);
    Ok((numbers, show))
}

/// The number a share `at` (0 to 1) of the way through sorted `numbers`.
fn through(numbers: &[f64], share: f64) -> Outcome<f64> {
    if numbers.is_empty() || !(0.0..=1.0).contains(&share) {
        return Err(ErrorKind::Num);
    }
    let place = share * (numbers.len() - 1) as f64;
    let low = numbers[place.floor() as usize];
    let high = numbers[place.ceil() as usize];
    Ok(low + (high - low) * place.fract())
}

pub(crate) fn median(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (numbers, show) = sorted(at, args)?;
    made(through(&numbers, 0.5)?, show)
}

pub(crate) fn percentile(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (numbers, show) = sorted(at, &args[..1])?;
    made(through(&numbers, at.number(&args[1])?)?, show)
}

pub(crate) fn quartile(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (numbers, show) = sorted(at, &args[..1])?;
    let quarter = at.number(&args[1])?.trunc();
    made(through(&numbers, quarter / 4.0)?, show)
}

/// The most frequent number, the first of those that share the first place.
pub(crate) fn mode(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (numbers, show) = at.numbers(args)?;
    let mut places: Vec<usize> = (0..numbers.len()).collect();
    places.sort_by(|&a, &b| numbers[a].total_cmp(&numbers[b]).then(a.cmp(&b)));
    places
        .chunk_by(|&a, &b| numbers[a] == numbers[b])
        .filter(|same| same.len() > 1)
        .max_by_key(|same| (same.len(), std::cmp::Reverse(same[0])))
        .map(|same| Value::number(numbers[same[0]], show))
        .ok_or(ErrorKind::NotAvailable)
}

fn nth(at: &Evaluation<'_>, args: &[Expr], largest: bool) -> Outcome<Value> {
    let (mut numbers, show) = sorted(at, &args[..1])?;
    if largest {
        numbers.reverse();
    }
    let place = at.number(&args[1])?.ceil();
    if place < 1.0 || place > numbers.len() as f64 {
        return Err(ErrorKind::Num);
    }
    made(numbers[place as usize - 1], show)
}

pub(crate) fn large(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    nth(at, args, true)
}

pub(crate) fn small(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    nth(at, args, false)
}

pub(crate) fn rank(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let wanted = round15(at.number(&args[0])?);
    let (numbers, _) = at.numbers(&args[1..2])?;
    let upwards = match args.get(2) {
        Some(arg) => at.number(arg)? != 0.0,
        None => false,
    };
    let numbers: Vec<f64> = numbers.into_iter().map(round15).collect();
    if !numbers.contains(&wanted) {
        return Err(ErrorKind::NotAvailable);
    }
    let before = numbers
        .iter()
        .filter(|&&number| {
            if upwards {
                number < wanted
            } else {
                number > wanted
            }
        })
        .count();
    Ok(Value::Number(before as f64 + 1.0))
}

/// The variance of a sample, or of all there are.
fn variance(numbers: &[f64], sample: bool) -> Outcome<f64> {
    let count = numbers.len() - usize::from(sample && !numbers.is_empty());
    if count == 0 {
        return Err(ErrorKind::Div0);
    }
    let mean = mean(numbers)?;
    let squares: f64 = numbers.iter().map(|number| (number - mean).powi(2)).sum();
    Ok(squares / count as f64)
}

pub(crate) fn var(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    made(variance(&at.numbers(args)?.0, true)?, None)
}

pub(crate) fn varp(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    made(variance(&at.numbers(args)?.0, false)?, None)
}

pub(crate) fn stdev(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    made(variance(&at.numbers(args)?.0, true)?.sqrt(), None)
}

pub(crate) fn stdevp(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    made(variance(&at.numbers(args)?.0, false)?.sqrt(), None)
}

pub(crate) fn geomean(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (numbers, show) = at.numbers(args)?;
    if numbers.is_empty() || numbers.iter().any(|&number| number <= 0.0) {
        return Err(ErrorKind::Num);
    }
    let logs: f64 = numbers.iter().map(|&number| libm::log(number)).sum();
    made(libm::exp(logs / numbers.len() as f64), show)
}

pub(crate) fn product(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let (numbers, _) = at.numbers(args)?;
    made(
        numbers.into_iter().reduce(|a, b| a * b).unwrap_or(0.0),
        None,
    )
}

pub(crate) fn sumsq(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    made(
        at.numbers(args)?
            .0
            .iter()
            .map(|number| number * number)
            .sum(),
        None,
    )
}

/// Adds the products of the numbers in the same place of each range.
pub(crate) fn sumproduct(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let mut arrays = Vec::new();
    for arg in args {
        arrays.push(at.array(at.eval(arg)?));
    }
    let Some(first) = arrays.first().cloned() else {
        return Ok(Value::Number(0.0));
    };
    if arrays
        .iter()
        .any(|array| (array.rows, array.columns) != (first.rows, first.columns))
    {
        return Err(ErrorKind::Value);
    }
    let factor = |value: &Value| match value {
        Value::Error(error) => Err(*error),
        value => Ok(value.as_number().unwrap_or(0.0)),
    };
    // What is held may differ: a worked-out value is held as one, a range as
    // much as the largest sheet has.
    let height = arrays.iter().map(|array| array.height()).max().unwrap_or(0);
    let width = arrays.iter().map(|array| array.width()).max().unwrap_or(0);
    let mut sum = 0.0;
    let mut looks = crate::number::Looks::default();
    for row in 0..height {
        for column in 0..width {
            let mut product = 1.0;
            for array in &arrays {
                let value = array.get(row, column);
                product *= factor(value)?;
                if let Some(Show::Money(_)) = value.show() {
                    looks.add(value.show());
                }
            }
            sum += product;
        }
    }
    let left_out =
        u64::from(first.rows) * u64::from(first.columns) - u64::from(height) * u64::from(width);
    if left_out > 0 {
        let mut product = 1.0;
        for array in &arrays {
            product *= factor(array.rest())?;
        }
        sum += product * left_out as f64;
    }
    // Prices times amounts are money; money times money is not.
    let money = arrays
        .iter()
        .filter(|array| {
            (0..array.height()).any(|row| {
                (0..array.width())
                    .any(|column| matches!(array.get(row, column).show(), Some(Show::Money(_))))
            })
        })
        .count();
    made(sum, looks.shared().filter(|_| money == 1))
}

/// `SUBTOTAL(9, range)`: other subtotals in the range are left out, so a
/// grand total does not count them twice.
pub(crate) fn subtotal(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let kind = at.number(&args[0])?.trunc();
    // 101 to 111 leave out rows hidden by hand; a file of values has none.
    let kind = if kind > 100.0 { kind - 100.0 } else { kind } as i32;
    let ranges = &args[1..];
    match kind {
        2 => return counted(at, ranges, true, is_number),
        3 => return counted(at, ranges, true, is_filled),
        _ => {}
    }
    let mut numbers = Vec::new();
    let mut looks = crate::number::Looks::default();
    at.each_but_subtotals(ranges, true, |value, _| {
        if let Value::Error(error) = value {
            return Err(error);
        }
        if let Some(number) = value.as_number() {
            numbers.push(number);
            looks.add(value.show());
        }
        Ok(())
    })?;
    let show = looks.shared();
    let money = show.filter(|show| !matches!(show, Show::Date(_) | Show::DateTime(_)));
    match kind {
        1 => made(mean(&numbers)?, show),
        4 => made(numbers.into_iter().reduce(f64::max).unwrap_or(0.0), show),
        5 => made(numbers.into_iter().reduce(f64::min).unwrap_or(0.0), show),
        6 => made(
            numbers.into_iter().reduce(|a, b| a * b).unwrap_or(0.0),
            None,
        ),
        7 => made(variance(&numbers, true)?.sqrt(), None),
        8 => made(variance(&numbers, false)?.sqrt(), None),
        9 => made(numbers.iter().sum(), money),
        10 => made(variance(&numbers, true)?, None),
        11 => made(variance(&numbers, false)?, None),
        _ => Err(ErrorKind::Value),
    }
}

/// The truths `AND`, `OR` and `XOR` read; none at all is an error.
pub(crate) fn truths(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Vec<bool>> {
    let mut found = Vec::new();
    at.each(args, |value, in_range| {
        match (value, in_range) {
            (Value::Error(error), _) => return Err(error),
            (Value::Bool(value), _) => found.push(value),
            (Value::Number(value) | Value::Shown(value, _), _) => found.push(value != 0.0),
            (_, true) => {}
            (value, false) => found.push(to_bool(&value)?),
        }
        Ok(())
    })?;
    if found.is_empty() {
        return Err(ErrorKind::Value);
    }
    Ok(found)
}

/// Whether a condition is one value: then only the branch it picks is read.
fn single(at: &Evaluation<'_>, operand: Operand) -> Result<Value, Operand> {
    match operand {
        Operand::Value(value) => Ok(value),
        operand if at.is_one(&operand) => Ok(at.scalar(operand)),
        operand => Err(operand),
    }
}

pub(crate) fn if_(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    let otherwise = |at: &Evaluation<'_>| match args.get(2) {
        Some(arg) => at.eval(arg),
        None => Ok(Value::Bool(false).into()),
    };
    match single(at, at.eval(&args[0])?) {
        Ok(condition) if to_bool(&condition)? => at.eval(&args[1]),
        Ok(_) => otherwise(at),
        Err(conditions) => {
            let branch = |result: Outcome<Operand>| {
                result.unwrap_or_else(|error| Value::Error(error).into())
            };
            let operands = vec![conditions, branch(at.eval(&args[1])), branch(otherwise(at))];
            Ok(at.lift(operands, &|values| {
                Ok(values[if to_bool(&values[0])? { 1 } else { 2 }].clone())
            }))
        }
    }
}

fn guarded(at: &Evaluation<'_>, args: &[Expr], caught: fn(ErrorKind) -> bool) -> Outcome<Operand> {
    let first = at
        .eval(&args[0])
        .unwrap_or_else(|error| Value::Error(error).into());
    match single(at, first) {
        Ok(Value::Error(error)) if caught(error) => at.eval(&args[1]),
        Ok(value) => Ok(value.into()),
        Err(values) => {
            let mut operands = at.operands(&args[1..]);
            operands.insert(0, values);
            Ok(at.lift(operands, &|values| {
                Ok(
                    values[usize::from(matches!(values[0], Value::Error(error) if caught(error)))]
                        .clone(),
                )
            }))
        }
    }
}

pub(crate) fn iferror(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    // Going round in a circle is a mistake in the sheet, not a result.
    guarded(at, args, |error| error != ErrorKind::Cycle)
}

pub(crate) fn ifna(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    guarded(at, args, |error| error == ErrorKind::NotAvailable)
}

pub(crate) fn ifs(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    if !args.len().is_multiple_of(2) {
        return Err(ErrorKind::Value);
    }
    for [condition, value] in args.as_chunks::<2>().0 {
        if to_bool(&at.value(condition)?)? {
            return at.eval(value);
        }
    }
    Err(ErrorKind::NotAvailable)
}

pub(crate) fn switch(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    let wanted = at.value(&args[0])?;
    let (cases, otherwise) = args[1..].as_chunks::<2>();
    for [case, result] in cases {
        let case_value = at.value(case)?;
        if crate::eval::compare(&wanted, &case_value) == Some(std::cmp::Ordering::Equal) {
            return at.eval(result);
        }
    }
    match otherwise {
        [otherwise] => at.eval(otherwise),
        _ => Err(ErrorKind::NotAvailable),
    }
}

pub(crate) fn choose(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    let place = at.number(&args[0])?.trunc();
    if place < 1.0 || place >= args.len() as f64 {
        return Err(ErrorKind::Value);
    }
    at.eval(&args[place as usize])
}
