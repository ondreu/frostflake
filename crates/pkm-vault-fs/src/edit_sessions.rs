//! Writes `updated` with the first save of an editing session, for objects
//! whose type keeps it (see `pkm_objects::dates`). Only edits made by the
//! user, or for them, pass here: sync, imports, link updates after a move and
//! schema changes write through their own paths and leave the time alone.

use std::{
    collections::HashMap,
    ops::Range,
    sync::Mutex,
    time::{Duration, Instant},
};

use pkm_objects::{ObjectType, dates, schema::ByteSplice};
use serde_json::Value;

use crate::{Vault, VaultError, objects::MAX_BYTES};

/// A pause this long ends an editing session.
const QUIET: Duration = Duration::from_secs(30 * 60);

struct Session {
    last_save: Instant,
    /// The time this session wrote; `None` when the type keeps none.
    stamped: Option<String>,
}

/// The editing sessions of one open vault, by note path.
#[derive(Default)]
pub(crate) struct EditSessions(Mutex<Sessions>);

#[derive(Default)]
struct Sessions {
    open: HashMap<String, Session>,
    /// When those that ended were last let go of: a change of many notes asks
    /// for each of them, and must not walk through all of them every time.
    looked: Option<Instant>,
}

impl EditSessions {
    /// Runs `act` on the live sessions. A poisoned lock only costs a stamp.
    fn with<T: Default>(&self, act: impl FnOnce(&mut HashMap<String, Session>) -> T) -> T {
        self.0.lock().map_or_else(
            |_| T::default(),
            |mut sessions| {
                if sessions.looked.is_none_or(|at| at.elapsed() > QUIET / 30) {
                    sessions.looked = Some(Instant::now());
                    sessions
                        .open
                        .retain(|_, session| session.last_save.elapsed() < QUIET);
                }
                act(&mut sessions.open)
            },
        )
    }

    /// A save landed: the session goes on, with the time it wrote.
    pub(crate) fn saved(&self, path: &str, stamped: Option<String>) {
        self.with(|sessions| {
            if sessions
                .get(path)
                .is_some_and(|session| session.last_save.elapsed() >= QUIET)
            {
                sessions.remove(path);
            }
            let session = sessions.entry(path.to_owned()).or_insert(Session {
                last_save: Instant::now(),
                stamped: None,
            });
            session.last_save = Instant::now();
            if stamped.is_some() {
                session.stamped = stamped;
            }
        });
    }

    /// A note or a folder of notes has another path now.
    pub(crate) fn moved(&self, from: &str, to: &str) {
        self.with(|sessions| {
            let paths: Vec<String> = sessions.keys().cloned().collect();
            for path in paths {
                if let Some(rest) = path.strip_prefix(from)
                    && (rest.is_empty() || rest.starts_with('/'))
                    && let Some(session) = sessions.remove(&path)
                {
                    sessions.insert(format!("{to}{rest}"), session);
                }
            }
        });
    }

    pub(crate) fn clear(&self) {
        self.with(HashMap::clear);
    }
}

/// An edit with `updated` folded in.
pub(crate) struct StampedEdit {
    pub range: Range<usize>,
    pub replacement: String,
    /// The `updated` it wrote, when it did.
    pub time: Option<String>,
    /// Where the time went in the text as the edit left it, and how far it
    /// moves what follows.
    pub moves: (usize, isize),
}

pub(crate) fn moved_by(stamp: Option<(usize, isize)>, byte: usize) -> usize {
    match stamp {
        Some((at, by)) if byte >= at => byte.saturating_add_signed(by),
        _ => byte,
    }
}

/// The moment of a resolved `now` as notes hold it: seconds and an offset,
/// without fractions or a zone name.
pub(crate) fn note_time(now: &str) -> Result<String, VaultError> {
    let pieces = jiff::fmt::temporal::Pieces::parse(now)
        .map_err(|error| VaultError::Io(std::io::Error::other(error)))?;
    let time = pieces.time().unwrap_or_default();
    let offset = pieces
        .to_numeric_offset()
        .unwrap_or(jiff::tz::Offset::UTC)
        .seconds();
    let sign = if offset < 0 { '-' } else { '+' };
    let minutes = offset.abs() / 60;
    Ok(format!(
        "{}T{:02}:{:02}:{:02}{sign}{:02}:{:02}",
        pieces.date(),
        time.hour(),
        time.minute(),
        time.second(),
        minutes / 60,
        minutes % 60
    ))
}

impl Vault {
    /// Ends every editing session, as closing the app does.
    pub fn end_edit_sessions(&self) {
        self.edit_sessions.clear();
    }

    /// The definition of `type_name` when the app keeps a date for it. Reads
    /// the templates folder only, and its own configuration whatever folders
    /// a client is limited to.
    pub(crate) fn type_with_dates(&self, type_name: &str) -> Option<ObjectType> {
        let folder = self.templates_folder();
        let directory = if folder.is_empty() {
            self.root.try_clone().ok()?
        } else {
            self.folder_directory(&folder, false).ok()?
        };
        let prefix = if folder.is_empty() {
            String::new()
        } else {
            format!("{folder}/")
        };
        let mut names: Vec<String> = directory
            .entries()
            .ok()?
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| !name.starts_with('.') && name.to_lowercase().ends_with(".md"))
            .collect();
        names.sort();
        let registry = self.property_types().unwrap_or_default();
        names.into_iter().find_map(|name| {
            let path = format!("{prefix}{name}");
            let bytes = self.read_vault_file(&path, MAX_BYTES).ok()??;
            dates::dated_type(&path, std::str::from_utf8(&bytes).ok()?, type_name, |key| {
                registry.get(key).and_then(Value::as_str).map(str::to_owned)
            })
        })
    }

    /// Fills `created` and `updated` of a note the user is making, when its
    /// type keeps them and it has no value yet.
    pub fn with_new_dates(&self, source: String, now: &str) -> Result<String, VaultError> {
        let Some(kind) =
            dates::type_of(&source).and_then(|type_name| self.type_with_dates(&type_name))
        else {
            return Ok(source);
        };
        Ok(dates::fill_new(&source, &kind, &note_time(now)?))
    }

    /// The day the note at `path` is about, when the vault keeps it as a daily
    /// note. A name without a digit is never one, so most notes ask nothing.
    pub(crate) fn day_of_note(&self, path: &str, source: &str) -> Option<String> {
        if !path.bytes().any(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let rules = self.rules_or_none().ok()?;
        let config = |path: &str| {
            let bytes = self.read_vault_file(path, 64 * 1024).ok()??;
            String::from_utf8(bytes).ok()
        };
        let daily_notes = config(pkm_core::conventions::DAILY_NOTES);
        let periodic_notes = config(pkm_core::conventions::PERIODIC_NOTES);
        pkm_rules::DailyPlace {
            rule: rules.daily.as_ref(),
            daily_notes: daily_notes.as_deref(),
            periodic_notes: periodic_notes.as_deref(),
        }
        .day(path, source)
    }

    /// The edit as it is written: with the time folded in when this is the
    /// first save of a session on an object whose type keeps `updated`.
    pub(crate) fn stamp_edit(
        &self,
        path: &str,
        before: &str,
        range: &Range<usize>,
        replacement: &str,
    ) -> Option<StampedEdit> {
        self.stamp_edit_as(
            path,
            before,
            range,
            replacement,
            &self.templates_folder(),
            &|name| self.type_with_dates(name),
        )
    }

    /// [`Vault::stamp_edit`] for one of many notes: `kind_of` is
    /// [`Vault::type_with_dates`], which reads the templates each time.
    pub(crate) fn stamp_edit_as(
        &self,
        path: &str,
        before: &str,
        range: &Range<usize>,
        replacement: &str,
        folder: &str,
        kind_of: &(dyn Fn(&str) -> Option<ObjectType> + Sync),
    ) -> Option<StampedEdit> {
        if !path.to_lowercase().ends_with(".md") || before.get(range.clone())? == replacement {
            return None;
        }
        // A definition carries the same properties, but it is no object.
        if path
            .rsplit_once('/')
            .map_or(folder.is_empty(), |(parent, _)| parent == folder)
            && dates::is_template(before)
        {
            return None;
        }
        let live = self.edit_sessions.with(|sessions| {
            sessions
                .get(path)
                .filter(|session| session.last_save.elapsed() < QUIET)
                .map(|session| session.stamped.clone())
        });
        match live {
            Some(None) => return None,
            Some(Some(stamped)) if dates::still_stamped(before, &stamped) => return None,
            _ => {}
        }
        let patch = ByteSplice {
            start_byte: range.start,
            end_byte: range.end,
            replacement: replacement.to_owned(),
        };
        let after = dates::apply(before, std::slice::from_ref(&patch));
        let kind = dates::type_of(&after).and_then(|name| kind_of(&name));
        let day = self.day_of_note(path, &after);
        if kind.is_none() && day.is_none() {
            return None;
        }
        let time = note_time(&crate::typed::resolve_now(None, None).ok()?).ok()?;
        let splice = pkm_rules::plan_saved(before, &after, kind.as_ref(), day.as_deref(), &time)?;
        let saved = dates::apply(&after, std::slice::from_ref(&splice));
        let time = (dates::updated_of(&saved).as_ref() == Some(&time)).then_some(time);
        let moves = (
            splice.end_byte,
            splice.replacement.len() as isize - (splice.end_byte - splice.start_byte) as isize,
        );
        let patches = dates::with_splice(before, &[patch], splice);
        let (first, last) = (patches.first()?, patches.last()?);
        let range = first.start_byte..last.end_byte;
        // One replacement over the span of both changes.
        let kept = before.len() - range.end;
        let text = dates::apply(before, &patches);
        Some(StampedEdit {
            replacement: text[range.start..text.len() - kept].to_owned(),
            range,
            time,
            moves,
        })
    }
}
