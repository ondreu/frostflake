//! Lexer and parser: formula text (after `=`) to [`Expr`].
//!
//! The lexer produces a token list. The parser is recursive descent with one
//! function per precedence level. Every construct that recurses (parentheses,
//! calls, prefix signs, the exponent of `^`) counts against [`MAX_DEPTH`]
//! before it recurses, so no input can overflow the stack.

use crate::ast::{BinaryOp, CellRef, Expr, Reference, UnaryOp};
use crate::value::ErrorKind;

/// Longest accepted formula, in bytes.
const MAX_LEN: usize = 8192;
/// Deepest accepted nesting of parentheses, calls, prefix signs and `^`.
const MAX_DEPTH: usize = 64;

/// Parses a formula (the text after `=`). Never panics and never fails: a
/// formula that does not parse or exceeds the limits is
/// `Expr::Error(ErrorKind::Error)`.
pub fn parse(formula: &str) -> Expr {
    if formula.len() > MAX_LEN {
        return Expr::Error(ErrorKind::Error);
    }
    parse_checked(formula).unwrap_or(Expr::Error(ErrorKind::Error))
}

/// Marker for a formula that does not parse or exceeds a limit.
#[derive(Debug)]
struct Fail;

type Result<T> = std::result::Result<T, Fail>;

fn parse_checked(formula: &str) -> Result<Expr> {
    let mut parser = Parser {
        tokens: lex(formula)?,
        pos: 0,
        depth: 0,
    };
    let expr = parser.expression()?;
    if !matches!(parser.peek(), Token::End) || tree_depth(&expr) > MAX_TREE_DEPTH {
        return Err(Fail);
    }
    Ok(expr)
}

/// The deepest tree the evaluator walks. Left-associative chains such as
/// `A2+A3+…` nest one level per operator, so this is larger than the
/// syntactic nesting limit, yet small enough for a WASM stack.
const MAX_TREE_DEPTH: usize = 256;

/// The depth of `expr`, without recursion.
fn tree_depth(expr: &Expr) -> usize {
    let mut deepest = 0;
    let mut stack = vec![(expr, 1)];
    while let Some((expr, depth)) = stack.pop() {
        deepest = deepest.max(depth);
        match expr {
            Expr::Unary(_, inner) => stack.push((inner, depth + 1)),
            Expr::Binary(_, left, right) => {
                stack.push((left, depth + 1));
                stack.push((right, depth + 1));
            }
            Expr::Call(_, args) => stack.extend(args.iter().map(|arg| (arg, depth + 1))),
            _ => {}
        }
    }
    deepest
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Number(f64),
    Text(String),
    /// A bare name, function name, column letters, or cell address.
    Name(String),
    SheetName(String),
    Bang,
    /// `[Name]` or `[@Name]`, with `]]` already read as `]` and the name trimmed.
    Header {
        name: String,
        this_row: bool,
    },
    Plus,
    Minus,
    Star,
    Slash,
    Caret,
    Amp,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    LParen,
    RParen,
    Comma,
    Colon,
    /// A written error constant such as `#REF!` (structural edits write
    /// deleted references this way; never read back as a function).
    Error(ErrorKind),
    /// Always the last token.
    End,
}

/// Formula whitespace: space, tab, no-break space.
fn is_blank(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\u{a0}')
}

fn lex(formula: &str) -> Result<Vec<Token>> {
    let chars: Vec<char> = formula.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        let (token, len) = match c {
            _ if is_blank(c) => {
                i += 1;
                continue;
            }
            '+' => (Token::Plus, 1),
            '-' => (Token::Minus, 1),
            '*' => (Token::Star, 1),
            '/' => (Token::Slash, 1),
            '^' => (Token::Caret, 1),
            '&' => (Token::Amp, 1),
            '=' => (Token::Eq, 1),
            '<' => match next {
                Some('>') => (Token::Ne, 2),
                Some('=') => (Token::Le, 2),
                _ => (Token::Lt, 1),
            },
            '>' => match next {
                Some('=') => (Token::Ge, 2),
                _ => (Token::Gt, 1),
            },
            '(' => (Token::LParen, 1),
            ')' => (Token::RParen, 1),
            ',' => (Token::Comma, 1),
            ':' => (Token::Colon, 1),
            '!' => (Token::Bang, 1),
            '\'' => {
                let (name, len) = lex_quoted(&chars, i, '\'')?;
                (Token::SheetName(name), len)
            }
            '"' => {
                let (text, len) = lex_quoted(&chars, i, '"')?;
                (Token::Text(text), len)
            }
            '[' => lex_header(&chars, i)?,
            '0'..='9' => lex_number(&chars, i)?,
            '.' if next.is_some_and(|d| d.is_ascii_digit()) => lex_number(&chars, i)?,
            '#' if chars[i..].starts_with(&REF_TOKEN.chars().collect::<Vec<_>>()[..]) => {
                (Token::Error(ErrorKind::Ref), REF_TOKEN.chars().count())
            }
            _ if c.is_alphabetic() => lex_name(&chars, i),
            _ => return Err(Fail),
        };
        tokens.push(token);
        i += len;
    }
    tokens.push(Token::End);
    Ok(tokens)
}

/// Reads `"..."` starting at `start`; `""` is an escaped quote. Returns the
/// text and the number of characters consumed.
fn lex_quoted(chars: &[char], start: usize, quote: char) -> Result<(String, usize)> {
    let mut text = String::new();
    let mut i = start + 1;
    while i < chars.len() {
        if chars[i] == quote {
            if chars.get(i + 1) == Some(&quote) {
                text.push(quote);
                i += 2;
                continue;
            }
            return Ok((text, i + 1 - start));
        }
        text.push(chars[i]);
        i += 1;
    }
    Err(Fail)
}

/// Reads `[...]` or `[@...]` starting at `start`.
fn lex_header(chars: &[char], start: usize) -> Result<(Token, usize)> {
    let mut i = start + 1;
    while i < chars.len() && is_blank(chars[i]) {
        i += 1;
    }
    let this_row = chars.get(i) == Some(&'@');
    if this_row {
        i += 1;
    }
    let mut name = String::new();
    loop {
        match chars.get(i).copied() {
            None => return Err(Fail),
            Some(']') if chars.get(i + 1) == Some(&']') => {
                name.push(']');
                i += 2;
            }
            Some(']') => {
                i += 1;
                break;
            }
            Some(c) => {
                name.push(c);
                i += 1;
            }
        }
    }
    let name = name.trim_matches(is_blank).to_string();
    Ok((Token::Header { name, this_row }, i - start))
}

/// Reads a number starting at `start` (digits, optionally `.` and digits,
/// or `.` and digits when it starts with a point).
fn lex_number(chars: &[char], start: usize) -> Result<(Token, usize)> {
    let mut end = start;
    while end < chars.len() && chars[end].is_ascii_digit() {
        end += 1;
    }
    if chars.get(end) == Some(&'.') && chars.get(end + 1).is_some_and(|d| d.is_ascii_digit()) {
        end += 1;
        while end < chars.len() && chars[end].is_ascii_digit() {
            end += 1;
        }
    }
    let text: String = chars[start..end].iter().collect();
    let value = text.parse::<f64>().map_err(|_| Fail)?;
    Ok((Token::Number(value), end - start))
}

/// Reads a reference broken by a deleted row or column, as the
/// `#REF!` a structural edit writes (see `crate::rewrite`).
const REF_TOKEN: &str = "#REF!";

/// Reads a name: a letter, then letters, digits, `.` or `_`.
fn lex_name(chars: &[char], start: usize) -> (Token, usize) {
    let mut end = start + 1;
    while end < chars.len()
        && (chars[end].is_alphabetic()
            || chars[end].is_ascii_digit()
            || matches!(chars[end], '.' | '_'))
    {
        end += 1;
    }
    let text: String = chars[start..end].iter().collect();
    (Token::Name(text), end - start)
}

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
    depth: usize,
}

impl Parser {
    fn peek(&self) -> &Token {
        &self.tokens[self.pos]
    }

    /// Returns the current token and moves past it; `End` stays put.
    fn take(&mut self) -> Token {
        let token = std::mem::replace(&mut self.tokens[self.pos], Token::End);
        if self.pos + 1 < self.tokens.len() {
            self.pos += 1;
        }
        token
    }

    fn bump(&mut self) {
        let _ = self.take();
    }

    fn expect(&mut self, token: &Token) -> Result<()> {
        if self.peek() == token {
            self.bump();
            Ok(())
        } else {
            Err(Fail)
        }
    }

    /// Counts one more level of nesting; fails beyond [`MAX_DEPTH`].
    fn enter(&mut self) -> Result<()> {
        if self.depth >= MAX_DEPTH {
            return Err(Fail);
        }
        self.depth += 1;
        Ok(())
    }

    fn expression(&mut self) -> Result<Expr> {
        self.comparison()
    }

    fn comparison(&mut self) -> Result<Expr> {
        let mut left = self.concat()?;
        loop {
            let op = match self.peek() {
                Token::Eq => BinaryOp::Eq,
                Token::Ne => BinaryOp::Ne,
                Token::Lt => BinaryOp::Lt,
                Token::Le => BinaryOp::Le,
                Token::Gt => BinaryOp::Gt,
                Token::Ge => BinaryOp::Ge,
                _ => break,
            };
            self.bump();
            let right = self.concat()?;
            left = binary(op, left, right);
        }
        Ok(left)
    }

    fn concat(&mut self) -> Result<Expr> {
        let mut left = self.additive()?;
        while matches!(self.peek(), Token::Amp) {
            self.bump();
            let right = self.additive()?;
            left = binary(BinaryOp::Concat, left, right);
        }
        Ok(left)
    }

    fn additive(&mut self) -> Result<Expr> {
        let mut left = self.term()?;
        loop {
            let op = match self.peek() {
                Token::Plus => BinaryOp::Add,
                Token::Minus => BinaryOp::Sub,
                _ => break,
            };
            self.bump();
            let right = self.term()?;
            left = binary(op, left, right);
        }
        Ok(left)
    }

    fn term(&mut self) -> Result<Expr> {
        let mut left = self.unary()?;
        loop {
            let op = match self.peek() {
                Token::Star => BinaryOp::Mul,
                Token::Slash => BinaryOp::Div,
                _ => break,
            };
            self.bump();
            let right = self.unary()?;
            left = binary(op, left, right);
        }
        Ok(left)
    }

    /// Prefix `-` and `+`, repeatable. Each sign counts as one level, so a
    /// long run of signs fails before any recursion happens.
    fn unary(&mut self) -> Result<Expr> {
        let mut ops = Vec::new();
        loop {
            let op = match self.peek() {
                Token::Plus => UnaryOp::Plus,
                Token::Minus => UnaryOp::Neg,
                _ => break,
            };
            self.bump();
            self.enter()?;
            ops.push(op);
        }
        let mut expr = self.power()?;
        for op in ops.iter().rev() {
            expr = Expr::Unary(*op, Box::new(expr));
        }
        self.depth -= ops.len();
        Ok(expr)
    }

    /// `primary [ "^" unary ]`. The exponent is parsed by `unary`, so `^` is
    /// right-associative and `2^-1` works. Each `^` counts as one level,
    /// which keeps `2^2^2...` from recursing without bound.
    fn power(&mut self) -> Result<Expr> {
        let base = self.primary()?;
        if !matches!(self.peek(), Token::Caret) {
            return Ok(base);
        }
        self.bump();
        self.enter()?;
        let exponent = self.unary()?;
        self.depth -= 1;
        Ok(binary(BinaryOp::Pow, base, exponent))
    }

    fn primary(&mut self) -> Result<Expr> {
        match self.take() {
            Token::Number(n) => Ok(Expr::Number(n)),
            Token::Text(text) => Ok(Expr::Text(text)),
            Token::Header { name, this_row } => Ok(Expr::Ref(Reference::Header { name, this_row })),
            Token::Name(name) if matches!(self.peek(), Token::Bang) => self.sheet_operand(name),
            Token::Name(name) => self.name_operand(name),
            Token::SheetName(name) => self.sheet_operand(name),
            Token::Error(kind) => Ok(Expr::Error(kind)),
            Token::LParen => {
                self.enter()?;
                let expr = self.expression()?;
                self.expect(&Token::RParen)?;
                self.depth -= 1;
                Ok(expr)
            }
            _ => Err(Fail),
        }
    }

    fn sheet_operand(&mut self, sheet: String) -> Result<Expr> {
        self.expect(&Token::Bang)?;
        let Token::Name(first) = self.take() else {
            return Err(Fail);
        };
        if matches!(self.peek(), Token::LParen) {
            return Err(Fail);
        }
        let reference = self.name_operand(first)?;
        match reference {
            Expr::Ref(reference) => Ok(Expr::Ref(Reference::Sheet(sheet, Box::new(reference)))),
            Expr::Error(error) => Ok(Expr::Error(error)),
            _ => Err(Fail),
        }
    }

    /// Handles a name that starts an operand: a call, a reference, a
    /// boolean, or an error value for a bare name.
    fn name_operand(&mut self, name: String) -> Result<Expr> {
        if matches!(self.peek(), Token::LParen) {
            return self.call(name);
        }
        if matches!(self.peek(), Token::Colon) {
            self.bump();
            let right = match self.take() {
                Token::Name(right) => right,
                Token::Error(ErrorKind::Ref) => return Ok(Expr::Error(ErrorKind::Ref)),
                _ => return Err(Fail),
            };
            if matches!(self.peek(), Token::LParen) {
                return Err(Fail);
            }
            return range(&name, &right);
        }
        if name.eq_ignore_ascii_case("TRUE") {
            return Ok(Expr::Bool(true));
        }
        if name.eq_ignore_ascii_case("FALSE") {
            return Ok(Expr::Bool(false));
        }
        Ok(match cell_text(&name) {
            CellText::Cell(cell) => Expr::Ref(Reference::Cell(cell)),
            CellText::RowZero => Expr::Error(ErrorKind::Ref),
            CellText::NotCell => Expr::Error(ErrorKind::Name),
        })
    }

    /// `name "(" [ expression { "," expression } ] ")"`; the name is the
    /// current token's text and the `(` is the next token.
    fn call(&mut self, name: String) -> Result<Expr> {
        self.bump();
        self.enter()?;
        let mut args = Vec::new();
        if !matches!(self.peek(), Token::RParen) {
            loop {
                args.push(self.expression()?);
                if !matches!(self.peek(), Token::Comma) {
                    break;
                }
                self.bump();
            }
        }
        self.expect(&Token::RParen)?;
        self.depth -= 1;
        Ok(Expr::Call(name.to_uppercase(), args))
    }
}

fn binary(op: BinaryOp, left: Expr, right: Expr) -> Expr {
    Expr::Binary(op, Box::new(left), Box::new(right))
}

/// Builds `left:right` from two names: whole columns (`B:D`) or a cell
/// range (`B2:C5`). A row-0 corner is `#REF!`; any other mix is a syntax
/// error.
fn range(left: &str, right: &str) -> Result<Expr> {
    if let (Some(a), Some(b)) = (column_only(left), column_only(right)) {
        return Ok(Expr::Ref(Reference::Columns(a, b)));
    }
    match (cell_text(left), cell_text(right)) {
        (CellText::Cell(a), CellText::Cell(b)) => Ok(Expr::Ref(Reference::Range(a, b))),
        (CellText::RowZero, CellText::Cell(_) | CellText::RowZero)
        | (CellText::Cell(_), CellText::RowZero) => Ok(Expr::Error(ErrorKind::Ref)),
        _ => Err(Fail),
    }
}

/// How a name reads as a cell address.
enum CellText {
    Cell(CellRef),
    /// Letters and digits in cell form, but row 0.
    RowZero,
    NotCell,
}

/// Classifies `B2`-style text: 1 to 3 ASCII letters, then ASCII digits.
/// Row digits saturate at `u32::MAX`.
fn cell_text(text: &str) -> CellText {
    let split = text
        .find(|c: char| !c.is_ascii_alphabetic())
        .unwrap_or(text.len());
    let (letters, digits) = text.split_at(split);
    if !(1..=3).contains(&letters.len())
        || digits.is_empty()
        || !digits.bytes().all(|b| b.is_ascii_digit())
    {
        return CellText::NotCell;
    }
    let column = column_index(letters);
    let row = digits.bytes().fold(0u32, |acc, b| {
        acc.saturating_mul(10).saturating_add(u32::from(b - b'0'))
    });
    if row == 0 {
        CellText::RowZero
    } else {
        CellText::Cell(CellRef { column, row })
    }
}

/// Column letters (1 to 3 ASCII letters) as a 0-based index, or `None`.
fn column_only(text: &str) -> Option<u32> {
    let valid = (1..=3).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphabetic());
    valid.then(|| column_index(text))
}

/// The column letters for a 0-based index (`A` is 0, `Z` is 25,
/// `AA` is 26), upper-case.
pub fn column_letters(column: u32) -> String {
    let mut n = column + 1;
    let mut out = Vec::new();
    while n > 0 {
        n -= 1;
        out.push(b'A' + (n % 26) as u8);
        n /= 26;
    }
    out.reverse();
    String::from_utf8(out).expect("ASCII letters")
}

/// Bijective base-26: `A` is 0, `Z` is 25, `AA` is 26.
pub fn column_index(letters: &str) -> u32 {
    letters.bytes().fold(0u32, |acc, b| {
        acc * 26 + u32::from(b.to_ascii_uppercase() - b'A' + 1)
    }) - 1
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    fn num(n: f64) -> Expr {
        Expr::Number(n)
    }

    fn err(kind: ErrorKind) -> Expr {
        Expr::Error(kind)
    }

    fn bin(op: BinaryOp, left: Expr, right: Expr) -> Expr {
        binary(op, left, right)
    }

    fn cell(column: u32, row: u32) -> Expr {
        Expr::Ref(Reference::Cell(CellRef { column, row }))
    }

    fn call(name: &str, args: Vec<Expr>) -> Expr {
        Expr::Call(name.to_string(), args)
    }

    fn header(name: &str, this_row: bool) -> Expr {
        Expr::Ref(Reference::Header {
            name: name.to_string(),
            this_row,
        })
    }

    fn is_error(formula: &str) -> bool {
        parse(formula) == Expr::Error(ErrorKind::Error)
    }

    #[test]
    fn numbers() {
        assert_eq!(parse("12"), num(12.0));
        assert_eq!(parse("12.5"), num(12.5));
        assert_eq!(parse(".5"), num(0.5));
        assert_eq!(parse("007"), num(7.0));
        assert!(is_error("12."));
        assert!(is_error("1.2.3"));
        assert!(is_error("."));
    }

    #[test]
    fn strings_with_escaped_quotes() {
        assert_eq!(parse("\"abc\""), Expr::Text("abc".into()));
        assert_eq!(parse("\"\""), Expr::Text(String::new()));
        assert_eq!(parse("\"a\"\"b\""), Expr::Text("a\"b".into()));
        assert_eq!(parse("\"\"\"\""), Expr::Text("\"".into()));
        assert_eq!(
            parse("\"a b\"&\"\""),
            bin(
                BinaryOp::Concat,
                Expr::Text("a b".into()),
                Expr::Text(String::new())
            )
        );
        assert!(is_error("\"abc"));
        assert!(is_error("\"a\"\""));
    }

    #[test]
    fn booleans_and_calls_named_like_them() {
        assert_eq!(parse("TRUE"), Expr::Bool(true));
        assert_eq!(parse("false"), Expr::Bool(false));
        assert_eq!(parse("True"), Expr::Bool(true));
        assert_eq!(parse("TRUE()"), call("TRUE", vec![]));
        assert_eq!(parse("true ( )"), call("TRUE", vec![]));
    }

    #[test]
    fn precedence_and_associativity() {
        assert_eq!(
            parse("1+2*3"),
            bin(
                BinaryOp::Add,
                num(1.0),
                bin(BinaryOp::Mul, num(2.0), num(3.0))
            )
        );
        assert_eq!(
            parse("1*2+3"),
            bin(
                BinaryOp::Add,
                bin(BinaryOp::Mul, num(1.0), num(2.0)),
                num(3.0)
            )
        );
        assert_eq!(
            parse("1-2-3"),
            bin(
                BinaryOp::Sub,
                bin(BinaryOp::Sub, num(1.0), num(2.0)),
                num(3.0)
            )
        );
        assert_eq!(
            parse("8/4/2"),
            bin(
                BinaryOp::Div,
                bin(BinaryOp::Div, num(8.0), num(4.0)),
                num(2.0)
            )
        );
        assert_eq!(
            parse("1&2=3"),
            bin(
                BinaryOp::Eq,
                bin(BinaryOp::Concat, num(1.0), num(2.0)),
                num(3.0)
            )
        );
        assert_eq!(
            parse("1+2&3"),
            bin(
                BinaryOp::Concat,
                bin(BinaryOp::Add, num(1.0), num(2.0)),
                num(3.0)
            )
        );
        assert_eq!(
            parse("1=2<3"),
            bin(
                BinaryOp::Lt,
                bin(BinaryOp::Eq, num(1.0), num(2.0)),
                num(3.0)
            )
        );
        assert_eq!(
            parse("(1+2)*3"),
            bin(
                BinaryOp::Mul,
                bin(BinaryOp::Add, num(1.0), num(2.0)),
                num(3.0)
            )
        );
    }

    #[test]
    fn comparison_operators() {
        assert_eq!(parse("1<>2"), bin(BinaryOp::Ne, num(1.0), num(2.0)));
        assert_eq!(parse("1<=2"), bin(BinaryOp::Le, num(1.0), num(2.0)));
        assert_eq!(parse("1>=2"), bin(BinaryOp::Ge, num(1.0), num(2.0)));
        assert_eq!(parse("1>2"), bin(BinaryOp::Gt, num(1.0), num(2.0)));
        assert_eq!(parse("1<2"), bin(BinaryOp::Lt, num(1.0), num(2.0)));
        assert_eq!(parse("1 < > 2"), Expr::Error(ErrorKind::Error));
    }

    #[test]
    fn unary_and_power() {
        assert_eq!(
            parse("-2^2"),
            Expr::Unary(
                UnaryOp::Neg,
                Box::new(bin(BinaryOp::Pow, num(2.0), num(2.0)))
            )
        );
        assert_eq!(
            parse("2^-1"),
            bin(
                BinaryOp::Pow,
                num(2.0),
                Expr::Unary(UnaryOp::Neg, Box::new(num(1.0)))
            )
        );
        assert_eq!(
            parse("2^3^2"),
            bin(
                BinaryOp::Pow,
                num(2.0),
                bin(BinaryOp::Pow, num(3.0), num(2.0))
            )
        );
        assert_eq!(
            parse("2^-2^2"),
            bin(
                BinaryOp::Pow,
                num(2.0),
                Expr::Unary(
                    UnaryOp::Neg,
                    Box::new(bin(BinaryOp::Pow, num(2.0), num(2.0)))
                )
            )
        );
        assert_eq!(
            parse("-2*3"),
            bin(
                BinaryOp::Mul,
                Expr::Unary(UnaryOp::Neg, Box::new(num(2.0))),
                num(3.0)
            )
        );
        assert_eq!(
            parse("--2"),
            Expr::Unary(
                UnaryOp::Neg,
                Box::new(Expr::Unary(UnaryOp::Neg, Box::new(num(2.0))))
            )
        );
        assert_eq!(
            parse("+-2"),
            Expr::Unary(
                UnaryOp::Plus,
                Box::new(Expr::Unary(UnaryOp::Neg, Box::new(num(2.0))))
            )
        );
        assert_eq!(
            parse("1--2"),
            bin(
                BinaryOp::Sub,
                num(1.0),
                Expr::Unary(UnaryOp::Neg, Box::new(num(2.0)))
            )
        );
        assert_eq!(parse("2^"), err(ErrorKind::Error));
    }

    #[test]
    fn cell_references() {
        assert_eq!(parse("B2"), cell(1, 2));
        assert_eq!(parse("b2"), cell(1, 2));
        assert_eq!(parse("A1"), cell(0, 1));
        assert_eq!(parse("Z1"), cell(25, 1));
        assert_eq!(parse("AA1"), cell(26, 1));
        assert_eq!(parse("aa10"), cell(26, 10));
        assert_eq!(parse("ABC1"), cell(730, 1));
        assert_eq!(parse("A4294967295"), cell(0, u32::MAX));
        assert_eq!(parse("A99999999999999"), cell(0, u32::MAX));
        assert_eq!(parse("A01"), cell(0, 1));
    }

    #[test]
    fn row_zero_and_bad_names_are_operand_errors() {
        assert_eq!(parse("A0"), err(ErrorKind::Ref));
        assert_eq!(parse("A0:B2"), err(ErrorKind::Ref));
        assert_eq!(parse("B2:a00"), err(ErrorKind::Ref));
        assert_eq!(parse("ABCD1"), err(ErrorKind::Name));
        assert_eq!(parse("foo"), err(ErrorKind::Name));
        assert_eq!(parse("A"), err(ErrorKind::Name));
        assert_eq!(parse("A1B"), err(ErrorKind::Name));
        assert_eq!(parse("foo.bar_1"), err(ErrorKind::Name));
        assert_eq!(
            parse("1+foo*2"),
            bin(
                BinaryOp::Add,
                num(1.0),
                bin(BinaryOp::Mul, err(ErrorKind::Name), num(2.0))
            )
        );
        assert_eq!(
            parse("ABCD1&A0"),
            bin(BinaryOp::Concat, err(ErrorKind::Name), err(ErrorKind::Ref))
        );
    }

    #[test]
    fn ranges_and_whole_columns() {
        assert_eq!(
            parse("B2:C5"),
            Expr::Ref(Reference::Range(
                CellRef { column: 1, row: 2 },
                CellRef { column: 2, row: 5 }
            ))
        );
        assert_eq!(
            parse("c5:b2"),
            Expr::Ref(Reference::Range(
                CellRef { column: 2, row: 5 },
                CellRef { column: 1, row: 2 }
            ))
        );
        assert_eq!(parse("B:D"), Expr::Ref(Reference::Columns(1, 3)));
        assert_eq!(parse("b:d"), Expr::Ref(Reference::Columns(1, 3)));
        assert_eq!(parse("AA:A"), Expr::Ref(Reference::Columns(26, 0)));
        assert_eq!(parse("B2 : C5"), parse("B2:C5"));
        assert!(is_error("B:"));
        assert!(is_error("B:2"));
        assert!(is_error("B2:C"));
        assert!(is_error("B2:D:E"));
        assert!(is_error("B:ABCD"));
        assert!(is_error("B:C("));
    }

    #[test]
    fn header_references() {
        assert_eq!(parse("[Qty]"), header("Qty", false));
        assert_eq!(parse("[@Qty]"), header("Qty", true));
        assert_eq!(parse("[ @ Qty ]"), header("Qty", true));
        assert_eq!(parse("[ Qty \t]"), header("Qty", false));
        assert_eq!(parse("[\u{a0}Qty\u{a0}]"), header("Qty", false));
        assert_eq!(parse("[Unit Price]"), header("Unit Price", false));
        assert_eq!(parse("[a]]b]"), header("a]b", false));
        assert_eq!(parse("[a]]]"), header("a]", false));
        assert_eq!(parse("[@a]]]"), header("a]", true));
        assert_eq!(parse("[x|y]"), header("x|y", false));
        assert_eq!(parse("[]"), header("", false));
        assert!(is_error("[abc"));
        assert!(is_error("[a]]"));
        assert!(is_error("[@"));
    }

    #[test]
    fn calls() {
        assert_eq!(parse("SUM()"), call("SUM", vec![]));
        assert_eq!(parse("sum(1)"), call("SUM", vec![num(1.0)]));
        assert_eq!(parse("SUM (1)"), call("SUM", vec![num(1.0)]));
        assert_eq!(
            parse("sum(1, B2:C5, [@Qty])"),
            call(
                "SUM",
                vec![
                    num(1.0),
                    Expr::Ref(Reference::Range(
                        CellRef { column: 1, row: 2 },
                        CellRef { column: 2, row: 5 }
                    )),
                    header("Qty", true),
                ]
            )
        );
        assert_eq!(
            parse("ABS(MAX(1,2))+1"),
            bin(
                BinaryOp::Add,
                call("ABS", vec![call("MAX", vec![num(1.0), num(2.0)])]),
                num(1.0)
            )
        );
        assert_eq!(parse("f.x_1(TRUE)"), call("F.X_1", vec![Expr::Bool(true)]));
        assert_eq!(
            parse("ABS(1=1)"),
            call("ABS", vec![bin(BinaryOp::Eq, num(1.0), num(1.0))])
        );
        assert!(is_error("SUM(1,)"));
        assert!(is_error("SUM(,1)"));
        assert!(is_error("SUM(1"));
        assert!(is_error("SUM(1 2)"));
        assert!(is_error("1,2"));
    }

    #[test]
    fn syntax_errors_fail_the_whole_formula() {
        for formula in [
            "",
            "   ",
            "\t\u{a0}",
            "1+",
            "*1",
            "(1",
            "1)",
            "()",
            "1 2",
            "1 $",
            "=1",
            "1 + foo bar",
            "1\n+2",
            "1!",
            "]",
            "\"abc",
        ] {
            assert!(is_error(formula), "expected a syntax error for {formula:?}");
        }
    }

    #[test]
    fn whitespace_between_tokens() {
        let spaced = "\u{a0}SUM\t(\u{a0}1 ,\t2 )\u{a0}* 3 ";
        assert_eq!(parse(spaced), parse("SUM(1,2)*3"));
    }

    #[test]
    fn utf8_input_never_slices_inside_a_character() {
        assert_eq!(
            parse("é+1"),
            bin(BinaryOp::Add, err(ErrorKind::Name), num(1.0))
        );
        assert_eq!(parse("\"é\""), Expr::Text("é".into()));
        assert_eq!(parse("[é]"), header("é", false));
        assert_eq!(parse("é1"), err(ErrorKind::Name));
        assert!(is_error("1 € 2"));
        assert!(is_error("[é"));
    }

    #[test]
    fn length_limit() {
        let at_limit = format!("\"{}\"", "x".repeat(8190));
        assert_eq!(at_limit.len(), 8192);
        assert_ne!(parse(&at_limit), err(ErrorKind::Error));
        let over = format!("\"{}\"", "x".repeat(8191));
        assert_eq!(over.len(), 8193);
        assert!(is_error(&over));
    }

    #[test]
    fn depth_limit_for_parentheses() {
        let nested = |n: usize| "(".repeat(n) + "1" + &")".repeat(n);
        assert_eq!(parse(&nested(64)), num(1.0));
        assert!(is_error(&nested(65)));
        assert!(is_error(&("(".repeat(10_000) + "1")));
        assert!(is_error(&("(".repeat(10_000))));
    }

    #[test]
    fn depth_limit_for_calls_and_prefix_signs() {
        let calls = |n: usize| "SUM(".repeat(n) + "1" + &")".repeat(n);
        assert_ne!(parse(&calls(64)), err(ErrorKind::Error));
        assert!(is_error(&calls(65)));

        let signs = |n: usize| "-".repeat(n) + "1";
        assert_eq!(parse(&signs(64)), {
            let mut expr = num(1.0);
            for _ in 0..64 {
                expr = Expr::Unary(UnaryOp::Neg, Box::new(expr));
            }
            expr
        });
        assert!(is_error(&signs(65)));
        assert!(is_error(&("-".repeat(10_000) + "1")));
        assert!(is_error(&("-(".repeat(40) + "1" + &")".repeat(40))));
    }

    #[test]
    fn depth_limit_for_exponents() {
        assert!(is_error(&("2^".repeat(10_000) + "2")));
        let chain = |n: usize| "2^".repeat(n) + "2";
        assert_ne!(parse(&chain(63)), err(ErrorKind::Error));
        assert!(is_error(&chain(65)));
    }

    #[test]
    fn long_left_associative_chains_are_capped() {
        let formula = "1+".repeat(255) + "1";
        assert!(matches!(parse(&formula), Expr::Binary(BinaryOp::Add, _, _)));
        let formula = "1+".repeat(4000) + "1";
        assert_eq!(parse(&formula), Expr::Error(ErrorKind::Error));
        // Long argument lists are wide, not deep.
        let formula = format!("SUM({})", vec!["1"; 2000].join(","));
        assert!(matches!(parse(&formula), Expr::Call(..)));
    }

    proptest! {
        #[test]
        fn parse_never_panics_on_arbitrary_text(text in ".*") {
            let _ = parse(&text);
        }

        #[test]
        fn parse_never_panics_on_token_soup(
            text in "[A-Za-z0-9 ()\\[\\]@:,.+*/^&<>=\"-]{0,64}"
        ) {
            let _ = parse(&text);
        }
    }
}
