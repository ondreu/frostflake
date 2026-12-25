//! Finding a value in a range, and the cell in the same place of another.

use std::cmp::Ordering;

use crate::ast::Expr;
use crate::criteria::Pattern;
use crate::eval::{Array, Evaluation, Operand, Outcome, Rect, compare, to_bool};
use crate::value::{ErrorKind, Value};

/// How a value counts as found.
#[derive(Clone, Copy, PartialEq)]
enum Match {
    Exact,
    /// Exact, `*` and `?` standing for letters.
    Wild,
    /// Exact, else the largest one below, in any order.
    OrBelow,
    /// Exact, else the smallest one above, in any order.
    OrAbove,
    /// The last equal one, else the last one not above it, in a range that
    /// goes up. In one out of order an equal one is still found.
    Rising,
    /// The same in a range that goes down.
    Falling,
}

/// The place of `wanted` among `cells`.
fn place<'a>(
    wanted: &Value,
    cells: impl DoubleEndedIterator<Item = (u32, &'a Value)>,
    how: Match,
) -> Outcome<u32> {
    if let Value::Error(error) = wanted {
        return Err(*error);
    }
    let pattern = match wanted {
        Value::Text(text) if how == Match::Wild => Some(Pattern::new(text)),
        _ => None,
    };
    // An empty cell is no 0 here, and texts are not compared with numbers.
    let order = |cell: &Value| match (wanted, cell) {
        (_, Value::Empty | Value::Error(_)) => None,
        (Value::Text(_), Value::Text(text)) if pattern.is_some() => pattern
            .as_ref()
            .is_some_and(|pattern| pattern.matches(text))
            .then_some(Ordering::Equal),
        (Value::Empty, cell) => compare(&Value::Number(0.0), cell),
        (wanted, cell) => compare(cell, wanted),
    };
    let mut best: Option<(u32, &Value)> = None;
    let mut equal = None;
    let mut over = false;
    for (index, cell) in cells {
        let Some(order) = order(cell) else { continue };
        if order == Ordering::Equal {
            if !matches!(how, Match::Rising | Match::Falling) {
                return Ok(index);
            }
            equal = Some(index);
        }
        let nearer = |side: Ordering| {
            order == side
                && best.is_none_or(|(_, best)| compare(cell, best) == Some(side.reverse()))
        };
        match how {
            Match::Exact | Match::Wild => {}
            Match::OrBelow if nearer(Ordering::Less) => best = Some((index, cell)),
            Match::OrAbove if nearer(Ordering::Greater) => best = Some((index, cell)),
            Match::OrBelow | Match::OrAbove => {}
            Match::Rising if order == Ordering::Greater => over = true,
            Match::Falling if order == Ordering::Less => over = true,
            Match::Rising | Match::Falling if !over => best = Some((index, cell)),
            Match::Rising | Match::Falling => {}
        }
    }
    equal
        .or(best.map(|(index, _)| index))
        .ok_or(ErrorKind::NotAvailable)
}

/// The held cells of a row or a column with their places.
fn line(array: &Array) -> Outcome<Vec<(u32, &Value)>> {
    if array.columns == 1 {
        Ok((0..array.height())
            .map(|row| (row, array.get(row, 0)))
            .collect())
    } else if array.rows == 1 {
        Ok((0..array.width())
            .map(|column| (column, array.get(0, column)))
            .collect())
    } else {
        Err(ErrorKind::NotAvailable)
    }
}

fn cell(value: &Value) -> Outcome<Value> {
    match value {
        Value::Error(error) => Err(*error),
        value => Ok(value.clone()),
    }
}

fn in_table(at: &Evaluation<'_>, args: &[Expr], upright: bool) -> Outcome<Operand> {
    let table = at.array(at.eval(&args[1])?);
    let mut operands = vec![at.eval(&args[0])?, at.eval(&args[2])?];
    operands.push(match args.get(3) {
        Some(arg) => at.eval(arg)?,
        None => Value::Bool(true).into(),
    });
    Ok(at.lift(operands, &|values| {
        let how = if to_bool(&values[2])? {
            Match::Rising
        } else {
            Match::Wild
        };
        let wanted_line = at.to_number(&values[1])?.trunc();
        let lines = if upright { table.columns } else { table.rows };
        if wanted_line < 1.0 {
            return Err(ErrorKind::Value);
        }
        if wanted_line > f64::from(lines) {
            return Err(ErrorKind::Ref);
        }
        let wanted_line = wanted_line as u32 - 1;
        if upright {
            let cells = (0..table.height()).map(|row| (row, table.get(row, 0)));
            cell(table.get(place(&values[0], cells, how)?, wanted_line))
        } else {
            let cells = (0..table.width()).map(|column| (column, table.get(0, column)));
            cell(table.get(wanted_line, place(&values[0], cells, how)?))
        }
    }))
}

pub(crate) fn vlookup(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    in_table(at, args, true)
}

pub(crate) fn hlookup(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    in_table(at, args, false)
}

pub(crate) fn match_(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    let cells = at.array(at.eval(&args[1])?);
    let how = match args.get(2) {
        Some(arg) => at.number(arg)?,
        None => 1.0,
    };
    let how = if how == 0.0 {
        Match::Wild
    } else if how > 0.0 {
        Match::Rising
    } else {
        Match::Falling
    };
    Ok(at.lift(vec![at.eval(&args[0])?], &|values| {
        let place = place(&values[0], line(&cells)?.into_iter(), how)?;
        Ok(Value::Number(f64::from(place) + 1.0))
    }))
}

/// The match and search modes `XMATCH` and `XLOOKUP` share, from `args`.
fn modes(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<(Match, bool)> {
    let number = |place: usize, default: f64| match args.get(place) {
        None | Some(Expr::Missing) => Ok(default),
        Some(arg) => at.number(arg),
    };
    let how = match number(0, 0.0)? as i32 {
        0 => Match::Exact,
        -1 => Match::OrBelow,
        1 => Match::OrAbove,
        2 => Match::Wild,
        _ => return Err(ErrorKind::Value),
    };
    // 2 and -2 promise a sorted range; what is found is the same.
    let backwards = match number(1, 1.0)? as i32 {
        1 | 2 => false,
        -1 | -2 => true,
        _ => return Err(ErrorKind::Value),
    };
    Ok((how, backwards))
}

fn xplace(wanted: &Value, cells: &Array, (how, backwards): (Match, bool)) -> Outcome<u32> {
    let cells = line(cells).map_err(|_| ErrorKind::Value)?;
    if backwards {
        place(wanted, cells.into_iter().rev(), how)
    } else {
        place(wanted, cells.into_iter(), how)
    }
}

pub(crate) fn xmatch(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    let cells = at.array(at.eval(&args[1])?);
    let modes = modes(at, &args[2..])?;
    Ok(at.lift(vec![at.eval(&args[0])?], &|values| {
        Ok(Value::Number(
            f64::from(xplace(&values[0], &cells, modes)?) + 1.0,
        ))
    }))
}

pub(crate) fn xlookup(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    let search = at.array(at.eval(&args[1])?);
    let result = at.array(at.eval(&args[2])?);
    let modes = modes(at, args.get(4..).unwrap_or_default())?;
    let upright = search.columns == 1;
    let (length, others) = if upright {
        (search.rows == result.rows, result.columns)
    } else {
        (search.columns == result.columns, result.rows)
    };
    if !length {
        return Err(ErrorKind::Value);
    }
    let missing = |error: ErrorKind| match args.get(3) {
        Some(arg) if error == ErrorKind::NotAvailable && *arg != Expr::Missing => at.eval(arg),
        _ => Err(error),
    };
    let wanted = at.eval(&args[0])?;
    if others > 1 {
        // A whole row or column of the result.
        let wanted = at.scalar(wanted);
        return match xplace(&wanted, &search, modes) {
            Ok(found) if upright => Ok(result.row(found).into()),
            Ok(found) => Ok(result.column(found).into()),
            Err(error) => missing(error),
        };
    }
    Ok(at.lift(
        vec![wanted],
        &|values| match xplace(&values[0], &search, modes) {
            Ok(found) if upright => cell(result.get(found, 0)),
            Ok(found) => cell(result.get(0, found)),
            Err(error) => cell(&at.scalar(missing(error)?)),
        },
    ))
}

/// `LOOKUP(value, search, [result])` on a search range that goes up; without
/// a result, the last column (or row) of the range it searches the first of.
pub(crate) fn lookup(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    let table = at.array(at.eval(&args[1])?);
    let wide = table.columns > table.rows;
    let (search, result) = match args.get(2) {
        Some(arg) => (table, at.array(at.eval(arg)?)),
        None if table.rows == 1 || table.columns == 1 => (table.clone(), table),
        None if wide => (table.row(0).into(), table.row(table.rows - 1).into()),
        None => (
            table.column(0).into(),
            table.column(table.columns - 1).into(),
        ),
    };
    let is_line = |array: &Array| array.rows == 1 || array.columns == 1;
    let length = |array: &Array| array.rows.max(array.columns);
    if !is_line(&search) || !is_line(&result) || length(&search) != length(&result) {
        return Err(ErrorKind::Value);
    }
    Ok(at.lift(vec![at.eval(&args[0])?], &|values| {
        let found = place(&values[0], line(&search)?.into_iter(), Match::Rising)?;
        cell(if result.columns == 1 {
            result.get(found, 0)
        } else {
            result.get(0, found)
        })
    }))
}

/// One cell of a range, or with 0 a whole row or column of it.
pub(crate) fn index(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    let from = at.eval(&args[0])?;
    let (rows, columns) = size(&from);
    let place = |arg: Option<&Expr>, most: u32| -> Outcome<u32> {
        let place = arg.map_or(Ok(0.0), |arg| at.number(arg))?.trunc();
        if place < 0.0 {
            Err(ErrorKind::Value)
        } else if place > f64::from(most) {
            Err(ErrorKind::Ref)
        } else {
            Ok(place as u32)
        }
    };
    // One number for a row counts along it.
    let (row, column) = if rows == 1 && args.len() == 2 {
        (1, place(args.get(1), columns)?)
    } else {
        (place(args.get(1), rows)?, place(args.get(2), columns)?)
    };
    let span = |(first, last): (u32, u32), place: u32| match place {
        0 => (first, last),
        place => (first + place - 1, first + place - 1),
    };
    Ok(match from {
        Operand::Range(rect) => Operand::Range(Rect {
            rows: span(rect.rows, row),
            columns: span(rect.columns, column),
            ..rect
        }),
        from => {
            let array = at.array(from);
            match (row, column) {
                (0, 0) => Operand::Array(array),
                (0, column) => array.column(column - 1).into(),
                (row, 0) => array.row(row - 1).into(),
                (row, column) => cell(array.get(row - 1, column - 1))?.into(),
            }
        }
    })
}

/// Rows and columns of what an operand stands for.
fn size(operand: &Operand) -> (u32, u32) {
    match operand {
        Operand::Value(_) => (1, 1),
        Operand::Range(rect) => (rect.height(), rect.width()),
        Operand::Array(array) => (array.rows, array.columns),
    }
}

pub(crate) fn rows(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    Ok(Value::Number(f64::from(size(&at.eval(&args[0])?).0)))
}

pub(crate) fn columns(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    Ok(Value::Number(f64::from(size(&at.eval(&args[0])?).1)))
}

/// The numbers of a range's rows, or of its columns.
fn numbers(
    at: &Evaluation<'_>,
    args: &[Expr],
    own: u32,
    of: fn(Rect) -> (u32, u32),
    upright: bool,
) -> Outcome<Operand> {
    const MOST: u32 = 100_000;
    let Some(arg) = args.first() else {
        return Ok(Value::Number(f64::from(own)).into());
    };
    let Operand::Range(rect) = at.eval(arg)? else {
        return Err(ErrorKind::Value);
    };
    let (first, last) = of(rect);
    if last < first || last - first >= MOST {
        return Err(ErrorKind::Num);
    }
    let cells: Vec<Value> = (first..=last)
        .map(|place| Value::Number(f64::from(place)))
        .collect();
    let width = if upright { 1 } else { cells.len() as u32 };
    Ok(Array::new(width, cells).into())
}

pub(crate) fn row(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    numbers(at, args, at.row, |rect| rect.rows, true)
}

pub(crate) fn column(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    let from_one = |rect: Rect| (rect.columns.0 + 1, rect.columns.1 + 1);
    numbers(at, args, at.column + 1, from_one, false)
}
