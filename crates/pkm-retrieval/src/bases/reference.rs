//! How a base was evaluated before its rows were packed and its views paged:
//! every row at once, straight down. Kept for tests, which hold the evaluator
//! against it.

use std::collections::{BTreeMap, HashMap};
use std::ops::Deref;

use serde_json::{Map, Value as Json};

use super::*;

pub(super) struct Reference<'a>(pub(super) &'a Base);

impl Deref for Reference<'_> {
    type Target = Base;

    fn deref(&self) -> &Base {
        self.0
    }
}

struct Slice<'a>(&'a [RowRef<'a>]);

impl Files for Slice<'_> {
    fn at(&self, path: &str, found: &mut dyn FnMut(&RowRef)) {
        if let Some(row) = self.0.iter().find(|row| row.path == path) {
            found(row);
        }
    }

    fn named(&self, target: &str, found: &mut dyn FnMut(&RowRef)) {
        let row = self
            .0
            .iter()
            .find(|row| row.path == target)
            .or_else(|| self.0.iter().find(|row| row.is_named_by(target)));
        if let Some(row) = row {
            found(row);
        }
    }

    fn linking_to(&self, row: &RowRef) -> Vec<String> {
        self.0
            .iter()
            .filter(|other| other.links.iter().any(|link| row.is_named_by(link)))
            .map(|other| other.path.to_owned())
            .collect()
    }
}

/// What `base` gives over `notes`, which are in the order the rows are in.
pub(super) fn query(base: &Base, view: usize, notes: &[NoteInput], now_ms: i64) -> QueryResult {
    let mut owned = ParsedRows::with_capacity(notes.len());
    let rows = RowRef::from_inputs(notes, &mut owned);
    Reference(base).query_with_rows(view, &rows, now_ms)
}

impl Reference<'_> {
    fn scope<'a>(
        &'a self,
        row: &'a RowRef<'a>,
        rows: &'a Slice<'a>,
        formulas: &'a Formulas,
        this: Option<&'a RowRef<'a>>,
        now_ms: i64,
    ) -> Scope<'a> {
        Scope {
            row,
            files: rows,
            this,
            formulas,
            now_ms,
            depth: 0,
            lambda: None,
            values: None,
        }
    }

    /// Evaluates view `view` over notes whose derived data is already
    /// parsed and cached (see [`CachedNote`]): no full-text clone and no
    /// per-query frontmatter/tags/links parse. Results are identical to
    /// [`Self::query`] over the same notes' texts.
    pub fn query_with_rows(&self, view: usize, rows: &[RowRef<'_>], now_ms: i64) -> QueryResult {
        let files = Slice(rows);
        let formulas: Formulas = self
            .formulas
            .iter()
            .map(|(name, source)| (name.clone(), Parser::parse(source)))
            .collect();
        let index = view.min(self.views.len().saturating_sub(1));
        let fallback = View::default();
        let view = self.views.get(index).unwrap_or(&fallback);
        let mut unsupported: Vec<String> =
            [self.unsupported.clone(), view.unsupported.clone()].concat();
        let mut note = |message: String| {
            if !unsupported.contains(&message) {
                unsupported.push(message);
            }
        };
        // The base file's row, for `this`: its facts when it is among the
        // rows, otherwise its path alone (empty text parses to no
        // properties/tags/links, as before).
        let empty_properties = Map::new();
        let this_row: Option<RowRef> =
            self.path
                .as_deref()
                .map(|path| match rows.iter().find(|row| row.path == path) {
                    Some(row) => row.clone(),
                    None => RowRef {
                        path,
                        size: 0,
                        mtime: None,
                        ctime: None,
                        properties: &empty_properties,
                        tags: &[],
                        links: &[],
                        embeds: &[],
                    },
                });
        let this = this_row.as_ref();
        let mut parsed: HashMap<String, Result<Expr, String>> = HashMap::new();
        let mut matches = |filter: &Filter, row: &RowRef, note: &mut dyn FnMut(String)| {
            fn check(
                filter: &Filter,
                scope: &Scope,
                parsed: &mut HashMap<String, Result<Expr, String>>,
                note: &mut dyn FnMut(String),
            ) -> bool {
                match filter {
                    Filter::And(items) => items.iter().all(|f| check(f, scope, parsed, note)),
                    Filter::Or(items) => items.iter().any(|f| check(f, scope, parsed, note)),
                    Filter::Not(items) => !items.iter().any(|f| check(f, scope, parsed, note)),
                    Filter::Expr(source) => {
                        let expr = parsed
                            .entry(source.clone())
                            .or_insert_with(|| Parser::parse(source));
                        match expr {
                            Ok(expr) => match scope.eval(expr) {
                                Ok(value) => value.truthy(),
                                Err(error) => {
                                    note(format!("filter {source}: {error}"));
                                    false
                                }
                            },
                            Err(error) => {
                                note(format!("filter {source}: {error}"));
                                false
                            }
                        }
                    }
                }
            }
            check(
                filter,
                &self.scope(row, &files, &formulas, this, now_ms),
                &mut parsed,
                note,
            )
        };
        let mut kept: Vec<&RowRef> = Vec::new();
        let mut covered: Vec<&RowRef> = Vec::new();
        for row in rows {
            let base_ok = self
                .filters
                .as_ref()
                .is_none_or(|filter| matches(filter, row, &mut note));
            if base_ok {
                covered.push(row);
            }
            if base_ok
                && view
                    .filters
                    .as_ref()
                    .is_none_or(|filter| matches(filter, row, &mut note))
            {
                kept.push(row);
            }
        }
        let order: Vec<String> = if view.order.is_empty() {
            vec!["file.name".into()]
        } else {
            view.order.clone()
        };
        let mut problems: Vec<(String, String)> = Vec::new();
        let mut value_of = |id: &str, row: &RowRef| -> Value {
            match self
                .scope(row, &files, &formulas, this, now_ms)
                .eval(&column_expr(id))
            {
                Ok(value) => value,
                Err(error) => {
                    if !problems.contains(&(id.to_owned(), error.clone())) {
                        problems.push((id.to_owned(), error));
                    }
                    Value::Null
                }
            }
        };
        // Sort by the view's keys, then by file name and path, so ties are
        // stable.
        let mut keyed: Vec<(Vec<Value>, Option<Value>, &RowRef)> = kept
            .into_iter()
            .map(|row| {
                let keys = view.sort.iter().map(|(id, _)| value_of(id, row)).collect();
                let group = view.group_by.as_ref().map(|(id, _)| value_of(id, row));
                (keys, group, row)
            })
            .collect();
        keyed.sort_by(|a, b| {
            for (index, (_, ascending)) in view.sort.iter().enumerate() {
                let order = sort_order(&a.0[index], &b.0[index]);
                let order = if *ascending || a.0[index].is_empty() || b.0[index].is_empty() {
                    order
                } else {
                    order.reverse()
                };
                if order.is_ne() {
                    return order;
                }
            }
            a.2.name()
                .to_lowercase()
                .cmp(&b.2.name().to_lowercase())
                .then_with(|| a.2.path.cmp(b.2.path))
        });
        let total = keyed.len();
        keyed.truncate(view.limit.unwrap_or(usize::MAX));
        let hidden_fields: Vec<&String> = [&view.date_field, &view.end_field, &view.cover_image]
            .into_iter()
            .flatten()
            .chain(view.group_by.iter().map(|(id, _)| id))
            .filter(|id| !order.contains(id))
            .collect();
        let mut shown: Vec<(Value, Vec<(ResultRow, &RowRef)>)> = Vec::new();
        for (_, group, row) in keyed {
            let cells = order.iter().map(|id| value_of(id, row).to_json()).collect();
            let result = ResultRow {
                path: row.path.to_string(),
                cells,
                fields: hidden_fields
                    .iter()
                    .map(|id| ((*id).clone(), value_of(id, row).to_json()))
                    .collect(),
            };
            let key = group.unwrap_or(Value::Null);
            let key = if key.is_empty() { Value::Null } else { key };
            for key in group_keys(&key) {
                match shown.iter_mut().find(|(k, _)| equal(k, key)) {
                    Some((_, rows))
                        if rows.last().is_some_and(|(_, last)| last.path == row.path) => {}
                    Some((_, rows)) => rows.push((result.clone(), row)),
                    None => shown.push((key.clone(), vec![(result.clone(), row)])),
                }
            }
        }
        if let Some((_, ascending)) = &view.group_by {
            shown.sort_by(|a, b| {
                let order = sort_order(&a.0, &b.0);
                if *ascending || a.0.is_empty() || b.0.is_empty() {
                    order
                } else {
                    order.reverse()
                }
            });
        }
        if view.group_by.is_some() {
            let same = |item: &Json, key: &Value| {
                let item = Value::from_json(item);
                (item.is_empty() && key.is_empty())
                    || equal(&item, key)
                    || (!key.is_empty() && item.text() == key.text())
            };
            if let Some(wanted) = &view.group_order {
                // Only the groups listed are shown, in that order; one that
                // has no notes is shown empty, as in Obsidian.
                let mut rest = std::mem::take(&mut shown);
                for item in wanted {
                    match rest.iter().position(|(key, _)| same(item, key)) {
                        Some(at) => shown.push(rest.remove(at)),
                        None if !shown.iter().any(|(key, _)| same(item, key)) => {
                            shown.push((Value::from_json(item), Vec::new()));
                        }
                        None => {}
                    }
                }
            } else if !view.board_order.is_empty() {
                let place = |key: &Value| {
                    view.board_order
                        .iter()
                        .position(|item| same(item, key))
                        .unwrap_or(usize::MAX)
                };
                shown.sort_by_key(|(key, _)| place(key));
            }
        }
        let mut summaries = Vec::new();
        // A note that stands in several groups counts once.
        let mut counted = std::collections::HashSet::new();
        let once: Vec<&RowRef> = shown
            .iter()
            .flat_map(|(_, rows)| rows)
            .filter_map(|(_, row)| counted.insert(&row.path).then_some(*row))
            .collect();
        for (column, name) in &view.summaries {
            let values: Vec<Value> = once.iter().map(|row| value_of(column, row)).collect();
            let value = match (self.summaries.get(name), rows.first()) {
                (Some(source), Some(row)) => {
                    let scope = Scope {
                        values: Some(&values),
                        ..self.scope(row, &files, &formulas, this, now_ms)
                    };
                    match Parser::parse(source).and_then(|expr| scope.eval(&expr)) {
                        Ok(value) => value,
                        Err(error) => {
                            note(format!("summary {name}: {error}"));
                            continue;
                        }
                    }
                }
                (Some(_), None) => Value::Null,
                (None, _) => match summary(name, &values) {
                    Some(value) => value,
                    None => {
                        note(format!("the summary {name}"));
                        continue;
                    }
                },
            };
            summaries.push(Summary {
                column: column.clone(),
                name: name.clone(),
                value: value.to_json(),
            });
        }
        for (id, error) in problems {
            note(format!("{id}: {error}"));
        }
        let json = |filter: &Option<Filter>| filter.as_ref().map_or(Json::Null, Filter::to_json);
        QueryResult {
            views: self
                .views
                .iter()
                .map(|view| ViewInfo {
                    name: view.name.clone(),
                    kind: view.kind.clone(),
                    layout: view.layout.clone(),
                })
                .collect(),
            view: index,
            group_by: view.group_by.as_ref().map(|(property, _)| property.clone()),
            columns: order
                .iter()
                .map(|id| Column {
                    id: id.clone(),
                    name: column_name(id, &self.display),
                })
                .collect(),
            groups: shown
                .into_iter()
                .map(|(key, rows)| Group {
                    key: key.to_json(),
                    rows: rows.into_iter().map(|(row, _)| row).collect(),
                })
                .collect(),
            summaries,
            total,
            unsupported,
            definition: Definition {
                base_filters: json(&self.filters),
                filters: json(&view.filters),
                sort: view.sort.clone(),
                limit: view.limit,
                group_by: view.group_by.as_ref().map(|(property, _)| property.clone()),
                group_ascending: view
                    .group_by
                    .as_ref()
                    .is_none_or(|(_, ascending)| *ascending),
                group_order: view.group_order.clone(),
                date_field: view.date_field.clone(),
                end_field: view.end_field.clone(),
                cover_image: view.cover_image.clone(),
                image_fit: view.image_fit.clone(),
                column_size: view.column_size.clone(),
                formulas: self.formulas.clone(),
                custom_summaries: self.summaries.keys().cloned().collect(),
            },
            properties: inventory(&covered, &self.display),
        }
    }
}

/// The properties of `rows`, most used first.
fn inventory(rows: &[&RowRef], display: &BTreeMap<String, String>) -> Vec<PropertyInfo> {
    #[derive(Default)]
    struct Seen<'a> {
        kinds: BTreeMap<&'static str, usize>,
        values: HashMap<&'a str, usize>,
    }
    let mut seen: HashMap<&str, Seen> = HashMap::new();
    for row in rows {
        for (name, value) in row.properties {
            if name == "frostflake" {
                continue;
            }
            let entry = seen.entry(name).or_default();
            if let Some(kind) = value_kind(name, value) {
                *entry.kinds.entry(kind).or_default() += 1;
            }
            let items = match value {
                Json::Array(items) => items.as_slice(),
                other => std::slice::from_ref(other),
            };
            for text in items.iter().filter_map(Json::as_str) {
                if !text.is_empty() && text.chars().count() <= MAX_CHOICE_CHARS {
                    *entry.values.entry(text).or_default() += 1;
                }
            }
        }
    }
    let mut found: Vec<PropertyInfo> = seen
        .into_iter()
        .map(|(name, seen)| {
            let kind = seen
                .kinds
                .iter()
                .max_by_key(|(_, count)| **count)
                .map_or("text", |(kind, _)| *kind);
            let mut values: Vec<(&str, usize)> =
                if matches!(kind, "text" | "list" | "tags" | "link") {
                    seen.values.into_iter().collect()
                } else {
                    Vec::new()
                };
            values.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            let id = format!("note.{name}");
            PropertyInfo {
                name: column_name(&id, display),
                id,
                kind,
                count: seen.kinds.values().sum(),
                distinct: values.len(),
                values: values
                    .into_iter()
                    .take(MAX_CHOICES)
                    .map(|(text, _)| text.to_owned())
                    .collect(),
            }
        })
        .collect();
    found.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.id.cmp(&b.id)));
    found
}

/// [`Self::automatic`] over rows whose derived data is already parsed.
pub(super) fn automatic(rows: &[RowRef<'_>]) -> Base {
    let columns = |rows: &[&RowRef]| {
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for row in rows {
            for key in row.properties.keys() {
                *counts.entry(key.as_str()).or_default() += 1;
            }
        }
        let mut keys: Vec<(&str, usize)> = counts.into_iter().collect();
        keys.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
        let mut order = vec!["file.name".to_owned()];
        order.extend(
            keys.into_iter()
                .filter(|(key, _)| *key != "type" && *key != "frostflake")
                .take(8)
                .map(|(key, _)| format!("note.{key}")),
        );
        order
    };
    let all: Vec<&RowRef> = rows.iter().collect();
    // The automatic base is of notes; a `.base` file sees every file.
    let mut base = Base {
        filters: Some(Filter::Expr("file.ext.lower() == \"md\"".into())),
        ..Base::default()
    };
    let mut all_view = View {
        kind: "table".into(),
        layout: "table".into(),
        name: "All notes".into(),
        order: columns(&all),
        sort: vec![("file.name".into(), true)],
        ..View::default()
    };
    let mut types: BTreeMap<String, Vec<&RowRef>> = BTreeMap::new();
    for row in rows {
        if let Some(Json::String(kind)) = row.properties.get("type")
            && !kind.trim().is_empty()
        {
            types.entry(kind.clone()).or_default().push(row);
        }
    }
    if !types.is_empty() {
        all_view.order.insert(1, "note.type".into());
    }
    base.views.push(all_view);
    for (kind, members) in types {
        base.views.push(View {
            kind: "table".into(),
            layout: "table".into(),
            filters: Some(Filter::Expr(format!(
                "type == {}",
                Json::String(kind.clone())
            ))),
            order: columns(&members),
            sort: vec![("file.name".into(), true)],
            name: kind,
            ..View::default()
        });
    }
    base
}

/// What kind of value a property holds, judged by one note.
fn value_kind(name: &str, value: &Json) -> Option<&'static str> {
    if matches!(name.to_ascii_lowercase().as_str(), "tags" | "tag") {
        return Some("tags");
    }
    Some(match value {
        Json::Null => return None,
        Json::Bool(_) => "checkbox",
        Json::Number(_) => "number",
        Json::Array(_) => "list",
        Json::Object(_) => return None,
        Json::String(text) if text.is_empty() => return None,
        Json::String(text) => match parse_date(text) {
            Some(Value::Date { time: true, .. }) => "datetime",
            Some(_) => "date",
            None if is_wikilink(text) => "link",
            None => "text",
        },
    })
}
