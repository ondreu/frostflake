//! The syntax tree of a formula (see docs/table-formulas.md, Grammar).

use crate::value::ErrorKind;

/// A cell address. `column` is 0-based (`A` = 0); `row` is 1-based as in
/// the docs: row 1 is the header, row 2 the first body row. Out-of-range
/// numbers saturate; the evaluator turns them into `#REF!`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct CellRef {
    pub column: u32,
    pub row: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Reference {
    /// `B2`.
    Cell(CellRef),
    /// `B2:C5`, corners as written (the evaluator normalizes them).
    Range(CellRef, CellRef),
    /// `B:D`: whole columns' body rows; 0-based columns as written.
    Columns(u32, u32),
    /// A cell or range qualified by a workbook sheet name.
    Sheet(String, Box<Reference>),
    /// `[Name]` (`this_row` false) or `[@Name]` (true); `]]` already read
    /// as `]`.
    Header { name: String, this_row: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnaryOp {
    Neg,
    Plus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinaryOp {
    Add,
    Sub,
    Mul,
    Div,
    Pow,
    Concat,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Number(f64),
    Text(String),
    Bool(bool),
    Ref(Reference),
    Unary(UnaryOp, Box<Expr>),
    Binary(BinaryOp, Box<Expr>, Box<Expr>),
    /// A function call; the name is upper-cased.
    Call(String, Vec<Expr>),
    /// A part that evaluates to an error, such as a bare name (`#NAME?`).
    Error(ErrorKind),
}
