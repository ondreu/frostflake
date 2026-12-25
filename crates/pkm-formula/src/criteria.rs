//! Conditions as text (`">5"`, `"a*"`), the functions that take them, and
//! the wildcards lookups know too.

use std::rc::Rc;

use crate::ast::Expr;
use crate::eval::{Array, Evaluation, Operand, Outcome};
use crate::number::{self, Looks, NumberFormat};
use crate::value::{ErrorKind, Show, Value};

enum Part {
    /// `*`
    Any,
    /// `?`
    One,
    Letter(char),
}

/// A text with `*`, `?`, and `~` before one that means itself; letters match
/// in either case.
pub(crate) struct Pattern(Vec<Part>);

fn small(text: &str) -> impl Iterator<Item = char> + '_ {
    text.chars().flat_map(char::to_lowercase)
}

impl Pattern {
    pub fn new(text: &str) -> Self {
        let mut parts = Vec::new();
        let mut letters = small(text).peekable();
        while let Some(letter) = letters.next() {
            parts.push(match letter {
                '*' => Part::Any,
                '?' => Part::One,
                '~' => match letters.next_if(|next| matches!(next, '*' | '?' | '~')) {
                    Some(next) => Part::Letter(next),
                    None => Part::Letter('~'),
                },
                letter => Part::Letter(letter),
            });
        }
        Self(parts)
    }

    /// The one text it matches, when it has no wildcards.
    fn literal(&self) -> Option<impl Iterator<Item = char> + '_> {
        let letter = |part: &Part| match part {
            Part::Letter(letter) => Some(*letter),
            _ => None,
        };
        self.0
            .iter()
            .all(|part| letter(part).is_some())
            .then(|| self.0.iter().filter_map(letter))
    }

    pub fn matches(&self, text: &str) -> bool {
        if let Some(literal) = self.literal() {
            return small(text).eq(literal);
        }
        let text: Vec<char> = small(text).collect();
        self.length(&text, true).is_some()
    }

    /// How many letters from the start of `text` it covers: the fewest, or
    /// with `whole` all of them.
    fn length(&self, text: &[char], whole: bool) -> Option<usize> {
        // The places the parts so far can end at.
        let mut ends = vec![false; text.len() + 1];
        ends[0] = true;
        for part in &self.0 {
            let mut next = vec![false; text.len() + 1];
            let mut open = false;
            for at in 0..=text.len() {
                match part {
                    Part::Any => {
                        open |= ends[at];
                        next[at] = open;
                    }
                    Part::One if at > 0 => next[at] = ends[at - 1],
                    Part::Letter(letter) if at > 0 => {
                        next[at] = ends[at - 1] && text[at - 1] == *letter;
                    }
                    _ => {}
                }
            }
            ends = next;
        }
        if whole {
            ends[text.len()].then_some(text.len())
        } else {
            ends.iter().position(|end| *end)
        }
    }

    /// The first place in `text`, from letter `from` on, where it matches.
    pub fn find(&self, text: &str, from: usize) -> Option<usize> {
        // Letter by letter, so that a place in the small text is one here.
        let text: Vec<char> = text
            .chars()
            .map(|letter| letter.to_lowercase().next().unwrap_or(letter))
            .collect();
        (from..=text.len()).find(|&at| self.length(&text[at..], false).is_some())
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Test {
    Equal,
    Less,
    LessOrEqual,
    Greater,
    GreaterOrEqual,
}

enum Wanted {
    Number(f64),
    Bool(bool),
    Error(ErrorKind),
    Text(String, Pattern),
    /// Nothing after the sign: `"="`, and `""` without one.
    Nothing {
        texts: bool,
    },
}

/// One condition, such as `">5"`.
struct Criterion<'a> {
    negated: bool,
    test: Test,
    wanted: Wanted,
    format: &'a NumberFormat,
}

impl<'a> Criterion<'a> {
    fn new(value: &Value, format: &'a NumberFormat) -> Self {
        let criterion = |negated, test, wanted| Self {
            negated,
            test,
            wanted,
            format,
        };
        let text = match value {
            Value::Number(number) | Value::Shown(number, _) => {
                return criterion(false, Test::Equal, Wanted::Number(*number));
            }
            Value::Bool(value) => return criterion(false, Test::Equal, Wanted::Bool(*value)),
            Value::Error(error) => return criterion(false, Test::Equal, Wanted::Error(*error)),
            // An empty cell as a condition stands for 0.
            Value::Empty => return criterion(false, Test::Equal, Wanted::Number(0.0)),
            Value::Text(text) => text,
        };
        let (rest, negated, test) = [
            ("<>", true, Test::Equal),
            ("<=", false, Test::LessOrEqual),
            (">=", false, Test::GreaterOrEqual),
            ("<", false, Test::Less),
            (">", false, Test::Greater),
            ("=", false, Test::Equal),
        ]
        .into_iter()
        .find_map(|(sign, negated, test)| Some((text.strip_prefix(sign)?, negated, test)))
        .unwrap_or((text, false, Test::Equal));
        let wanted = if rest.is_empty() {
            Wanted::Nothing {
                texts: text.is_empty(),
            }
        } else {
            match number::read_plain(rest, format) {
                Value::Number(number) | Value::Shown(number, _) => Wanted::Number(number),
                Value::Bool(value) => Wanted::Bool(value),
                Value::Error(error) => Wanted::Error(error),
                _ => Wanted::Text(small(rest).collect(), Pattern::new(rest)),
            }
        };
        criterion(negated, test, wanted)
    }

    fn holds(&self, value: &Value) -> bool {
        self.positive(value) != self.negated
    }

    fn positive(&self, value: &Value) -> bool {
        use std::cmp::Ordering::{Equal, Greater, Less};
        let order = match (&self.wanted, value) {
            (Wanted::Number(wanted), Value::Number(number) | Value::Shown(number, _)) => {
                number::round15(*number).partial_cmp(&number::round15(*wanted))
            }
            // A number written as text is still that number to `=`.
            (Wanted::Number(wanted), Value::Text(text)) if self.test == Test::Equal => {
                let number = number::read_number(text.trim(), self.format);
                return number.and_then(|value| value.as_number()) == Some(*wanted);
            }
            (Wanted::Bool(wanted), Value::Bool(value)) => Some(value.cmp(wanted)),
            (Wanted::Error(wanted), Value::Error(error)) => return error == wanted,
            (Wanted::Text(wanted, pattern), Value::Text(text)) => {
                if self.test == Test::Equal {
                    return pattern.matches(text);
                }
                Some(small(text).cmp(wanted.chars()))
            }
            (Wanted::Nothing { texts }, value) => {
                return self.test == Test::Equal
                    && match value {
                        Value::Empty => true,
                        Value::Text(text) => *texts && text.is_empty(),
                        _ => false,
                    };
            }
            _ => None,
        };
        match self.test {
            Test::Equal => order == Some(Equal),
            Test::Less => order == Some(Less),
            Test::LessOrEqual => matches!(order, Some(Less | Equal)),
            Test::Greater => order == Some(Greater),
            Test::GreaterOrEqual => matches!(order, Some(Greater | Equal)),
        }
    }
}

/// What is made of the values whose conditions hold.
#[derive(Clone, Copy)]
enum Make {
    Count,
    Sum,
    Average,
    Least,
    Most,
}

/// `values` where every range's cell meets its condition.
fn select(
    at: &Evaluation<'_>,
    make: Make,
    values: Option<&Array>,
    ranges: &[Rc<Array>],
    conditions: &[Value],
) -> Outcome<Value> {
    let criteria: Vec<Criterion<'_>> = conditions
        .iter()
        .map(|condition| Criterion::new(condition, at.format()))
        .collect();
    let first = &ranges[0];
    let met = |of: &dyn Fn(&Array) -> Value| {
        ranges
            .iter()
            .zip(&criteria)
            .all(|(range, criterion)| criterion.holds(&of(range)))
    };
    let mut count = 0u64;
    let mut numbers = Vec::new();
    let mut looks = Looks::default();
    for row in 0..first.height() {
        for column in 0..first.width() {
            let holds = ranges
                .iter()
                .zip(&criteria)
                .all(|(range, criterion)| criterion.holds(range.get(row, column)));
            if !holds {
                continue;
            }
            count += 1;
            match values.map(|values| values.get(row, column)) {
                Some(Value::Error(error)) => return Err(*error),
                Some(value) => {
                    if let Some(number) = value.as_number() {
                        numbers.push(number);
                        looks.add(value.show());
                    }
                }
                None => {}
            }
        }
    }
    if let Make::Count = make {
        // The empty cells past the table count where empty ones do.
        if first.left_out() > 0 && met(&|range| range.rest().clone()) {
            count += first.left_out();
        }
        return Ok(Value::Number(count as f64));
    }
    crate::stats::made(
        match make {
            Make::Average => crate::stats::mean(&numbers)?,
            Make::Least => numbers.into_iter().reduce(f64::min).unwrap_or(0.0),
            Make::Most => numbers.into_iter().reduce(f64::max).unwrap_or(0.0),
            _ => numbers.iter().sum(),
        },
        match (make, looks.shared()) {
            (Make::Sum, Some(Show::Date(_) | Show::DateTime(_))) => None,
            (_, show) => show,
        },
    )
}

/// The functions that take a range and a condition by turns.
fn pairs(
    at: &Evaluation<'_>,
    make: Make,
    values: Option<Rc<Array>>,
    args: &[Expr],
) -> Outcome<Operand> {
    if args.is_empty() || !args.len().is_multiple_of(2) {
        return Err(ErrorKind::Value);
    }
    let mut ranges = Vec::new();
    let mut conditions = Vec::new();
    for [range, condition] in args.as_chunks::<2>().0 {
        ranges.push(at.array(at.eval(range)?));
        conditions.push(at.eval(condition)?);
    }
    let size = |array: &Array| (array.rows, array.columns);
    let same = size(values.as_ref().unwrap_or(&ranges[0]));
    if ranges.iter().any(|range| size(range) != same) {
        return Err(ErrorKind::Value);
    }
    Ok(at.lift(conditions, &|conditions| {
        select(at, make, values.as_deref(), &ranges, conditions)
    }))
}

/// `SUMIF` and `AVERAGEIF`: the values last, and from the range itself when
/// they are left out.
fn one(at: &Evaluation<'_>, make: Make, args: &[Expr]) -> Outcome<Operand> {
    let looked = at.eval(&args[0])?;
    let values = match args.get(2) {
        None => None,
        Some(arg) => Some(match (at.eval(arg)?, &looked) {
            (Operand::Range(values), Operand::Range(looked)) => {
                Operand::Range(values.sized_as(*looked))
            }
            (values, _) => values,
        }),
    };
    let looked = at.array(looked);
    let values = values.map_or_else(|| looked.clone(), |values| at.array(values));
    if (values.rows, values.columns) != (looked.rows, looked.columns) {
        return Err(ErrorKind::Value);
    }
    let condition = at.eval(&args[1])?;
    Ok(at.lift(vec![condition], &|condition| {
        select(
            at,
            make,
            Some(&values),
            std::slice::from_ref(&looked),
            condition,
        )
    }))
}

pub(crate) fn sumif(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    one(at, Make::Sum, args)
}

pub(crate) fn averageif(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    one(at, Make::Average, args)
}

pub(crate) fn countif(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    pairs(at, Make::Count, None, args)
}

fn of_values(at: &Evaluation<'_>, make: Make, args: &[Expr]) -> Outcome<Operand> {
    let values = at.array(at.eval(&args[0])?);
    pairs(at, make, Some(values), &args[1..])
}

pub(crate) fn sumifs(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    of_values(at, Make::Sum, args)
}

pub(crate) fn averageifs(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    of_values(at, Make::Average, args)
}

pub(crate) fn minifs(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    of_values(at, Make::Least, args)
}

pub(crate) fn maxifs(at: &Evaluation<'_>, args: &[Expr]) -> Outcome<Operand> {
    of_values(at, Make::Most, args)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wildcards_stand_for_letters() {
        for (pattern, text, matches) in [
            ("a*", "Apple", true),
            ("*e", "apple", true),
            ("a?ple", "apple", true),
            ("a?ple", "aple", false),
            ("*pp*", "apple", true),
            ("~*", "*", true),
            ("~*", "a", false),
            ("what~?", "What?", true),
            ("", "", true),
            ("*", "", true),
            ("?", "", false),
            ("a*b*c", "a--b--b--c", true),
        ] {
            assert_eq!(
                Pattern::new(pattern).matches(text),
                matches,
                "{pattern} {text}"
            );
        }
        assert_eq!(Pattern::new("p?e").find("Apple pie", 0), Some(2));
        assert_eq!(Pattern::new("P").find("Apple pie", 3), Some(6));
        assert_eq!(Pattern::new("x").find("Apple", 0), None);
    }

    /// Many stars take time in proportion to the text, not a power of it.
    #[test]
    fn many_wildcards_stay_quick() {
        let text = "a".repeat(5_000);
        assert!(!Pattern::new(&("a*".repeat(60) + "b")).matches(&text));
    }
}
