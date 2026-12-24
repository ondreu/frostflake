//! Values a cell can hold during evaluation.

/// An error value; its cell text is [`ErrorKind::text`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ErrorKind {
    /// `#ERROR!`: the formula does not parse or exceeds the limits.
    Error,
    /// `#NAME?`: unknown function or bare name.
    Name,
    /// `#REF!`: a reference outside the table, or an unknown header.
    Ref,
    /// `#VALUE!`: wrong type or argument count.
    Value,
    /// `#DIV/0!`.
    Div0,
    /// `#N/A`: `LOOKUP` found nothing.
    NotAvailable,
    /// `#CYCLE!`: the cell is on a reference cycle.
    Cycle,
}

impl ErrorKind {
    pub const ALL: [Self; 7] = [
        Self::Error,
        Self::Name,
        Self::Ref,
        Self::Value,
        Self::Div0,
        Self::NotAvailable,
        Self::Cycle,
    ];

    /// What went wrong and what to do about it, in a few words.
    pub fn about(self) -> &'static str {
        match self {
            Self::Error => "the formula does not read as one; write it anew",
            Self::Name => {
                "an unknown function or a bare word; a column is [Header], text goes in double quotes"
            }
            Self::Ref => {
                "it reads a cell or a header that is not in this sheet; check the names and the row numbers"
            }
            Self::Value => {
                "text where a number is needed, or a range where one cell is; check the cells it reads"
            }
            Self::Div0 => "it divides by zero or averages no numbers; guard it with IF",
            Self::NotAvailable => "LOOKUP found no equal value",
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
            Self::Cycle => "#CYCLE!",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Number(f64),
    Text(String),
    Bool(bool),
    Empty,
    Error(ErrorKind),
}
