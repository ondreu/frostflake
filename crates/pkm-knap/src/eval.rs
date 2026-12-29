//! Interpreter: evaluates the parsed AST against host values and filters.

use std::collections::BTreeMap;

use crate::error::{Diagnostic, Kind, RenderResult};
use crate::filter::Registry;
use crate::parse::{Binary, Expr, Node};
use crate::value::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnknownPolicy {
    /// Typed creates and objects: an unknown name is a hard error.
    Error,
    /// Daily-note compatibility: keep `{{name}}` as written.
    Keep,
    /// Knap's default, used only by the conformance runner: empty text.
    Empty,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub max_template: usize,
    pub max_output: usize,
    pub max_value: usize,
    pub max_work: usize,
    pub max_depth: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_template: 1_000_000,
            max_output: 5_000_000,
            max_value: 5_000_000,
            max_work: 100_000,
            max_depth: 100,
        }
    }
}

#[allow(clippy::type_complexity)]
pub struct Options<'a> {
    pub unknown: UnknownPolicy,
    pub legacy_note: bool,
    pub keep_unclosed: bool,
    pub escape: Option<&'a dyn Fn(&str) -> String>,
    /// Writes the variable `(name, value)` in a format: `(name, value, format)`.
    pub date_formatter: Option<&'a dyn Fn(&str, &str, &str) -> Result<String, String>>,
    pub limits: Limits,
}

impl<'a> Default for Options<'a> {
    fn default() -> Self {
        Self {
            unknown: UnknownPolicy::Error,
            legacy_note: false,
            keep_unclosed: false,
            escape: None,
            date_formatter: None,
            limits: Limits::default(),
        }
    }
}

struct Engine<'a> {
    vars: &'a Value,
    locals: BTreeMap<String, Value>,
    registry: &'a Registry,
    options: &'a Options<'a>,
    result: RenderResult,
    work: usize,
    depth: usize,
    aborted: bool,
}

impl<'a> Engine<'a> {
    fn bump(&mut self, line: usize, column: usize) -> bool {
        self.work += 1;
        if self.work > self.options.limits.max_work {
            self.limit(line, column);
            return false;
        }
        true
    }

    fn limit(&mut self, line: usize, column: usize) {
        self.result.errors.push(Diagnostic::new(
            Kind::LimitExceeded,
            "a render limit was exceeded",
            line,
            column,
        ));
        self.result.output.clear();
        self.aborted = true;
    }

    fn push(&mut self, text: &str) {
        if self.result.output.len() + text.len() > self.options.limits.max_output {
            self.limit(0, 0);
            return;
        }
        self.result.output.push_str(text);
    }

    fn lookup(&mut self, name: &str) -> Result<Value, Diagnostic> {
        if self.work >= self.options.limits.max_work {
            self.limit(0, 0);
            return Ok(Value::Null);
        }
        self.work += 1;
        if let Some(value) = self.locals.get(name) {
            return Ok(value.clone());
        }
        if let Some(value) = self.vars.get(name) {
            return Ok(value.clone());
        }
        if self.options.unknown == UnknownPolicy::Empty {
            return Ok(Value::Null);
        }
        Err(Diagnostic::new(
            Kind::UnknownVariable,
            format!("unknown variable {{{{{name}}}}}"),
            0,
            0,
        ))
    }

    fn evaluate(&mut self, expression: &Expr) -> Result<Value, Diagnostic> {
        if self.aborted {
            return Ok(Value::Null);
        }
        match expression {
            Expr::Lit(value) => Ok(value.clone()),
            Expr::Ident(name) => self.lookup(name),
            Expr::Member(base, key) => {
                let value = self.evaluate(base)?;
                Ok(match value {
                    Value::Object(entries) => entries
                        .into_iter()
                        .find(|(name, _)| name == key)
                        .map(|(_, value)| value)
                        .unwrap_or(Value::Null),
                    Value::Array(items) => key
                        .parse::<usize>()
                        .ok()
                        .and_then(|index| items.into_iter().nth(index))
                        .unwrap_or(Value::Null),
                    _ => Value::Null,
                })
            }
            Expr::Index(base, key) => {
                let value = self.evaluate(base)?;
                let key = self.evaluate(key)?;
                Ok(match (value, key) {
                    (Value::Object(entries), Value::Str(key)) => entries
                        .into_iter()
                        .find(|(name, _)| *name == key)
                        .map(|(_, value)| value)
                        .unwrap_or(Value::Null),
                    (Value::Array(items), Value::Number(index)) => match index.parse::<f64>() {
                        Ok(number) if number >= 0.0 => items
                            .into_iter()
                            .nth(number as usize)
                            .unwrap_or(Value::Null),
                        _ => Value::Null,
                    },
                    _ => Value::Null,
                })
            }
            Expr::Filter(input, name, arguments) => {
                let value = self.evaluate(input)?;
                let mut args = Vec::new();
                for argument in arguments {
                    args.push(self.evaluate(argument)?);
                }
                let Some(filter) = self.registry.get(name) else {
                    self.result.errors.push(
                        Diagnostic::new(
                            Kind::UnknownFilter,
                            format!("unknown filter {name}"),
                            0,
                            0,
                        )
                        .with_filter(name.clone()),
                    );
                    return Ok(value);
                };
                let mut warnings = Vec::new();
                let output = filter(&value, &args, &mut warnings).unwrap_or_else(|| {
                    self.result.errors.push(
                        Diagnostic::new(Kind::Filter, format!("filter {name} failed"), 0, 0)
                            .with_filter(name.clone()),
                    );
                    value.clone()
                });
                for warning in warnings {
                    self.result.push_warning(warning);
                }
                if text_is_too_long(&output, self.options.limits.max_value) {
                    self.limit(0, 0);
                }
                Ok(output)
            }
            Expr::Pair(left, right) => Ok(Value::Array(vec![
                self.evaluate(left)?,
                self.evaluate(right)?,
            ])),
            Expr::Binary(operator, left, right) => {
                let left = self.evaluate(left)?;
                let right = self.evaluate(right)?;
                Ok(match operator {
                    Binary::Eq => Value::Bool(equal(&left, &right)),
                })
            }
            Expr::Nullish(left, right) => {
                let value = self.evaluate(left)?;
                if value.truthy() {
                    Ok(value)
                } else {
                    self.evaluate(right)
                }
            }
        }
    }

    fn render_for(&mut self, name: &str, iterable: &Expr, body: &[Node]) {
        let value = match self.evaluate(iterable) {
            Ok(value) => value,
            Err(error) => {
                self.result.errors.push(error);
                return;
            }
        };
        let items: Vec<Value> = match value {
            Value::Array(items) => items,
            Value::Object(entries) => entries.into_iter().map(|(_, value)| value).collect(),
            Value::Str(text) => text.chars().map(|c| Value::Str(c.to_string())).collect(),
            _ => Vec::new(),
        };
        let length = items.len();
        let index_name = format!("{name}_index");
        let saved_loop = self.locals.remove("loop");
        let saved_index = self.locals.remove(&index_name);
        let start = self.result.output.len();
        let mut iterations = Vec::new();
        for (index, item) in items.into_iter().enumerate() {
            self.locals.insert(name.to_owned(), item);
            self.locals
                .insert(index_name.clone(), Value::Number(index.to_string()));
            self.locals.insert(
                "loop".to_owned(),
                Value::object([
                    ("index".to_owned(), Value::Number((index + 1).to_string())),
                    ("index0".to_owned(), Value::Number(index.to_string())),
                    ("length".to_owned(), Value::Number(length.to_string())),
                    ("first".to_owned(), Value::Bool(index == 0)),
                    ("last".to_owned(), Value::Bool(index + 1 == length)),
                ]),
            );
            let before = self.result.output.len();
            self.depth += 1;
            self.render_nodes(body);
            self.depth -= 1;
            let rendered = self.result.output[before..].to_owned();
            self.result.output.truncate(before);
            if !rendered.trim().is_empty() {
                iterations.push(rendered);
            }
            if self.aborted {
                break;
            }
        }
        self.result.output.truncate(start);
        self.push(&iterations.join("\n"));
        restore_local(&mut self.locals, "loop", saved_loop);
        restore_local(&mut self.locals, &index_name, saved_index);
    }

    fn render_nodes(&mut self, nodes: &[Node]) {
        if self.depth > self.options.limits.max_depth {
            self.limit(0, 0);
            return;
        }
        for node in nodes {
            if self.aborted {
                return;
            }
            if !self.bump(0, 0) {
                return;
            }
            match node {
                Node::Text(text) => self.push(text),
                Node::Comment => {}
                Node::LegacyDate { name, format, raw } => {
                    if format.is_empty() {
                        self.push(raw);
                        continue;
                    }
                    // A host that does not know the variable leaves it as written.
                    let Some(date) = self.vars.get(name).map(Value::text) else {
                        if self.options.unknown == UnknownPolicy::Keep {
                            self.push(raw);
                        } else {
                            self.result.errors.push(Diagnostic::new(
                                Kind::UnknownVariable,
                                format!("unknown variable {{{{{name}}}}}"),
                                0,
                                0,
                            ));
                        }
                        continue;
                    };
                    let value = match self.options.date_formatter {
                        Some(formatter) => match formatter(name, &date, format) {
                            Ok(value) => value,
                            Err(message) => {
                                self.result.errors.push(Diagnostic::new(
                                    Kind::InvalidFormat,
                                    message,
                                    0,
                                    0,
                                ));
                                continue;
                            }
                        },
                        None => {
                            self.result.errors.push(Diagnostic::new(
                                Kind::InvalidFormat,
                                "date formats need a host formatter",
                                0,
                                0,
                            ));
                            continue;
                        }
                    };
                    let value = self
                        .options
                        .escape
                        .map_or(value.clone(), |escape| escape(&value));
                    self.push(&value);
                }
                Node::Interpolate { expr, raw } => {
                    if self.options.legacy_note
                        && raw.trim_start_matches('{').trim_end_matches('}').trim() == "cursor"
                        && self.vars.get("cursor").is_none()
                    {
                        if self.result.cursor_byte.is_none() {
                            self.result.cursor_byte = Some(self.result.output.len());
                        }
                        continue;
                    }
                    let value = match self.evaluate(expr) {
                        Ok(value) => value,
                        Err(error) => {
                            if error.kind == Kind::UnknownVariable
                                && self.options.unknown == UnknownPolicy::Keep
                            {
                                self.push(raw);
                            } else {
                                self.result.errors.push(error);
                            }
                            continue;
                        }
                    };
                    let text = value.text();
                    let text = self
                        .options
                        .escape
                        .map_or(text.clone(), |escape| escape(&text));
                    self.push(&text);
                }
                Node::Set { name, expr } => match self.evaluate(expr) {
                    Ok(value) => {
                        self.locals.insert(name.clone(), value);
                    }
                    Err(error) => self.result.errors.push(error),
                },
                Node::For {
                    name,
                    iterable,
                    body,
                } => self.render_for(name, iterable, body),
                Node::If {
                    condition,
                    body,
                    elseifs,
                    otherwise,
                } => {
                    let chosen = match self.evaluate(condition) {
                        Ok(value) if value.truthy() => Some(body),
                        Ok(_) => None,
                        Err(error) => {
                            self.result.errors.push(error);
                            None
                        }
                    };
                    let chosen = if chosen.is_some() {
                        chosen
                    } else {
                        let mut found = None;
                        for (condition, branch) in elseifs {
                            match self.evaluate(condition) {
                                Ok(value) if value.truthy() => {
                                    found = Some(branch);
                                    break;
                                }
                                Ok(_) => {}
                                Err(error) => self.result.errors.push(error),
                            }
                        }
                        Some(found.unwrap_or(otherwise))
                    };
                    if let Some(branch) = chosen {
                        self.depth += 1;
                        self.render_nodes(branch);
                        self.depth -= 1;
                    }
                }
                Node::Unsupported { .. } => {
                    self.result.errors.push(
                        Diagnostic::new(
                            Kind::UnsupportedConstruct,
                            "construct is not in this slice",
                            0,
                            0,
                        )
                        .with_filter("for"),
                    );
                }
            }
        }
    }
}

fn restore_local(locals: &mut BTreeMap<String, Value>, name: &str, saved: Option<Value>) {
    match saved {
        Some(value) => {
            locals.insert(name.to_owned(), value);
        }
        None => {
            locals.remove(name);
        }
    }
}

fn text_is_too_long(value: &Value, limit: usize) -> bool {
    match value {
        Value::Str(text) => text.len() > limit,
        Value::Array(items) => items.iter().any(|item| text_is_too_long(item, limit)),
        _ => false,
    }
}

fn equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => a == b,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Str(a), Value::Str(b)) => a == b,
        (Value::Null, Value::Null) => true,
        (Value::Number(a), Value::Str(b)) | (Value::Str(b), Value::Number(a)) => b
            .parse::<f64>()
            .is_ok_and(|number| number == a.parse::<f64>().unwrap_or(f64::NAN)),
        (Value::Bool(a), Value::Str(b)) | (Value::Str(b), Value::Bool(a)) => b == &a.to_string(),
        _ => left == right,
    }
}

/// Renders a template. Diagnostics are returned in the result, matching
/// Knap's `render()` shape; hosts decide which codes are fatal.
pub fn render(
    source: &str,
    vars: &Value,
    registry: &Registry,
    options: &Options<'_>,
) -> RenderResult {
    if source.len() > options.limits.max_template {
        let mut result = RenderResult::default();
        result.errors.push(Diagnostic::new(
            Kind::LimitExceeded,
            "the template is too long",
            0,
            0,
        ));
        return result;
    }
    let tokens = match crate::parse::tokenize(source, options.legacy_note, options.keep_unclosed) {
        Ok(tokens) => tokens,
        Err(error) => {
            let mut result = RenderResult::default();
            result.errors.push(error);
            return result;
        }
    };
    let nodes = match crate::parse::parse(&tokens) {
        Ok(nodes) => nodes,
        Err(error) => {
            let mut result = RenderResult::default();
            result.errors.push(error);
            return result;
        }
    };
    let mut engine = Engine {
        vars,
        locals: BTreeMap::new(),
        registry,
        options,
        result: RenderResult::default(),
        work: 0,
        depth: 0,
        aborted: false,
    };
    engine.render_nodes(&nodes);
    engine.result
}
