//! Bases over the vault: the notes this client may read, evaluated by
//! [`pkm_retrieval::bases`], the same evaluator the web app runs in
//! WebAssembly.

use std::ffi::OsStr;
use std::io::{self, Read};
use std::path::{Component, Path};
use std::time::{SystemTime, UNIX_EPOCH};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, OpenOptions};
use pkm_retrieval::bases::{Base, CachedNote, QueryResult, RowRef};
use pkm_retrieval::graph::{Graph, GraphNote, GraphOptions};
use pkm_retrieval::similar::{SimilarNote, SimilarOptions, SimilarPair};

use crate::note_cache::ParsedNote;
use crate::search::visit_files;
use crate::{Vault, VaultError, load_note};

/// Largest `.base` file read, in bytes.
const MAX_BASE_BYTES: u64 = 1 << 20;

fn millis(time: io::Result<SystemTime>, offset_ms: i64) -> Option<i64> {
    let time = time.ok()?;
    let since = time.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(since.as_millis())
        .ok()
        .map(|ms| ms + offset_ms)
}

fn is_note(name: &str) -> bool {
    Path::new(name)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

/// Files directly in the configured templates folder are shapes, not
/// objects: a template must not appear as a row in a Bases view or as a task.
pub(crate) fn is_template_file(path: &str, templates_folder: &str) -> bool {
    let folder = templates_folder.trim().trim_matches('/');
    if folder.is_empty() {
        return false;
    }
    let Some((parent, _)) = path.rsplit_once('/') else {
        return false;
    };
    parent.eq_ignore_ascii_case(folder)
}

/// Facts collected for one note during the walk: the cached parse plus
/// the live file facts the evaluator row reads.
struct NoteFact {
    path: String,
    parsed: std::sync::Arc<ParsedNote>,
    size: u64,
    mtime_ms: Option<i64>,
    ctime_ms: Option<i64>,
}

/// What the caller knows better than the vault about a base.
#[derive(Debug, Clone, Default)]
pub struct BaseSource {
    /// The base's text, instead of the file's.
    pub source: Option<String>,
    /// The note the base is embedded in, which `this` refers to.
    pub this: Option<String>,
}

impl Vault {
    /// Evaluates view `view` of the base at `base_path` (a vault-relative
    /// `.base` file), or of the automatic base when `None`, over every file
    /// this client may read (other files than notes with file facts only). `now_ms` is the current time since the epoch
    /// and `utc_offset_minutes` the local offset, so `today()` and file
    /// times use the caller's wall clock.
    pub fn query_base(
        &self,
        base_path: Option<&str>,
        view: usize,
        now_ms: i64,
        utc_offset_minutes: i32,
    ) -> Result<QueryResult, VaultError> {
        self.query_base_as(
            base_path,
            &BaseSource::default(),
            view,
            now_ms,
            utc_offset_minutes,
        )
    }

    /// [`Self::query_base`] with the base's text or its `this` given by the
    /// caller. Nothing is written: a view changed in a read-only vault, or
    /// one that is not saved yet, is evaluated from its text.
    pub fn query_base_as(
        &self,
        base_path: Option<&str>,
        given: &BaseSource,
        view: usize,
        now_ms: i64,
        utc_offset_minutes: i32,
    ) -> Result<QueryResult, VaultError> {
        let offset_ms = i64::from(utc_offset_minutes) * 60_000;
        let templates_folder = Some(self.templates_folder());
        let source = match &given.source {
            Some(source) => Some(source.clone()),
            None => base_path.map(|path| self.read_base(path)).transpose()?,
        };
        let this = given.this.as_deref().or(base_path);
        // Notes borrow their parsed data from the stamp-keyed parse cache;
        // other files contribute file facts only (empty derived data, as
        // their empty text parsed to before). The walk only collects
        // facts and Arcs; rows borrowing from them are built after it, so
        // no borrow escapes the walk closure.
        let empty_properties = serde_json::Map::new();
        let mut note_facts: Vec<NoteFact> = Vec::new();
        let mut file_facts: Vec<(String, u64, Option<i64>, Option<i64>)> = Vec::new();
        let mut visited: Vec<String> = Vec::new();
        self.read_ahead("bases", |_, note| {
            note.properties();
            note.tags();
        })?;
        visit_files(
            &self.root,
            "",
            &self.access,
            false,
            &mut |directory, name, path| {
                if templates_folder
                    .as_deref()
                    .is_some_and(|folder| is_template_file(path, folder))
                {
                    return Ok(());
                }
                if !is_note(name) {
                    // Other files are rows too, with file facts only.
                    let metadata = match directory.symlink_metadata(name) {
                        Ok(metadata) if metadata.is_file() => metadata,
                        Ok(_) => return Ok(()),
                        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
                        Err(error) => return Err(error.into()),
                    };
                    file_facts.push((
                        path.to_owned(),
                        metadata.len(),
                        millis(metadata.modified().map(|t| t.into_std()), offset_ms),
                        millis(metadata.created().map(|t| t.into_std()), offset_ms),
                    ));
                    return Ok(());
                }
                // Notes come through the parse cache (source and stamp);
                // file facts still come from the live file, so a same-size
                // edit shows fresh times.
                let Some(parsed) = self.cached_note(directory, OsStr::new(name), path)? else {
                    return Ok(());
                };
                visited.push(path.to_owned());
                let metadata = directory.symlink_metadata(name)?;
                note_facts.push(NoteFact {
                    path: path.to_owned(),
                    parsed,
                    size: metadata.len(),
                    mtime_ms: millis(metadata.modified().map(|t| t.into_std()), offset_ms),
                    ctime_ms: millis(metadata.created().map(|t| t.into_std()), offset_ms),
                });
                Ok(())
            },
        )?;
        self.evict_note_cache(&visited)?;
        let cached: Vec<CachedNote<'_>> = note_facts
            .iter()
            .map(|fact| {
                fact.parsed
                    .cached_bases_note(&fact.path, fact.size, fact.mtime_ms, fact.ctime_ms)
            })
            .collect();
        let mut rows: Vec<RowRef<'_>> = cached.iter().map(RowRef::from_cached).collect();
        for (path, size, mtime_ms, ctime_ms) in &file_facts {
            rows.push(RowRef::from_cached(&CachedNote {
                path,
                size: *size,
                mtime_ms: *mtime_ms,
                ctime_ms: *ctime_ms,
                properties: &empty_properties,
                tags: &[],
                links: &[],
                embeds: &[],
            }));
        }
        let base = match source {
            Some(source) => {
                let base = Base::parse(&source).map_err(VaultError::InvalidBase)?;
                match this {
                    Some(path) => base.with_path(path),
                    None => base,
                }
            }
            None => Base::automatic_from_rows(&rows),
        };
        Ok(base.query_with_rows(view, &rows, now_ms + offset_ms))
    }

    /// Materialises automatic view `view` as a new `.base` file at `path`
    /// (which must not exist) and writes it, returning its receipt. The
    /// source is the automatic base's own view definition, so the
    /// definition editor's byte patches apply to it unchanged. A path that
    /// is not a `.base` path, or a view that does not exist, errors in words.
    pub fn create_automatic_base(
        &self,
        path: &str,
        view: usize,
    ) -> Result<crate::NoteReceipt, VaultError> {
        let path = &self.new_base_path(path)?;
        // Materialise over the same rows the automatic query evaluates:
        // cached notes plus file facts for the rest.
        let empty_properties: serde_json::Map<String, serde_json::Value> = serde_json::Map::new();
        let mut note_facts: Vec<NoteFact> = Vec::new();
        let mut file_facts: Vec<(String, u64, Option<i64>, Option<i64>)> = Vec::new();
        let mut visited: Vec<String> = Vec::new();
        self.read_ahead("bases", |_, note| {
            note.properties();
            note.tags();
        })?;
        visit_files(
            &self.root,
            "",
            &self.access,
            false,
            &mut |directory, name, path| {
                if !is_note(name) {
                    let metadata = match directory.symlink_metadata(name) {
                        Ok(metadata) if metadata.is_file() => metadata,
                        Ok(_) => return Ok(()),
                        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
                        Err(error) => return Err(error.into()),
                    };
                    file_facts.push((
                        path.to_owned(),
                        metadata.len(),
                        millis(metadata.modified().map(|t| t.into_std()), 0),
                        millis(metadata.created().map(|t| t.into_std()), 0),
                    ));
                    return Ok(());
                }
                let Some(parsed) = self.cached_note(directory, OsStr::new(name), path)? else {
                    return Ok(());
                };
                visited.push(path.to_owned());
                let metadata = directory.symlink_metadata(name)?;
                note_facts.push(NoteFact {
                    path: path.to_owned(),
                    parsed,
                    size: metadata.len(),
                    mtime_ms: millis(metadata.modified().map(|t| t.into_std()), 0),
                    ctime_ms: millis(metadata.created().map(|t| t.into_std()), 0),
                });
                Ok(())
            },
        )?;
        self.evict_note_cache(&visited)?;
        let cached: Vec<CachedNote<'_>> = note_facts
            .iter()
            .map(|fact| {
                fact.parsed
                    .cached_bases_note(&fact.path, fact.size, fact.mtime_ms, fact.ctime_ms)
            })
            .collect();
        let mut rows: Vec<RowRef<'_>> = cached.iter().map(RowRef::from_cached).collect();
        for (path, size, mtime_ms, ctime_ms) in &file_facts {
            rows.push(RowRef::from_cached(&CachedNote {
                path,
                size: *size,
                mtime_ms: *mtime_ms,
                ctime_ms: *ctime_ms,
                properties: &empty_properties,
                tags: &[],
                links: &[],
                embeds: &[],
            }));
        }
        let base = Base::automatic_from_rows(&rows);
        let source = base.automatic_view_source(view).ok_or_else(|| {
            VaultError::InvalidBase("this automatic base has no such view".into())
        })?;
        self.write_new_base(path, &source)
    }

    /// Writes `source` as a new `.base` file at `path`, which must not
    /// exist. Text that is not a base is refused in words.
    pub fn create_base_from(
        &self,
        path: &str,
        source: &str,
    ) -> Result<crate::NoteReceipt, VaultError> {
        Base::parse(source).map_err(VaultError::InvalidBase)?;
        self.new_base_path(path)?;
        let path = self.place_new_file(path)?;
        self.write_new_base(&path, source)
    }

    /// Where a new base goes, or why `path` cannot be one.
    fn new_base_path(&self, path: &str) -> Result<String, VaultError> {
        if !path.to_ascii_lowercase().ends_with(".base")
            || path
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == ".." || part.starts_with('.'))
        {
            return Err(VaultError::InvalidBase(
                "a base file is a vault path ending in .base, outside hidden folders".into(),
            ));
        }
        Ok(self.notebook_kind()?.file_path(path, None).to_string())
    }

    fn write_new_base(&self, path: &str, source: &str) -> Result<crate::NoteReceipt, VaultError> {
        let bytes = source.as_bytes();
        match self.create_base(path, bytes) {
            crate::BaseOutcome::Created { path, revision } => {
                Ok(crate::NoteReceipt { path, revision })
            }
            crate::BaseOutcome::Unchanged { .. } => Err(VaultError::InvalidBase(format!(
                "{path} is already in this vault."
            ))),
            crate::BaseOutcome::Modified { .. } => Err(VaultError::InvalidBase(format!(
                "{path} already exists; the automatic view was not written over it."
            ))),
            crate::BaseOutcome::Failed { message, .. } => Err(VaultError::InvalidBase(format!(
                "The base file could not be saved. {message}"
            ))),
        }
    }

    /// The note graph from explicit links over every note this client may
    /// read (see [`pkm_retrieval::graph`]).
    pub fn graph(&self, options: &GraphOptions) -> Result<Graph, VaultError> {
        let mut notes = Vec::new();
        crate::search::visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, path| {
                match load_note(directory, OsStr::new(name)) {
                    Ok((note, _)) => notes.push(GraphNote {
                        path: path.to_owned(),
                        text: note.source().to_owned(),
                    }),
                    Err(VaultError::NotRegularFile) => {}
                    Err(VaultError::Io(error))
                        if matches!(
                            error.kind(),
                            io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                        ) => {}
                    Err(error) => return Err(error),
                }
                Ok(())
            },
        )?;
        Ok(pkm_retrieval::graph::build(&notes, options))
    }

    /// The top similar pairs over every note this client may read
    /// (see [`pkm_retrieval::similar`]): by meaning once a model has read
    /// them, else by their words. Read-only: nothing is written.
    pub fn similar_pairs(&self, options: &SimilarOptions) -> Result<Vec<SimilarPair>, VaultError> {
        if let Some(pairs) = self.near_pairs(options) {
            return Ok(pairs);
        }
        let mut notes = Vec::new();
        crate::search::visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, path| {
                match load_note(directory, OsStr::new(name)) {
                    Ok((note, _)) => notes.push(SimilarNote {
                        path: path.to_owned(),
                        text: note.source().to_owned(),
                    }),
                    Err(VaultError::NotRegularFile) => {}
                    Err(VaultError::Io(error))
                        if matches!(
                            error.kind(),
                            io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                        ) => {}
                    Err(error) => return Err(error),
                }
                Ok(())
            },
        )?;
        Ok(pkm_retrieval::similar::similar_pairs(&notes, options))
    }

    /// The raw text and revision of a `.base` file the client may read, as
    /// a batch `move` of the base expects it. A base is never written as a
    /// note.
    pub fn read_base_source(&self, path: &str) -> Result<pkm_core::Note, VaultError> {
        self.read_base(path).map(pkm_core::Note::from_source)
    }

    /// Reads a `.base` file the client may read, without following links.
    fn read_base(&self, path: &str) -> Result<String, VaultError> {
        // A hidden folder or file is no part of the vault, whichever
        // separator the path is written with.
        if path.split(['/', '\\']).any(|part| part.starts_with('.')) {
            return Err(VaultError::InvalidNotePath);
        }
        let path = Path::new(path);
        self.check_read(path)?;
        let mut components = path.components();
        let Some(Component::Normal(name)) = components.next_back() else {
            return Err(VaultError::InvalidNotePath);
        };
        if !Path::new(name)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("base"))
        {
            return Err(VaultError::InvalidBase(
                "A base is a file ending in .base.".into(),
            ));
        }
        let mut directory: Dir = self.root.try_clone()?;
        for component in components {
            let Component::Normal(folder) = component else {
                return Err(VaultError::InvalidNotePath);
            };
            directory = directory.open_dir_nofollow(folder)?;
        }
        if !directory.symlink_metadata(name)?.is_file() {
            return Err(VaultError::NotRegularFile);
        }
        let file = directory.open_with(
            name,
            OpenOptions::new().read(true).follow(FollowSymlinks::No),
        )?;
        let mut source = String::new();
        file.take(MAX_BASE_BYTES + 1).read_to_string(&mut source)?;
        if source.len() as u64 > MAX_BASE_BYTES {
            return Err(VaultError::InvalidBase(
                "The base file is larger than 1 MiB.".into(),
            ));
        }
        Ok(source)
    }
}
