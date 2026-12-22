//! The expressions of `filter|sort|group by function` lines in a tasks
//! query: a small interpreter for the part of JavaScript those lines use.
//!
//! It is not a JavaScript engine, on purpose. A script sees only the values
//! the query hands it (one task, the query's own file, the task list) and
//! the text, number, list and date methods below. There is no global
//! object, no network, no files, no clock (`moment()` is the query's
//! injected today) and no way to reach one, so a query from someone else's
//! vault can compute a value and nothing more. Every run has a step budget,
//! so a script cannot hang the app. Anything outside the supported language
//! is an error in words, never a silent wrong answer.

use std::cell::Cell;
use std::collections::BTreeMap;
use std::rc::Rc;

use crate::task_dates::{date_from_number, day_number, format_date, shift_months};

/// Steps one evaluation may take, and how deep it may nest.
const MAX_STEPS: u32 = 200_000;
const MAX_DEPTH: u32 = 64;
/// The most tokens one function may have, so its tree stays shallow.
const MAX_TOKENS: usize = 2_000;
/// The longest text or list a script may build.
const MAX_LENGTH: usize = 1_000_000;

/// A script value.
#[derive(Clone, Debug)]
pub enum Value {
    Undefined,
    Null,
    Bool(bool),
    Num(f64),
    Str(Rc<str>),
    List(Rc<Vec<Value>>),
    Object(Rc<BTreeMap<&'static str, Value>>),
    /// A task's date field: present or not.
    Date(Option<i64>),
    /// A `moment` value, in days since 1970-01-01; `None` is invalid.
    Moment(Option<i64>),
    Regex(Rc<Pattern>),
    Function(Rc<Function>),
    /// A built-in reached by name (`Math`, `moment`, `String`…).
    Builtin(&'static str),
}

#[derive(Debug)]
pub struct Pattern {
    regex: regex_lite::Regex,
    global: bool,
}

#[derive(Debug)]
pub struct Function {
    params: Vec<String>,
    body: Vec<Stmt>,
    scope: Scope,
}

type Scope = Option<Rc<Frame>>;

#[derive(Debug)]
struct Frame {
    name: String,
    value: Value,
    next: Scope,
}

fn bind(scope: &Scope, name: &str, value: Value) -> Scope {
    Some(Rc::new(Frame {
        name: name.to_owned(),
        value,
        next: scope.clone(),
    }))
}

/// Text as a value.
pub fn text(value: &str) -> Value {
    Value::Str(Rc::from(value))
}

/// Text, or null when there is none.
pub fn optional(value: Option<&str>) -> Value {
    value.map_or(Value::Null, text)
}

/// A list as a value.
pub fn list(values: Vec<Value>) -> Value {
    Value::List(Rc::new(values))
}

/// A `/pattern/flags` regular expression, as the filters write it.
pub fn regex(pattern: &str, flags: &str) -> Result<Pattern, String> {
    let mut builder = regex_lite::RegexBuilder::new(pattern);
    let mut global = false;
    for flag in flags.chars() {
        match flag {
            'i' => builder.case_insensitive(true),
            'm' => builder.multi_line(true),
            's' => builder.dot_matches_new_line(true),
            'u' => &mut builder,
            'g' => {
                global = true;
                &mut builder
            }
            _ => return Err(format!("unknown regular expression flag `{flag}`")),
        };
    }
    builder
        .build()
        .map(|regex| Pattern { regex, global })
        .map_err(|error| format!("this regular expression is not supported: {error}"))
}

impl Pattern {
    pub fn is_match(&self, text: &str) -> bool {
        self.regex.is_match(text)
    }
}

// ---- Parsing ----------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
enum Token {
    Num(f64),
    Str(String),
    /// Text pieces and the source of each `${…}` between them.
    Template(Vec<String>, Vec<String>),
    Regex(String, String),
    Name(String),
    Op(&'static str),
}

const OPERATORS: [&str; 42] = [
    "...", "===", "!==", "**", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "+=", "-=",
    "++", "--", "{", "}", "(", ")", "[", "]", ",", ";", ":", "?", ".", "<", ">", "+", "-", "*",
    "/", "%", "!", "=", "&", "|", "^", "~", "@",
];

fn quoted(chars: &[char], at: &mut usize, quote: char) -> Result<String, String> {
    let mut out = String::new();
    while let Some(&character) = chars.get(*at) {
        *at += 1;
        if character == quote {
            return Ok(out);
        }
        if character != '\\' {
            out.push(character);
            continue;
        }
        let escaped = chars.get(*at).copied().ok_or("a text is not closed")?;
        *at += 1;
        match escaped {
            'n' => out.push('\n'),
            't' => out.push('\t'),
            'r' => out.push('\r'),
            'u' => {
                let digits: String = chars.iter().skip(*at).take(4).collect();
                let code = u32::from_str_radix(&digits, 16)
                    .ok()
                    .filter(|_| digits.len() == 4)
                    .and_then(char::from_u32)
                    .ok_or("a \\u escape needs four hexadecimal digits")?;
                *at += 4;
                out.push(code);
            }
            other => out.push(other),
        }
    }
    Err("a text is not closed".into())
}

fn tokens(source: &str) -> Result<Vec<Token>, String> {
    let chars: Vec<char> = source.chars().collect();
    let mut found: Vec<Token> = Vec::new();
    let mut at = 0;
    while at < chars.len() {
        let character = chars[at];
        if character.is_whitespace() {
            at += 1;
            continue;
        }
        if character == '/' && chars.get(at + 1) == Some(&'/') {
            while at < chars.len() && chars[at] != '\n' {
                at += 1;
            }
            continue;
        }
        if character == '/' && chars.get(at + 1) == Some(&'*') {
            at += 2;
            while at < chars.len() && !(chars[at] == '*' && chars.get(at + 1) == Some(&'/')) {
                at += 1;
            }
            at += 2;
            continue;
        }
        if character.is_ascii_digit()
            || (character == '.' && chars.get(at + 1).is_some_and(char::is_ascii_digit))
        {
            let start = at;
            while at < chars.len()
                && (chars[at].is_ascii_digit() || chars[at] == '.' || chars[at] == '_')
            {
                at += 1;
            }
            let digits: String = chars[start..at].iter().filter(|c| **c != '_').collect();
            found.push(Token::Num(
                digits
                    .parse()
                    .map_err(|_| format!("`{digits}` is not a number"))?,
            ));
            continue;
        }
        if character == '\'' || character == '"' {
            at += 1;
            found.push(Token::Str(quoted(&chars, &mut at, character)?));
            continue;
        }
        if character == '`' {
            at += 1;
            let (mut pieces, mut inner, mut piece) = (Vec::new(), Vec::new(), String::new());
            loop {
                match chars.get(at) {
                    None => return Err("a `text` is not closed".into()),
                    Some('`') => {
                        at += 1;
                        break;
                    }
                    Some('\\') => {
                        match chars.get(at + 1) {
                            Some('n') => piece.push('\n'),
                            Some(other) => piece.push(*other),
                            None => {}
                        }
                        at += 2;
                    }
                    Some('$') if chars.get(at + 1) == Some(&'{') => {
                        at += 2;
                        let start = at;
                        let mut depth = 1;
                        while at < chars.len() {
                            match chars[at] {
                                '{' => depth += 1,
                                '}' => depth -= 1,
                                _ => {}
                            }
                            if depth == 0 {
                                break;
                            }
                            at += 1;
                        }
                        if depth != 0 {
                            return Err("a ${…} is not closed".into());
                        }
                        pieces.push(std::mem::take(&mut piece));
                        inner.push(chars[start..at].iter().collect());
                        at += 1;
                    }
                    Some(other) => {
                        piece.push(*other);
                        at += 1;
                    }
                }
            }
            pieces.push(piece);
            found.push(Token::Template(pieces, inner));
            continue;
        }
        if character.is_alphabetic() || character == '_' || character == '$' {
            let start = at;
            while at < chars.len()
                && (chars[at].is_alphanumeric() || chars[at] == '_' || chars[at] == '$')
            {
                at += 1;
            }
            found.push(Token::Name(chars[start..at].iter().collect()));
            continue;
        }
        // A slash opens a regular expression where a value may start.
        let value_next = match found.last() {
            None => true,
            Some(Token::Op(op)) => !matches!(*op, ")" | "]" | "}"),
            Some(Token::Name(name)) => name == "return",
            _ => false,
        };
        if character == '/' && value_next {
            at += 1;
            let mut pattern = String::new();
            let mut in_class = false;
            loop {
                let Some(&next) = chars.get(at) else {
                    return Err("a regular expression is not closed".into());
                };
                at += 1;
                match next {
                    '/' if !in_class => break,
                    '\\' => {
                        let escaped = chars.get(at).copied().unwrap_or('\\');
                        at += 1;
                        if escaped != '/' {
                            pattern.push('\\');
                        }
                        pattern.push(escaped);
                        continue;
                    }
                    '[' => in_class = true,
                    ']' => in_class = false,
                    _ => {}
                }
                pattern.push(next);
            }
            let start = at;
            while chars.get(at).is_some_and(|c| c.is_ascii_alphabetic()) {
                at += 1;
            }
            found.push(Token::Regex(pattern, chars[start..at].iter().collect()));
            continue;
        }
        let rest: String = chars[at..].iter().take(3).collect();
        let Some(op) = OPERATORS.iter().find(|op| rest.starts_with(**op)) else {
            return Err(format!("`{character}` is not understood here"));
        };
        at += op.chars().count();
        found.push(Token::Op(op));
    }
    Ok(found)
}

#[derive(Clone, Debug)]
enum Expr {
    Value(Value),
    Template(Vec<String>, Vec<Expr>),
    Name(String),
    List(Vec<(bool, Expr)>),
    Member(Box<Expr>, String, bool),
    Index(Box<Expr>, Box<Expr>, bool),
    Call(Box<Expr>, Vec<Expr>, bool),
    Not(Box<Expr>),
    Minus(Box<Expr>),
    TypeOf(Box<Expr>),
    Binary(&'static str, Box<Expr>, Box<Expr>),
    Choice(Box<Expr>, Box<Expr>, Box<Expr>),
    Arrow(Vec<String>, Vec<Stmt>),
}

#[derive(Clone, Debug)]
enum Stmt {
    Let(String, Expr),
    If(Expr, Vec<Stmt>, Vec<Stmt>),
    Return(Expr),
    Expr(Expr),
}

/// One parsed script.
#[derive(Clone, Debug)]
pub struct Script(Rc<Vec<Stmt>>);

impl PartialEq for Script {
    fn eq(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}

struct Parser {
    tokens: Vec<Token>,
    at: usize,
    depth: u32,
}

/// Parses the text after `by function`: one expression, or statements that
/// `return` a value.
pub fn parse(source: &str) -> Result<Script, String> {
    let mut parser = Parser {
        tokens: tokens(source)?,
        at: 0,
        depth: 0,
    };
    if parser.tokens.len() > MAX_TOKENS {
        return Err("the function is too long".into());
    }
    if parser.tokens.is_empty() {
        return Err("a function needs an expression".into());
    }
    let mut body = Vec::new();
    while parser.at < parser.tokens.len() {
        parser.statement(&mut body)?;
    }
    Ok(Script(Rc::new(body)))
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.at)
    }

    fn is(&self, op: &str) -> bool {
        matches!(self.peek(), Some(Token::Op(found)) if *found == op)
    }

    fn eat(&mut self, op: &str) -> bool {
        let found = self.is(op);
        self.at += usize::from(found);
        found
    }

    fn expect(&mut self, op: &str) -> Result<(), String> {
        if self.eat(op) {
            Ok(())
        } else {
            Err(format!("expected `{op}`"))
        }
    }

    fn word(&mut self, word: &str) -> bool {
        let found = matches!(self.peek(), Some(Token::Name(name)) if name == word);
        self.at += usize::from(found);
        found
    }

    fn name(&mut self) -> Result<String, String> {
        match self.peek() {
            Some(Token::Name(name)) => {
                let name = name.clone();
                self.at += 1;
                Ok(name)
            }
            _ => Err("expected a name".into()),
        }
    }

    fn block(&mut self) -> Result<Vec<Stmt>, String> {
        let mut body = Vec::new();
        if self.eat("{") {
            while !self.eat("}") {
                if self.peek().is_none() {
                    return Err("expected `}`".into());
                }
                self.statement(&mut body)?;
            }
        } else {
            self.statement(&mut body)?;
        }
        Ok(body)
    }

    fn statement(&mut self, body: &mut Vec<Stmt>) -> Result<(), String> {
        self.deeper()?;
        if self.eat(";") {
        } else if self.word("const") || self.word("let") || self.word("var") {
            loop {
                let name = self.name()?;
                self.expect("=")?;
                let value = self.expression()?;
                body.push(Stmt::Let(name, value));
                if !self.eat(",") {
                    break;
                }
            }
            self.eat(";");
        } else if self.word("if") {
            self.expect("(")?;
            let test = self.expression()?;
            self.expect(")")?;
            let yes = self.block()?;
            let no = if self.word("else") {
                self.block()?
            } else {
                Vec::new()
            };
            body.push(Stmt::If(test, yes, no));
        } else if self.word("return") {
            let value = if self.is(";") || self.is("}") || self.peek().is_none() {
                Expr::Value(Value::Undefined)
            } else {
                self.expression()?
            };
            self.eat(";");
            body.push(Stmt::Return(value));
        } else {
            let value = self.expression()?;
            if !self.eat(";") && !self.is("}") && self.peek().is_some() {
                return Err("the expression ends too early".into());
            }
            body.push(Stmt::Expr(value));
        }
        self.depth -= 1;
        Ok(())
    }

    fn deeper(&mut self) -> Result<(), String> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err("the expression nests too deeply".into());
        }
        Ok(())
    }

    fn expression(&mut self) -> Result<Expr, String> {
        self.deeper()?;
        let value = self.choice();
        self.depth -= 1;
        value
    }

    /// `x => …` or `(a, b) => …` when one starts here.
    fn arrow(&mut self) -> Result<Option<Expr>, String> {
        let start = self.at;
        let mut params = Vec::new();
        if let Some(Token::Name(name)) = self.peek().cloned() {
            self.at += 1;
            params.push(name);
        } else if self.eat("(") {
            while let Some(Token::Name(name)) = self.peek().cloned() {
                self.at += 1;
                params.push(name);
                if !self.eat(",") {
                    break;
                }
            }
            if !self.eat(")") {
                self.at = start;
                return Ok(None);
            }
        } else {
            return Ok(None);
        }
        if !self.eat("=>") {
            self.at = start;
            return Ok(None);
        }
        let body = if self.is("{") {
            self.block()?
        } else {
            vec![Stmt::Return(self.expression()?)]
        };
        Ok(Some(Expr::Arrow(params, body)))
    }

    fn choice(&mut self) -> Result<Expr, String> {
        if let Some(arrow) = self.arrow()? {
            return Ok(arrow);
        }
        let test = self.binary(0)?;
        if !self.eat("?") {
            return Ok(test);
        }
        let yes = self.expression()?;
        self.expect(":")?;
        let no = self.expression()?;
        Ok(Expr::Choice(Box::new(test), Box::new(yes), Box::new(no)))
    }

    fn binary(&mut self, level: usize) -> Result<Expr, String> {
        const LEVELS: [&[&str]; 7] = [
            &["??"],
            &["||"],
            &["&&"],
            &["===", "!==", "==", "!="],
            &["<=", ">=", "<", ">"],
            &["+", "-"],
            &["*", "/", "%"],
        ];
        if level == LEVELS.len() {
            return self.unary();
        }
        let mut left = self.binary(level + 1)?;
        loop {
            let Some(op) = (match self.peek() {
                Some(Token::Op(op)) => LEVELS[level].iter().find(|known| *known == op).copied(),
                _ => None,
            }) else {
                return Ok(left);
            };
            self.at += 1;
            let right = self.binary(level + 1)?;
            left = Expr::Binary(op, Box::new(left), Box::new(right));
        }
    }

    fn unary(&mut self) -> Result<Expr, String> {
        self.deeper()?;
        let value = if self.eat("!") {
            Expr::Not(Box::new(self.unary()?))
        } else if self.eat("-") {
            Expr::Minus(Box::new(self.unary()?))
        } else if self.eat("+") {
            Expr::Binary(
                "-",
                Box::new(self.unary()?),
                Box::new(Expr::Value(Value::Num(0.0))),
            )
        } else if self.word("typeof") {
            Expr::TypeOf(Box::new(self.unary()?))
        } else {
            self.postfix()?
        };
        self.depth -= 1;
        Ok(value)
    }

    fn arguments(&mut self) -> Result<Vec<Expr>, String> {
        let mut found = Vec::new();
        while !self.eat(")") {
            found.push(self.expression()?);
            if !self.eat(",") {
                self.expect(")")?;
                break;
            }
        }
        Ok(found)
    }

    fn postfix(&mut self) -> Result<Expr, String> {
        let mut value = self.primary()?;
        loop {
            if self.eat("?.") {
                value = if self.eat("(") {
                    Expr::Call(Box::new(value), self.arguments()?, true)
                } else if self.eat("[") {
                    let key = self.expression()?;
                    self.expect("]")?;
                    Expr::Index(Box::new(value), Box::new(key), true)
                } else {
                    Expr::Member(Box::new(value), self.name()?, true)
                };
            } else if self.eat(".") {
                value = Expr::Member(Box::new(value), self.name()?, false);
            } else if self.eat("[") {
                let key = self.expression()?;
                self.expect("]")?;
                value = Expr::Index(Box::new(value), Box::new(key), false);
            } else if self.eat("(") {
                value = Expr::Call(Box::new(value), self.arguments()?, false);
            } else {
                return Ok(value);
            }
        }
    }

    fn primary(&mut self) -> Result<Expr, String> {
        let token = self
            .peek()
            .cloned()
            .ok_or("the expression is not finished")?;
        self.at += 1;
        Ok(match token {
            Token::Num(number) => Expr::Value(Value::Num(number)),
            Token::Str(value) => Expr::Value(text(&value)),
            Token::Regex(pattern, flags) => {
                Expr::Value(Value::Regex(Rc::new(regex(&pattern, &flags)?)))
            }
            Token::Template(pieces, inner) => {
                let mut parts = Vec::new();
                for source in inner {
                    let mut parser = Parser {
                        tokens: tokens(&source)?,
                        at: 0,
                        depth: self.depth + 1,
                    };
                    let part = parser.expression()?;
                    if parser.at != parser.tokens.len() {
                        return Err("a ${…} holds more than one expression".into());
                    }
                    parts.push(part);
                }
                Expr::Template(pieces, parts)
            }
            Token::Name(name) => match name.as_str() {
                "true" => Expr::Value(Value::Bool(true)),
                "false" => Expr::Value(Value::Bool(false)),
                "null" => Expr::Value(Value::Null),
                "undefined" => Expr::Value(Value::Undefined),
                "new" | "function" | "class" | "while" | "for" | "async" | "await" | "this" => {
                    return Err(format!("`{name}` is not supported in a query"));
                }
                _ => Expr::Name(name),
            },
            Token::Op("(") => {
                let value = self.expression()?;
                self.expect(")")?;
                value
            }
            Token::Op("[") => {
                let mut items = Vec::new();
                while !self.eat("]") {
                    let spread = self.eat("...");
                    items.push((spread, self.expression()?));
                    if !self.eat(",") {
                        self.expect("]")?;
                        break;
                    }
                }
                Expr::List(items)
            }
            Token::Op(op) => return Err(format!("`{op}` is not understood here")),
        })
    }
}

// ---- Evaluation ---------------------------------------------------------------

struct Run {
    steps: Cell<u32>,
    depth: Cell<u32>,
    today: i64,
}

enum Flow {
    Next,
    Return(Value),
}

/// Runs a script with `names` in scope. `today` is a day number.
pub fn run(script: &Script, names: &[(&str, Value)], today: i64) -> Result<Value, String> {
    let run = Run {
        steps: Cell::new(0),
        depth: Cell::new(0),
        today,
    };
    let mut scope: Scope = None;
    for (name, value) in names {
        scope = bind(&scope, name, value.clone());
    }
    // A single expression is the result; statements need `return`.
    if let [Stmt::Expr(expr)] = script.0.as_slice() {
        return run.eval(expr, &scope);
    }
    match run.body(&script.0, scope)? {
        Flow::Return(value) => Ok(value),
        Flow::Next => Ok(Value::Undefined),
    }
}

/// Whether a value counts as true.
pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Undefined | Value::Null => false,
        Value::Bool(value) => *value,
        Value::Num(number) => *number != 0.0 && !number.is_nan(),
        Value::Str(text) => !text.is_empty(),
        _ => true,
    }
}

/// A text a script builds. It refuses a part that would make it longer than
/// `MAX_LENGTH` before taking room for it.
#[derive(Default)]
struct Built(String);

impl Built {
    fn push(&mut self, part: &str) -> Result<(), String> {
        if part.len() > MAX_LENGTH - self.0.len() {
            return Err("the function builds too long a text".into());
        }
        self.0.push_str(part);
        Ok(())
    }

    fn show(&mut self, value: &Value) -> Result<(), String> {
        match value {
            Value::Undefined => self.push("undefined"),
            Value::Null => self.push("null"),
            Value::Bool(value) => self.push(if *value { "true" } else { "false" }),
            Value::Num(number) => self.push(&number_text(*number)),
            Value::Str(text) => self.push(text),
            Value::List(items) => self.join(items, ",", true),
            Value::Date(day) => self.push(&day.map_or_else(String::new, day_text)),
            Value::Moment(day) => self.push(&day.map_or_else(|| "Invalid date".into(), day_text)),
            Value::Object(_) => self.push("[object Object]"),
            Value::Regex(_) => self.push("[regular expression]"),
            Value::Function(_) | Value::Builtin(_) => self.push("[function]"),
        }
    }

    /// The items with `by` between them; `blank` leaves the empty ones out.
    fn join(&mut self, items: &[Value], by: &str, blank: bool) -> Result<(), String> {
        for (index, item) in items.iter().enumerate() {
            if index > 0 {
                self.push(by)?;
            }
            if !(blank && matches!(item, Value::Null | Value::Undefined)) {
                self.show(item)?;
            }
        }
        Ok(())
    }

    /// `text` with the first `times` occurrences of `by` swapped for `with`.
    fn swap(&mut self, text: &str, by: &str, with: &str, times: usize) -> Result<(), String> {
        let mut cursor = 0;
        for (start, found) in text.match_indices(by).take(times) {
            self.push(&text[cursor..start])?;
            self.push(with)?;
            cursor = start + found.len();
        }
        self.push(&text[cursor..])
    }

    fn value(self) -> Value {
        text(&self.0)
    }
}

fn shown(value: &Value) -> Result<String, String> {
    let mut out = Built::default();
    out.show(value)?;
    Ok(out.0)
}

fn swapped(text: &str, by: &str, with: &str, times: usize) -> Result<String, String> {
    let mut out = Built::default();
    out.swap(text, by, with, times)?;
    Ok(out.0)
}

/// A value as text, the way a template shows it; one that is too long is cut.
pub fn show(value: &Value) -> String {
    let mut out = Built::default();
    let _ = out.show(value);
    out.0
}

fn day_text(day: i64) -> String {
    format_date(date_from_number(day))
}

fn number_text(number: f64) -> String {
    if number.fract() == 0.0 && number.abs() < 1e15 {
        format!("{}", number as i64)
    } else {
        number.to_string()
    }
}

fn as_number(value: &Value) -> f64 {
    match value {
        Value::Num(number) => *number,
        Value::Bool(value) => f64::from(u8::from(*value)),
        Value::Null => 0.0,
        Value::Str(text) if text.trim().is_empty() => 0.0,
        Value::Str(text) => text.trim().parse().unwrap_or(f64::NAN),
        Value::Date(Some(day)) | Value::Moment(Some(day)) => *day as f64 * 86_400_000.0,
        _ => f64::NAN,
    }
}

fn equal(left: &Value, right: &Value, strict: bool) -> bool {
    match (left, right) {
        (Value::Undefined, Value::Undefined) | (Value::Null, Value::Null) => true,
        (Value::Null, Value::Undefined) | (Value::Undefined, Value::Null) => !strict,
        (Value::Undefined | Value::Null, _) | (_, Value::Undefined | Value::Null) => false,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Num(a), Value::Num(b)) => a == b,
        (Value::Str(a), Value::Str(b)) => a == b,
        (Value::List(a), Value::List(b)) => Rc::ptr_eq(a, b),
        (Value::Object(a), Value::Object(b)) => Rc::ptr_eq(a, b),
        (
            Value::Num(_) | Value::Str(_) | Value::Bool(_),
            Value::Num(_) | Value::Str(_) | Value::Bool(_),
        ) => !strict && as_number(left) == as_number(right),
        _ => false,
    }
}

/// Orders two sort keys: nothing last, then numbers, dates, and text.
pub fn compare(left: &Value, right: &Value) -> std::cmp::Ordering {
    let missing = |value: &Value| {
        matches!(
            value,
            Value::Null | Value::Undefined | Value::Date(None) | Value::Moment(None)
        )
    };
    match (missing(left), missing(right)) {
        (true, true) => std::cmp::Ordering::Equal,
        (true, false) => std::cmp::Ordering::Greater,
        (false, true) => std::cmp::Ordering::Less,
        _ => match (left, right) {
            (Value::Str(a), Value::Str(b)) => a
                .to_lowercase()
                .cmp(&b.to_lowercase())
                .then_with(|| a.cmp(b)),
            _ => as_number(left).total_cmp(&as_number(right)),
        },
    }
}

fn type_name(value: &Value) -> &'static str {
    match value {
        Value::Undefined => "undefined",
        Value::Bool(_) => "boolean",
        Value::Num(_) => "number",
        Value::Str(_) => "string",
        Value::Function(_) | Value::Builtin(_) => "function",
        _ => "object",
    }
}

fn argument(args: &[Value], index: usize) -> Value {
    args.get(index).cloned().unwrap_or(Value::Undefined)
}

/// A JavaScript slice bound against `length`.
fn bound(value: &Value, length: usize, missing: usize) -> usize {
    if matches!(value, Value::Undefined) {
        return missing;
    }
    let number = as_number(value);
    if number.is_nan() {
        0
    } else if number < 0.0 {
        (length as f64 + number).max(0.0) as usize
    } else {
        (number as usize).min(length)
    }
}

impl Run {
    fn step(&self) -> Result<(), String> {
        let steps = self.steps.get() + 1;
        self.steps.set(steps);
        if steps > MAX_STEPS {
            Err("the function takes too long".into())
        } else {
            Ok(())
        }
    }

    fn body(&self, body: &[Stmt], mut scope: Scope) -> Result<Flow, String> {
        for statement in body {
            self.step()?;
            match statement {
                Stmt::Let(name, value) => {
                    let value = self.eval(value, &scope)?;
                    scope = bind(&scope, name, value);
                }
                Stmt::If(test, yes, no) => {
                    let branch = if truthy(&self.eval(test, &scope)?) {
                        yes
                    } else {
                        no
                    };
                    if let Flow::Return(value) = self.body(branch, scope.clone())? {
                        return Ok(Flow::Return(value));
                    }
                }
                Stmt::Return(value) => return Ok(Flow::Return(self.eval(value, &scope)?)),
                Stmt::Expr(value) => {
                    self.eval(value, &scope)?;
                }
            }
        }
        Ok(Flow::Next)
    }

    fn eval(&self, expr: &Expr, scope: &Scope) -> Result<Value, String> {
        self.step()?;
        let depth = self.depth.get() + 1;
        if depth > MAX_DEPTH {
            return Err("the function nests too deeply".into());
        }
        self.depth.set(depth);
        let value = self.eval_inner(expr, scope);
        self.depth.set(depth - 1);
        value
    }

    fn eval_inner(&self, expr: &Expr, scope: &Scope) -> Result<Value, String> {
        Ok(match expr {
            Expr::Value(value) => value.clone(),
            Expr::Template(pieces, parts) => {
                let mut out = Built::default();
                for (index, piece) in pieces.iter().enumerate() {
                    out.push(piece)?;
                    if let Some(part) = parts.get(index) {
                        out.show(&self.eval(part, scope)?)?;
                    }
                }
                out.value()
            }
            Expr::Name(name) => {
                let mut frame = scope;
                while let Some(found) = frame {
                    if found.name == *name {
                        return Ok(found.value.clone());
                    }
                    frame = &found.next;
                }
                match name.as_str() {
                    "moment" => Value::Builtin("moment"),
                    "window" => Value::Builtin("window"),
                    "Math" => Value::Builtin("Math"),
                    "String" => Value::Builtin("String"),
                    "Number" => Value::Builtin("Number"),
                    "Boolean" => Value::Builtin("Boolean"),
                    "Array" => Value::Builtin("Array"),
                    "NaN" => Value::Num(f64::NAN),
                    "Infinity" => Value::Num(f64::INFINITY),
                    _ => return Err(format!("`{name}` is not known in a query")),
                }
            }
            Expr::List(items) => {
                let mut found = Vec::new();
                for (spread, item) in items {
                    let value = self.eval(item, scope)?;
                    match (spread, &value) {
                        (false, _) => found.push(value),
                        (true, Value::List(more)) => found.extend(more.iter().cloned()),
                        _ => return Err("only a list can be spread".into()),
                    }
                    self.room(found.len())?;
                }
                list(found)
            }
            Expr::Member(object, name, optional) => {
                let object = self.eval(object, scope)?;
                if *optional && matches!(object, Value::Null | Value::Undefined) {
                    return Ok(Value::Undefined);
                }
                self.member(&object, name)?
            }
            Expr::Index(object, key, optional) => {
                let object = self.eval(object, scope)?;
                if *optional && matches!(object, Value::Null | Value::Undefined) {
                    return Ok(Value::Undefined);
                }
                let key = self.eval(key, scope)?;
                match (&object, &key) {
                    (Value::List(items), Value::Num(at)) => {
                        items.get(*at as usize).cloned().unwrap_or(Value::Undefined)
                    }
                    (Value::Str(value), Value::Num(at)) => value
                        .chars()
                        .nth(*at as usize)
                        .map_or(Value::Undefined, |c| text(&c.to_string())),
                    (_, Value::Str(name)) => self.member(&object, name)?,
                    _ => return Err("this value has no such item".into()),
                }
            }
            Expr::Call(callee, args, optional) => {
                let values = |run: &Self| {
                    args.iter()
                        .map(|arg| run.eval(arg, scope))
                        .collect::<Result<Vec<_>, _>>()
                };
                if let Expr::Member(object, name, optional) = callee.as_ref() {
                    let object = self.eval(object, scope)?;
                    // A missing value ends an optional chain, and so does
                    // the undefined such a chain left behind.
                    if matches!(object, Value::Null | Value::Undefined)
                        && (*optional || chained(callee))
                    {
                        return Ok(Value::Undefined);
                    }
                    return self.method(&object, name, &values(self)?);
                }
                let function = self.eval(callee, scope)?;
                if *optional && matches!(function, Value::Null | Value::Undefined) {
                    return Ok(Value::Undefined);
                }
                self.call(&function, &values(self)?)?
            }
            Expr::Not(value) => Value::Bool(!truthy(&self.eval(value, scope)?)),
            Expr::Minus(value) => Value::Num(-as_number(&self.eval(value, scope)?)),
            Expr::TypeOf(value) => text(type_name(&self.eval(value, scope)?)),
            Expr::Choice(test, yes, no) => {
                let branch = if truthy(&self.eval(test, scope)?) {
                    yes
                } else {
                    no
                };
                self.eval(branch, scope)?
            }
            Expr::Arrow(params, body) => Value::Function(Rc::new(Function {
                params: params.clone(),
                body: body.clone(),
                scope: scope.clone(),
            })),
            Expr::Binary(op, left, right) => {
                let left = self.eval(left, scope)?;
                match *op {
                    "&&" if !truthy(&left) => return Ok(left),
                    "||" if truthy(&left) => return Ok(left),
                    "??" if !matches!(left, Value::Null | Value::Undefined) => return Ok(left),
                    "&&" | "||" | "??" => return self.eval(right, scope),
                    _ => {}
                }
                let right = self.eval(right, scope)?;
                match *op {
                    "===" => Value::Bool(equal(&left, &right, true)),
                    "!==" => Value::Bool(!equal(&left, &right, true)),
                    "==" => Value::Bool(equal(&left, &right, false)),
                    "!=" => Value::Bool(!equal(&left, &right, false)),
                    "<" | ">" | "<=" | ">=" => {
                        let ordering = match (&left, &right) {
                            (Value::Str(a), Value::Str(b)) => Some(a.cmp(b)),
                            _ => as_number(&left).partial_cmp(&as_number(&right)),
                        };
                        Value::Bool(ordering.is_some_and(|ordering| match *op {
                            "<" => ordering.is_lt(),
                            ">" => ordering.is_gt(),
                            "<=" => ordering.is_le(),
                            _ => ordering.is_ge(),
                        }))
                    }
                    "+" if !matches!(
                        (&left, &right),
                        (
                            Value::Num(_) | Value::Bool(_) | Value::Null,
                            Value::Num(_) | Value::Bool(_) | Value::Null
                        )
                    ) =>
                    {
                        let mut out = Built::default();
                        out.show(&left)?;
                        out.show(&right)?;
                        out.value()
                    }
                    "+" => Value::Num(as_number(&left) + as_number(&right)),
                    "-" => Value::Num(as_number(&left) - as_number(&right)),
                    "*" => Value::Num(as_number(&left) * as_number(&right)),
                    "/" => Value::Num(as_number(&left) / as_number(&right)),
                    "%" => Value::Num(as_number(&left) % as_number(&right)),
                    _ => return Err(format!("`{op}` is not supported in a query")),
                }
            }
        })
    }

    fn room(&self, length: usize) -> Result<(), String> {
        if length > MAX_LENGTH {
            Err("the function builds too long a list".into())
        } else {
            Ok(())
        }
    }

    fn member(&self, object: &Value, name: &str) -> Result<Value, String> {
        Ok(match (object, name) {
            (Value::Null | Value::Undefined, _) => {
                return Err(format!("there is no `{name}` on an empty value"));
            }
            (Value::Object(fields), _) => fields.get(name).cloned().unwrap_or(Value::Undefined),
            (Value::Str(value), "length") => Value::Num(value.encode_utf16().count() as f64),
            (Value::List(items), "length") => Value::Num(items.len() as f64),
            (Value::Date(day), "moment") => day.map_or(Value::Null, |day| Value::Moment(Some(day))),
            (Value::Date(day), "category") => self.category(*day),
            (Value::Date(day), "fromNow") => from_now(*day, self.today),
            (Value::Builtin("window"), "moment") => Value::Builtin("moment"),
            (Value::Builtin("Math"), "PI") => Value::Num(std::f64::consts::PI),
            _ => Value::Undefined,
        })
    }

    fn category(&self, day: Option<i64>) -> Value {
        let (name, order) = match day {
            None => ("Undated", 4),
            Some(day) if day < self.today => ("Overdue", 1),
            Some(day) if day == self.today => ("Today", 2),
            Some(_) => ("Future", 3),
        };
        Value::Object(Rc::new(BTreeMap::from([
            ("groupText", text(&format!("%%{order}%% {name}"))),
            ("name", text(name)),
            ("sortOrder", Value::Num(f64::from(order))),
        ])))
    }

    fn call(&self, function: &Value, args: &[Value]) -> Result<Value, String> {
        match function {
            Value::Function(function) => {
                let mut scope = function.scope.clone();
                for (index, param) in function.params.iter().enumerate() {
                    scope = bind(&scope, param, argument(args, index));
                }
                match self.body(&function.body, scope)? {
                    Flow::Return(value) => Ok(value),
                    Flow::Next => Ok(Value::Undefined),
                }
            }
            Value::Builtin("moment") => Ok(Value::Moment(match argument(args, 0) {
                Value::Undefined => Some(self.today),
                Value::Date(day) | Value::Moment(day) => day,
                Value::Str(text) => day_of(&text),
                _ => None,
            })),
            Value::Builtin("String") => Ok(text(&shown(&argument(args, 0))?)),
            Value::Builtin("Number") => Ok(Value::Num(as_number(&argument(args, 0)))),
            Value::Builtin("Boolean") => Ok(Value::Bool(truthy(&argument(args, 0)))),
            _ => Err("this value is not a function".into()),
        }
    }

    fn method(&self, object: &Value, name: &str, args: &[Value]) -> Result<Value, String> {
        let first = argument(args, 0);
        let second = argument(args, 1);
        match object {
            Value::Null | Value::Undefined => {
                Err(format!("there is no `{name}()` on an empty value"))
            }
            Value::Str(value) => self.text_method(value, name, args),
            Value::List(items) => self.list_method(items, name, args),
            Value::Num(number) => match name {
                "toFixed" => Ok(text(&format!(
                    "{:.*}",
                    (as_number(&first).max(0.0) as usize).min(20),
                    number
                ))),
                "toString" | "toLocaleString" => Ok(text(&shown(object)?)),
                _ => Err(format!("a number has no `{name}()`")),
            },
            Value::Bool(_) if name == "toString" => Ok(text(&shown(object)?)),
            Value::Regex(pattern) if name == "test" => {
                Ok(Value::Bool(pattern.is_match(&show(&first))))
            }
            Value::Date(day) => match name {
                "format" => Ok(match day {
                    Some(day) => text(&format_day(*day, &show(&first))),
                    None if matches!(second, Value::Undefined) => text(""),
                    None => second,
                }),
                "formatAsDate" | "formatAsDateAndTime" => Ok(match day {
                    Some(day) if name == "formatAsDate" => text(&day_text(*day)),
                    Some(day) => text(&format!("{} 00:00", day_text(*day))),
                    None if matches!(first, Value::Undefined) => text(""),
                    None => first,
                }),
                "toISOString" => Ok(day.map_or(Value::Null, |day| {
                    text(&format!("{}T00:00:00.000Z", day_text(day)))
                })),
                _ => Err(format!("a task date has no `{name}()`")),
            },
            Value::Moment(day) => self.moment_method(*day, name, args),
            Value::Builtin("window") if name == "moment" => {
                self.call(&Value::Builtin("moment"), args)
            }
            Value::Builtin("Array") if name == "isArray" => {
                Ok(Value::Bool(matches!(first, Value::List(_))))
            }
            Value::Builtin("Math") => {
                let numbers: Vec<f64> = args.iter().map(as_number).collect();
                let one = numbers.first().copied().unwrap_or(f64::NAN);
                Ok(Value::Num(match name {
                    "min" => numbers.iter().copied().fold(f64::INFINITY, f64::min),
                    "max" => numbers.iter().copied().fold(f64::NEG_INFINITY, f64::max),
                    "floor" => one.floor(),
                    "ceil" => one.ceil(),
                    "round" => (one + 0.5).floor(),
                    "abs" => one.abs(),
                    "sign" => one.signum(),
                    _ => return Err(format!("`Math.{name}` is not supported in a query")),
                }))
            }
            Value::Object(fields) => match (name, fields.get(name)) {
                (_, Some(function @ Value::Function(_))) => self.call(function, args),
                // Answers the query worked out beforehand.
                ("isBlocked", _) => Ok(field(fields, "blocked")),
                ("isBlocking", _) => Ok(field(fields, "blocking")),
                ("property", _) => Ok(self.property(fields, &show(&first)).unwrap_or(Value::Null)),
                ("hasProperty", _) => Ok(Value::Bool(
                    self.property(fields, &show(&first))
                        .is_some_and(|value| !matches!(value, Value::Null)),
                )),
                _ => Err(format!("`{name}()` is not known in a query")),
            },
            _ => Err(format!("`{name}()` is not known in a query")),
        }
    }

    /// A frontmatter property of a file object, by its name in any case.
    fn property(&self, fields: &BTreeMap<&'static str, Value>, name: &str) -> Option<Value> {
        let Some(Value::List(pairs)) = fields.get("properties") else {
            return None;
        };
        pairs.iter().find_map(|pair| match pair {
            Value::List(pair) if show(&pair[0]).eq_ignore_ascii_case(name) => Some(pair[1].clone()),
            _ => None,
        })
    }

    fn text_method(&self, value: &str, name: &str, args: &[Value]) -> Result<Value, String> {
        let first = argument(args, 0);
        let second = argument(args, 1);
        let chars = || value.chars().collect::<Vec<_>>();
        let part = |from: usize, to: usize| {
            text(
                &chars()[from.min(to)..to.max(from).min(value.chars().count())]
                    .iter()
                    .collect::<String>(),
            )
        };
        Ok(match name {
            "includes" => Value::Bool(value.contains(&show(&first))),
            "startsWith" => Value::Bool(value.starts_with(&show(&first))),
            "endsWith" => Value::Bool(value.ends_with(&show(&first))),
            "indexOf" => Value::Num(
                value
                    .find(&show(&first))
                    .map_or(-1.0, |at| value[..at].chars().count() as f64),
            ),
            "toLowerCase" | "toLocaleLowerCase" => text(&value.to_lowercase()),
            "toUpperCase" | "toLocaleUpperCase" => text(&value.to_uppercase()),
            "trim" => text(value.trim()),
            "trimStart" => text(value.trim_start()),
            "trimEnd" => text(value.trim_end()),
            "toString" => text(value),
            "charAt" => text(
                &value
                    .chars()
                    .nth(as_number(&first).max(0.0) as usize)
                    .map(String::from)
                    .unwrap_or_default(),
            ),
            "slice" => {
                let length = value.chars().count();
                let (from, to) = (bound(&first, length, 0), bound(&second, length, length));
                if from >= to { text("") } else { part(from, to) }
            }
            "substring" => {
                let length = value.chars().count();
                let clamp = |value: &Value, missing| {
                    if as_number(value) < 0.0 {
                        0
                    } else {
                        bound(value, length, missing)
                    }
                };
                let (from, to) = (clamp(&first, 0), clamp(&second, length));
                part(from.min(to), from.max(to))
            }
            "split" => list(match &first {
                Value::Undefined => vec![text(value)],
                Value::Regex(pattern) => pattern.regex.split(value).map(text).collect(),
                by => {
                    let by = show(by);
                    if by.is_empty() {
                        value.chars().map(|c| text(&c.to_string())).collect()
                    } else {
                        value.split(by.as_str()).map(text).collect()
                    }
                }
            }),
            "replace" | "replaceAll" => {
                let replacement = |found: &str| match &second {
                    function @ Value::Function(_) => self
                        .call(function, &[text(found)])
                        .and_then(|value| shown(&value)),
                    other => swapped(&shown(other)?, "$&", found, usize::MAX),
                };
                match &first {
                    Value::Regex(pattern) => {
                        let mut out = Built::default();
                        let mut cursor = 0;
                        for captures in pattern.regex.captures_iter(value) {
                            self.step()?;
                            let whole = captures.get(0).ok_or("no match")?;
                            out.push(&value[cursor..whole.start()])?;
                            let mut with = replacement(whole.as_str())?;
                            if !matches!(second, Value::Function(_)) {
                                for index in 1..captures.len().min(10) {
                                    let group =
                                        captures.get(index).map_or("", |group| group.as_str());
                                    with = swapped(&with, &format!("${index}"), group, usize::MAX)?;
                                }
                            }
                            out.push(&with)?;
                            cursor = whole.end();
                            if !pattern.global {
                                break;
                            }
                        }
                        out.push(&value[cursor..])?;
                        out.value()
                    }
                    by => {
                        let by = shown(by)?;
                        let with = replacement(&by)?;
                        let times = if name == "replaceAll" { usize::MAX } else { 1 };
                        text(&swapped(value, &by, &with, times)?)
                    }
                }
            }
            "match" => match &first {
                Value::Regex(pattern) if pattern.global => {
                    let found: Vec<Value> = pattern
                        .regex
                        .find_iter(value)
                        .map(|found| text(found.as_str()))
                        .collect();
                    if found.is_empty() {
                        Value::Null
                    } else {
                        list(found)
                    }
                }
                Value::Regex(pattern) => pattern.regex.captures(value).map_or(Value::Null, |c| {
                    list(
                        c.iter()
                            .map(|group| group.map_or(Value::Undefined, |g| text(g.as_str())))
                            .collect(),
                    )
                }),
                _ => return Err("`match()` needs a regular expression".into()),
            },
            "padStart" | "padEnd" => {
                let length = value.chars().count();
                let wanted = (as_number(&first).max(0.0) as usize).min(10_000);
                let fill = match &second {
                    Value::Undefined => " ".to_owned(),
                    other => show(other),
                };
                let pad: String = fill
                    .chars()
                    .cycle()
                    .take(if fill.is_empty() {
                        0
                    } else {
                        wanted.saturating_sub(length)
                    })
                    .collect();
                text(&if name == "padStart" {
                    pad + value
                } else {
                    value.to_owned() + &pad
                })
            }
            "repeat" => {
                let times = as_number(&first).max(0.0) as usize;
                self.room(times.saturating_mul(value.len()))?;
                text(&value.repeat(times))
            }
            "concat" => {
                let mut out = Built::default();
                out.push(value)?;
                out.join(args, "", false)?;
                out.value()
            }
            "localeCompare" => Value::Num(match compare(&text(value), &first) {
                std::cmp::Ordering::Less => -1.0,
                std::cmp::Ordering::Equal => 0.0,
                std::cmp::Ordering::Greater => 1.0,
            }),
            _ => return Err(format!("a text has no `{name}()`")),
        })
    }

    fn list_method(
        &self,
        items: &Rc<Vec<Value>>,
        name: &str,
        args: &[Value],
    ) -> Result<Value, String> {
        let first = argument(args, 0);
        let each = |item: &Value, index: usize| {
            self.step()?;
            self.call(&first, &[item.clone(), Value::Num(index as f64)])
        };
        Ok(match name {
            "map" => list(
                items
                    .iter()
                    .enumerate()
                    .map(|(index, item)| each(item, index))
                    .collect::<Result<_, _>>()?,
            ),
            "flatMap" => {
                let mut found = Vec::new();
                for (index, item) in items.iter().enumerate() {
                    match each(item, index)? {
                        Value::List(more) => {
                            self.room(found.len() + more.len())?;
                            found.extend(more.iter().cloned());
                        }
                        other => found.push(other),
                    }
                }
                list(found)
            }
            "filter" => {
                let mut found = Vec::new();
                for (index, item) in items.iter().enumerate() {
                    if truthy(&each(item, index)?) {
                        found.push(item.clone());
                    }
                }
                list(found)
            }
            "find" | "findIndex" | "some" | "every" => {
                let mut hit = None;
                for (index, item) in items.iter().enumerate() {
                    if truthy(&each(item, index)?) != (name == "every") {
                        hit = Some(index);
                        break;
                    }
                }
                match name {
                    "find" => hit.map_or(Value::Undefined, |at| items[at].clone()),
                    "findIndex" => Value::Num(hit.map_or(-1.0, |at| at as f64)),
                    "some" => Value::Bool(hit.is_some()),
                    _ => Value::Bool(hit.is_none()),
                }
            }
            "reduce" => {
                let mut rest = items.iter().enumerate();
                let mut total = match args.get(1) {
                    Some(start) => start.clone(),
                    None => rest
                        .next()
                        .map(|(_, item)| item.clone())
                        .ok_or("`reduce()` of an empty list needs a start value")?,
                };
                for (index, item) in rest {
                    self.step()?;
                    total = self.call(&first, &[total, item.clone(), Value::Num(index as f64)])?;
                }
                total
            }
            "join" => {
                let by = match &first {
                    Value::Undefined => ",".to_owned(),
                    other => show(other),
                };
                let mut out = Built::default();
                out.join(items, &by, true)?;
                out.value()
            }
            "includes" => Value::Bool(items.iter().any(|item| equal(item, &first, true))),
            "indexOf" => Value::Num(
                items
                    .iter()
                    .position(|item| equal(item, &first, true))
                    .map_or(-1.0, |at| at as f64),
            ),
            "at" => {
                let at = as_number(&first);
                let at = if at < 0.0 {
                    at + items.len() as f64
                } else {
                    at
                };
                items
                    .get(at as usize)
                    .filter(|_| at >= 0.0)
                    .cloned()
                    .unwrap_or(Value::Undefined)
            }
            "slice" => {
                let from = bound(&first, items.len(), 0);
                let to = bound(&argument(args, 1), items.len(), items.len());
                list(items.get(from..to).unwrap_or_default().to_vec())
            }
            "concat" => {
                self.room(args.iter().fold(items.len(), |sum, arg| {
                    sum + match arg {
                        Value::List(more) => more.len(),
                        _ => 1,
                    }
                }))?;
                let mut all = items.to_vec();
                for arg in args {
                    match arg {
                        Value::List(more) => all.extend(more.iter().cloned()),
                        other => all.push(other.clone()),
                    }
                }
                list(all)
            }
            "reverse" | "toReversed" => list(items.iter().rev().cloned().collect()),
            "sort" | "toSorted" => {
                let mut sorted = items.to_vec();
                if matches!(first, Value::Undefined) {
                    sorted.sort_by_key(show);
                } else {
                    // Insertion by the script's own comparison: a script
                    // that contradicts itself gives an odd order, never a
                    // panic, and the step budget bounds the work.
                    let mut ordered: Vec<Value> = Vec::with_capacity(sorted.len());
                    for item in sorted {
                        let mut at = ordered.len();
                        while at > 0 {
                            let result =
                                self.call(&first, &[ordered[at - 1].clone(), item.clone()])?;
                            if as_number(&result) > 0.0 {
                                at -= 1;
                            } else {
                                break;
                            }
                        }
                        ordered.insert(at, item);
                    }
                    sorted = ordered;
                }
                list(sorted)
            }
            _ => return Err(format!("a list has no `{name}()`")),
        })
    }

    fn moment_method(&self, day: Option<i64>, name: &str, args: &[Value]) -> Result<Value, String> {
        let first = argument(args, 0);
        let second = argument(args, 1);
        let unit = |value: &Value| match value {
            Value::Undefined => "day".to_owned(),
            other => show(other),
        };
        let other = || match &first {
            Value::Date(day) | Value::Moment(day) => *day,
            Value::Str(text) => day_of(text),
            Value::Undefined => Some(self.today),
            _ => None,
        };
        Ok(match name {
            "isValid" => Value::Bool(day.is_some()),
            "clone" => Value::Moment(day),
            "format" => match day {
                None => text("Invalid date"),
                Some(day) => text(&match &first {
                    Value::Undefined => format!("{}T00:00:00", day_text(day)),
                    pattern => format_day(day, &show(pattern)),
                }),
            },
            "toISOString" => day.map_or(Value::Null, |day| {
                text(&format!("{}T00:00:00.000Z", day_text(day)))
            }),
            "valueOf" => Value::Num(as_number(&Value::Moment(day))),
            "isSame" | "isBefore" | "isAfter" | "isSameOrBefore" | "isSameOrAfter" => {
                let unit = unit(&second);
                let (Some(left), Some(right)) = (day, other()) else {
                    return Ok(Value::Bool(false));
                };
                let ordering = period(left, &unit)?.0.cmp(&period(right, &unit)?.0);
                Value::Bool(match name {
                    "isSame" => ordering.is_eq(),
                    "isBefore" => ordering.is_lt(),
                    "isAfter" => ordering.is_gt(),
                    "isSameOrBefore" => ordering.is_le(),
                    _ => ordering.is_ge(),
                })
            }
            "startOf" | "endOf" => {
                let unit = unit(&first);
                Value::Moment(match day {
                    None => None,
                    Some(day) => {
                        let (start, end) = period(day, &unit)?;
                        Some(if name == "startOf" { start } else { end })
                    }
                })
            }
            "add" | "subtract" => {
                let amount = as_number(&first);
                if !amount.is_finite() || amount.abs() > 100_000.0 {
                    return Err(format!("`{name}()` needs a number and a unit"));
                }
                let amount = if name == "add" { amount } else { -amount } as i64;
                let unit = unit(&second);
                let Some(day) = day else {
                    return Ok(Value::Moment(None));
                };
                Value::Moment(match unit.as_str() {
                    "d" | "day" | "days" => Some(day + amount),
                    "w" | "week" | "weeks" => Some(day + amount * 7),
                    "M" | "month" | "months" => shifted(day, amount),
                    "Q" | "quarter" | "quarters" => shifted(day, amount * 3),
                    "y" | "year" | "years" => shifted(day, amount * 12),
                    _ => return Err(format!("`{unit}` is not a unit of days")),
                })
            }
            "diff" => {
                let (Some(left), Some(right)) = (day, other()) else {
                    return Ok(Value::Num(f64::NAN));
                };
                let days = left - right;
                let months = || {
                    let (a, b) = (date_from_number(left), date_from_number(right));
                    let whole = i64::from(a.0 - b.0) * 12 + i64::from(a.1) - i64::from(b.1);
                    if whole > 0 && a.2 < b.2 {
                        whole - 1
                    } else if whole < 0 && a.2 > b.2 {
                        whole + 1
                    } else {
                        whole
                    }
                };
                Value::Num(match unit(&second).as_str() {
                    // Without a unit the difference is in milliseconds.
                    "day" if matches!(second, Value::Undefined) => days as f64 * 86_400_000.0,
                    "d" | "day" | "days" => days as f64,
                    "w" | "week" | "weeks" => (days / 7) as f64,
                    "M" | "month" | "months" => months() as f64,
                    "y" | "year" | "years" => (months() / 12) as f64,
                    unit => return Err(format!("`{unit}` is not a unit of days")),
                })
            }
            "year" | "month" | "date" | "day" | "isoWeekday" | "isoWeek" | "quarter" => {
                let Some(day) = day else {
                    return Ok(Value::Num(f64::NAN));
                };
                let (year, month, date) = date_from_number(day);
                Value::Num(match name {
                    "year" => f64::from(year),
                    "month" => f64::from(month) - 1.0,
                    "date" => f64::from(date),
                    "day" => (day + 4).rem_euclid(7) as f64,
                    "isoWeekday" => (day + 3).rem_euclid(7) as f64 + 1.0,
                    "isoWeek" => iso_week(day).1 as f64,
                    _ => f64::from((month - 1) / 3 + 1),
                })
            }
            "fromNow" => match from_now(day, self.today) {
                Value::Object(fields) => field(&fields, "name"),
                other => other,
            },
            _ => return Err(format!("a date has no `{name}()`")),
        })
    }
}

/// Whether an expression chain holds a `?.` further left.
fn chained(expr: &Expr) -> bool {
    match expr {
        Expr::Member(inner, _, optional) | Expr::Call(inner, _, optional) => {
            *optional || chained(inner)
        }
        Expr::Index(inner, _, optional) => *optional || chained(inner),
        _ => false,
    }
}

fn field(fields: &BTreeMap<&'static str, Value>, name: &str) -> Value {
    fields.get(name).cloned().unwrap_or(Value::Undefined)
}

/// The day number at the start of a date text.
pub fn day_of(text: &str) -> Option<i64> {
    crate::task_dates::date_parts(text.trim().get(..10)?).map(day_number)
}

fn shifted(day: i64, months: i64) -> Option<i64> {
    shift_months(date_from_number(day), months).map(day_number)
}

/// The first and last day of the period of `unit` that holds `day`.
pub fn period(day: i64, unit: &str) -> Result<(i64, i64), String> {
    let (year, month, _) = date_from_number(day);
    let span = |first: u32, months: i64| {
        let start = (year, first, 1);
        let start_day = day_number(start);
        let end = shift_months(start, months).map_or(start_day, |next| day_number(next) - 1);
        (start_day, end)
    };
    Ok(match unit {
        "d" | "day" | "days" | "date" => (day, day),
        "w" | "week" | "weeks" | "isoWeek" => {
            let monday = day - (day + 3).rem_euclid(7);
            (monday, monday + 6)
        }
        "M" | "month" | "months" => span(month, 1),
        "Q" | "quarter" | "quarters" => span((month - 1) / 3 * 3 + 1, 3),
        "y" | "year" | "years" => span(1, 12),
        _ => return Err(format!("`{unit}` is not a unit of days")),
    })
}

/// ISO week year and number.
pub fn iso_week(day: i64) -> (i32, i64) {
    let thursday = day - (day + 3).rem_euclid(7) + 3;
    let year = date_from_number(thursday).0;
    (year, (thursday - day_number((year, 1, 1))) / 7 + 1)
}

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const DAYS: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];

/// A day in a moment.js pattern; text in `[…]` stays as written.
pub fn format_day(day: i64, pattern: &str) -> String {
    const TOKENS: [&str; 27] = [
        "YYYY", "GGGG", "gggg", "MMMM", "dddd", "MMM", "ddd", "YY", "MM", "Mo", "DD", "Do", "dd",
        "WW", "ww", "HH", "mm", "ss", "M", "D", "d", "E", "W", "w", "Q", "H", "h",
    ];
    let (year, month, date) = date_from_number(day);
    let weekday = (day + 3).rem_euclid(7) as usize;
    let (week_year, week) = iso_week(day);
    let ordinal = |number: u32| {
        let suffix = match (number % 10, number % 100) {
            (_, 11..=13) => "th",
            (1, _) => "st",
            (2, _) => "nd",
            (3, _) => "rd",
            _ => "th",
        };
        format!("{number}{suffix}")
    };
    let mut out = String::new();
    let mut rest = pattern;
    while !rest.is_empty() {
        if let Some(inner) = rest.strip_prefix('[')
            && let Some(close) = inner.find(']')
        {
            out.push_str(&inner[..close]);
            rest = &inner[close + 1..];
            continue;
        }
        let Some(token) = TOKENS.iter().find(|token| rest.starts_with(**token)) else {
            let character = rest.chars().next().unwrap_or(' ');
            out.push(character);
            rest = &rest[character.len_utf8()..];
            continue;
        };
        out.push_str(&match *token {
            "YYYY" => format!("{year:04}"),
            "GGGG" | "gggg" => format!("{week_year:04}"),
            "YY" => format!("{:02}", year.rem_euclid(100)),
            "MMMM" => MONTHS[month as usize - 1].to_owned(),
            "MMM" => MONTHS[month as usize - 1][..3].to_owned(),
            "MM" => format!("{month:02}"),
            "Mo" => ordinal(month),
            "M" => month.to_string(),
            "DD" => format!("{date:02}"),
            "Do" => ordinal(date),
            "D" => date.to_string(),
            "dddd" => DAYS[weekday].to_owned(),
            "ddd" => DAYS[weekday][..3].to_owned(),
            "dd" => DAYS[weekday][..2].to_owned(),
            "d" => ((weekday + 1) % 7).to_string(),
            "E" => (weekday + 1).to_string(),
            "WW" | "ww" => format!("{week:02}"),
            "W" | "w" => week.to_string(),
            "Q" => ((month - 1) / 3 + 1).to_string(),
            "H" => "0".to_owned(),
            "h" => "12".to_owned(),
            _ => "00".to_owned(),
        });
        rest = &rest[token.len()..];
    }
    out
}

/// How far a day is from today, in the words moment.js uses.
fn from_now(day: Option<i64>, today: i64) -> Value {
    let (name, order) = match day {
        None => (String::new(), 0),
        Some(day) => {
            let days = day - today;
            let count = days.abs();
            let span = match count {
                0 => "a few seconds".to_owned(),
                1 => "a day".to_owned(),
                2..=25 => format!("{count} days"),
                26..=45 => "a month".to_owned(),
                46..=319 => format!("{} months", (count as f64 / 30.4).round()),
                320..=547 => "a year".to_owned(),
                _ => format!("{} years", (count as f64 / 365.0).round()),
            };
            let name = if days > 0 {
                format!("in {span}")
            } else {
                format!("{span} ago")
            };
            (name, days)
        }
    };
    Value::Object(Rc::new(BTreeMap::from([
        ("groupText", text(&name)),
        ("name", text(&name)),
        ("sortOrder", Value::Num(order as f64)),
    ])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn today() -> i64 {
        day_number((2026, 12, 22))
    }

    fn eval(source: &str) -> Result<String, String> {
        let task = Value::Object(Rc::new(BTreeMap::from([
            ("description", text("Call Ada #phone")),
            ("due", Value::Date(day_of("2026-12-24"))),
            ("start", Value::Date(None)),
            ("tags", list(vec![text("#phone"), text("#home/x")])),
            ("urgency", Value::Num(8.25)),
            ("heading", Value::Null),
            ("blocked", Value::Bool(true)),
        ])));
        run(&parse(source)?, &[("task", task)], today()).map(|value| show(&value))
    }

    #[test]
    fn the_documented_expressions_work() {
        for (source, expected) in [
            ("task.description.length > 5", "true"),
            ("task.due.format('YYYY-MM-DD dddd')", "2026-12-24 Thursday"),
            ("task.start.format('YYYY', 'no date')", "no date"),
            (
                "task.due.moment?.isSameOrBefore(moment(), 'day') || false",
                "false",
            ),
            ("task.start.moment?.isBefore(moment()) ?? 'none'", "none"),
            ("task.due.moment.isSame(moment(), 'week')", "true"),
            ("task.due.category.name", "Future"),
            ("task.due.fromNow.name", "in 2 days"),
            (
                "task.tags.map(tag => tag.split('/')[0].replace('#', '')).sort().join('+')",
                "home+phone",
            ),
            (
                "task.tags.filter((t) => t.includes('home')).length === 1",
                "true",
            ),
            ("`${task.tags.length} tags, ${1 + 2 * 3}`", "2 tags, 7"),
            (
                "const n = task.urgency; if (n > 8) { return 'hot'; } else { return 'cold'; }",
                "hot",
            ),
            ("task.urgency.toFixed(1)", "8.2"),
            ("/call\\s+(\\w+)/i.test(task.description)", "true"),
            ("task.description.replace(/#\\w+/g, '').trim()", "Call Ada"),
            ("task.heading ?? 'No heading'", "No heading"),
            ("task.isBlocked(query)", ""),
            (
                "moment('2026-01-31').add(1, 'month').format('D. M. YYYY')",
                "28. 2. 2026",
            ),
            ("moment('2026-12-31').diff(moment(), 'days')", "9"),
            ("[...task.tags].reverse()[0]", "#home/x"),
            ("typeof task.missing", "undefined"),
            ("task.due.format('[Week] W, Do MMM')", "Week 52, 24th Dec"),
        ] {
            if source.contains("isBlocked") {
                assert_eq!(eval("task.isBlocked()").as_deref(), Ok("true"));
                continue;
            }
            assert_eq!(eval(source).as_deref(), Ok(expected), "{source}");
        }
    }

    #[test]
    fn nothing_outside_the_query_is_reachable() {
        for source in [
            "fetch('https://example.com')",
            "window.location.href",
            "globalThis",
            "require('fs')",
            "app.vault.read('x')",
            "new Function('return 1')()",
            "document.cookie",
            "''.constructor.constructor('return 1')()",
        ] {
            assert!(eval(source).is_err(), "{source}: {:?}", eval(source));
        }
    }

    /// Each of these would take gigabytes if it were built before it is
    /// measured, and a page has no gigabytes: the block must say so instead.
    #[test]
    fn a_text_that_would_be_too_long_is_refused_before_it_is_built() {
        let big = "const big = 'x'.repeat(900000);";
        for source in [
            "return 'x'.repeat(200000).replaceAll('x', big)",
            "return 'x'.repeat(200000).replaceAll('x', () => big)",
            "return big.replaceAll('', big)",
            "return big.replace('x', '$&'.repeat(400000))",
            "return big.replace(/x+/, '$&'.repeat(400000))",
            "return big.replace(/(x+)/, '$1'.repeat(400000))",
            "return 'x'.repeat(100000).replace(/x/g, big)",
            "return 'x'.repeat(100000).split('').join(big)",
            "const all = 'x'.repeat(20000).split('').map(() => big); return all.join('')",
            "const all = 'x'.repeat(20000).split('').map(() => big); return `${all}`",
            "const all = 'x'.repeat(20000).split('').map(() => big); return ''.concat(all)",
            "const all = 'x'.repeat(20000).split('').map(() => big); return '' + all",
        ] {
            let before = PEAK.with(|peak| peak.replace(0));
            assert!(eval(&format!("{big} {source}")).is_err(), "{source}");
            let peak = PEAK.with(|peak| peak.replace(before));
            assert!(peak < 64 << 20, "{source} asked for {peak} bytes at once");
        }
        let many = "const many = 'x'.repeat(900000).split('');";
        assert!(eval(&format!("{many} return many.concat(many, many)")).is_err());
        assert_eq!(eval("'a.b.c'.replaceAll('.', '-')").unwrap(), "a-b-c");
        assert_eq!(eval("'ab'.replaceAll('', '-')").unwrap(), "-a-b-");
        assert_eq!(eval("'a.b.c'.replace('.', '$&$&')").unwrap(), "a..b.c");
        assert_eq!(eval("'ab'.replace(/(a)(b)/, '$2$1')").unwrap(), "ba");
        assert_eq!(eval("[1, null, [2, null]].join('|')").unwrap(), "1||2,");
        assert_eq!(eval("'a'.concat('b', 1)").unwrap(), "ab1");
    }

    thread_local! {
        /// The largest single allocation this thread asked for.
        static PEAK: Cell<usize> = const { Cell::new(0) };
    }

    struct Measured;

    // SAFETY: every call goes to the system allocator unchanged.
    unsafe impl std::alloc::GlobalAlloc for Measured {
        unsafe fn alloc(&self, layout: std::alloc::Layout) -> *mut u8 {
            let _ = PEAK.try_with(|peak| peak.set(peak.get().max(layout.size())));
            unsafe { std::alloc::System.alloc(layout) }
        }

        unsafe fn dealloc(&self, at: *mut u8, layout: std::alloc::Layout) {
            unsafe { std::alloc::System.dealloc(at, layout) }
        }
    }

    #[global_allocator]
    static MEASURED: Measured = Measured;

    #[test]
    fn a_script_that_never_ends_is_stopped() {
        assert!(eval("const f = (g) => g(g); return f(f)").is_err());
        assert!(eval("'x'.repeat(2000000)").is_err());
        assert!(eval(&"1+".repeat(5_000)).is_err());
        assert!(eval(&format!("{}1", "1+".repeat(900))).is_err());
        assert!(eval(&"(".repeat(500)).is_err());
        assert!(eval(&"!".repeat(5_000)).is_err());
    }
}
