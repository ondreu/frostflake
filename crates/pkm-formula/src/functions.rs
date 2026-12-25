//! The functions a formula can call. [`FUNCTIONS`] is the only list: the
//! evaluator calls through it, the grid's suggestions and what the AI and MCP
//! clients are told are generated from it, and a formula that names anything
//! else is explained with the closest entries.

use crate::ast::Expr;
use crate::eval::Operand;
use crate::eval::{Evaluation, Outcome, to_bool};
use crate::parser::parse;
use crate::value::{ErrorKind, Value};
use crate::{criteria, dates, finance, lookup, maths, stats, texts};

/// How a function takes its arguments.
#[derive(Clone, Copy)]
pub(crate) enum Run {
    /// One value from one value each; for a range, one for each of its cells.
    Each(fn(&Evaluation<'_>, &[Value]) -> Outcome<Value>),
    /// The same, but it wants to see errors as well.
    Any(fn(&Evaluation<'_>, &[Value]) -> Outcome<Value>),
    /// One value from all the values there are.
    List(fn(&Evaluation<'_>, &[Expr]) -> Outcome<Value>),
    /// Reads its arguments itself and may give a range or several values.
    Whole(fn(&Evaluation<'_>, &[Expr]) -> Outcome<Operand>),
}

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

/// The names that came to spreadsheets after 2007. An `.xlsx` file holds them
/// with a mark, or Excel shows `#NAME?`.
pub const LATER: &[&str] = &[
    "CONCAT",
    "DAYS",
    "IFNA",
    "IFS",
    "ISOWEEKNUM",
    "MAXIFS",
    "MINIFS",
    "MODE.SNGL",
    "NUMBERVALUE",
    "PERCENTILE.INC",
    "QUARTILE.INC",
    "RANK.EQ",
    "STDEV.P",
    "STDEV.S",
    "SWITCH",
    "TEXTAFTER",
    "TEXTBEFORE",
    "TEXTJOIN",
    "UNICHAR",
    "UNICODE",
    "VAR.P",
    "VAR.S",
    "XLOOKUP",
    "XMATCH",
    "XOR",
];

pub const FUNCTIONS: &[Function] = &[
    // Adding and rounding
    function(
        "SUM",
        &["value", "…"],
        "Adds numbers",
        Run::List(stats::sum),
    ),
    function(
        "SUMIF",
        &["range", "condition", "[values]"],
        "Adds the values where a condition holds, such as \">5\"",
        Run::Whole(criteria::sumif),
    ),
    function(
        "SUMIFS",
        &["values", "range", "condition", "…"],
        "Adds the values where every condition holds",
        Run::Whole(criteria::sumifs),
    ),
    function(
        "SUMPRODUCT",
        &["range", "…"],
        "Multiplies ranges cell by cell and adds the products",
        Run::List(stats::sumproduct),
    ),
    function(
        "SUBTOTAL",
        &["kind", "range", "…"],
        "Adds (kind 9), averages (1), counts (2) … without the subtotals inside",
        Run::List(stats::subtotal),
    ),
    function(
        "PRODUCT",
        &["value", "…"],
        "Multiplies numbers",
        Run::List(stats::product),
    ),
    function(
        "SUMSQ",
        &["value", "…"],
        "Adds the squares of numbers",
        Run::List(stats::sumsq),
    ),
    function(
        "ROUND",
        &["number", "[digits]"],
        "Rounds a number",
        Run::Each(maths::round),
    ),
    function(
        "ROUNDUP",
        &["number", "[digits]"],
        "Rounds away from zero",
        Run::Each(maths::roundup),
    ),
    function(
        "ROUNDDOWN",
        &["number", "[digits]"],
        "Rounds towards zero",
        Run::Each(maths::rounddown),
    ),
    function(
        "TRUNC",
        &["number", "[digits]"],
        "Cuts off decimals",
        Run::Each(maths::rounddown),
    ),
    function(
        "INT",
        &["number"],
        "Rounds down to a whole number",
        Run::Each(maths::int),
    ),
    function(
        "MROUND",
        &["number", "multiple"],
        "Rounds to the nearest multiple",
        Run::Each(maths::mround),
    ),
    function(
        "CEILING",
        &["number", "[multiple]"],
        "Rounds up to a multiple",
        Run::Each(maths::ceiling),
    ),
    function(
        "FLOOR",
        &["number", "[multiple]"],
        "Rounds down to a multiple",
        Run::Each(maths::floor),
    ),
    function(
        "EVEN",
        &["number"],
        "Rounds up to an even number",
        Run::Each(maths::even),
    ),
    function(
        "ODD",
        &["number"],
        "Rounds up to an odd number",
        Run::Each(maths::odd),
    ),
    function(
        "ABS",
        &["number"],
        "A number without its sign",
        Run::Each(maths::abs),
    ),
    function(
        "SIGN",
        &["number"],
        "1, 0 or -1 by the sign",
        Run::Each(maths::sign),
    ),
    function(
        "MOD",
        &["number", "divisor"],
        "What is left after dividing",
        Run::Each(maths::modulo),
    ),
    function(
        "QUOTIENT",
        &["number", "divisor"],
        "The whole part of a division",
        Run::Each(maths::quotient),
    ),
    function(
        "POWER",
        &["number", "power"],
        "A number to a power, as ^",
        Run::Each(maths::power),
    ),
    function(
        "SQRT",
        &["number"],
        "The square root",
        Run::Each(maths::sqrt),
    ),
    function("EXP", &["number"], "e to a power", Run::Each(maths::exp)),
    function(
        "LN",
        &["number"],
        "The natural logarithm",
        Run::Each(maths::ln),
    ),
    function(
        "LOG",
        &["number", "[base]"],
        "The logarithm, to base 10 without one",
        Run::Each(maths::log),
    ),
    function(
        "LOG10",
        &["number"],
        "The logarithm to base 10",
        Run::Each(maths::log10),
    ),
    function("PI", &[], "The number π", Run::List(pi)),
    function(
        "SIN",
        &["angle"],
        "The sine of an angle in radians",
        Run::Each(maths::sin),
    ),
    function(
        "COS",
        &["angle"],
        "The cosine of an angle in radians",
        Run::Each(maths::cos),
    ),
    function(
        "TAN",
        &["angle"],
        "The tangent of an angle in radians",
        Run::Each(maths::tan),
    ),
    function(
        "ASIN",
        &["number"],
        "The angle with this sine",
        Run::Each(maths::asin),
    ),
    function(
        "ACOS",
        &["number"],
        "The angle with this cosine",
        Run::Each(maths::acos),
    ),
    function(
        "ATAN",
        &["number"],
        "The angle with this tangent",
        Run::Each(maths::atan),
    ),
    function(
        "ATAN2",
        &["x", "y"],
        "The angle of the point x, y",
        Run::Each(maths::atan2),
    ),
    function(
        "RADIANS",
        &["degrees"],
        "Degrees as radians",
        Run::Each(maths::radians),
    ),
    function(
        "DEGREES",
        &["radians"],
        "Radians as degrees",
        Run::Each(maths::degrees),
    ),
    function(
        "GCD",
        &["value", "…"],
        "The greatest common divisor",
        Run::List(maths::gcd),
    ),
    function(
        "LCM",
        &["value", "…"],
        "The least common multiple",
        Run::List(maths::lcm),
    ),
    function("FACT", &["number"], "The factorial", Run::Each(maths::fact)),
    function(
        "COMBIN",
        &["number", "chosen"],
        "How many ways to choose some of a number",
        Run::Each(maths::combin),
    ),
    // Counting and statistics
    Function {
        alias: Some("AVG"),
        ..function(
            "AVERAGE",
            &["value", "…"],
            "The mean of numbers",
            Run::List(stats::average),
        )
    },
    function(
        "AVERAGEIF",
        &["range", "condition", "[values]"],
        "The mean of the values where a condition holds",
        Run::Whole(criteria::averageif),
    ),
    function(
        "AVERAGEIFS",
        &["values", "range", "condition", "…"],
        "The mean of the values where every condition holds",
        Run::Whole(criteria::averageifs),
    ),
    function(
        "COUNT",
        &["value", "…"],
        "How many numbers",
        Run::List(stats::count),
    ),
    function(
        "COUNTA",
        &["value", "…"],
        "How many filled cells",
        Run::List(stats::counta),
    ),
    function(
        "COUNTBLANK",
        &["range"],
        "How many empty cells",
        Run::List(stats::countblank),
    ),
    function(
        "COUNTIF",
        &["range", "condition"],
        "How many cells a condition holds for",
        Run::Whole(criteria::countif),
    ),
    function(
        "COUNTIFS",
        &["range", "condition", "…"],
        "How many rows every condition holds for",
        Run::Whole(criteria::countif),
    ),
    function(
        "MIN",
        &["value", "…"],
        "The smallest number",
        Run::List(stats::min),
    ),
    function(
        "MAX",
        &["value", "…"],
        "The largest number",
        Run::List(stats::max),
    ),
    function(
        "MINIFS",
        &["values", "range", "condition", "…"],
        "The smallest value where every condition holds",
        Run::Whole(criteria::minifs),
    ),
    function(
        "MAXIFS",
        &["values", "range", "condition", "…"],
        "The largest value where every condition holds",
        Run::Whole(criteria::maxifs),
    ),
    function(
        "MEDIAN",
        &["value", "…"],
        "The number in the middle",
        Run::List(stats::median),
    ),
    Function {
        alias: Some("MODE.SNGL"),
        ..function(
            "MODE",
            &["value", "…"],
            "The most frequent number",
            Run::List(stats::mode),
        )
    },
    function(
        "LARGE",
        &["range", "place"],
        "The largest number, the second largest and so on",
        Run::List(stats::large),
    ),
    function(
        "SMALL",
        &["range", "place"],
        "The smallest number, the second smallest and so on",
        Run::List(stats::small),
    ),
    Function {
        alias: Some("RANK.EQ"),
        ..function(
            "RANK",
            &["number", "range", "[upwards]"],
            "The place of a number among others",
            Run::List(stats::rank),
        )
    },
    Function {
        alias: Some("PERCENTILE.INC"),
        ..function(
            "PERCENTILE",
            &["range", "share"],
            "The number a share of the others lies below",
            Run::List(stats::percentile),
        )
    },
    Function {
        alias: Some("QUARTILE.INC"),
        ..function(
            "QUARTILE",
            &["range", "quarter"],
            "The number a quarter, a half or three of the others lie below",
            Run::List(stats::quartile),
        )
    },
    Function {
        alias: Some("STDEV.S"),
        ..function(
            "STDEV",
            &["value", "…"],
            "The standard deviation of a sample",
            Run::List(stats::stdev),
        )
    },
    Function {
        alias: Some("STDEV.P"),
        ..function(
            "STDEVP",
            &["value", "…"],
            "The standard deviation of all values",
            Run::List(stats::stdevp),
        )
    },
    Function {
        alias: Some("VAR.S"),
        ..function(
            "VAR",
            &["value", "…"],
            "The variance of a sample",
            Run::List(stats::var),
        )
    },
    Function {
        alias: Some("VAR.P"),
        ..function(
            "VARP",
            &["value", "…"],
            "The variance of all values",
            Run::List(stats::varp),
        )
    },
    function(
        "GEOMEAN",
        &["value", "…"],
        "The geometric mean",
        Run::List(stats::geomean),
    ),
    // Conditions
    function(
        "IF",
        &["condition", "then", "[else]"],
        "One value or another",
        Run::Whole(stats::if_),
    ),
    function(
        "IFS",
        &["condition", "value", "…"],
        "The value of the first condition that holds",
        Run::Whole(stats::ifs),
    ),
    function(
        "SWITCH",
        &["value", "case", "result", "…"],
        "The result of the case a value equals, or a last one without a case",
        Run::Whole(stats::switch),
    ),
    function(
        "CHOOSE",
        &["place", "value", "…"],
        "The value in a place of a list",
        Run::Whole(stats::choose),
    ),
    function(
        "IFERROR",
        &["value", "otherwise"],
        "Another value in place of an error",
        Run::Whole(stats::iferror),
    ),
    function(
        "IFNA",
        &["value", "otherwise"],
        "Another value where a lookup found nothing",
        Run::Whole(stats::ifna),
    ),
    function(
        "AND",
        &["condition", "…"],
        "True when all are",
        Run::List(and),
    ),
    function("OR", &["condition", "…"], "True when one is", Run::List(or)),
    function(
        "XOR",
        &["condition", "…"],
        "True when an odd number are",
        Run::List(xor),
    ),
    function(
        "NOT",
        &["condition"],
        "Turns true and false round",
        Run::Each(not),
    ),
    function("TRUE", &[], "True", Run::List(yes)),
    function("FALSE", &[], "False", Run::List(no)),
    // Finding
    function(
        "LOOKUP",
        &["value", "search", "[result]"],
        "Finds an equal cell of a range, else in a sorted one the last below it, and gives the cell in the same place of result",
        Run::Whole(lookup::lookup),
    ),
    function(
        "VLOOKUP",
        &["value", "table", "column", "[sorted]"],
        "Finds a value in the first column of a table and gives the cell of that row in a column; write FALSE for an exact match",
        Run::Whole(lookup::vlookup),
    ),
    function(
        "HLOOKUP",
        &["value", "table", "row", "[sorted]"],
        "The same along the first row of a table",
        Run::Whole(lookup::hlookup),
    ),
    function(
        "XLOOKUP",
        &[
            "value",
            "search",
            "result",
            "[if none]",
            "[match]",
            "[from]",
        ],
        "Finds an equal cell, in any order, and gives the cell in the same place of result",
        Run::Whole(lookup::xlookup),
    ),
    function(
        "MATCH",
        &["value", "range", "[match]"],
        "The place of a value in a range; write 0 for an exact match",
        Run::Whole(lookup::match_),
    ),
    function(
        "XMATCH",
        &["value", "range", "[match]", "[from]"],
        "The place of an equal cell in a range",
        Run::Whole(lookup::xmatch),
    ),
    function(
        "INDEX",
        &["range", "row", "[column]"],
        "The cell in a row and column of a range",
        Run::Whole(lookup::index),
    ),
    function(
        "ROW",
        &["[cell]"],
        "The row number of a cell, or of this one",
        Run::Whole(lookup::row),
    ),
    function(
        "COLUMN",
        &["[cell]"],
        "The column number of a cell, or of this one",
        Run::Whole(lookup::column),
    ),
    function(
        "ROWS",
        &["range"],
        "How many rows a range has",
        Run::List(lookup::rows),
    ),
    function(
        "COLUMNS",
        &["range"],
        "How many columns a range has",
        Run::List(lookup::columns),
    ),
    // Text
    Function {
        alias: Some("CONCATENATE"),
        ..function(
            "CONCAT",
            &["value", "…"],
            "Joins texts",
            Run::List(texts::concat),
        )
    },
    function(
        "TEXTJOIN",
        &["between", "skip empty", "value", "…"],
        "Joins texts with something between them",
        Run::List(texts::textjoin),
    ),
    function(
        "LEN",
        &["text"],
        "How long a text is",
        Run::Each(texts::len),
    ),
    function(
        "LEFT",
        &["text", "[count]"],
        "The first letters",
        Run::Each(texts::left),
    ),
    function(
        "RIGHT",
        &["text", "[count]"],
        "The last letters",
        Run::Each(texts::right),
    ),
    function(
        "MID",
        &["text", "start", "count"],
        "Letters from the middle",
        Run::Each(texts::mid),
    ),
    function(
        "TEXTBEFORE",
        &["text", "mark", "[which]"],
        "The text before a mark",
        Run::Each(texts::textbefore),
    ),
    function(
        "TEXTAFTER",
        &["text", "mark", "[which]"],
        "The text after a mark",
        Run::Each(texts::textafter),
    ),
    function(
        "FIND",
        &["wanted", "text", "[start]"],
        "Where a text is in another, in the same case",
        Run::Each(texts::find),
    ),
    function(
        "SEARCH",
        &["wanted", "text", "[start]"],
        "Where a text is in another, in any case, with * and ?",
        Run::Each(texts::search),
    ),
    function(
        "SUBSTITUTE",
        &["text", "old", "new", "[which]"],
        "Puts one text in place of another",
        Run::Each(texts::substitute),
    ),
    function(
        "REPLACE",
        &["text", "start", "count", "new"],
        "Puts a text in place of some letters",
        Run::Each(texts::replace),
    ),
    function(
        "TRIM",
        &["text"],
        "A text without needless spaces",
        Run::Each(texts::trim),
    ),
    function(
        "CLEAN",
        &["text"],
        "A text without line breaks and control characters",
        Run::Each(texts::clean),
    ),
    function("UPPER", &["text"], "In capitals", Run::Each(texts::upper)),
    function(
        "LOWER",
        &["text"],
        "In small letters",
        Run::Each(texts::lower),
    ),
    function(
        "PROPER",
        &["text"],
        "Each word with a capital",
        Run::Each(texts::proper),
    ),
    function(
        "REPT",
        &["text", "times"],
        "A text several times",
        Run::Each(texts::rept),
    ),
    function(
        "EXACT",
        &["text", "text"],
        "Whether two texts are the same, case too",
        Run::Each(texts::exact),
    ),
    function(
        "TEXT",
        &["value", "format"],
        "A number or date written as a format says, such as \"0.00\" or \"d mmm yyyy\"",
        Run::Each(texts::as_text),
    ),
    function(
        "FIXED",
        &["number", "[digits]", "[ungrouped]"],
        "A number as text with so many decimals",
        Run::Each(texts::fixed),
    ),
    function(
        "VALUE",
        &["text"],
        "A text as a number",
        Run::Each(texts::value),
    ),
    function(
        "NUMBERVALUE",
        &["text", "[decimal mark]", "[group mark]"],
        "A text as a number with given marks",
        Run::Each(texts::numbervalue),
    ),
    function(
        "CHAR",
        &["number"],
        "The character with a number",
        Run::Each(texts::char_),
    ),
    function(
        "CODE",
        &["text"],
        "The number of the first character",
        Run::Each(texts::code),
    ),
    function(
        "UNICHAR",
        &["number"],
        "The Unicode character with a number",
        Run::Each(texts::unichar),
    ),
    function(
        "UNICODE",
        &["text"],
        "The Unicode number of the first character",
        Run::Each(texts::unicode),
    ),
    function(
        "T",
        &["value"],
        "A text, or nothing for anything else",
        Run::Each(texts::t),
    ),
    function(
        "N",
        &["value"],
        "A number, or 0 for a text",
        Run::Each(texts::n),
    ),
    // What a cell holds
    function(
        "ISBLANK",
        &["value"],
        "Whether a cell is empty",
        Run::Any(|_, values| {
            let test: fn(&Value) -> bool = |v| *v == Value::Empty;
            Ok(Value::Bool(test(&values[0])))
        }),
    ),
    function(
        "ISNUMBER",
        &["value"],
        "Whether it is a number",
        Run::Any(|_, values| {
            let test: fn(&Value) -> bool = |v| v.as_number().is_some();
            Ok(Value::Bool(test(&values[0])))
        }),
    ),
    function(
        "ISTEXT",
        &["value"],
        "Whether it is a text",
        Run::Any(|_, values| {
            let test: fn(&Value) -> bool = |v| matches!(v, Value::Text(_));
            Ok(Value::Bool(test(&values[0])))
        }),
    ),
    function(
        "ISNONTEXT",
        &["value"],
        "Whether it is no text",
        Run::Any(|_, values| {
            let test: fn(&Value) -> bool = |v| !matches!(v, Value::Text(_));
            Ok(Value::Bool(test(&values[0])))
        }),
    ),
    function(
        "ISLOGICAL",
        &["value"],
        "Whether it is TRUE or FALSE",
        Run::Any(|_, values| {
            let test: fn(&Value) -> bool = |v| matches!(v, Value::Bool(_));
            Ok(Value::Bool(test(&values[0])))
        }),
    ),
    function(
        "ISERROR",
        &["value"],
        "Whether it is an error",
        Run::Any(|_, values| {
            let test: fn(&Value) -> bool = |v| matches!(v, Value::Error(_));
            Ok(Value::Bool(test(&values[0])))
        }),
    ),
    function(
        "ISERR",
        &["value"],
        "Whether it is an error but #N/A",
        Run::Any(|_, values| {
            let test: fn(&Value) -> bool =
                |v| matches!(v, Value::Error(error) if *error != ErrorKind::NotAvailable);
            Ok(Value::Bool(test(&values[0])))
        }),
    ),
    function(
        "ISNA",
        &["value"],
        "Whether it is #N/A",
        Run::Any(|_, values| {
            let test: fn(&Value) -> bool = |v| *v == Value::Error(ErrorKind::NotAvailable);
            Ok(Value::Bool(test(&values[0])))
        }),
    ),
    function(
        "ISEVEN",
        &["number"],
        "Whether a number is even",
        Run::Each(even),
    ),
    function(
        "ISODD",
        &["number"],
        "Whether a number is odd",
        Run::Each(odd),
    ),
    function("NA", &[], "The error #N/A", Run::List(na)),
    function(
        "ERROR.TYPE",
        &["value"],
        "The number of an error, #N/A for none",
        Run::Any(error_type),
    ),
    // Dates
    function("TODAY", &[], "The date today", Run::List(dates::today)),
    function("NOW", &[], "The date and time now", Run::List(dates::now)),
    function(
        "DATE",
        &["year", "month", "day"],
        "A date from its parts",
        Run::Each(dates::date),
    ),
    function(
        "TIME",
        &["hours", "minutes", "seconds"],
        "A time from its parts",
        Run::Each(dates::time),
    ),
    function(
        "YEAR",
        &["date"],
        "The year of a date",
        Run::Each(dates::year),
    ),
    function(
        "MONTH",
        &["date"],
        "The month of a date, 1 to 12",
        Run::Each(dates::month),
    ),
    function(
        "DAY",
        &["date"],
        "The day of a date, 1 to 31",
        Run::Each(dates::day_),
    ),
    function(
        "HOUR",
        &["time"],
        "The hour of a time",
        Run::Each(dates::hour),
    ),
    function(
        "MINUTE",
        &["time"],
        "The minute of a time",
        Run::Each(dates::minute),
    ),
    function(
        "SECOND",
        &["time"],
        "The second of a time",
        Run::Each(dates::second),
    ),
    function(
        "WEEKDAY",
        &["date", "[kind]"],
        "The day of the week, 1 for Sunday; with kind 2 1 for Monday",
        Run::Each(dates::weekday),
    ),
    function(
        "WEEKNUM",
        &["date", "[kind]"],
        "The week of the year",
        Run::Each(dates::weeknum),
    ),
    function(
        "ISOWEEKNUM",
        &["date"],
        "The week of the year as in Europe",
        Run::Each(dates::isoweeknum),
    ),
    function(
        "EDATE",
        &["date", "months"],
        "The same day some months later",
        Run::Each(dates::edate),
    ),
    function(
        "EOMONTH",
        &["date", "months"],
        "The last day of a month some months later",
        Run::Each(dates::eomonth),
    ),
    function(
        "DAYS",
        &["end", "start"],
        "How many days lie between two dates",
        Run::Each(dates::days),
    ),
    function(
        "DATEDIF",
        &["start", "end", "unit"],
        "Whole years (\"Y\"), months (\"M\") or days (\"D\") between two dates",
        Run::Each(dates::datedif),
    ),
    function(
        "DATEVALUE",
        &["text"],
        "A text as a date",
        Run::Each(texts::datevalue),
    ),
    function(
        "TIMEVALUE",
        &["text"],
        "A text as a time",
        Run::Each(texts::timevalue),
    ),
    function(
        "NETWORKDAYS",
        &["start", "end", "[holidays]"],
        "How many working days, both ends included",
        Run::List(dates::networkdays),
    ),
    function(
        "WORKDAY",
        &["start", "days", "[holidays]"],
        "The day some working days later",
        Run::List(dates::workday),
    ),
    // Money
    function(
        "PMT",
        &["rate", "periods", "loan", "[rest]", "[at start]"],
        "The payment of a loan for each period",
        Run::Each(finance::pmt),
    ),
    function(
        "IPMT",
        &["rate", "period", "periods", "loan", "[rest]", "[at start]"],
        "The interest in one payment",
        Run::Each(finance::ipmt),
    ),
    function(
        "PPMT",
        &["rate", "period", "periods", "loan", "[rest]", "[at start]"],
        "The repayment in one payment",
        Run::Each(finance::ppmt),
    ),
    function(
        "PV",
        &["rate", "periods", "payment", "[future]", "[at start]"],
        "What payments are worth now",
        Run::Each(finance::pv),
    ),
    function(
        "FV",
        &["rate", "periods", "payment", "[present]", "[at start]"],
        "What savings grow to",
        Run::Each(finance::fv),
    ),
    function(
        "NPER",
        &["rate", "payment", "present", "[future]", "[at start]"],
        "How many periods it takes",
        Run::Each(finance::nper),
    ),
    function(
        "RATE",
        &[
            "periods",
            "payment",
            "present",
            "[future]",
            "[at start]",
            "[guess]",
        ],
        "The interest rate for each period",
        Run::Each(finance::rate),
    ),
    function(
        "NPV",
        &["rate", "value", "…"],
        "What later payments are worth now",
        Run::List(finance::npv),
    ),
    function(
        "IRR",
        &["payments", "[guess]"],
        "The rate at which payments are worth nothing",
        Run::List(finance::irr),
    ),
];

fn pi(_: &Evaluation<'_>, _: &[Expr]) -> Outcome<Value> {
    Ok(Value::Number(std::f64::consts::PI))
}

fn yes(_: &Evaluation<'_>, _: &[Expr]) -> Outcome<Value> {
    Ok(Value::Bool(true))
}

fn no(_: &Evaluation<'_>, _: &[Expr]) -> Outcome<Value> {
    Ok(Value::Bool(false))
}

fn na(_: &Evaluation<'_>, _: &[Expr]) -> Outcome<Value> {
    Err(ErrorKind::NotAvailable)
}

fn and(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    Ok(Value::Bool(
        stats::truths(at, args)?.into_iter().all(|value| value),
    ))
}

fn or(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    Ok(Value::Bool(
        stats::truths(at, args)?.into_iter().any(|value| value),
    ))
}

fn xor(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Value> {
    let truths = stats::truths(at, args)?;
    Ok(Value::Bool(
        truths.into_iter().fold(false, |odd, value| odd != value),
    ))
}

fn not(_: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    Ok(Value::Bool(!to_bool(&values[0])?))
}

fn even(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    Ok(Value::Bool(at.to_number(&values[0])?.trunc() % 2.0 == 0.0))
}

fn odd(at: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    Ok(Value::Bool(at.to_number(&values[0])?.trunc() % 2.0 != 0.0))
}

fn error_type(_: &Evaluation<'_>, values: &[Value]) -> Outcome<Value> {
    let Value::Error(error) = &values[0] else {
        return Err(ErrorKind::NotAvailable);
    };
    ErrorKind::EXCEL
        .iter()
        .position(|known| known == error)
        .map(|place| Value::Number(place as f64 + 1.0))
        .ok_or(ErrorKind::NotAvailable)
}

impl Function {
    /// `ROUND(number, [digits])`.
    pub fn signature(&self) -> String {
        format!("{}({})", self.name, self.args.join(", "))
    }

    /// The fewest and the most arguments; no most for a last `…`. A list of
    /// values may be empty: `SUM()` is 0.
    fn arity(&self) -> (usize, Option<usize>) {
        if let [_, "…"] = self.args {
            return (0, None);
        }
        let named = self.args.iter().filter(|arg| **arg != "…").count();
        let needed = self
            .args
            .iter()
            .filter(|arg| !arg.starts_with(['[', '…']))
            .count();
        (needed, (named == self.args.len()).then_some(named))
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
    let functions: Vec<String> = FUNCTIONS.iter().map(Function::signature).collect();
    format!(
        "Formulas live only in CSV: .csv and .tsv files, and ```csv or ```tsv blocks in a note. \
         A Markdown table never holds one; there =… stays plain text. A cell below the header that starts with = is a formula, \
         e.g. =[@Qty]*[@Price], =SUM([Total]), =IF([@Qty]>10, \"many\", \"few\"). \
         [@Header] is the cell in this row and is the safest, [Header] the whole column, B2 one cell, B2:C5 a range, \
         $B$2 a cell that stays when the formula is copied, 'Costs'!B2 a cell of another sheet. \
         In B2 the header is row 1, so the first row below it is row 2. \
         A formula must not read its own cell, so a total under a column names a range (=SUM(B2:B9)), not [Header]. \
         Arguments are apart by commas, decimals in a formula take a point, text is in double quotes; \
         operators + - * / ^ % & = <> < <= > >=. A result that is a whole range (a spill) and array constants are not there. \
         Dates are written 2026-12-25 or 25.12.2026 and count in days, 12 % is 0.12. \
         Values are worked out again on every read and never written to the file, so there is nothing to recalculate. \
         Functions, as in a spreadsheet, and no others: {}.",
        functions.join(", ")
    )
}

/// What a formula's text must look like, in the few words a refusal has room for.
const SYNTAX: &str = "Use + - * / ^ % & and comparisons, \
cells as B2 or $B$2, ranges as B2:B9, whole columns as [Header], this row's cell as [@Header], \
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
                let hint = if formula.contains('{') {
                    " There are no array constants."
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
                            (least, None) => {
                                format!(
                                    "at least {least} argument{}",
                                    if least == 1 { "" } else { "s" }
                                )
                            }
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
    format!(
        "There is no function {name}. The closest are {}.",
        near.join("; ")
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
                function.about.replace('"', "\\\"")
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
