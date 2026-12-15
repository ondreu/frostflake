//! Slice-2 conformance filters. Written in Rust from the pinned fixture data;
//! none of this ships in the template WASM (the test crate owns the registry).

use pkm_knap::{Diagnostic, Kind, Registry, Value};

fn invalid(name: &str, warnings: &mut Vec<Diagnostic>) {
    warnings
        .push(Diagnostic::new(Kind::InvalidInput, "invalid filter input", 0, 0).with_filter(name));
}

fn arg(args: &[Value], index: usize) -> String {
    args.get(index).map_or_else(String::new, Value::text)
}

fn number(args: &[Value], index: usize, default: f64) -> f64 {
    args.get(index).and_then(Value::as_f64).unwrap_or(default)
}

fn quote(text: &str) -> String {
    let mut out = String::from("\"");
    for character in text.chars() {
        match character {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

fn json(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        Value::Bool(boolean) => boolean.to_string(),
        Value::Number(number) => number.clone(),
        Value::Str(text) => quote(text),
        Value::Array(items) => {
            format!("[{}]", items.iter().map(json).collect::<Vec<_>>().join(","))
        }
        Value::Object(entries) => format!(
            "{{{}}}",
            entries
                .iter()
                .map(|(key, value)| format!("{}:{}", quote(key), json(value)))
                .collect::<Vec<_>>()
                .join(",")
        ),
    }
}

fn str_value(value: String) -> Option<Value> {
    Some(Value::Str(value))
}

fn array_value(items: Vec<String>) -> Option<Value> {
    Some(Value::Str(json(&Value::Array(
        items.into_iter().map(Value::Str).collect(),
    ))))
}

fn fixed(value: f64, decimals: usize) -> String {
    format!("{:.*}", decimals, value)
}

fn plain_number(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        value.to_string()
    }
}

fn kebab(text: &str) -> String {
    let mut out = String::new();
    let mut dashed = false;
    for character in text.chars() {
        if character.is_alphanumeric() {
            out.push(character.to_ascii_lowercase());
            dashed = false;
        } else if !dashed && !out.is_empty() {
            out.push('-');
            dashed = true;
        }
    }
    out.trim_matches('-').to_owned()
}

fn encode_component(text: &str) -> String {
    let mut out = String::new();
    for byte in text.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn decode_uri(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = &text[index + 1..index + 3];
            if let Ok(byte) = u8::from_str_radix(hex, 16) {
                out.push(byte);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = year - i64::from(month <= 2);
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = year - era * 400;
    let mp = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    year += i64::from(month <= 2);
    (year, month, day)
}

fn weekday(days: i64) -> i64 {
    (days + 3).rem_euclid(7) + 1
}

fn parse_date(text: &str, input_format: Option<&str>) -> Option<(i64, i64, i64, i64, i64, i64)> {
    let (date, time) = text.split_once('T').unwrap_or((text, ""));
    let parts: Vec<&str> = match input_format {
        Some(format) => {
            let segments = date
                .split(|character: char| !character.is_ascii_alphanumeric())
                .collect::<Vec<_>>();
            let mut values = vec!["", "", ""];
            for (token, slot) in [("YYYY", 0usize), ("MM", 1), ("DD", 2)] {
                if let Some(index) = format.find(token) {
                    let position = format[..index]
                        .chars()
                        .filter(|character| !character.is_ascii_alphanumeric())
                        .count();
                    values[slot] = *segments.get(position)?;
                }
            }
            values
        }
        None => date.split('-').collect(),
    };
    if parts.len() != 3 {
        return None;
    }
    let year = parts[0].parse::<i64>().ok()?;
    let month = parts[1].parse::<i64>().ok()?;
    let day = parts[2].parse::<i64>().ok()?;
    let time_parts: Vec<&str> = time.split(':').collect();
    let hour = time_parts
        .first()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let minute = time_parts
        .get(1)
        .and_then(|value| value.parse().ok())
        .unwrap_or(0);
    let second = time_parts
        .get(2)
        .and_then(|value| value.parse::<f64>().ok())
        .map(|value| value as i64)
        .unwrap_or(0);
    Some((year, month, day, hour, minute, second))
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

fn format_date_parts(date: (i64, i64, i64, i64, i64, i64), format: &str) -> String {
    let (year, month, day, _, _, _) = date;
    let days = days_from_civil(year, month, day);
    let iso_weekday = weekday(days);
    let thursday = days + 4 - iso_weekday;
    let (iso_year, _, _) = civil_from_days(thursday);
    let january_fourth = days_from_civil(iso_year, 1, 4);
    let week_one = january_fourth + 4 - weekday(january_fourth);
    let week = (thursday - week_one) / 7 + 1;
    let month_name = MONTHS
        .get((month - 1) as usize)
        .copied()
        .unwrap_or_default();
    let tokens = [
        ("MMMM", month_name.to_owned()),
        ("MMM", month_name.chars().take(3).collect()),
        ("GGGG", iso_year.to_string()),
        ("YYYY", format!("{year:04}")),
        ("WW", format!("{week:02}")),
        ("MM", format!("{month:02}")),
        ("DD", format!("{day:02}")),
        ("D", day.to_string()),
    ];
    let mut output = String::new();
    let mut rest = format;
    while !rest.is_empty() {
        if let Some((literal, tail)) = rest.strip_prefix('[').and_then(|part| part.split_once(']'))
        {
            output.push_str(literal);
            rest = tail;
            continue;
        }
        if let Some((token, value)) = tokens.iter().find(|(token, _)| rest.starts_with(token)) {
            output.push_str(value);
            rest = &rest[token.len()..];
        } else {
            let character = rest.chars().next().unwrap();
            output.push(character);
            rest = &rest[character.len_utf8()..];
        }
    }
    output
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn modify_date(input: &str, instruction: &str) -> Option<(i64, i64, i64, i64, i64, i64)> {
    let (year, month, day, hour, minute, second) = parse_date(input, None)?;
    let bytes = instruction.as_bytes();
    let sign = match bytes.first() {
        Some(b'+') => 1,
        Some(b'-') => -1,
        _ => return None,
    };
    let split = instruction
        .find(char::is_alphabetic)
        .unwrap_or(instruction.len());
    let amount = instruction[1..split].trim().parse::<i64>().ok()?;
    let unit = instruction[split..].trim().to_ascii_lowercase();
    match unit.as_str() {
        "year" | "years" => {
            let total = year * 12 + month - 1 + sign * amount * 12;
            let year = total.div_euclid(12);
            let month = total.rem_euclid(12) + 1;
            let day = day.min(days_in_month(year, month));
            Some((year, month, day, hour, minute, second))
        }
        "month" | "months" => {
            let total = year * 12 + month - 1 + sign * amount;
            let year = total.div_euclid(12);
            let month = total.rem_euclid(12) + 1;
            let day = day.min(days_in_month(year, month));
            Some((year, month, day, hour, minute, second))
        }
        "day" | "days" => {
            let mut days = days_from_civil(year, month, day) + sign * amount;
            if hour != 0 || minute != 0 || second != 0 {
                days += (hour * 3600 + minute * 60 + second).div_euclid(86_400);
            }
            let (year, month, day) = civil_from_days(days);
            Some((year, month, day, hour, minute, second))
        }
        "hour" | "hours" => {
            let minutes = hour * 60 + minute + sign * amount * 60;
            let offset = minutes.div_euclid(1440);
            let remainder = minutes.rem_euclid(1440);
            let (year, month, day) = civil_from_days(days_from_civil(year, month, day) + offset);
            Some((year, month, day, remainder / 60, remainder % 60, second))
        }
        "minute" | "minutes" => {
            let minutes = hour * 60 + minute + sign * amount;
            let offset = minutes.div_euclid(1440);
            let remainder = minutes.rem_euclid(1440);
            let (year, month, day) = civil_from_days(days_from_civil(year, month, day) + offset);
            Some((year, month, day, remainder / 60, remainder % 60, second))
        }
        _ => None,
    }
}

fn duration_seconds(input: &str) -> Option<i64> {
    if let Ok(seconds) = input.parse::<i64>() {
        return Some(seconds);
    }
    let bytes = input.as_bytes();
    let mut total = 0i64;
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index].is_ascii_digit() {
            let start = index;
            while index < bytes.len() && bytes[index].is_ascii_digit() {
                index += 1;
            }
            let amount = input[start..index].parse::<i64>().ok()?;
            let unit = *bytes.get(index)?;
            total += match unit.to_ascii_lowercase() {
                b'd' => amount * 86_400,
                b'h' => amount * 3600,
                b'm' => amount * 60,
                b's' => amount,
                _ => return None,
            };
            index += 1;
        } else {
            index += 1;
        }
    }
    Some(total)
}

fn format_duration(seconds: i64, format: &str) -> String {
    let hours = seconds / 3600;
    let minutes = if format.contains('H') {
        (seconds % 3600) / 60
    } else {
        seconds / 60
    };
    let rest = seconds % 60;
    format
        .replace("HH", &format!("{hours:02}"))
        .replace("H", &hours.to_string())
        .replace("mm", &format!("{minutes:02}"))
        .replace("ss", &format!("{rest:02}"))
}

fn group_number(value: f64, decimals: usize, separator: &str, decimal: &str) -> String {
    let rounded = (value * 10f64.powi(decimals as i32)).round() / 10f64.powi(decimals as i32);
    let rendered = fixed(rounded.abs(), decimals);
    let (integer, fraction) = rendered.split_once('.').unwrap_or((&rendered, ""));
    let mut grouped = String::new();
    for (index, character) in integer.chars().enumerate() {
        if index > 0 && (integer.len() - index) % 3 == 0 {
            grouped.push_str(separator);
        }
        grouped.push(character);
    }
    if decimals == 0 {
        format!("{}{grouped}", if rounded < 0.0 { "-" } else { "" })
    } else {
        format!(
            "{}{grouped}{decimal}{fraction}",
            if rounded < 0.0 { "-" } else { "" }
        )
    }
}

fn nested_get(value: &Value, path: &str) -> Value {
    let mut current = value.clone();
    for part in path.split('.') {
        current = match current.get(part) {
            Some(next) => next.clone(),
            None => return Value::Null,
        };
    }
    current
}

fn matches_pattern(character: char, pattern: &str, insensitive: bool) -> bool {
    let mut found = false;
    let chars = pattern.chars().collect::<Vec<_>>();
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '['
            && let Some(end) = chars[index + 1..].iter().position(|c| *c == ']')
        {
            {
                let set = &chars[index + 1..index + 1 + end];
                if set.contains(&character)
                    || (insensitive
                        && set.contains(&character.to_ascii_uppercase())
                        && character.is_ascii())
                {
                    found = true;
                }
                index += end + 2;
                continue;
            }
        }
        let candidate = chars[index];
        if candidate == character || (insensitive && candidate.eq_ignore_ascii_case(&character)) {
            found = true;
        }
        index += 1;
    }
    found
}

fn find_match(text: &str, pattern: &str, insensitive: bool) -> Option<(usize, usize)> {
    let character_class = pattern
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'));
    for (start, _) in text.char_indices() {
        let candidate = &text[start..];
        if let Some(set) = character_class {
            let character = candidate.chars().next()?;
            if matches_pattern(character, set, insensitive) {
                return Some((start, character.len_utf8()));
            }
        } else {
            let mut length = 0;
            let mut matched = true;
            for (index, expected) in pattern.chars().enumerate() {
                match candidate.chars().nth(index) {
                    Some(character)
                        if expected == character
                            || (insensitive && expected.eq_ignore_ascii_case(&character)) =>
                    {
                        length += character.len_utf8();
                    }
                    _ => {
                        matched = false;
                        break;
                    }
                }
            }
            if matched {
                return Some((start, length));
            }
        }
    }
    None
}

fn regex_replace(text: &str, expression: &str, replacement: &str) -> Option<String> {
    let pattern = expression.strip_prefix('/')?;
    let end = pattern.rfind('/')?;
    let source = &pattern[..end];
    let flags = &pattern[end + 1..];
    if source.starts_with('[') && !source.contains(']') {
        return None;
    }
    let insensitive = flags.contains('i');
    let all = flags.contains('g');
    let mut output = String::new();
    let mut rest = text;
    let mut changed = false;
    while let Some((start, length)) = find_match(rest, source, insensitive) {
        output.push_str(&rest[..start]);
        output.push_str(replacement);
        rest = &rest[start + length..];
        changed = true;
        if !all {
            break;
        }
    }
    output.push_str(rest);
    Some(if changed { output } else { text.to_owned() })
}

/// Registers every filter the conformance fixtures need. Test-local: the
/// product registry in `pkm-template` stays deliberately small.
pub fn register(registry: &mut Registry) {
    registry.register("date", |input, args, warnings| {
        let format = args
            .first()
            .map_or_else(|| "YYYY-MM-DD".to_owned(), Value::text);
        let input_format = args.get(1).map(Value::text);
        let Some(date) = parse_date(&input.text(), input_format.as_deref()) else {
            invalid("date", warnings);
            return Some(input.clone());
        };
        str_value(format_date_parts(date, &format))
    });
    registry.register("date_modify", |input, args, warnings| {
        let instruction = arg(args, 0);
        match modify_date(&input.text(), &instruction) {
            Some(date) => str_value(format_date_parts(date, "YYYY-MM-DD")),
            None => {
                invalid("date_modify", warnings);
                Some(input.clone())
            }
        }
    });
    registry.register("duration", |input, args, warnings| {
        let format = args.first().map_or_else(|| "mm:ss".to_owned(), Value::text);
        match duration_seconds(&input.text()) {
            Some(seconds) => str_value(format_duration(seconds, &format)),
            None => {
                invalid("duration", warnings);
                Some(input.clone())
            }
        }
    });
    registry.register("encode_uri", |input, _args, _warnings| {
        str_value(encode_component(&input.text()))
    });
    registry.register("decode_uri", |input, _args, _warnings| {
        str_value(decode_uri(&input.text()))
    });
    registry.register("unescape", |input, _args, _warnings| {
        let text = input.text();
        let mut output = String::new();
        let mut chars = text.chars();
        while let Some(character) = chars.next() {
            if character == '\\' {
                match chars.next() {
                    Some('n') => output.push('\n'),
                    Some('t') => output.push('\t'),
                    Some('r') => output.push('\r'),
                    Some('"') => output.push('"'),
                    Some('\'') => output.push('\''),
                    Some('\\') => output.push('\\'),
                    Some(other) => {
                        output.push('\\');
                        output.push(other);
                    }
                    None => output.push('\\'),
                }
            } else {
                output.push(character);
            }
        }
        str_value(output)
    });
    registry.register("truncate", |input, args, _warnings| {
        let limit = number(args, 0, 50.0) as usize;
        let suffix = args.get(1).map_or_else(|| "…".to_owned(), Value::text);
        let text = input.text();
        if text.chars().count() <= limit {
            return Some(input.clone());
        }
        let kept = limit.saturating_sub(suffix.chars().count());
        str_value(format!(
            "{}{suffix}",
            text.chars().take(kept).collect::<String>()
        ))
    });
    registry.register("truncatewords", |input, args, _warnings| {
        let limit = number(args, 0, 15.0) as usize;
        let suffix = args.get(1).map_or_else(|| "…".to_owned(), Value::text);
        let text = input.text();
        let words = text.split_whitespace().collect::<Vec<_>>();
        if words.len() <= limit {
            return Some(input.clone());
        }
        str_value(format!("{}{suffix}", words[..limit].join(" ")))
    });
    registry.register("calc", |input, args, warnings| {
        let Some(left) = input.as_f64() else {
            invalid("calc", warnings);
            return Some(input.clone());
        };
        let instruction = arg(args, 0);
        let result = if let Some(power) = instruction.strip_prefix("**") {
            left.powf(power.parse::<f64>().unwrap_or(f64::NAN))
        } else {
            let right = instruction[1..].parse::<f64>().unwrap_or(f64::NAN);
            match instruction.chars().next() {
                Some('+') => left + right,
                Some('-') => left - right,
                Some('*') => left * right,
                Some('/') => left / right,
                Some('%') => left % right,
                _ => f64::NAN,
            }
        };
        if result.is_nan() {
            invalid("calc", warnings);
            Some(input.clone())
        } else {
            str_value(plain_number(result))
        }
    });
    registry.register("round", |input, args, warnings| {
        let Some(value) = input.as_f64() else {
            invalid("round", warnings);
            return Some(input.clone());
        };
        let decimals = number(args, 0, 0.0) as usize;
        Some(Value::Number(fixed(value, decimals)))
    });
    registry.register("number_format", |input, args, _warnings| {
        let decimals = number(args, 0, 0.0) as usize;
        let decimal = args.get(1).map_or_else(|| ".".to_owned(), Value::text);
        let separator = args.get(2).map_or_else(|| ",".to_owned(), Value::text);
        let format = |value: &Value| {
            group_number(
                value.as_f64().unwrap_or(0.0),
                decimals,
                &separator,
                &decimal,
            )
        };
        match input {
            Value::Array(items) => array_value(items.iter().map(format).collect()),
            Value::Object(entries) => str_value(format!(
                "{{{}}}",
                entries
                    .iter()
                    .map(|(key, value)| format!("{}:{}", quote(key), quote(&format(value))))
                    .collect::<Vec<_>>()
                    .join(",")
            )),
            other => str_value(format(other)),
        }
    });
    registry.register("sum", |input, args, _warnings| {
        let property = arg(args, 0);
        let values = match input {
            Value::Array(items) => items.as_slice(),
            _ => &[][..],
        };
        let total: f64 = values
            .iter()
            .map(|value| {
                if property.is_empty() {
                    value.clone()
                } else {
                    nested_get(value, &property)
                }
            })
            .filter_map(|value| value.as_f64())
            .sum();
        str_value(plain_number(total))
    });
    registry.register("reverse", |input, _args, _warnings| match input {
        Value::Array(items) => {
            str_value(json(&Value::Array(items.iter().rev().cloned().collect())))
        }
        Value::Object(entries) => str_value(json(&Value::Object(
            entries.iter().rev().cloned().collect(),
        ))),
        Value::Str(text) => str_value(text.chars().rev().collect()),
        other => Some(other.clone()),
    });
    registry.register("sort", |input, args, _warnings| {
        let Value::Array(items) = input else {
            return Some(input.clone());
        };
        let option = arg(args, 0);
        let mut sorted = items.clone();
        sorted.sort_by(|left, right| {
            let (left, right) = if option.is_empty() || option == "asc" {
                (left.clone(), right.clone())
            } else if option == "desc" {
                (right.clone(), left.clone())
            } else {
                (nested_get(left, &option), nested_get(right, &option))
            };
            match (left.as_f64(), right.as_f64()) {
                (Some(a), Some(b)) => a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal),
                _ => left.text().cmp(&right.text()),
            }
        });
        str_value(json(&Value::Array(sorted)))
    });
    registry.register("slice", |input, args, _warnings| {
        let length = match input {
            Value::Array(items) => items.len() as i64,
            Value::Str(text) => text.chars().count() as i64,
            _ => 0,
        };
        let normalize = |index: i64| {
            if index < 0 {
                (length + index).max(0)
            } else {
                index.min(length)
            }
        };
        let start = normalize(number(args, 0, 0.0) as i64);
        let end = if args.len() > 1 {
            normalize(number(args, 1, length as f64) as i64)
        } else {
            length
        };
        let range = start as usize..end.max(start) as usize;
        match input {
            Value::Array(items) => str_value(json(&Value::Array(items[range].to_vec()))),
            Value::Str(text) => str_value(
                text.chars()
                    .skip(range.start)
                    .take(range.end - range.start)
                    .collect(),
            ),
            other => Some(other.clone()),
        }
    });
    registry.register("split", |input, args, _warnings| {
        let text = input.text();
        let items = match args.first() {
            Some(separator) => text
                .split(&separator.text())
                .map(str::to_owned)
                .collect::<Vec<_>>(),
            None => text.chars().map(|c| c.to_string()).collect(),
        };
        array_value(items)
    });
    registry.register("unique", |input, _args, _warnings| match input {
        Value::Array(items) => {
            let mut result = Vec::new();
            for item in items {
                if !result.iter().any(|seen: &Value| seen == item) {
                    result.push(item.clone());
                }
            }
            str_value(json(&Value::Array(result)))
        }
        Value::Object(entries) => {
            let mut last = std::collections::BTreeMap::new();
            for (index, (_, value)) in entries.iter().enumerate() {
                last.insert(json(value), index);
            }
            str_value(json(&Value::Object(
                entries
                    .iter()
                    .enumerate()
                    .filter(|(index, (_, value))| last[&json(value)] == *index)
                    .map(|(_, entry)| entry.clone())
                    .collect(),
            )))
        }
        other => Some(other.clone()),
    });
    registry.register("compact", |input, _args, _warnings| match input {
        Value::Array(items) => str_value(json(&Value::Array(
            items
                .iter()
                .filter(|item| {
                    !matches!(item, Value::Null)
                        && !matches!(item, Value::Str(text) if text.is_empty())
                })
                .cloned()
                .collect(),
        ))),
        Value::Object(entries) => str_value(json(&Value::Object(
            entries
                .iter()
                .filter(|(_, value)| {
                    !matches!(value, Value::Null)
                        && !matches!(value, Value::Str(text) if text.is_empty())
                })
                .cloned()
                .collect(),
        ))),
        other => Some(other.clone()),
    });
    registry.register("merge", |input, args, _warnings| {
        let Value::Array(items) = input else {
            return Some(input.clone());
        };
        let mut result = items.clone();
        result.extend(args.iter().cloned());
        str_value(json(&Value::Array(result)))
    });
    registry.register("nth", |input, args, _warnings| {
        let Value::Array(items) = input else {
            return Some(input.clone());
        };
        let mut raw_positions = Vec::new();
        let mut group = 1usize;
        for argument in args {
            match argument {
                Value::Array(pair) if pair.len() == 2 => {
                    raw_positions.push(pair[0].text());
                    group = pair[1].as_f64().unwrap_or(1.0) as usize;
                }
                other => raw_positions.push(other.text()),
            }
        }
        let mut positions = raw_positions
            .iter()
            .flat_map(|text| text.split(','))
            .filter_map(|part| {
                if let Some(digits) = part.strip_suffix('n') {
                    group = digits.parse().unwrap_or(1);
                }
                part.chars()
                    .take_while(char::is_ascii_digit)
                    .collect::<String>()
                    .parse::<usize>()
                    .ok()
            })
            .collect::<Vec<_>>();
        positions.dedup();
        let group = group.max(1);
        let selected = items
            .iter()
            .enumerate()
            .filter(|(index, _)| positions.contains(&(index % group + 1)))
            .map(|(_, value)| value.clone())
            .collect();
        str_value(json(&Value::Array(selected)))
    });
    registry.register("object", |input, args, _warnings| {
        let Value::Object(entries) = input else {
            return Some(input.clone());
        };
        match arg(args, 0).as_str() {
            "keys" => array_value(entries.iter().map(|(key, _)| key.clone()).collect()),
            "values" => str_value(json(&Value::Array(
                entries.iter().map(|(_, value)| value.clone()).collect(),
            ))),
            "array" => str_value(json(&Value::Array(
                entries
                    .iter()
                    .map(|(key, value)| Value::Array(vec![Value::Str(key.clone()), value.clone()]))
                    .collect(),
            ))),
            _ => Some(input.clone()),
        }
    });
    registry.register("parse_json", |input, _args, warnings| {
        let text = input.text();
        match serde_json::from_str::<serde_json::Value>(&text) {
            Ok(value) => Some(from_json(&value)),
            Err(_) => {
                invalid("parse_json", warnings);
                Some(input.clone())
            }
        }
    });
    registry.register("template", |input, args, _warnings| {
        let pattern = arg(args, 0);
        let render = |value: &Value| {
            let mut output = pattern.clone();
            if let Value::Object(entries) = value {
                for (key, entry) in entries {
                    output = output.replace(&format!("${{{key}}}"), &entry.text());
                }
            } else {
                output = output.replace("${str}", &value.text());
            }
            output
        };
        match input {
            Value::Object(_) => str_value(render(input)),
            Value::Array(items) => {
                str_value(items.iter().map(render).collect::<Vec<_>>().join("\n\n"))
            }
            other => str_value(render(other)),
        }
    });
    registry.register("where", |input, args, _warnings| {
        let Value::Array(items) = input else {
            return Some(input.clone());
        };
        let (Some(property), Some(expected)) = (args.first(), args.get(1)) else {
            return Some(input.clone());
        };
        let path = property.text();
        let selected = items
            .iter()
            .filter(|item| &nested_get(item, &path) == expected)
            .cloned()
            .collect();
        Some(Value::Array(selected))
    });
    registry.register("map", |input, args, _warnings| {
        let Value::Array(items) = input else {
            return Some(input.clone());
        };
        let path = arg(args, 0);
        Some(Value::Array(
            items.iter().map(|item| nested_get(item, &path)).collect(),
        ))
    });
    register_markdown(registry);
    register_html(registry);
    registry.register("replace", |input, args, warnings| {
        let text = input.text();
        let mut output = text.clone();
        let mut flat = Vec::new();
        for argument in args {
            match argument {
                Value::Array(pair) if pair.len() == 2 => flat.extend(pair.iter().cloned()),
                other => flat.push(other.clone()),
            }
        }
        for pair in flat.chunks(2) {
            if pair.len() < 2 {
                continue;
            }
            let from = pair[0].text();
            let to = pair[1].text();
            if from.starts_with('/') {
                match regex_replace(&output, &from, &to) {
                    Some(replaced) => output = replaced,
                    None => invalid("replace", warnings),
                }
            } else if !from.is_empty() {
                output = output.replace(&from, &to);
            }
        }
        str_value(output)
    });
}

fn from_json(value: &serde_json::Value) -> Value {
    match value {
        serde_json::Value::Null => Value::Null,
        serde_json::Value::Bool(boolean) => Value::Bool(*boolean),
        serde_json::Value::Number(number) => Value::Number(number.to_string()),
        serde_json::Value::String(text) => Value::Str(text.clone()),
        serde_json::Value::Array(items) => Value::Array(items.iter().map(from_json).collect()),
        serde_json::Value::Object(entries) => Value::Object(
            entries
                .iter()
                .map(|(key, value)| (key.clone(), from_json(value)))
                .collect(),
        ),
    }
}

fn register_markdown(registry: &mut Registry) {
    for level in 1..=6 {
        let name = format!("h{level}");
        registry.register(name, move |input, _args, _warnings| {
            str_value(format!("{} {}", "#".repeat(level), input.text()))
        });
    }
    registry.register("bold", |input, args, _warnings| {
        let marker = if arg(args, 0) == "_" { "__" } else { "**" };
        str_value(format!("{marker}{}{marker}", input.text()))
    });
    registry.register("italic", |input, args, _warnings| {
        let marker = if arg(args, 0) == "_" { "_" } else { "*" };
        str_value(format!("{marker}{}{marker}", input.text()))
    });
    registry.register("strike", |input, _args, _warnings| {
        str_value(format!("~~{}~~", input.text()))
    });
    registry.register("highlight", |input, args, _warnings| {
        let color = match arg(args, 0).as_str() {
            "blue" => "🔵",
            "red" => "🔴",
            "green" => "🟢",
            "yellow" => "🟡",
            _ => "",
        };
        str_value(format!("=={color}{}==", input.text()))
    });
    registry.register("code", |input, args, _warnings| {
        let language = arg(args, 0);
        str_value(if language.is_empty() {
            format!("`{}`", input.text())
        } else {
            format!("```{language}\n{}\n```", input.text())
        })
    });
    registry.register("code_block", |input, args, _warnings| {
        str_value(format!("```{}\n{}\n```", arg(args, 0), input.text()))
    });
    registry.register("math", |input, _args, _warnings| {
        str_value(format!("${}$", input.text()))
    });
    registry.register("math_block", |input, _args, _warnings| {
        str_value(format!("$$\n{}\n$$", input.text()))
    });
    registry.register("comment", |input, _args, _warnings| {
        str_value(format!("%%{}%%", input.text()))
    });
    registry.register("escape_md", |input, _args, _warnings| {
        let mut output = String::new();
        for character in input.text().chars() {
            if "#*_{}[]()+-.!|>\\".contains(character) {
                output.push('\\');
            }
            output.push(character);
        }
        str_value(output)
    });
    registry.register("hard_break", |input, _args, _warnings| {
        let text = input.text();
        let lines = text.split('\n').collect::<Vec<_>>();
        str_value(
            lines
                .iter()
                .enumerate()
                .map(|(index, line)| {
                    if !line.is_empty() && lines.get(index + 1).is_some_and(|next| !next.is_empty())
                    {
                        format!("{line}  ")
                    } else {
                        (*line).to_owned()
                    }
                })
                .collect::<Vec<_>>()
                .join("\n"),
        )
    });
    registry.register("hr", |input, args, _warnings| {
        let text = input.text();
        str_value(if arg(args, 0) == "before" {
            format!("---\n\n{text}")
        } else {
            format!("{text}\n\n---")
        })
    });
    registry.register("blockquote", |input, _args, _warnings| {
        str_value(
            input
                .text()
                .lines()
                .map(|line| format!("> {line}"))
                .collect::<Vec<_>>()
                .join("\n"),
        )
    });
    registry.register("callout", |input, args, _warnings| {
        let kind = arg(args, 0);
        let title = arg(args, 1);
        let collapsed = args.get(2).is_some_and(Value::truthy);
        str_value(format!(
            "> [!{kind}]{} {}\n> {}",
            if collapsed { "-" } else { "" },
            title,
            input.text().replace('\n', "\n> ")
        ))
    });
    registry.register("list", |input, args, _warnings| {
        let style = arg(args, 0);
        let Value::Array(items) = input else {
            return Some(input.clone());
        };
        str_value(
            items
                .iter()
                .enumerate()
                .map(|(index, item)| match style.as_str() {
                    "task" => format!("- [ ] {}", item.text()),
                    "numbered" => format!("{}. {}", index + 1, item.text()),
                    "numbered-task" => format!("{}. [ ] {}", index + 1, item.text()),
                    _ => format!("- {}", item.text()),
                })
                .collect::<Vec<_>>()
                .join("\n"),
        )
    });
    registry.register("table", |input, args, _warnings| {
        str_value(table(input, args, false))
    });
    registry.register("table_pretty", |input, args, _warnings| {
        str_value(table(input, args, true))
    });
    registry.register("link", |input, args, _warnings| {
        let label = arg(args, 0);
        let link = |url: &str, text: &str| format!("[{text}]({url})");
        match input {
            Value::Array(items) => str_value(
                items
                    .iter()
                    .map(|item| link(&item.text(), &label))
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            Value::Object(entries) => str_value(
                entries
                    .iter()
                    .map(|(url, text)| link(url, &text.text()))
                    .collect::<Vec<_>>()
                    .join("\n"),
            ),
            other => str_value(link(&other.text(), &label)),
        }
    });
    registry.register("image", |input, args, _warnings| {
        let label = arg(args, 0);
        let image = |url: &str, text: &str| format!("![{text}]({url})");
        match input {
            Value::Array(items) => array_value(
                items
                    .iter()
                    .map(|item| image(&item.text(), &label))
                    .collect(),
            ),
            Value::Object(entries) => array_value(
                entries
                    .iter()
                    .map(|(url, text)| image(url, &text.text()))
                    .collect(),
            ),
            other => str_value(image(&other.text(), &label)),
        }
    });
    registry.register("embed", |input, args, _warnings| {
        let alias = arg(args, 0);
        let embed = |target: &str| {
            if alias.is_empty() {
                format!("![[{target}]]")
            } else {
                format!("![[{target}|{alias}]]")
            }
        };
        match input {
            Value::Array(items) => {
                array_value(items.iter().map(|item| embed(&item.text())).collect())
            }
            Value::Object(entries) => array_value(
                entries
                    .iter()
                    .map(|(target, alias)| format!("![[{target}|{}]]", alias.text()))
                    .collect(),
            ),
            other => str_value(embed(&other.text())),
        }
    });
    registry.register("wikilink", |input, args, _warnings| {
        let alias = arg(args, 0);
        let wikilink = |target: &str, text: &str| {
            if text.is_empty() {
                format!("[[{target}]]")
            } else {
                format!("[[{target}|{text}]]")
            }
        };
        match input {
            Value::Array(items) => Some(Value::Array(
                items
                    .iter()
                    .map(|item| Value::Str(wikilink(&item.text(), "")))
                    .collect(),
            )),
            Value::Object(entries) => Some(Value::Array(
                entries
                    .iter()
                    .map(|(target, text)| Value::Str(wikilink(target, &text.text())))
                    .collect(),
            )),
            other => str_value(wikilink(&other.text(), &alias)),
        }
    });
    registry.register("fragment_link", |input, args, _warnings| {
        let argument = arg(args, 0);
        let (label, url) = if argument.starts_with("http") {
            ("link".to_owned(), argument)
        } else {
            argument
                .split_once(':')
                .map_or(("link".to_owned(), argument.clone()), |(label, url)| {
                    (label.to_owned(), url.to_owned())
                })
        };
        let fragment =
            |text: &str| format!("{text} [{label}]({url}#:~:text={})", encode_component(text));
        match input {
            Value::Array(items) => {
                array_value(items.iter().map(|item| fragment(&item.text())).collect())
            }
            other => str_value(fragment(&other.text())),
        }
    });
    registry.register("footnote", |input, _args, _warnings| match input {
        Value::Array(items) => str_value(
            items
                .iter()
                .enumerate()
                .map(|(index, item)| format!("[^{}]: {}", index + 1, item.text()))
                .collect::<Vec<_>>()
                .join("\n\n"),
        ),
        Value::Object(entries) => str_value(
            entries
                .iter()
                .map(|(key, value)| format!("[^{}]: {}", kebab(key), value.text()))
                .collect::<Vec<_>>()
                .join("\n\n"),
        ),
        other => str_value(format!("[^1]: {}", other.text())),
    });
}

fn table(input: &Value, args: &[Value], pretty: bool) -> String {
    let mut columns: Vec<String> = if args.is_empty() {
        Vec::new()
    } else {
        let mut values = Vec::new();
        for argument in args {
            match argument {
                Value::Array(items) => values.extend(items.iter().map(Value::text)),
                other => values.push(other.text()),
            }
        }
        values
    };
    let mut rows: Vec<Vec<String>> = Vec::new();
    match input {
        Value::Array(items) => {
            let scalars = items
                .iter()
                .all(|item| !matches!(item, Value::Object(_) | Value::Array(_)));
            if scalars && columns.len() > 1 {
                for chunk in items.chunks(columns.len()) {
                    rows.push(chunk.iter().map(Value::text).collect());
                }
            } else {
                for item in items {
                    match item {
                        Value::Object(entries) => {
                            if columns.is_empty() {
                                columns = entries.iter().map(|(key, _)| key.clone()).collect();
                            }
                            rows.push(
                                columns
                                    .iter()
                                    .map(|key| item.get(key).map_or_else(String::new, Value::text))
                                    .collect(),
                            );
                        }
                        Value::Array(cells) => {
                            rows.push(cells.iter().map(Value::text).collect());
                        }
                        other => {
                            rows.push(vec![other.text()]);
                        }
                    }
                }
            }
        }
        Value::Object(entries) => {
            if columns.is_empty() {
                columns = vec!["Key".to_owned(), "Value".to_owned()];
            }
            for (key, value) in entries {
                rows.push(vec![key.clone(), value.text()]);
            }
        }
        other => rows.push(vec![other.text()]),
    }
    if columns.is_empty() {
        columns.push("Value".to_owned());
    }
    let mut widths = columns.iter().map(String::len).collect::<Vec<_>>();
    for row in &rows {
        for (index, cell) in row.iter().enumerate() {
            if let Some(width) = widths.get_mut(index) {
                *width = (*width).max(cell.len());
            } else {
                widths.push(cell.len());
            }
        }
    }
    let render_row = |cells: &[String]| {
        format!(
            "| {} |",
            cells
                .iter()
                .enumerate()
                .map(|(index, cell)| if pretty {
                    format!("{cell:<width$}", width = widths[index])
                } else {
                    cell.clone()
                })
                .collect::<Vec<_>>()
                .join(" | ")
        )
    };
    let mut lines = vec![render_row(&columns)];
    lines.push(render_row(
        &widths
            .iter()
            .map(|width| {
                if pretty {
                    "-".repeat(*width)
                } else {
                    "-".to_owned()
                }
            })
            .collect::<Vec<_>>(),
    ));
    for row in rows {
        lines.push(render_row(&row));
    }
    lines.join("\n")
}

fn register_html(registry: &mut Registry) {
    registry.register("strip_tags", |input, args, _warnings| {
        let keep = args.first().map(Value::text).unwrap_or_default();
        let text = input.text();
        let mut output = String::new();
        let mut index = 0;
        let bytes = text.as_bytes();
        while index < bytes.len() {
            if bytes[index] == b'<'
                && let Some(end) = text[index..].find('>')
            {
                {
                    let tag = &text[index + 1..index + end];
                    let name = tag
                        .trim_start_matches('/')
                        .split_whitespace()
                        .next()
                        .unwrap_or("");
                    if !keep.is_empty() && name == keep {
                        output.push_str(&text[index..=index + end]);
                    }
                    index += end + 1;
                    continue;
                }
            }
            output.push(bytes[index] as char);
            index += 1;
        }
        str_value(output)
    });
    registry.register("remove_tags", |input, args, _warnings| {
        let mut output = input.text();
        let mut names = Vec::new();
        for argument in args {
            match argument {
                Value::Array(items) => names.extend(items.iter().map(Value::text)),
                other => names.push(other.text()),
            }
        }
        for name in names {
            output = output
                .replace(&format!("<{name}>"), "")
                .replace(&format!("</{name}>"), "");
        }
        str_value(output)
    });
    registry.register("replace_tags", |input, args, _warnings| {
        let mut output = input.text();
        let (from, to) = match args.first() {
            Some(Value::Array(pair)) if pair.len() == 2 => (pair[0].text(), pair[1].text()),
            _ => (arg(args, 0), arg(args, 1)),
        };
        output = output
            .replace(&format!("<{from}"), &format!("<{to}"))
            .replace(&format!("</{from}"), &format!("</{to}"));
        str_value(output)
    });
    registry.register("remove_attr", |input, args, _warnings| {
        let mut output = input.text();
        let mut names = Vec::new();
        for argument in args {
            match argument {
                Value::Array(items) => names.extend(items.iter().map(Value::text)),
                other => names.push(other.text()),
            }
        }
        for name in names {
            output = remove_attribute(&output, &name);
        }
        str_value(output)
    });
    registry.register("strip_attr", |input, args, _warnings| {
        let keep = arg(args, 0);
        let text = input.text();
        let mut output = String::new();
        let mut index = 0;
        while index < text.len() {
            if text[index..].starts_with('<')
                && let Some(end) = text[index..].find('>')
            {
                {
                    let tag = &text[index..=index + end];
                    output.push_str(&strip_attributes(tag, &keep));
                    index += end + 1;
                    continue;
                }
            }
            let character = text[index..].chars().next().unwrap();
            output.push(character);
            index += character.len_utf8();
        }
        str_value(output)
    });

    registry.register("strip_md", |input, _args, _warnings| {
        let text = input.text();
        let mut output = String::new();
        let mut chars = text.chars().peekable();
        while let Some(character) = chars.next() {
            if character == '[' {
                let mut label = String::new();
                while let Some(next) = chars.peek() {
                    if *next == ']' {
                        chars.next();
                        break;
                    }
                    label.push(*next);
                    chars.next();
                }
                if chars.peek() == Some(&'(') {
                    chars.next();
                    for next in chars.by_ref() {
                        if next == ')' {
                            break;
                        }
                    }
                }
                output.push_str(&label);
            } else if "#*>_~`".contains(character)
                || (character == '-' && output.ends_with('\n') && chars.peek() == Some(&' '))
            {
                if matches!(character, '#' | '>' | '-') && chars.peek() == Some(&' ') {
                    chars.next();
                }
                continue;
            } else {
                output.push(character);
            }
        }
        str_value(output)
    });
}

fn remove_attribute(text: &str, name: &str) -> String {
    let mut output = text.to_owned();
    let needle = format!(" {name}=");
    let mut search = 0;
    while let Some(found) = output[search..].find(&needle) {
        let start = search + found;
        let after = start + needle.len();
        let end = match output.as_bytes().get(after) {
            Some(quote @ (b'"' | b'\'')) => output[after + 1..]
                .find(*quote as char)
                .map(|offset| after + 2 + offset)
                .unwrap_or(output.len()),
            _ => output[after..]
                .find(|character: char| character.is_whitespace() || character == '>')
                .map(|offset| after + offset)
                .unwrap_or(output.len()),
        };
        output.replace_range(start..end, "");
        search = start;
    }
    output
}

fn strip_attributes(tag: &str, keep: &str) -> String {
    let bytes = tag.as_bytes();
    let mut index = 0;
    while index < bytes.len() && !bytes[index].is_ascii_whitespace() && bytes[index] != b'>' {
        index += 1;
    }
    let mut output = tag[..index].to_owned();
    while index < bytes.len() {
        let whitespace = index;
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= bytes.len() || bytes[index] == b'>' {
            output.push_str(&tag[whitespace..]);
            break;
        }
        let name_start = index;
        while index < bytes.len()
            && (bytes[index].is_ascii_alphanumeric() || matches!(bytes[index], b'-' | b'_' | b':'))
        {
            index += 1;
        }
        let name = &tag[name_start..index];
        let mut end = index;
        if bytes.get(index) == Some(&b'=') {
            index += 1;
            while bytes.get(index).is_some_and(u8::is_ascii_whitespace) {
                index += 1;
            }
            if let Some(quote @ (b'"' | b'\'')) = bytes.get(index) {
                index += 1;
                end = tag[index..]
                    .find(*quote as char)
                    .map(|offset| index + offset + 1)
                    .unwrap_or(tag.len());
                index = end;
            } else {
                while index < bytes.len()
                    && !bytes[index].is_ascii_whitespace()
                    && bytes[index] != b'>'
                {
                    index += 1;
                }
                end = index;
            }
        }
        if name == keep {
            output.push_str(&tag[whitespace..end]);
        }
    }
    output
}
