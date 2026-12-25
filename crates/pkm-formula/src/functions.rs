//! The functions a formula can call. [`FUNCTIONS`] is the only list: the
//! evaluator calls through it, the grid's suggestions and what the AI and MCP
//! clients are told are generated from it, and a formula that names anything
//! else is explained with the closest entries.

use std::cmp::Ordering;

use crate::ast::Expr;
use crate::eval::{Evaluation, Outcome, compare, to_bool};
use crate::number;
use crate::parser::parse;
use crate::value::{ErrorKind, Value};

type Run = fn(&Evaluation<'_>, &[Expr], u32) -> Outcome<Value>;

pub struct Function {
    pub name: &'static str,
    /// Another name of the same function.
    pub alias: Option<&'static str>,
    /// `[x]` may be left out; a last `…` takes any number.
    pub args: &'static [&'static str],
    /// What it gives, in a few words.
    pub about: &'static str,
    pub(crate) run: Run,
}

const fn function(
    name: &'static str,
    args: &'static [&'static str],
    about: &'static str,
    run: Run,
) -> Function {
    Function {
        name,
        alias: None,
        args,
        about,
        run,
    }
}

pub const FUNCTIONS: &[Function] = &[
    function("SUM", &["value", "…"], "Adds numbers", |at, args, row| {
        finite(at.numbers(args, row)?.iter().sum())
    }),
    Function {
        name: "AVERAGE",
        alias: Some("AVG"),
        args: &["value", "…"],
        about: "The mean of numbers",
        run: average,
    },
    function(
        "MIN",
        &["value", "…"],
        "The smallest number",
        |at, args, row| least(at, args, row, f64::min),
    ),
    function(
        "MAX",
        &["value", "…"],
        "The largest number",
        |at, args, row| least(at, args, row, f64::max),
    ),
    function(
        "COUNT",
        &["value", "…"],
        "How many numbers",
        |at, args, row| count(at, args, row, |value| matches!(value, Value::Number(_))),
    ),
    function(
        "COUNTA",
        &["value", "…"],
        "How many filled cells",
        |at, args, row| count(at, args, row, |value| !matches!(value, Value::Empty)),
    ),
    function("ROUND", &["number", "[digits]"], "Rounds a number", round),
    function(
        "ABS",
        &["number"],
        "A number without its sign",
        |at, args, row| finite(at.number(&args[0], row)?.abs()),
    ),
    function(
        "IF",
        &["condition", "then", "[else]"],
        "One value or another",
        |at, args, row| {
            if to_bool(&at.value(&args[0], row)?)? {
                at.value(&args[1], row)
            } else {
                args.get(2)
                    .map_or(Ok(Value::Bool(false)), |arg| at.value(arg, row))
            }
        },
    ),
    function(
        "AND",
        &["condition", "…"],
        "True when all are",
        |at, args, row| {
            Ok(Value::Bool(
                truths(at, args, row)?.into_iter().all(|value| value),
            ))
        },
    ),
    function(
        "OR",
        &["condition", "…"],
        "True when one is",
        |at, args, row| {
            Ok(Value::Bool(
                truths(at, args, row)?.into_iter().any(|value| value),
            ))
        },
    ),
    function(
        "NOT",
        &["condition"],
        "Turns true and false round",
        |at, args, row| Ok(Value::Bool(!to_bool(&at.value(&args[0], row)?)?)),
    ),
    function("CONCAT", &["value", "…"], "Joins texts", concat),
    function("LEN", &["text"], "How long a text is", |at, args, row| {
        let text = at.text(&at.value(&args[0], row)?)?;
        Ok(Value::Number(text.chars().count() as f64))
    }),
    function(
        "LOOKUP",
        &["value", "search", "result"],
        "Finds the first cell of search that equals value, in any order, and gives the cell in the same place of result; #N/A without one",
        lookup,
    ),
];

impl Function {
    /// `ROUND(number, [digits])`.
    pub fn signature(&self) -> String {
        format!("{}({})", self.name, self.args.join(", "))
    }

    /// The fewest and the most arguments; no most for a last `…`. A list of
    /// values may be empty: `SUM()` is 0.
    fn arity(&self) -> (usize, Option<usize>) {
        if self.args.last() == Some(&"…") {
            return (0, None);
        }
        let needed = self.args.iter().filter(|arg| !arg.starts_with('[')).count();
        (needed, Some(self.args.len()))
    }

    pub(crate) fn takes(&self, count: usize) -> bool {
        let (least, most) = self.arity();
        count >= least && most.is_none_or(|most| count <= most)
    }
}

/// The function of an upper-case name or alias.
pub fn find(name: &str) -> Option<&'static Function> {
    FUNCTIONS
        .iter()
        .find(|function| function.name == name || function.alias == Some(name))
}

/// What the assistant and MCP clients are told about formulas, functions
/// included, before they write one.
pub fn help() -> String {
    let functions: Vec<String> = FUNCTIONS
        .iter()
        .map(|function| {
            let alias = function
                .alias
                .map_or(String::new(), |alias| format!(" (or {alias})"));
            format!(
                "{}{alias}: {}",
                function.signature(),
                function.about.to_lowercase()
            )
        })
        .collect();
    format!(
        "Formulas live only in CSV: .csv and .tsv files, and ```csv or ```tsv blocks in a note. \
         A Markdown table never holds one; there =… stays plain text. A cell below the header that starts with = is a formula, \
         e.g. =[@Qty]*[@Price], =SUM([Total]), =IF([@Qty]>10, \"many\", \"few\"). \
         [@Header] is the cell in this row and is the safest, [Header] the whole column, B2 one cell, B2:C5 a range. \
         In B2 the header is row 1, so the first row below it is row 2. There is no $. \
         A formula must not read its own cell, so a total under a column names a range (=SUM(B2:B9)), not [Header]. \
         Arguments are apart by commas, decimals in a formula take a point, text is in double quotes; operators + - * / ^ & = <> < <= > >=. \
         Values are worked out again on every read and never written to the file, so there is nothing to recalculate. \
         Functions, and no others: {}.",
        functions.join("; ")
    )
}

/// What a formula's text must look like, in the few words a refusal has room for.
const SYNTAX: &str = "Use + - * / ^ & and comparisons, \
cells as B2, ranges as B2:B9, whole columns as [Header], this row's cell as [@Header], \
arguments apart by commas, decimals with a point and text in double quotes";

/// Why the formula (the text after `=`) cannot work whatever its cells hold,
/// and what to write instead: it does not parse, names a function that is not
/// there, or gives a function the wrong number of arguments. What depends on
/// the cells (`#REF!`, `#DIV/0!`, …) is not looked at.
pub fn check(formula: &str) -> Result<(), String> {
    let mut stack = vec![parse(formula)];
    while let Some(expr) = stack.pop() {
        match expr {
            Expr::Error(ErrorKind::Error) => {
                let hint = if formula.contains('$') {
                    " There is no $: write B2, not $B$2."
                } else if formula.contains(';') {
                    " Put commas between arguments, not semicolons."
                } else {
                    ""
                };
                return Err(format!("It does not read as a formula.{hint} {SYNTAX}."));
            }
            Expr::Error(ErrorKind::Name) => {
                return Err(format!(
                    "It has a bare word. A column is [Header] or [@Header], and text goes in double quotes. {SYNTAX}."
                ));
            }
            Expr::Call(name, args) => {
                let Some(function) = find(&name) else {
                    return Err(unknown(&name));
                };
                if !function.takes(args.len()) {
                    return Err(format!(
                        "{} takes {}: {}.",
                        function.name,
                        match function.arity() {
                            (least, Some(most)) if least == most =>
                                format!("{least} argument{}", if least == 1 { "" } else { "s" }),
                            (least, Some(most)) => format!("{least} to {most} arguments"),
                            (least, None) => format!("at least {least} arguments"),
                        },
                        function.signature()
                    ));
                }
                stack.extend(args);
            }
            Expr::Unary(_, inner) => stack.push(*inner),
            Expr::Binary(_, left, right) => stack.extend([*left, *right]),
            _ => {}
        }
    }
    Ok(())
}

fn unknown(name: &str) -> String {
    let near: Vec<String> = closest(name)
        .into_iter()
        .map(|function| {
            format!(
                "{} ({})",
                function.signature(),
                function.about.to_lowercase()
            )
        })
        .collect();
    let all: Vec<&str> = FUNCTIONS.iter().map(|function| function.name).collect();
    format!(
        "There is no function {name}. The closest are {}. All functions: {}.",
        near.join("; "),
        all.join(", ")
    )
}

/// The three functions whose names are nearest: one name inside the other
/// first (`SUMIF` and `SUM`), then by the letters that differ.
pub fn closest(name: &str) -> Vec<&'static Function> {
    let name = name.to_uppercase();
    let mut ranked: Vec<(usize, usize, &Function)> = FUNCTIONS
        .iter()
        .map(|function| {
            let inside = name.contains(function.name) || function.name.contains(&name);
            (
                usize::from(!inside),
                distance(&name, function.name),
                function,
            )
        })
        .collect();
    ranked.sort_by_key(|&(outside, distance, _)| (outside, distance));
    ranked
        .into_iter()
        .take(3)
        .map(|(_, _, function)| function)
        .collect()
}

/// How many letters to insert, delete or change to turn one name into the other.
fn distance(left: &str, right: &str) -> usize {
    let right: Vec<char> = right.chars().collect();
    let mut row: Vec<usize> = (0..=right.len()).collect();
    for (i, a) in left.chars().enumerate() {
        let mut diagonal = row[0];
        row[0] = i + 1;
        for (j, b) in right.iter().enumerate() {
            let next = (diagonal + usize::from(a != *b))
                .min(row[j] + 1)
                .min(row[j + 1] + 1);
            diagonal = row[j + 1];
            row[j + 1] = next;
        }
    }
    row[right.len()]
}

fn finite(value: f64) -> Outcome<Value> {
    if value.is_finite() {
        Ok(Value::Number(value))
    } else {
        Err(ErrorKind::Value)
    }
}

fn average(at: &Evaluation<'_>, args: &[Expr], row: u32) -> Outcome<Value> {
    let numbers = at.numbers(args, row)?;
    if numbers.is_empty() {
        return Err(ErrorKind::Div0);
    }
    finite(numbers.iter().sum::<f64>() / numbers.len() as f64)
}

fn least(
    at: &Evaluation<'_>,
    args: &[Expr],
    row: u32,
    pick: fn(f64, f64) -> f64,
) -> Outcome<Value> {
    let numbers = at.numbers(args, row)?;
    Ok(Value::Number(
        numbers.into_iter().reduce(pick).unwrap_or(0.0),
    ))
}

fn count(
    at: &Evaluation<'_>,
    args: &[Expr],
    row: u32,
    counted: fn(&Value) -> bool,
) -> Outcome<Value> {
    let mut count = 0usize;
    at.each(args, row, |value, _| {
        count += usize::from(counted(&value));
        Ok(())
    })?;
    Ok(Value::Number(count as f64))
}

fn round(at: &Evaluation<'_>, args: &[Expr], row: u32) -> Outcome<Value> {
    let value = at.number(&args[0], row)?;
    let digits = match args.get(1) {
        Some(arg) => at.number(arg, row)?.trunc().clamp(-400.0, 400.0) as i32,
        None => 0,
    };
    finite(number::round_digits(value, digits))
}

/// The booleans and numbers `AND` and `OR` read; none at all is an error.
fn truths(at: &Evaluation<'_>, args: &[Expr], row: u32) -> Outcome<Vec<bool>> {
    let mut found = Vec::new();
    at.each(args, row, |value, in_range| {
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
    Ok(found)
}

fn concat(at: &Evaluation<'_>, args: &[Expr], row: u32) -> Outcome<Value> {
    let mut out = String::new();
    at.each(args, row, |value, _| {
        out.push_str(&at.text(&value)?);
        Ok(())
    })?;
    Ok(Value::Text(out))
}

fn lookup(at: &Evaluation<'_>, args: &[Expr], row: u32) -> Outcome<Value> {
    let wanted = at.value(&args[0], row)?;
    let search = at.cells_of(&args[1], row)?;
    let result = at.cells_of(&args[2], row)?;
    if search.len() != result.len() {
        return Err(ErrorKind::Value);
    }
    let found = search.iter().position(|value| {
        !matches!(value, Value::Error(_)) && compare(&wanted, value) == Some(Ordering::Equal)
    });
    match found.map(|index| result[index].clone()) {
        Some(Value::Error(error)) => Err(error),
        Some(value) => Ok(value),
        None => Err(ErrorKind::NotAvailable),
    }
}

/// The list for the app's grid and assistant, as the TypeScript file that is
/// checked in. A test keeps that file equal to this.
pub fn typescript() -> String {
    let rows: String = FUNCTIONS
        .iter()
        .map(|function| {
            let args: Vec<String> = function
                .args
                .iter()
                .map(|arg| format!("\"{arg}\""))
                .collect();
            let alias = function
                .alias
                .map_or(String::new(), |alias| format!(", alias: \"{alias}\""));
            format!(
                "  {{ name: \"{}\", args: [{}], about: \"{}\"{alias} }},\n",
                function.name,
                args.join(", "),
                function.about
            )
        })
        .collect();
    let errors: String = ErrorKind::ALL
        .iter()
        .map(|error| format!("  \"{}\": \"{}\",\n", error.text(), error.about()))
        .collect();
    let help = help().replace('\\', "\\\\").replace('`', "\\`");
    format!(
        "// Written by the formula engine (crates/pkm-formula/src/functions.rs); do not edit.\n\
         // UPDATE_FORMULA_FUNCTIONS=1 cargo test -p pkm-formula writes it anew.\n\
         export type FormulaFunction = {{ name: string; args: string[]; about: string; alias?: string }};\n\n\
         /** Optional arguments stand in brackets, `…` takes any number. */\n\
         export const FORMULA_FUNCTIONS: readonly FormulaFunction[] = [\n{rows}];\n\n\
         /** What an error in place of a value means, and what to do about it. */\n\
         export const FORMULA_ERRORS: Readonly<Record<string, string>> = {{\n{errors}}};\n\n\
         /** What the assistant is told before it writes a formula. */\n\
         export const FORMULA_HELP = `{help}`;\n"
    )
}
