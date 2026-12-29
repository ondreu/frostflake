//! Tokenizer and precedence-climbing parser for the slice-1 Knap subset.
#![allow(clippy::collapsible_if)]

use crate::error::{Diagnostic, Kind};
use crate::value::Value;

#[derive(Clone, Debug, PartialEq)]
pub enum TokenKind {
    Text(String),
    Interpolate {
        inner: String,
        raw: String,
    },
    Tag {
        inner: String,
        raw: String,
    },
    Comment,
    /// Obsidian `{{date:FORMAT}}` (and [`DATED`]), handled without parsing
    /// the format text.
    LegacyDate {
        name: &'static str,
        format: String,
        raw: String,
    },
}

#[derive(Clone, Debug)]
pub struct Token {
    pub kind: TokenKind,
    pub line: usize,
    pub column: usize,
    pub left_trim: bool,
    pub right_trim: bool,
}

#[cfg(not(target_arch = "wasm32"))]
fn line_col(source: &str, offset: usize) -> (usize, usize) {
    let before = &source[..offset];
    let line = before.bytes().filter(|byte| *byte == b'\n').count() + 1;
    let column = before.rsplit('\n').next().unwrap_or("").chars().count() + 1;
    (line, column)
}

#[cfg(target_arch = "wasm32")]
fn line_col(_source: &str, _offset: usize) -> (usize, usize) {
    (0, 0)
}

/// The variables that take a format after a colon in a note template.
const DATED: [&str; 5] = ["date", "yesterday", "tomorrow", "time", "datetime"];

/// `date:DD. MM.` as its name and format.
fn dated(inner: &str) -> Option<(&'static str, &str)> {
    let (name, format) = inner.trim().split_once(':')?;
    let name = DATED.into_iter().find(|known| *known == name)?;
    (!format.contains('|')).then_some((name, format))
}

/// Splits a template into tokens. `legacy_note` recognises `date:FORMAT` as a
/// single name; `keep_unclosed` leaves a trailing `{{` as text for daily notes.
pub fn tokenize(
    source: &str,
    legacy_note: bool,
    keep_unclosed: bool,
) -> Result<Vec<Token>, Diagnostic> {
    let mut tokens = Vec::new();
    let mut cursor = 0;
    while cursor < source.len() {
        let rest = &source[cursor..];
        let candidates = [
            rest.find("{{").map(|offset| (0, offset)),
            rest.find("{%").map(|offset| (1, offset)),
            rest.find("{#").map(|offset| (2, offset)),
        ];
        let Some((kind_index, offset)) = candidates.into_iter().flatten().min_by_key(|item| item.1)
        else {
            tokens.push(Token {
                kind: TokenKind::Text(rest.to_owned()),
                line: 0,
                column: 0,
                left_trim: false,
                right_trim: false,
            });
            break;
        };
        if offset > 0 {
            tokens.push(Token {
                kind: TokenKind::Text(rest[..offset].to_owned()),
                line: 0,
                column: 0,
                left_trim: false,
                right_trim: false,
            });
        }
        let start = cursor + offset;
        let closer = match kind_index {
            0 => "}}",
            1 => "%}",
            _ => "#}",
        };
        let mut content_start = start + 2;
        let left_trim = source[content_start..].starts_with('-');
        if left_trim {
            content_start += 1;
        }
        let Some(relative_end) = source[content_start..].find(closer) else {
            if keep_unclosed {
                tokens.push(Token {
                    kind: TokenKind::Text(source[start..].to_owned()),
                    line: 0,
                    column: 0,
                    left_trim: false,
                    right_trim: false,
                });
                break;
            }
            let (line, column) = line_col(source, start);
            return Err(Diagnostic::new(
                Kind::Parse,
                "unclosed template tag".to_owned(),
                line,
                column,
            ));
        };
        let mut content_end = content_start + relative_end;
        let end = content_end + closer.len();
        let right_trim = content_end > content_start && source.as_bytes()[content_end - 1] == b'-';
        if right_trim {
            content_end -= 1;
        }
        let (line, column) = line_col(source, start);
        let inner = source[content_start..content_end].to_owned();
        let raw = source[start..end].to_owned();
        let kind = match kind_index {
            0 if legacy_note && let Some((name, format)) = dated(&inner) => TokenKind::LegacyDate {
                name,
                format: format.to_owned(),
                raw,
            },
            0 => TokenKind::Interpolate { inner, raw },
            1 => TokenKind::Tag { inner, raw },
            _ => TokenKind::Comment,
        };
        tokens.push(Token {
            kind,
            line,
            column,
            left_trim,
            right_trim,
        });
        cursor = end;
    }
    apply_trims(&mut tokens);
    remove_standalone_tag_lines(&mut tokens);
    Ok(tokens)
}

fn text_mut(token: &mut Token) -> Option<&mut String> {
    match &mut token.kind {
        TokenKind::Text(text) => Some(text),
        _ => None,
    }
}

fn apply_trims(tokens: &mut [Token]) {
    for index in 0..tokens.len() {
        if tokens[index].left_trim {
            if let Some(previous) = index.checked_sub(1).and_then(|i| tokens.get_mut(i)) {
                if let Some(text) = text_mut(previous) {
                    let trimmed = text.trim_end().len();
                    text.truncate(trimmed);
                }
            }
        }
        if tokens[index].right_trim {
            if let Some(next) = tokens.get_mut(index + 1) {
                if let Some(text) = text_mut(next) {
                    let trimmed = text.trim_start();
                    *text = trimmed.to_owned();
                }
            }
        }
    }
}

/// Knap removes a logic tag when it is the only thing on its line.
fn remove_standalone_tag_lines(tokens: &mut [Token]) {
    for index in 0..tokens.len() {
        if !matches!(tokens[index].kind, TokenKind::Tag { .. }) {
            continue;
        }
        // An opening loop keeps the line break that ends the previous output
        // line, so a body starting on the next line stays on its own line.
        let opens_loop = matches!(&tokens[index].kind, TokenKind::Tag { inner, .. } if inner.trim_start().starts_with("for "));
        if !opens_loop {
            if let Some(previous) = index.checked_sub(1).and_then(|i| tokens.get_mut(i)) {
                if let Some(text) = text_mut(previous) {
                    if text
                        .rsplit('\n')
                        .next()
                        .is_some_and(|line| line.trim().is_empty())
                    {
                        if let Some(newline) = text.rfind('\n') {
                            text.truncate(newline);
                        }
                    }
                }
            }
        }
        if let Some(next) = tokens.get_mut(index + 1) {
            if let Some(text) = text_mut(next) {
                if let Some(newline) = text.find('\n') {
                    if text[..newline].trim().is_empty() {
                        *text = text[newline + 1..].to_owned();
                    }
                }
            }
        }
    }
}

#[derive(Clone, Debug)]
pub enum Expr {
    Lit(Value),
    Ident(String),
    Member(Box<Expr>, String),
    Index(Box<Expr>, Box<Expr>),
    Filter(Box<Expr>, String, Vec<Expr>),
    Pair(Box<Expr>, Box<Expr>),
    Binary(Binary, Box<Expr>, Box<Expr>),
    Nullish(Box<Expr>, Box<Expr>),
}

#[derive(Clone, Copy, Debug)]
pub enum Binary {
    Eq,
}

#[derive(Clone, Debug)]
pub enum Node {
    Text(String),
    Comment,
    Interpolate {
        expr: Expr,
        raw: String,
    },
    LegacyDate {
        name: &'static str,
        format: String,
        raw: String,
    },
    Set {
        name: String,
        expr: Expr,
    },
    For {
        name: String,
        iterable: Expr,
        body: Vec<Node>,
    },
    If {
        condition: Expr,
        body: Vec<Node>,
        elseifs: Vec<(Expr, Vec<Node>)>,
        otherwise: Vec<Node>,
    },
    Unsupported {
        raw: String,
    },
}

#[derive(Clone, Debug, PartialEq)]
enum EToken {
    Str(String),
    Num(String),
    Ident(String),
    Op(String),
}

fn expression_tokens(source: &str) -> Result<Vec<EToken>, Diagnostic> {
    let chars = source.chars().collect::<Vec<_>>();
    let mut index = 0;
    let mut tokens = Vec::new();
    while index < chars.len() {
        let current = chars[index];
        if current.is_whitespace() {
            index += 1;
            continue;
        }
        if current == '"' || current == '\'' {
            let quote = current;
            index += 1;
            let mut text = String::new();
            let mut closed = false;
            while index < chars.len() {
                let character = chars[index];
                index += 1;
                if character == quote {
                    closed = true;
                    break;
                }
                if character == '\\' && index < chars.len() {
                    let escaped = chars[index];
                    index += 1;
                    text.push(match escaped {
                        'n' => '\n',
                        't' => '\t',
                        other => other,
                    });
                } else {
                    text.push(character);
                }
            }
            if !closed {
                return Err(Diagnostic::new(Kind::Parse, "unclosed string", 0, 0));
            }
            tokens.push(EToken::Str(text));
            continue;
        }
        if current.is_ascii_digit() {
            let start = index;
            while index < chars.len() && (chars[index].is_ascii_digit() || chars[index] == '.') {
                index += 1;
            }
            if chars
                .get(index)
                .is_some_and(|character| character.is_alphabetic())
            {
                // `2n` is Knap's every-nth-item shorthand, one token.
                while index < chars.len()
                    && (chars[index].is_ascii_alphanumeric() || chars[index] == '_')
                {
                    index += 1;
                }
                tokens.push(EToken::Ident(chars[start..index].iter().collect()));
            } else {
                let number = chars[start..index].iter().collect::<String>();
                if number.parse::<f64>().is_err() {
                    return Err(Diagnostic::new(Kind::Parse, "invalid number", 0, 0));
                }
                tokens.push(EToken::Num(number));
            }
            continue;
        }
        if current.is_ascii_alphabetic() || current == '_' {
            let start = index;
            while index < chars.len()
                && (chars[index].is_ascii_alphanumeric()
                    || chars[index] == '_'
                    || chars[index] == '-')
            {
                index += 1;
            }
            tokens.push(EToken::Ident(chars[start..index].iter().collect()));
            continue;
        }
        let pair = ["??", "==", "!=", ">=", "<=", "&&", "||", "=>"]
            .into_iter()
            .find(|operator| chars[index..].starts_with(&operator.chars().collect::<Vec<_>>()[..]));
        if let Some(operator) = pair {
            tokens.push(EToken::Op(operator.to_owned()));
            index += 2;
        } else {
            tokens.push(EToken::Op(current.to_string()));
            index += 1;
        }
    }
    Ok(tokens)
}

struct ExprParser {
    tokens: Vec<EToken>,
    position: usize,
}

impl ExprParser {
    fn new(source: &str) -> Result<Self, Diagnostic> {
        Ok(Self {
            tokens: expression_tokens(source)?,
            position: 0,
        })
    }

    fn peek(&self) -> Option<&EToken> {
        self.tokens.get(self.position)
    }

    fn op(&self, operator: &str) -> bool {
        self.peek() == Some(&EToken::Op(operator.to_owned()))
    }

    fn eat(&mut self, operator: &str) -> bool {
        if self.op(operator) {
            self.position += 1;
            true
        } else {
            false
        }
    }

    fn parse(mut self) -> Result<Expr, Diagnostic> {
        let expression = self.nullish()?;
        if self.position != self.tokens.len() {
            return Err(Diagnostic::new(Kind::Parse, "trailing expression", 0, 0));
        }
        Ok(expression)
    }

    fn nullish(&mut self) -> Result<Expr, Diagnostic> {
        let left = self.or()?;
        if self.eat("??") {
            let right = self.nullish()?;
            return Ok(Expr::Nullish(Box::new(left), Box::new(right)));
        }
        Ok(left)
    }

    fn or(&mut self) -> Result<Expr, Diagnostic> {
        self.unary()
    }

    fn unary(&mut self) -> Result<Expr, Diagnostic> {
        self.compare()
    }

    fn compare(&mut self) -> Result<Expr, Diagnostic> {
        let mut left = self.filter()?;
        loop {
            let operator = match self.peek() {
                Some(EToken::Op(op)) => match op.as_str() {
                    "==" => Some(Binary::Eq),
                    _ => None,
                },
                _ => None,
            };
            if let Some(operator) = operator {
                self.position += 1;
                left = Expr::Binary(operator, Box::new(left), Box::new(self.filter()?));
            } else {
                return Ok(left);
            }
        }
    }

    fn filter(&mut self) -> Result<Expr, Diagnostic> {
        let mut left = self.member()?;
        while self.eat("|") {
            let name = match self.peek() {
                Some(EToken::Ident(name)) => {
                    let name = name.clone();
                    self.position += 1;
                    name
                }
                _ => return Err(Diagnostic::new(Kind::Parse, "filter name expected", 0, 0)),
            };
            let args = if self.eat(":") {
                self.arguments()?
            } else {
                Vec::new()
            };
            left = Expr::Filter(Box::new(left), name, args);
        }
        Ok(left)
    }

    fn arguments(&mut self) -> Result<Vec<Expr>, Diagnostic> {
        if self.eat("(") {
            let mut arguments = Vec::new();
            if !self.eat(")") {
                loop {
                    arguments.push(self.nullish()?);
                    if self.eat(",") {
                        continue;
                    }
                    if self.eat(")") {
                        break;
                    }
                    return Err(Diagnostic::new(
                        Kind::Parse,
                        "argument list not closed",
                        0,
                        0,
                    ));
                }
            }
            return Ok(arguments);
        }
        let start = self.position;
        let mut depth = 0i32;
        let mut segments: Vec<Vec<EToken>> = vec![Vec::new()];
        while let Some(token) = self.peek() {
            match token {
                EToken::Op(op) if op == "(" || op == "[" => depth += 1,
                EToken::Op(op) if op == ")" || op == "]" => {
                    if depth == 0 {
                        break;
                    }
                    depth -= 1;
                }
                EToken::Op(op) if op == "," && depth == 0 => {
                    segments.push(Vec::new());
                    self.position += 1;
                    continue;
                }
                EToken::Op(op) if op == "|" && depth == 0 => break,
                _ => {}
            }
            segments.last_mut().unwrap().push(token.clone());
            self.position += 1;
        }
        if self.position == start {
            return Err(Diagnostic::new(
                Kind::Parse,
                "filter argument expected",
                0,
                0,
            ));
        }
        let mut arguments = Vec::new();
        for segment in segments {
            if segment.is_empty() {
                continue;
            }
            let mut split = Vec::new();
            let mut current = Vec::new();
            let mut depth = 0i32;
            for token in segment {
                match &token {
                    EToken::Op(op) if op == "(" || op == "[" => depth += 1,
                    EToken::Op(op) if op == ")" || op == "]" => depth -= 1,
                    EToken::Op(op) if op == ":" && depth == 0 => {
                        split.push(current);
                        current = Vec::new();
                        continue;
                    }
                    _ => {}
                }
                current.push(token);
            }
            split.push(current);
            let bare = |tokens: Vec<EToken>| -> Result<Expr, Diagnostic> {
                if tokens.len() == 1 {
                    if let EToken::Ident(name) = &tokens[0] {
                        if !matches!(name.as_str(), "true" | "false" | "null") {
                            return Ok(Expr::Lit(Value::Str(name.clone())));
                        }
                    }
                }
                ExprParser {
                    tokens,
                    position: 0,
                }
                .parse()
            };
            if split.len() == 2 {
                let left = bare(split.remove(0))?;
                let right = bare(split.remove(0))?;
                arguments.push(Expr::Pair(Box::new(left), Box::new(right)));
            } else {
                arguments.push(bare(split.remove(0))?);
            }
        }
        Ok(arguments)
    }

    fn member(&mut self) -> Result<Expr, Diagnostic> {
        let mut left = self.primary()?;
        loop {
            if self.eat(".") {
                let name = match self.peek() {
                    Some(EToken::Ident(name)) => {
                        let name = name.clone();
                        self.position += 1;
                        name
                    }
                    _ => return Err(Diagnostic::new(Kind::Parse, "member expected", 0, 0)),
                };
                left = Expr::Member(Box::new(left), name);
            } else if self.eat("[") {
                let key = self.nullish()?;
                if !self.eat("]") {
                    return Err(Diagnostic::new(Kind::Parse, "bracket not closed", 0, 0));
                }
                left = Expr::Index(Box::new(left), Box::new(key));
            } else {
                return Ok(left);
            }
        }
    }

    fn primary(&mut self) -> Result<Expr, Diagnostic> {
        let token = self
            .peek()
            .cloned()
            .ok_or_else(|| Diagnostic::new(Kind::Parse, "expression expected", 0, 0))?;
        self.position += 1;
        if token == EToken::Op("-".to_owned()) {
            let next = self
                .peek()
                .cloned()
                .ok_or_else(|| Diagnostic::new(Kind::Parse, "expression expected", 0, 0))?;
            if let EToken::Num(number) = next {
                self.position += 1;
                return Ok(Expr::Lit(Value::Number(format!("-{number}"))));
            }
            return Err(Diagnostic::new(Kind::Parse, "unexpected token", 0, 0));
        }
        Ok(match token {
            EToken::Str(text) => Expr::Lit(Value::Str(text)),
            EToken::Num(number) => Expr::Lit(Value::Number(number)),
            EToken::Ident(name) => match name.as_str() {
                "true" => Expr::Lit(Value::Bool(true)),
                "false" => Expr::Lit(Value::Bool(false)),
                "null" => Expr::Lit(Value::Null),
                _ => Expr::Ident(name),
            },
            _ => return Err(Diagnostic::new(Kind::Parse, "unexpected token", 0, 0)),
        })
    }
}

pub fn parse_expression(source: &str) -> Result<Expr, Diagnostic> {
    ExprParser::new(source)?.parse()
}

fn command(inner: &str) -> (&str, &str) {
    let inner = inner.trim();
    match inner.find(char::is_whitespace) {
        Some(index) => (&inner[..index], inner[index..].trim()),
        None => (inner, ""),
    }
}

pub fn parse(tokens: &[Token]) -> Result<Vec<Node>, Diagnostic> {
    let mut position = 0;
    parse_until(tokens, &mut position, &[])
}

fn parse_until(
    tokens: &[Token],
    position: &mut usize,
    stops: &[&str],
) -> Result<Vec<Node>, Diagnostic> {
    let mut nodes = Vec::new();
    while let Some(token) = tokens.get(*position) {
        *position += 1;
        match &token.kind {
            TokenKind::Text(text) => nodes.push(Node::Text(text.clone())),
            TokenKind::Comment => {}
            TokenKind::LegacyDate { name, format, raw } => {
                nodes.push(Node::LegacyDate {
                    name,
                    format: format.clone(),
                    raw: raw.clone(),
                });
            }
            TokenKind::Interpolate { inner, raw } => nodes.push(Node::Interpolate {
                expr: parse_expression(inner)?,
                raw: raw.clone(),
            }),
            TokenKind::Tag { inner, .. } => {
                let (name, rest) = command(inner);
                if stops.contains(&name) {
                    *position -= 1;
                    return Ok(nodes);
                }
                match name {
                    "if" => {
                        let condition = parse_expression(rest)?;
                        let body = parse_until(tokens, position, &["elseif", "else", "endif"])?;
                        let mut elseifs = Vec::new();
                        let mut otherwise = Vec::new();
                        loop {
                            let stop = tokens.get(*position).and_then(|token| match &token.kind {
                                TokenKind::Tag { inner, .. } => Some(command(inner).0),
                                _ => None,
                            });
                            match stop {
                                Some("elseif") => {
                                    let token = &tokens[*position];
                                    let rest = match &token.kind {
                                        TokenKind::Tag { inner, .. } => command(inner).1,
                                        _ => unreachable!(),
                                    };
                                    *position += 1;
                                    let condition = parse_expression(rest)?;
                                    let branch = parse_until(
                                        tokens,
                                        position,
                                        &["elseif", "else", "endif"],
                                    )?;
                                    elseifs.push((condition, branch));
                                }
                                Some("else") => {
                                    *position += 1;
                                    otherwise = parse_until(tokens, position, &["endif"])?;
                                }
                                Some("endif") => {
                                    *position += 1;
                                    break;
                                }
                                _ => {
                                    return Err(Diagnostic::new(
                                        Kind::Parse,
                                        "if without endif",
                                        token.line,
                                        token.column,
                                    ));
                                }
                            }
                        }
                        nodes.push(Node::If {
                            condition,
                            body,
                            elseifs,
                            otherwise,
                        });
                    }
                    "set" => {
                        let mut split = rest.splitn(2, '=');
                        let name = split.next().unwrap_or("").trim();
                        let expression = split.next().ok_or_else(|| {
                            Diagnostic::new(
                                Kind::Parse,
                                "set needs a value",
                                token.line,
                                token.column,
                            )
                        })?;
                        if name.is_empty() {
                            return Err(Diagnostic::new(
                                Kind::Parse,
                                "set needs a name",
                                token.line,
                                token.column,
                            ));
                        }
                        nodes.push(Node::Set {
                            name: name.to_owned(),
                            expr: parse_expression(expression)?,
                        });
                    }
                    "for" => {
                        let (name, iterable) = rest.split_once(" in ").ok_or_else(|| {
                            Diagnostic::new(Kind::Parse, "for needs a name and a list", 0, 0)
                        })?;
                        let name = name.trim();
                        if name.is_empty() || iterable.trim().is_empty() {
                            return Err(Diagnostic::new(
                                Kind::Parse,
                                "for needs a name and a list",
                                0,
                                0,
                            ));
                        }
                        let body = parse_until(tokens, position, &["endfor"])?;
                        let closed = tokens.get(*position).is_some_and(|token| {
                            matches!(&token.kind, TokenKind::Tag { inner, .. } if command(inner).0 == "endfor")
                        });
                        if !closed {
                            return Err(Diagnostic::new(Kind::Parse, "for without endfor", 0, 0));
                        }
                        *position += 1;
                        nodes.push(Node::For {
                            name: name.to_owned(),
                            iterable: parse_expression(iterable)?,
                            body,
                        });
                    }
                    "endfor" => {
                        return Err(Diagnostic::new(
                            Kind::Parse,
                            "endfor without for",
                            token.line,
                            token.column,
                        ));
                    }
                    _ => {
                        return Err(Diagnostic::new(
                            Kind::Parse,
                            format!("unknown logic tag {name:?}"),
                            token.line,
                            token.column,
                        ));
                    }
                }
            }
        }
    }
    Ok(nodes)
}
