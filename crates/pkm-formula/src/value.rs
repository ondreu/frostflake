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
