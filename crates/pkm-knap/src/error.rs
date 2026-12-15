//! Structured diagnostics. Error codes are stable; messages and source
//! positions are informational and never carry user data into logs.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Parse,
    UnknownFilter,
    InvalidArguments,
    InvalidInput,
    UnknownVariable,
    InvalidFormat,
    LimitExceeded,
    Filter,
    UnsupportedConstruct,
}

impl Kind {
    pub fn code(self) -> &'static str {
        match self {
            Self::Parse => "PARSE_ERROR",
            Self::UnknownFilter => "UNKNOWN_FILTER",
            Self::InvalidArguments => "INVALID_FILTER_ARGUMENTS",
            Self::InvalidInput => "INVALID_FILTER_INPUT",
            Self::UnknownVariable => "UNKNOWN_VARIABLE",
            Self::InvalidFormat => "INVALID_FORMAT",
            Self::LimitExceeded => "LIMIT_EXCEEDED",
            Self::Filter => "FILTER_ERROR",
            Self::UnsupportedConstruct => "UNSUPPORTED_CONSTRUCT",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Diagnostic {
    pub kind: Kind,
    pub message: String,
    pub line: usize,
    pub column: usize,
    pub filter: Option<String>,
}

impl Diagnostic {
    pub fn new(kind: Kind, message: impl Into<String>, line: usize, column: usize) -> Self {
        Self {
            kind,
            message: message.into(),
            line,
            column,
            filter: None,
        }
    }

    pub fn with_filter(mut self, filter: impl Into<String>) -> Self {
        self.filter = Some(filter.into());
        self
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RenderResult {
    pub output: String,
    pub errors: Vec<Diagnostic>,
    pub warnings: Vec<Diagnostic>,
    pub cursor_byte: Option<usize>,
}

impl RenderResult {
    pub fn push_warning(&mut self, diagnostic: Diagnostic) {
        let key = (
            diagnostic.kind.code(),
            diagnostic.filter.clone().unwrap_or_default(),
        );
        let seen = self.warnings.iter().any(|warning| {
            (
                warning.kind.code(),
                warning.filter.clone().unwrap_or_default(),
            ) == key
        });
        if !seen {
            self.warnings.push(diagnostic);
        }
    }
}
