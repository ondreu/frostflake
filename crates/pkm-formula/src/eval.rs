//! Evaluation, dependency graph, and cycle detection.
//!
//! Formula cells are parsed once, their references collected statically
//! (ranges expanded, both `IF` branches), and the graph of formula cells
//! split into strongly connected components with an iterative Tarjan.
//! Tarjan emits a component only after every component it reaches, so its
//! output order evaluates dependencies first. Cells on a cycle are
//! `#CYCLE!`; every other formula is evaluated exactly once.
//!
//! A sheet has no edge a formula can fall off: a cell past the table is
//! empty, as in a spreadsheet. A range keeps the size it is written with, and
//! only the part of it inside the table is ever walked or copied.

use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::rc::Rc;

use crate::ast::{BinaryOp, CellRef, Expr, Reference, UnaryOp};
use crate::functions::Run;
use crate::number::{self, NumberFormat};
use crate::value::{DateLook, ErrorKind, Show, Value};
use crate::{Cell, Table};

/// The size of a spreadsheet; a reference past it is `#REF!`.
pub(crate) const MAX_ROWS: u32 = 1_048_576;
pub(crate) const MAX_COLUMNS: u32 = 16_384;
/// The most empty cells past the table that are gone through one by one.
const MAX_REST: u64 = 2_000_000;

/// A rectangle of sheet coordinates: rows 1-based (1 is the header),
/// columns 0-based, both inclusive. `rows.0 > rows.1` is empty.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) struct Rect {
    pub sheet: usize,
    pub rows: (u32, u32),
    pub columns: (u32, u32),
}

impl Rect {
    pub fn height(self) -> u32 {
        (self.rows.1 + 1).saturating_sub(self.rows.0)
    }

    pub fn width(self) -> u32 {
        (self.columns.1 + 1).saturating_sub(self.columns.0)
    }

    /// The range of `other`'s size that starts where this one does.
    pub fn sized_as(self, other: Self) -> Self {
        Self {
            sheet: self.sheet,
            rows: (
                self.rows.0,
                (self.rows.0 + other.height())
                    .saturating_sub(1)
                    .min(MAX_ROWS),
            ),
            columns: (
                self.columns.0,
                (self.columns.0 + other.width())
                    .saturating_sub(1)
                    .min(MAX_COLUMNS - 1),
            ),
        }
    }

    fn is_cell(self) -> bool {
        self.height() == 1 && self.width() == 1
    }

    fn cells(self) -> impl Iterator<Item = (u32, u32)> {
        (self.rows.0..=self.rows.1)
            .filter(move |_| self.rows.0 <= self.rows.1)
            .flat_map(move |row| (self.columns.0..=self.columns.1).map(move |column| (row, column)))
    }
}

/// Values worked out for more than one cell. `rows` and `columns` are the
/// size it stands for; `cells` holds the part that can differ, row by row,
/// and every other place holds `rest`.
#[derive(Clone)]
pub(crate) struct Array {
    pub rows: u32,
    pub columns: u32,
    width: u32,
    cells: Vec<Value>,
    rest: Value,
}

impl Array {
    fn single(value: Value) -> Self {
        Self {
            rows: 1,
            columns: 1,
            width: 1,
            cells: vec![value],
            rest: Value::Empty,
        }
    }

    /// `width` values to a row.
    pub fn new(width: u32, cells: Vec<Value>) -> Self {
        Self {
            rows: (cells.len() as u32).checked_div(width).unwrap_or(0),
            columns: width,
            width,
            cells,
            rest: Value::Empty,
        }
    }

    /// One row or one column of it.
    pub fn row(&self, row: u32) -> Self {
        let cells = (0..self.width).map(|column| self.get(row, column).clone());
        Self {
            rows: 1,
            columns: self.columns,
            width: self.width,
            cells: cells.collect(),
            rest: self.rest.clone(),
        }
    }

    pub fn column(&self, column: u32) -> Self {
        let cells = (0..self.height()).map(|row| self.get(row, column).clone());
        Self {
            rows: self.rows,
            columns: 1,
            width: 1,
            cells: cells.collect(),
            rest: self.rest.clone(),
        }
    }

    /// The rows that are held.
    pub fn height(&self) -> u32 {
        (self.cells.len() as u32)
            .checked_div(self.width)
            .unwrap_or(0)
    }

    /// The columns that are held.
    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn get(&self, row: u32, column: u32) -> &Value {
        if row < self.height() && column < self.width {
            &self.cells[(row * self.width + column) as usize]
        } else {
            &self.rest
        }
    }

    /// The value for a place in a larger result: one row or column serves
    /// them all, and past its end there is nothing.
    fn spread(&self, row: u32, column: u32) -> Value {
        let row = if self.rows == 1 { 0 } else { row };
        let column = if self.columns == 1 { 0 } else { column };
        if row >= self.rows || column >= self.columns {
            return Value::Error(ErrorKind::NotAvailable);
        }
        self.get(row, column).clone()
    }

    pub fn rest(&self) -> &Value {
        &self.rest
    }

    /// How many places hold the rest.
    pub fn left_out(&self) -> u64 {
        u64::from(self.rows) * u64::from(self.columns) - self.cells.len() as u64
    }

    /// Every value, the held ones first. The empty ones past the table are
    /// left out: no function that reads a list counts them.
    pub fn values(&self) -> Outcome<impl Iterator<Item = Value> + '_> {
        let rest = match self.rest {
            Value::Empty => 0,
            _ => self.left_out(),
        };
        if rest > MAX_REST {
            return Err(ErrorKind::Num);
        }
        Ok(self
            .cells
            .iter()
            .cloned()
            .chain(std::iter::repeat_n(self.rest.clone(), rest as usize)))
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
    /// As its first date is written.
    dates: DateLook,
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
    /// The ranges copied last: a column of lookups copies its table once.
    /// All a range holds is worked out before the first formula that reads
    /// it, so a copy stays right.
    copies: RefCell<Vec<(Rect, Rc<Array>)>>,
    /// The size of the largest sheet.
    rows: u32,
    columns: u32,
}

/// One formula being worked out: its workbook and the cell it stands in.
#[derive(Clone, Copy)]
pub(crate) struct Evaluation<'a> {
    workbook: &'a Workbook,
    sheet: usize,
    pub row: u32,
    pub column: u32,
}

pub(crate) fn recalculate_workbook(tables: &[(&str, &Table)]) -> Vec<Vec<Vec<Option<Value>>>> {
    let mut formulas = Vec::new();
    let mut names = HashMap::new();
    let sheets: Vec<Sheet> = tables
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
    let largest = |size: fn(&Sheet) -> u32| sheets.iter().map(size).max().unwrap_or(1).max(1);
    let mut workbook = Workbook {
        rows: largest(|sheet| sheet.last_row),
        columns: largest(|sheet| sheet.width),
        sheets,
        names,
        copies: RefCell::default(),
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
    let width = table.width();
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
    let dates = plain
        .iter()
        .flatten()
        .find_map(|value: &Value| match value.show() {
            Some(Show::Date(look) | Show::DateTime(look)) => Some(look),
            _ => None,
        });
    Sheet {
        dates: dates.unwrap_or(DateLook::Iso),
        format,
        width: width as u32,
        last_row: table.rows.len() as u32 + 1,
        header: (0..width)
            .map(|column| {
                table
                    .header
                    .get(column)
                    .map_or(Value::Empty, |text| number::read_plain(text, &format))
            })
            .collect(),
        plain,
        formula_at,
        names,
    }
}

/// An evaluated operand: one value, a rectangle of cells, or values worked
/// out from one.
pub(crate) enum Operand {
    Value(Value),
    Range(Rect),
    Array(Rc<Array>),
}

impl From<Array> for Operand {
    fn from(array: Array) -> Self {
        Self::Array(Rc::new(array))
    }
}

impl From<Value> for Operand {
    fn from(value: Value) -> Self {
        Self::Value(value)
    }
}

pub(crate) type Outcome<T> = Result<T, ErrorKind>;

impl Workbook {
    fn at(&self, formula: &Formula) -> Evaluation<'_> {
        Evaluation {
            workbook: self,
            sheet: formula.sheet,
            row: formula.row,
            column: formula.column,
        }
    }

    fn run(&mut self) {
        let edges: Vec<Vec<usize>> = self
            .formulas
            .iter()
            .map(|formula| {
                let mut out = Vec::new();
                self.at(formula).dependencies(&formula.expr, &mut out);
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
                    let at = self.at(formula);
                    let value = at.eval(&formula.expr).map(|operand| at.scalar(operand));
                    match value.unwrap_or_else(Value::Error) {
                        Value::Number(number) | Value::Shown(number, _) if !number.is_finite() => {
                            Value::Error(ErrorKind::Num)
                        }
                        // `-0` renders `0`; a float pattern matches both zeros.
                        Value::Number(0.0) => Value::Number(0.0),
                        Value::Shown(0.0, show) => Value::Shown(0.0, show),
                        other => other,
                    }
                };
                self.results[index] = Some(value);
            }
        }
    }
}

impl<'a> Evaluation<'a> {
    /// How the sheet writes its dates.
    pub fn date_look(&self) -> DateLook {
        self.workbook.sheets[self.sheet].dates
    }

    pub fn format(&self) -> &'a NumberFormat {
        &self.workbook.sheets[self.sheet].format
    }

    /// The part of a range that is inside its table.
    fn inside(&self, rect: Rect) -> Rect {
        let target = &self.workbook.sheets[rect.sheet];
        // An empty range has its first row past its last.
        let rows = (rect.rows.0, rect.rows.1.min(target.last_row));
        if rect.columns.0 >= target.width {
            return Rect {
                rows: (1, 0),
                ..rect
            };
        }
        Rect {
            rows,
            columns: (rect.columns.0, rect.columns.1.min(target.width - 1)),
            ..rect
        }
    }

    /// The formula cells of a range.
    fn reads(&self, rect: Rect, out: &mut Vec<usize>) {
        let sheet = &self.workbook.sheets[rect.sheet];
        for (row, column) in self.inside(rect).cells() {
            if row >= 2
                && let Some(index) = sheet.formula_at[row as usize - 2][column as usize]
            {
                out.push(index);
            }
        }
    }

    /// The formula cells `expr` reads, statically.
    fn dependencies(&self, expr: &Expr, out: &mut Vec<usize>) {
        match expr {
            Expr::Ref(reference) => {
                if let Ok(rect) = self.resolve(reference) {
                    self.reads(rect, out);
                }
            }
            Expr::Unary(_, inner) => self.dependencies(inner, out),
            Expr::Binary(_, left, right) => {
                self.dependencies(left, out);
                self.dependencies(right, out);
            }
            // Where a cell is does not depend on what it holds.
            Expr::Call(name, _)
                if matches!(name.as_str(), "ROW" | "COLUMN" | "ROWS" | "COLUMNS") => {}
            Expr::Call(name, args) => {
                // The values `SUMIF` adds are as many as the cells it looks
                // at, however many are written.
                if matches!(name.as_str(), "SUMIF" | "AVERAGEIF")
                    && let [Expr::Ref(looked), _, Expr::Ref(added)] = args.as_slice()
                    && let (Ok(looked), Ok(added)) = (self.resolve(looked), self.resolve(added))
                {
                    self.reads(added.sized_as(looked), out);
                }
                for arg in args {
                    self.dependencies(arg, out);
                }
            }
            Expr::Number(_) | Expr::Text(_) | Expr::Bool(_) | Expr::Error(_) | Expr::Missing => {}
        }
    }

    fn resolve(&self, reference: &Reference) -> Outcome<Rect> {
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
        let on_sheet = |cell: &CellRef| cell.column < MAX_COLUMNS && cell.row <= MAX_ROWS;
        match reference {
            Reference::Cell(cell) if on_sheet(cell) => Ok(Rect {
                sheet,
                rows: (cell.row, cell.row),
                columns: (cell.column, cell.column),
            }),
            Reference::Range(first, second) if on_sheet(first) && on_sheet(second) => Ok(Rect {
                sheet,
                rows: (first.row.min(second.row), first.row.max(second.row)),
                columns: (
                    first.column.min(second.column),
                    first.column.max(second.column),
                ),
            }),
            Reference::Columns(first, second) if (*first).max(*second) < MAX_COLUMNS => Ok(Rect {
                sheet,
                rows: (1, MAX_ROWS),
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
                    (self.row, self.row)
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

    /// What a cell holds; past the table nothing.
    pub fn cell(&self, sheet: usize, row: u32, column: u32) -> Value {
        let target = &self.workbook.sheets[sheet];
        if row > target.last_row || column >= target.width {
            return Value::Empty;
        }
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

    /// Whether a cell holds a `SUBTOTAL`, which other subtotals leave out.
    fn is_subtotal(&self, sheet: usize, row: u32, column: u32) -> bool {
        row >= 2
            && self.workbook.sheets[sheet].formula_at[row as usize - 2][column as usize]
                .is_some_and(|index| {
                    matches!(&self.workbook.formulas[index].expr, Expr::Call(name, _) if name == "SUBTOTAL")
                })
    }

    /// One value from an operand: a one-cell range is its cell, a larger
    /// range is `#VALUE!`.
    pub fn scalar(&self, operand: Operand) -> Value {
        match operand {
            Operand::Value(value) => value,
            Operand::Range(rect) if rect.is_cell() => {
                self.cell(rect.sheet, rect.rows.0, rect.columns.0)
            }
            Operand::Array(array) if array.rows == 1 && array.columns == 1 => {
                array.get(0, 0).clone()
            }
            _ => Value::Error(ErrorKind::Value),
        }
    }

    /// Whether an operand is one value, not several.
    pub fn is_one(&self, operand: &Operand) -> bool {
        match operand {
            Operand::Value(_) => true,
            Operand::Range(rect) => rect.is_cell(),
            Operand::Array(array) => array.rows == 1 && array.columns == 1,
        }
    }

    /// An operand as an array, no larger than the largest sheet.
    pub fn array(&self, operand: Operand) -> Rc<Array> {
        const COPIES: usize = 8;
        let rect = match operand {
            Operand::Value(value) => return Rc::new(Array::single(value)),
            Operand::Array(array) => return array,
            Operand::Range(rect) => rect,
        };
        let mut copies = self.workbook.copies.borrow_mut();
        if let Some((_, copy)) = copies.iter().find(|(of, _)| *of == rect) {
            return copy.clone();
        }
        let height = rect.height().min(self.workbook.rows);
        let width = rect.width().min(self.workbook.columns);
        let cells = (0..height)
            .flat_map(|row| (0..width).map(move |column| (row, column)))
            .map(|(row, column)| self.cell(rect.sheet, rect.rows.0 + row, rect.columns.0 + column))
            .collect();
        let copy = Rc::new(Array {
            rows: rect.height(),
            columns: rect.width(),
            width,
            cells,
            rest: Value::Empty,
        });
        if copies.len() == COPIES {
            copies.remove(0);
        }
        copies.push((rect, copy.clone()));
        copy
    }

    /// The value of an argument; an error in it is the outcome.
    pub fn value(&self, expr: &Expr) -> Outcome<Value> {
        match self.scalar(self.eval(expr)?) {
            Value::Error(error) => Err(error),
            value => Ok(value),
        }
    }

    pub fn number(&self, expr: &Expr) -> Outcome<f64> {
        self.to_number(&self.value(expr)?)
    }

    /// A value as arithmetic takes it: a text that reads as a number is that
    /// number, as in a spreadsheet.
    pub fn to_number(self, value: &Value) -> Outcome<f64> {
        match value {
            Value::Number(number) | Value::Shown(number, _) => Ok(*number),
            Value::Bool(value) => Ok(f64::from(u8::from(*value))),
            Value::Empty => Ok(0.0),
            Value::Text(text) => number::read_number(text.trim(), self.format())
                .and_then(|value| value.as_number())
                .ok_or(ErrorKind::Value),
            Value::Error(error) => Err(*error),
        }
    }

    pub fn eval(&self, expr: &Expr) -> Outcome<Operand> {
        Ok(match expr {
            Expr::Number(number) => Value::Number(*number).into(),
            Expr::Text(text) => Value::Text(text.clone()).into(),
            Expr::Bool(value) => Value::Bool(*value).into(),
            Expr::Error(error) => return Err(*error),
            Expr::Missing => Value::Empty.into(),
            Expr::Ref(reference) => Operand::Range(self.resolve(reference)?),
            Expr::Unary(op, inner) => {
                let inner = self.eval(inner)?;
                self.lift(vec![inner], &|values| self.unary(*op, &values[0]))
            }
            Expr::Binary(op, left, right) => {
                let operands = vec![self.operand(left), self.operand(right)];
                self.lift(operands, &|values| self.binary(*op, &values[0], &values[1]))
            }
            Expr::Call(name, args) => return self.call(name, args),
        })
    }

    /// `apply` for one value each, or place by place where an operand has
    /// several: one row, column or value serves for all.
    pub fn lift(
        &self,
        operands: Vec<Operand>,
        apply: &dyn Fn(&[Value]) -> Outcome<Value>,
    ) -> Operand {
        let applied = |values: &[Value]| apply(values).unwrap_or_else(Value::Error);
        if operands.iter().all(|operand| self.is_one(operand)) {
            let values: Vec<Value> = operands.into_iter().map(|one| self.scalar(one)).collect();
            return Operand::Value(applied(&values));
        }
        let arrays: Vec<Rc<Array>> = operands.into_iter().map(|one| self.array(one)).collect();
        let size = |of: fn(&Array) -> u32| arrays.iter().map(|array| of(array)).max().unwrap_or(0);
        // An empty range among them leaves nothing to work out.
        let rows = if arrays.iter().any(|array| array.rows == 0) {
            0
        } else {
            size(|array| array.rows)
        };
        let columns = size(|array| array.columns);
        let height = size(Array::height).min(rows);
        let width = size(Array::width).min(columns);
        let cells = (0..height)
            .flat_map(|row| (0..width).map(move |column| (row, column)))
            .map(|(row, column)| {
                let values: Vec<Value> = arrays
                    .iter()
                    .map(|array| array.spread(row, column))
                    .collect();
                applied(&values)
            })
            .collect::<Vec<Value>>();
        let whole = u64::from(rows) * u64::from(columns) == cells.len() as u64;
        let rest = if whole {
            Value::Empty
        } else {
            let values: Vec<Value> = arrays
                .iter()
                .map(|array| match (array.rows, array.columns) {
                    (1, 1) => array.get(0, 0).clone(),
                    _ => array.rest.clone(),
                })
                .collect();
            applied(&values)
        };
        Array {
            rows,
            columns,
            width,
            cells,
            rest,
        }
        .into()
    }

    fn unary(&self, op: UnaryOp, value: &Value) -> Outcome<Value> {
        let number = self.to_number(value)?;
        Ok(match op {
            UnaryOp::Plus => value.clone(),
            UnaryOp::Neg => Value::number(-number, number::negated(value.show())),
            UnaryOp::Percent => {
                let percent = Show::Percent {
                    decimals: 0,
                    spaced: false,
                };
                Value::Shown(number / 100.0, percent)
            }
        })
    }

    fn binary(&self, op: BinaryOp, left: &Value, right: &Value) -> Outcome<Value> {
        for value in [left, right] {
            if let Value::Error(error) = value {
                return Err(*error);
            }
        }
        let arithmetic = |apply: fn(f64, f64) -> Outcome<f64>| -> Outcome<Value> {
            let result = apply(self.to_number(left)?, self.to_number(right)?)?;
            if !result.is_finite() {
                return Err(ErrorKind::Num);
            }
            let show = number::combined(op, left.show(), right.show());
            Ok(Value::number(result, show))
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
            BinaryOp::Pow => arithmetic(power),
            BinaryOp::Concat => Ok(Value::Text(self.text(left)? + &self.text(right)?)),
            BinaryOp::Eq => Ok(Value::Bool(compare(left, right) == Some(Ordering::Equal))),
            BinaryOp::Ne => Ok(Value::Bool(compare(left, right) != Some(Ordering::Equal))),
            BinaryOp::Lt => Ok(Value::Bool(order(left, right) == Ordering::Less)),
            BinaryOp::Le => Ok(Value::Bool(order(left, right) != Ordering::Greater)),
            BinaryOp::Gt => Ok(Value::Bool(order(left, right) == Ordering::Greater)),
            BinaryOp::Ge => Ok(Value::Bool(order(left, right) != Ordering::Less)),
        }
    }

    /// A value as text for `&`, `CONCAT`, and `LEN`: as a cell shows it.
    pub fn text(&self, value: &Value) -> Outcome<String> {
        match value {
            Value::Error(error) => Err(*error),
            Value::Number(number) | Value::Shown(number, _) if crate::joins_plain() => {
                let format = NumberFormat {
                    group: None,
                    ..*self.format()
                };
                Ok(crate::render(&Value::Number(*number), &format))
            }
            value => Ok(crate::render(value, self.format())),
        }
    }

    /// The values of each argument: a range's or an array's one by one with
    /// `true`, or the one value (which may be an error; callers decide).
    pub fn each(
        &self,
        args: &[Expr],
        visit: impl FnMut(Value, bool) -> Outcome<()>,
    ) -> Outcome<()> {
        self.each_but_subtotals(args, false, visit)
    }

    pub fn each_but_subtotals(
        &self,
        args: &[Expr],
        subtotals: bool,
        mut visit: impl FnMut(Value, bool) -> Outcome<()>,
    ) -> Outcome<()> {
        for arg in args {
            match self.eval(arg) {
                Ok(Operand::Range(rect)) => {
                    for (row, column) in self.inside(rect).cells() {
                        if !(subtotals && self.is_subtotal(rect.sheet, row, column)) {
                            visit(self.cell(rect.sheet, row, column), true)?;
                        }
                    }
                }
                Ok(Operand::Array(array)) => {
                    for value in array.values()? {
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
    /// scalars coerced, errors propagated; and the look they share.
    pub fn numbers(&self, args: &[Expr]) -> Outcome<(Vec<f64>, Option<Show>)> {
        let mut out = Vec::new();
        let mut looks = number::Looks::default();
        self.each(args, |value, in_range| {
            match (&value, in_range) {
                (Value::Error(error), _) => return Err(*error),
                (Value::Number(number) | Value::Shown(number, _), _) => {
                    out.push(*number);
                    looks.add(value.show());
                }
                (_, true) => {}
                (value, false) => out.push(self.to_number(value)?),
            }
            Ok(())
        })?;
        Ok((out, looks.shared()))
    }

    /// The table gives what a function takes and what computes it, so a
    /// function can only be called when it is listed there.
    fn call(&self, name: &str, args: &[Expr]) -> Outcome<Operand> {
        let function = crate::functions::find(name).ok_or(ErrorKind::Name)?;
        if !function.takes(args.len()) {
            return Err(ErrorKind::Value);
        }
        match function.run {
            Run::Whole(run) => run(self, args),
            Run::List(run) => run(self, args).map(Operand::Value),
            Run::Any(run) => Ok(self.lift(self.operands(args), &|values| run(self, values))),
            Run::Each(run) => Ok(self.lift(self.operands(args), &|values| {
                for value in values {
                    if let Value::Error(error) = value {
                        return Err(*error);
                    }
                }
                run(self, values)
            })),
        }
    }

    /// An operand whose error waits its turn: the first one from the left wins.
    fn operand(&self, expr: &Expr) -> Operand {
        self.eval(expr)
            .unwrap_or_else(|error| Value::Error(error).into())
    }

    pub fn operands(&self, args: &[Expr]) -> Vec<Operand> {
        args.iter().map(|arg| self.operand(arg)).collect()
    }
}

/// `^` as spreadsheets have it: `0^0` and the root of a negative number are
/// `#NUM!`, and 0 to a negative power divides by zero.
pub(crate) fn power(base: f64, exponent: f64) -> Outcome<f64> {
    if base == 0.0 && exponent < 0.0 {
        return Err(ErrorKind::Div0);
    }
    let result = libm::pow(base, exponent);
    if (base == 0.0 && exponent == 0.0) || !result.is_finite() {
        return Err(ErrorKind::Num);
    }
    Ok(result)
}

pub(crate) fn to_bool(value: &Value) -> Outcome<bool> {
    match value {
        Value::Number(number) | Value::Shown(number, _) => Ok(*number != 0.0),
        Value::Bool(value) => Ok(*value),
        Value::Empty => Ok(false),
        Value::Text(text) if text.eq_ignore_ascii_case("TRUE") => Ok(true),
        Value::Text(text) if text.eq_ignore_ascii_case("FALSE") => Ok(false),
        Value::Text(_) => Err(ErrorKind::Value),
        Value::Error(error) => Err(*error),
    }
}

/// The comparison of two non-error values of the same kind (empty taking
/// the other's kind); `None` for different kinds.
pub(crate) fn compare(left: &Value, right: &Value) -> Option<Ordering> {
    match (left.as_number(), right.as_number()) {
        // As shown: 0.1+0.2 is 0.3.
        (Some(a), Some(b)) => return number::round15(a).partial_cmp(&number::round15(b)),
        (Some(a), None) if *right == Value::Empty => return a.partial_cmp(&0.0),
        (None, Some(b)) if *left == Value::Empty => return 0.0.partial_cmp(&b),
        _ => {}
    }
    match (left, right) {
        (Value::Empty, Value::Empty) => Some(Ordering::Equal),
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
pub(crate) fn order(left: &Value, right: &Value) -> Ordering {
    let rank = |value: &Value| match value {
        Value::Number(_) | Value::Shown(..) | Value::Empty => 0,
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
