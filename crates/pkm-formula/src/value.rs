//! Values a cell can hold during evaluation.

/// An error value; its cell text is [`ErrorKind::text`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ErrorKind {
    /// `#ERROR!`: the formula does not parse or exceeds the limits.
    Error,
    /// `#NAME?`: unknown function or bare name.
    Name,
    /// `#REF!`: a deleted cell, or an unknown sheet or header.
    Ref,
    /// `#VALUE!`: wrong type or argument count.
    Value,
    /// `#DIV/0!`.
    Div0,
    /// `#N/A`: a lookup found nothing.
    NotAvailable,
    /// `#NUM!`: a number that cannot be worked out or is out of range.
    Num,
    /// `#NULL!`: only ever written in a cell or a formula.
    Null,
    /// `#CYCLE!`: the cell is on a reference cycle.
    Cycle,
}

impl ErrorKind {
    pub const ALL: [Self; 9] = [
        Self::Error,
        Self::Name,
        Self::Ref,
        Self::Value,
        Self::Div0,
        Self::NotAvailable,
        Self::Num,
        Self::Null,
        Self::Cycle,
    ];

    /// The errors a spreadsheet has too, in the order `ERROR.TYPE` counts
    /// them from 1. Written in a cell or a formula they are that error.
    pub const EXCEL: [Self; 7] = [
        Self::Null,
        Self::Div0,
        Self::Value,
        Self::Ref,
        Self::Name,
        Self::Num,
        Self::NotAvailable,
    ];

    /// The spreadsheet error `text` is.
    pub fn written(text: &str) -> Option<Self> {
        text.starts_with('#')
            .then(|| Self::EXCEL.into_iter().find(|error| error.text() == text))
            .flatten()
    }

    /// What went wrong and what to do about it, in a few words.
    pub fn about(self) -> &'static str {
        match self {
            Self::Error => "the formula does not read as one; write it anew",
            Self::Name => {
                "an unknown function or a bare word; a column is [Header], text goes in double quotes"
            }
            Self::Ref => {
                "it reads a cell that was deleted, or a header or sheet that is not there; check the names"
            }
            Self::Value => {
                "text where a number is needed, or a range where one cell is; check the cells it reads"
            }
            Self::Div0 => "it divides by zero or averages no numbers; guard it with IFERROR",
            Self::NotAvailable => "a lookup found no such value; guard it with IFNA",
            Self::Num => {
                "a number that cannot be worked out, such as the root of a negative one, or one too large"
            }
            Self::Null => "two ranges that do not meet",
            Self::Cycle => {
                "it reads its own cell, directly or through others; name a range without it"
            }
        }
    }
    pub fn text(self) -> &'static str {
        match self {
            Self::Error => "#ERROR!",
            Self::Name => "#NAME?",
            Self::Ref => "#REF!",
            Self::Value => "#VALUE!",
            Self::Div0 => "#DIV/0!",
            Self::NotAvailable => "#N/A",
            Self::Num => "#NUM!",
            Self::Null => "#NULL!",
            Self::Cycle => "#CYCLE!",
        }
    }
}

/// How a number is written: a plain cell's text says it (`12 %`, `$4.50`,
/// `2026-12-25`), and a result takes it from the cells it came from, as in a
/// spreadsheet. The number itself is the same as without it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Show {
    /// The number is a hundredth of what is written.
    Percent {
        decimals: u8,
        spaced: bool,
    },
    Money(Money),
    /// Days since the end of 1899, as Excel counts them.
    Date(DateLook),
    DateTime(DateLook),
    /// A time of day or a duration, as a part of a day.
    Time,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Money {
    /// The place in [`crate::number::CURRENCIES`].
    pub symbol: u8,
    pub before: bool,
    pub spaced: bool,
    pub decimals: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DateLook {
    /// `2026-12-25`
    Iso,
    /// `25.12.2026`
    Dots,
    /// `25. 12. 2026`
    SpacedDots,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Number(f64),
    /// A number with a look of its own.
    Shown(f64, Show),
    Text(String),
    Bool(bool),
    Empty,
    Error(ErrorKind),
}

impl Value {
    /// The number of a numeric value; nothing is converted.
    pub fn as_number(&self) -> Option<f64> {
        match self {
            Self::Number(number) | Self::Shown(number, _) => Some(*number),
            _ => None,
        }
    }

    pub fn show(&self) -> Option<Show> {
        match self {
            Self::Shown(_, show) => Some(*show),
            _ => None,
        }
    }

    pub fn number(number: f64, show: Option<Show>) -> Self {
        match show {
            Some(show) => Self::Shown(number, show),
            None => Self::Number(number),
        }
    }
}
