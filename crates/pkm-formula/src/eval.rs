//! Evaluation, dependency graph, and cycle detection.
//!
//! Formula cells are parsed once, their references collected statically
//! (ranges expanded, both `IF` branches), and the graph of formula cells
//! split into strongly connected components with an iterative Tarjan.
//! Tarjan emits a component only after every component it reaches, so its
//! output order evaluates dependencies first. Cells on a cycle are
//! `#CYCLE!`; every other formula is evaluated exactly once.

use std::cmp::Ordering;
use std::collections::HashMap;

use crate::ast::{BinaryOp, CellRef, Expr, Reference, UnaryOp};
use crate::number::{self, NumberFormat};
use crate::value::{ErrorKind, Value};
use crate::{Cell, Table};

/// A rectangle of sheet coordinates: rows 1-based (1 is the header),
/// columns 0-based, both inclusive. `rows.0 > rows.1` is empty.
#[derive(Clone, Copy)]
struct Rect {
    sheet: usize,
    rows: (u32, u32),
    columns: (u32, u32),
}

impl Rect {
    fn height(self) -> usize {
        (self.rows.1 + 1).saturating_sub(self.rows.0) as usize
    }

    fn width(self) -> usize {
        (self.columns.1 + 1).saturating_sub(self.columns.0) as usize
    }

    fn cells(self) -> impl Iterator<Item = (u32, u32)> {
        (self.rows.0..=self.rows.1)
            .filter(move |_| self.rows.0 <= self.rows.1)
            .flat_map(move |row| (self.columns.0..=self.columns.1).map(move |column| (row, column)))
    }
}

/// A formula cell: where it is and its syntax tree.
struct Formula {
    sheet: usize,
    row: u32,
    column: u32,
    expr: Expr,
}

struct Sheet {
    format: NumberFormat,
    width: u32,
    /// The last sheet row (body rows + 1).
    last_row: u32,
    header: Vec<Value>,
    /// Plain body values, `[row - 2][column]`, padded to the width.
    plain: Vec<Vec<Value>>,
    /// The formula index of each body cell, `[row - 2][column]`.
    formula_at: Vec<Vec<Option<usize>>>,
    /// Lower-cased header name to its column; `None` when two share it.
    names: HashMap<String, Option<u32>>,
}

struct Workbook {
    sheets: Vec<Sheet>,
    names: HashMap<String, Option<usize>>,
    formulas: Vec<Formula>,
    results: Vec<Option<Value>>,
}

struct Evaluation<'a> {
    workbook: &'a Workbook,
    sheet: usize,
}

pub(crate) fn recalculate_workbook(tables: &[(&str, &Table)]) -> Vec<Vec<Vec<Option<Value>>>> {
    let mut formulas = Vec::new();
    let mut names = HashMap::new();
    let sheets = tables
        .iter()
        .enumerate()
        .map(|(index, (name, table))| {
            if !name.is_empty() {
                names
                    .entry(name.to_lowercase())
                    .and_modify(|found| *found = None)
                    .or_insert(Some(index));
            }
            build_sheet(table, index, &mut formulas)
        })
        .collect();
    let mut workbook = Workbook {
        sheets,
        names,
        results: vec![None; formulas.len()],
        formulas,
    };
    workbook.run();
    let mut out: Vec<Vec<Vec<Option<Value>>>> = tables
        .iter()
        .map(|(_, table)| table.rows.iter().map(|row| vec![None; row.len()]).collect())
        .collect();
    for (formula, result) in workbook.formulas.iter().zip(workbook.results) {
        out[formula.sheet][formula.row as usize - 2][formula.column as usize] = result;
    }
    out
}

fn build_sheet(table: &Table, sheet: usize, formulas: &mut Vec<Formula>) -> Sheet {
    let width = table.header.len();
    let format = table.format;
    let mut names: HashMap<String, Option<u32>> = HashMap::new();
    for (column, name) in table.header.iter().enumerate() {
        names
            .entry(name.trim().to_lowercase())
            .and_modify(|found| *found = None)
            .or_insert(Some(column as u32));
    }
    let mut plain = Vec::with_capacity(table.rows.len());
    let mut formula_at = Vec::with_capacity(table.rows.len());
    for (index, row) in table.rows.iter().enumerate() {
        let mut values = vec![Value::Empty; width];
        let mut at = vec![None; width];
        for (column, cell) in row.iter().enumerate().take(width) {
            match cell {
                Cell::Plain(text) => values[column] = number::read_plain(text, &format),
                Cell::Formula(text) => {
                    at[column] = Some(formulas.len());
                    formulas.push(Formula {
                        sheet,
                        row: index as u32 + 2,
                        column: column as u32,
                        expr: crate::parser::parse(text),
                    });
                }
            }
        }
        plain.push(values);
        formula_at.push(at);
    }
    Sheet {
        format,
        width: width as u32,
        last_row: table.rows.len() as u32 + 1,
        header: table
            .header
            .iter()
            .map(|text| number::read_plain(text, &format))
            .collect(),
        plain,
        formula_at,
        names,
    }
}

/// An evaluated operand: one value or a rectangle of cells.
enum Operand {
    Value(Value),
    Range(Rect),
}

type Outcome<T> = Result<T, ErrorKind>;

impl Workbook {
    fn run(&mut self) {
        let edges: Vec<Vec<usize>> = (0..self.formulas.len())
            .map(|index| {
                let mut out = Vec::new();
                let formula = &self.formulas[index];
                Evaluation {
                    workbook: self,
                    sheet: formula.sheet,
                }
                .dependencies(&formula.expr, formula.row, &mut out);
                out.sort_unstable();
                out.dedup();
                out
            })
            .collect();
        for component in components(&edges) {
            let cyclic = component.len() > 1 || edges[component[0]].contains(&component[0]);
            for &index in &component {
                let value = if cyclic {
                    Value::Error(ErrorKind::Cycle)
                } else {
                    let formula = &self.formulas[index];
                    let evaluation = Evaluation {
                        workbook: self,
                        sheet: formula.sheet,
                    };
                    let value = match evaluation.eval(&formula.expr, formula.row) {
                        Ok(operand) => evaluation.scalar(operand),
                        Err(error) => Value::Error(error),
                    };
                    match value {
                        Value::Number(number) if !number.is_finite() => {
                            Value::Error(ErrorKind::Value)
                        }
                        Value::Text(text) if text.contains("%%") => Value::Error(ErrorKind::Value),
                        // `-0` renders `0`; a float pattern matches both zeros.
                        Value::Number(0.0) => Value::Number(0.0),
                        other => other,
                    }
                };
                self.results[index] = Some(value);
            }
        }
    }
}

impl Evaluation<'_> {
    /// The formula cells `expr` reads, statically.
    fn dependencies(&self, expr: &Expr, row: u32, out: &mut Vec<usize>) {
        match expr {
            Expr::Ref(reference) => {
                if let Ok(rect) = self.resolve(reference, row) {
                    for (row, column) in rect.cells() {
                        if row >= 2
                            && let Some(index) = self.workbook.sheets[rect.sheet].formula_at
                                [row as usize - 2][column as usize]
                        {
                            out.push(index);
                        }
                    }
                }
            }
            Expr::Unary(_, inner) => self.dependencies(inner, row, out),
            Expr::Binary(_, left, right) => {
                self.dependencies(left, row, out);
                self.dependencies(right, row, out);
            }
            Expr::Call(_, args) => {
                for arg in args {
                    self.dependencies(arg, row, out);
                }
            }
            Expr::Number(_) | Expr::Text(_) | Expr::Bool(_) | Expr::Error(_) => {}
        }
    }

    fn resolve(&self, reference: &Reference, row: u32) -> Outcome<Rect> {
        let (sheet, reference) = match reference {
            Reference::Sheet(name, reference) => (
                self.workbook
                    .names
                    .get(&name.to_lowercase())
                    .copied()
                    .flatten()
                    .ok_or(ErrorKind::Ref)?,
                &**reference,
            ),
            _ => (self.sheet, reference),
        };
        let target = &self.workbook.sheets[sheet];
        let in_table = |cell: &CellRef| {
            cell.column < target.width && cell.row >= 1 && cell.row <= target.last_row
        };
        match reference {
            Reference::Cell(cell) if in_table(cell) => Ok(Rect {
                sheet,
                rows: (cell.row, cell.row),
                columns: (cell.column, cell.column),
            }),
            Reference::Range(first, second) if in_table(first) && in_table(second) => Ok(Rect {
                sheet,
                rows: (first.row.min(second.row), first.row.max(second.row)),
                columns: (
                    first.column.min(second.column),
                    first.column.max(second.column),
                ),
            }),
            Reference::Columns(first, second) if (*first).max(*second) < target.width => Ok(Rect {
                sheet,
                rows: (2, target.last_row),
                columns: ((*first).min(*second), (*first).max(*second)),
            }),
            Reference::Header { name, this_row } => {
                let column = target
                    .names
                    .get(&name.trim().to_lowercase())
                    .copied()
                    .flatten()
                    .ok_or(ErrorKind::Ref)?;
                let rows = if *this_row {
                    (row, row)
                } else {
                    (2, target.last_row)
                };
                Ok(Rect {
                    sheet,
                    rows,
                    columns: (column, column),
                })
            }
            _ => Err(ErrorKind::Ref),
        }
    }

    fn cell(&self, sheet: usize, row: u32, column: u32) -> Value {
        let target = &self.workbook.sheets[sheet];
        if row == 1 {
            return target.header[column as usize].clone();
        }
        let index = row as usize - 2;
        match target.formula_at[index][column as usize] {
            // Dependencies come first; a missing result is only possible
            // on a cycle, which the graph already marked.
            Some(formula) => self.workbook.results[formula]
                .clone()
                .unwrap_or(Value::Error(ErrorKind::Cycle)),
            None => target.plain[index][column as usize].clone(),
        }
    }

    fn range_values(&self, rect: Rect) -> impl Iterator<Item = Value> + '_ {
        rect.cells()
            .map(move |(row, column)| self.cell(rect.sheet, row, column))
    }

    /// One value from an operand: a one-cell range is its cell, a larger
    /// range is `#VALUE!`.
    fn scalar(&self, operand: Operand) -> Value {
        match operand {
            Operand::Value(value) => value,
            Operand::Range(rect) if rect.height() == 1 && rect.width() == 1 => {
                self.cell(rect.sheet, rect.rows.0, rect.columns.0)
            }
            Operand::Range(_) => Value::Error(ErrorKind::Value),
        }
    }

    fn value(&self, expr: &Expr, row: u32) -> Outcome<Value> {
        match self.scalar(self.eval(expr, row)?) {
            Value::Error(error) => Err(error),
            value => Ok(value),
        }
    }

    fn number(&self, expr: &Expr, row: u32) -> Outcome<f64> {
        to_number(&self.value(expr, row)?)
    }

    fn eval(&self, expr: &Expr, row: u32) -> Outcome<Operand> {
        Ok(Operand::Value(match expr {
            Expr::Number(number) => Value::Number(*number),
            Expr::Text(text) => Value::Text(text.clone()),
            Expr::Bool(value) => Value::Bool(*value),
            Expr::Error(error) => return Err(*error),
            Expr::Ref(reference) => {
                let rect = self.resolve(reference, row)?;
                let local = match reference {
                    Reference::Sheet(_, inner) => &**inner,
                    _ => reference,
                };
                return Ok(match local {
                    Reference::Cell(_) | Reference::Header { this_row: true, .. } => {
                        Operand::Value(self.cell(rect.sheet, rect.rows.0, rect.columns.0))
                    }
                    _ => Operand::Range(rect),
                });
            }
            Expr::Unary(op, inner) => {
                let number = self.number(inner, row)?;
                Value::Number(match op {
                    UnaryOp::Neg => -number,
                    UnaryOp::Plus => number,
                })
            }
            Expr::Binary(op, left, right) => self.binary(*op, left, right, row)?,
            Expr::Call(name, args) => self.call(name, args, row)?,
        }))
    }

    fn binary(&self, op: BinaryOp, left: &Expr, right: &Expr, row: u32) -> Outcome<Value> {
        let left = self.value(left, row)?;
        let right = self.value(right, row)?;
        let arithmetic = |apply: fn(f64, f64) -> Outcome<f64>| -> Outcome<Value> {
            let result = apply(to_number(&left)?, to_number(&right)?)?;
            if result.is_finite() {
                Ok(Value::Number(result))
            } else {
                Err(ErrorKind::Value)
            }
        };
        match op {
            BinaryOp::Add => arithmetic(|a, b| Ok(a + b)),
            BinaryOp::Sub => arithmetic(|a, b| Ok(a - b)),
            BinaryOp::Mul => arithmetic(|a, b| Ok(a * b)),
            BinaryOp::Div => arithmetic(|a, b| {
                if b == 0.0 {
                    Err(ErrorKind::Div0)
                } else {
                    Ok(a / b)
                }
            }),
            BinaryOp::Pow => arithmetic(|a, b| Ok(libm::pow(a, b))),
            BinaryOp::Concat => Ok(Value::Text(self.text(&left)? + &self.text(&right)?)),
            BinaryOp::Eq => Ok(Value::Bool(compare(&left, &right) == Some(Ordering::Equal))),
            BinaryOp::Ne => Ok(Value::Bool(compare(&left, &right) != Some(Ordering::Equal))),
            BinaryOp::Lt => Ok(Value::Bool(order(&left, &right) == Ordering::Less)),
            BinaryOp::Le => Ok(Value::Bool(order(&left, &right) != Ordering::Greater)),
            BinaryOp::Gt => Ok(Value::Bool(order(&left, &right) == Ordering::Greater)),
            BinaryOp::Ge => Ok(Value::Bool(order(&left, &right) != Ordering::Less)),
        }
    }

    /// A value as text for `&`, `CONCAT`, and `LEN`.
    fn text(&self, value: &Value) -> Outcome<String> {
        match value {
            Value::Error(error) => Err(*error),
            value => Ok(crate::render(
                value,
                &self.workbook.sheets[self.sheet].format,
            )),
        }
    }

    /// The values of each argument: a range's cells row by row, or the one
    /// value (which may be an error; callers decide).
    fn each(
        &self,
        args: &[Expr],
        row: u32,
        mut visit: impl FnMut(Value, bool) -> Outcome<()>,
    ) -> Outcome<()> {
        for arg in args {
            match self.eval(arg, row) {
                Ok(Operand::Range(rect)) => {
                    for value in self.range_values(rect) {
                        visit(value, true)?;
                    }
                }
                Ok(Operand::Value(value)) => visit(value, false)?,
                Err(error) => visit(Value::Error(error), false)?,
            }
        }
        Ok(())
    }

    /// The numbers of the arguments as `SUM` reads them: numbers in ranges,
    /// scalars coerced, errors propagated.
    fn numbers(&self, args: &[Expr], row: u32) -> Outcome<Vec<f64>> {
        let mut out = Vec::new();
        self.each(args, row, |value, in_range| {
            match (value, in_range) {
                (Value::Error(error), _) => return Err(error),
                (Value::Number(number), _) => out.push(number),
                (_, true) => {}
                (value, false) => out.push(to_number(&value)?),
            }
            Ok(())
        })?;
        Ok(out)
    }

    fn call(&self, name: &str, args: &[Expr], row: u32) -> Outcome<Value> {
        let arity = |min: usize, max: usize| {
            if args.len() < min || args.len() > max {
                Err(ErrorKind::Value)
            } else {
                Ok(())
            }
        };
        let number = |value: f64| {
            if value.is_finite() {
                Ok(Value::Number(value))
            } else {
                Err(ErrorKind::Value)
            }
        };
        match name {
            "SUM" => number(self.numbers(args, row)?.iter().sum()),
            "AVERAGE" | "AVG" => {
                let numbers = self.numbers(args, row)?;
                if numbers.is_empty() {
                    return Err(ErrorKind::Div0);
                }
                number(numbers.iter().sum::<f64>() / numbers.len() as f64)
            }
            "MIN" | "MAX" => {
                let numbers = self.numbers(args, row)?;
                let pick = if name == "MIN" { f64::min } else { f64::max };
                Ok(Value::Number(
                    numbers.into_iter().reduce(pick).unwrap_or(0.0),
                ))
            }
            "COUNT" | "COUNTA" => {
                let mut count = 0usize;
                self.each(args, row, |value, _| {
                    let counted = match value {
                        Value::Number(_) => true,
                        Value::Empty => false,
                        _ => name == "COUNTA",
                    };
                    count += usize::from(counted);
                    Ok(())
                })?;
                Ok(Value::Number(count as f64))
            }
            "ROUND" => {
                arity(1, 2)?;
                let value = self.number(&args[0], row)?;
                let digits = match args.get(1) {
                    Some(arg) => self.number(arg, row)?.trunc().clamp(-400.0, 400.0) as i32,
                    None => 0,
                };
                number(number::round_digits(value, digits))
            }
            "ABS" => {
                arity(1, 1)?;
                number(self.number(&args[0], row)?.abs())
            }
            "IF" => {
                arity(2, 3)?;
                if to_bool(&self.value(&args[0], row)?)? {
                    self.value(&args[1], row)
                } else {
                    match args.get(2) {
                        Some(arg) => self.value(arg, row),
                        None => Ok(Value::Bool(false)),
                    }
                }
            }
            "AND" | "OR" => {
                let mut found = Vec::new();
                self.each(args, row, |value, in_range| {
                    match (value, in_range) {
                        (Value::Error(error), _) => return Err(error),
                        (Value::Bool(value), _) => found.push(value),
                        (Value::Number(value), _) => found.push(value != 0.0),
                        (_, true) => {}
                        (value, false) => found.push(to_bool(&value)?),
                    }
                    Ok(())
                })?;
                if found.is_empty() {
                    return Err(ErrorKind::Value);
                }
                Ok(Value::Bool(if name == "AND" {
                    found.iter().all(|&value| value)
                } else {
                    found.iter().any(|&value| value)
                }))
            }
            "NOT" => {
                arity(1, 1)?;
                Ok(Value::Bool(!to_bool(&self.value(&args[0], row)?)?))
            }
            "CONCAT" => {
                let mut out = String::new();
                self.each(args, row, |value, _| {
                    out.push_str(&self.text(&value)?);
                    Ok(())
                })?;
                Ok(Value::Text(out))
            }
            "LEN" => {
                arity(1, 1)?;
                let text = self.text(&self.value(&args[0], row)?)?;
                Ok(Value::Number(text.chars().count() as f64))
            }
            "LOOKUP" => {
                arity(3, 3)?;
                let wanted = self.value(&args[0], row)?;
                let search = self.cells_of(&args[1], row)?;
                let result = self.cells_of(&args[2], row)?;
                if search.len() != result.len() {
                    return Err(ErrorKind::Value);
                }
                let found = search.iter().position(|value| {
                    !matches!(value, Value::Error(_))
                        && compare(&wanted, value) == Some(Ordering::Equal)
                });
                match found.map(|index| result[index].clone()) {
                    Some(Value::Error(error)) => Err(error),
                    Some(value) => Ok(value),
                    None => Err(ErrorKind::NotAvailable),
                }
            }
            _ => Err(ErrorKind::Name),
        }
    }

    /// The cells of a one-row or one-column range (a single value counts
    /// as one cell).
    fn cells_of(&self, expr: &Expr, row: u32) -> Outcome<Vec<Value>> {
        match self.eval(expr, row)? {
            Operand::Value(Value::Error(error)) => Err(error),
            Operand::Value(value) => Ok(vec![value]),
            Operand::Range(rect) if rect.height() <= 1 || rect.width() <= 1 => {
                Ok(self.range_values(rect).collect())
            }
            Operand::Range(_) => Err(ErrorKind::Value),
        }
    }
}

fn to_number(value: &Value) -> Outcome<f64> {
    match value {
        Value::Number(number) => Ok(*number),
        Value::Bool(value) => Ok(f64::from(u8::from(*value))),
        Value::Empty => Ok(0.0),
        Value::Text(_) => Err(ErrorKind::Value),
        Value::Error(error) => Err(*error),
    }
}

fn to_bool(value: &Value) -> Outcome<bool> {
    match value {
        Value::Number(number) => Ok(*number != 0.0),
        Value::Bool(value) => Ok(*value),
        Value::Empty => Ok(false),
        Value::Text(_) => Err(ErrorKind::Value),
        Value::Error(error) => Err(*error),
    }
}

/// The comparison of two non-error values of the same kind (empty taking
/// the other's kind); `None` for different kinds.
fn compare(left: &Value, right: &Value) -> Option<Ordering> {
    match (left, right) {
        (Value::Empty, Value::Empty) => Some(Ordering::Equal),
        (Value::Number(a), Value::Number(b)) => a.partial_cmp(b),
        (Value::Number(a), Value::Empty) => a.partial_cmp(&0.0),
        (Value::Empty, Value::Number(b)) => 0.0.partial_cmp(b),
        (Value::Text(a), Value::Text(b)) => Some(a.to_lowercase().cmp(&b.to_lowercase())),
        (Value::Text(a), Value::Empty) => Some(a.to_lowercase().as_str().cmp("")),
        (Value::Empty, Value::Text(b)) => Some("".cmp(b.to_lowercase().as_str())),
        (Value::Bool(a), Value::Bool(b)) => Some(a.cmp(b)),
        (Value::Bool(a), Value::Empty) => Some(a.cmp(&false)),
        (Value::Empty, Value::Bool(b)) => Some(false.cmp(b)),
        _ => None,
    }
}

/// The order of two values: [`compare`], else number < text < boolean.
fn order(left: &Value, right: &Value) -> Ordering {
    let rank = |value: &Value| match value {
        Value::Number(_) | Value::Empty => 0,
        Value::Text(_) => 1,
        Value::Bool(_) => 2,
        Value::Error(_) => 3,
    };
    compare(left, right).unwrap_or_else(|| rank(left).cmp(&rank(right)))
}

/// Strongly connected components of `edges` (node to the nodes it
/// depends on), each listed after every component it reaches. Iterative
/// Tarjan: no recursion, so long chains cannot overflow the stack.
fn components(edges: &[Vec<usize>]) -> Vec<Vec<usize>> {
    const UNSEEN: usize = usize::MAX;
    let count = edges.len();
    let mut index = vec![UNSEEN; count];
    let mut low = vec![0; count];
    let mut on_stack = vec![false; count];
    let mut stack = Vec::new();
    let mut out = Vec::new();
    let mut next = 0;
    // (node, position of the next edge to follow).
    let mut work: Vec<(usize, usize)> = Vec::new();
    for root in 0..count {
        if index[root] != UNSEEN {
            continue;
        }
        work.push((root, 0));
        while let Some(&mut (node, ref mut edge)) = work.last_mut() {
            if *edge == 0 && index[node] == UNSEEN {
                index[node] = next;
                low[node] = next;
                next += 1;
                stack.push(node);
                on_stack[node] = true;
            }
            if let Some(&target) = edges[node].get(*edge) {
                *edge += 1;
                if index[target] == UNSEEN {
                    work.push((target, 0));
                } else if on_stack[target] {
                    low[node] = low[node].min(index[target]);
                }
                continue;
            }
            work.pop();
            if let Some(&(parent, _)) = work.last() {
                low[parent] = low[parent].min(low[node]);
            }
            if low[node] == index[node] {
                let mut component = Vec::new();
                while let Some(member) = stack.pop() {
                    on_stack[member] = false;
                    component.push(member);
                    if member == node {
                        break;
                    }
                }
                component.sort_unstable();
                out.push(component);
            }
        }
    }
    out
}
