//! Bases over the vault: the notes this client may read, evaluated by
//! [`pkm_retrieval::bases`], the same evaluator the web app runs in
//! WebAssembly.

use std::ffi::OsStr;
use std::io::{self, Read};
use std::path::{Component, Path};

use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, OpenOptions};
use pkm_retrieval::bases::{
    Answer, Ask, Asked, Base, Moment, Only, Page, PageAsk, QueryResult, Refused, Rows,
};
use pkm_retrieval::graph::{Graph, GraphNote, GraphOptions};
use pkm_retrieval::similar::{SimilarNote, SimilarOptions, SimilarPair};

use crate::base_rows::Stop;
use crate::{Vault, VaultError, load_note};

/// Largest `.base` file read, in bytes.
const MAX_BASE_BYTES: u64 = 1 << 20;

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

/// The caller's clock: the time since the epoch, and how far its wall clock is ahead of UTC.
#[derive(Debug, Clone, Copy, Default)]
pub struct BaseClock {
    pub now_ms: i64,
    pub utc_offset_minutes: i32,
}

/// What the caller knows better than the vault about a base.
#[derive(Debug, Clone, Default)]
pub struct BaseSource {
    /// The base's text, instead of the file's.
    pub source: Option<String>,
    /// The note the base is embedded in, which `this` refers to.
    pub this: Option<String>,
}

/// How many notes of a large vault are compared with each other. The time
/// grows with their square.
const PAIRED: usize = 5_000;

impl Vault {
    /// Evaluates view `view` of the base at `base_path` (a vault-relative
    /// `.base` file), or of the automatic base when `None`, over every file
    /// this client may read (other files than notes with file facts only),
    /// and gives every row: for few files, or to write all of them out.
    /// `now_ms` is the current time since the epoch and `utc_offset_minutes`
    /// the local offset, so `today()` and file times use the caller's wall
    /// clock.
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
        let source = self.base_text(base_path, given)?;
        let base = source
            .as_deref()
            .map(Base::parse)
            .transpose()
            .map_err(VaultError::InvalidBase)?;
        let rows = self.base_rows(None, &|| false)?.0;
        let base = match (base, given.this.as_deref().or(base_path)) {
            (Some(base), Some(this)) => base.with_path(this),
            (Some(base), None) => base,
            (None, _) => Base::automatic(&rows),
        };
        Ok(base.query_rows(view, &rows, now_ms + offset_ms, offset_ms))
    }

    /// Asks a view of a base for what a window shows of it: the counts, the
    /// groups, the summaries and the first rows. More of the same answer comes
    /// from [`Self::base_page`]. Only files that changed are read. Who knows
    /// which `changed` since it last asked names them: a large vault is then not
    /// looked through, and [`Answer::old`] says when it is time to.
    /// Ends with [`VaultError::Stopped`] soon after `stop` says so.
    pub fn ask_base(
        &self,
        base_path: Option<&str>,
        given: &BaseSource,
        ask: &Ask,
        clock: BaseClock,
        changed: Option<&[String]>,
        stop: Stop,
    ) -> Result<Answer, VaultError> {
        let source = self.base_text(base_path, given)?;
        let asked = Asked {
            source: source.as_deref(),
            this: given.this.as_deref().or(base_path),
        };
        let offset_ms = i64::from(clock.utc_offset_minutes) * 60_000;
        let moment = Moment {
            now_ms: clock.now_ms + offset_ms,
            offset_ms,
        };
        // What the file says of itself needs no note.
        let (rows, old) = if ask.only == Some(Only::Views) && !ask.properties && source.is_some() {
            (Rows::default(), false)
        } else {
            self.base_rows(changed, stop)?
        };
        self.base_rows
            .views
            .ask(asked, &rows, ask, moment, stop)
            .map(|answer| Answer { old, ..answer })
            .map_err(|refused| match refused {
                Refused::Stopped => VaultError::Stopped,
                Refused::Invalid(message) => VaultError::InvalidBase(message),
            })
    }

    /// More of the answer `id` of [`Self::ask_base`]; None when it is not kept
    /// any more, and the view has to be asked for again.
    pub fn base_page(&self, id: &str, ask: &PageAsk) -> Option<Page> {
        self.base_rows.views.page(id, ask)
    }

    fn base_text(
        &self,
        base_path: Option<&str>,
        given: &BaseSource,
    ) -> Result<Option<String>, VaultError> {
        match &given.source {
            Some(source) => Ok(Some(source.clone())),
            None => base_path.map(|path| self.read_base(path)).transpose(),
        }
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
        self.refuse_case_collision(path)?;
        // Over the same rows the automatic query evaluates.
        let base = Base::automatic(&self.base_rows(None, &|| false)?.0);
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
    /// them, else by their words. In a large
    /// vault only the notes with the most links are compared.
    /// Read-only: nothing is written.
    pub fn similar_pairs(&self, options: &SimilarOptions) -> Result<Vec<SimilarPair>, VaultError> {
        if self.is_large()? {
            return self.similar_pairs_of_many(options);
        }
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

    /// The same in a vault with too many notes to compare them all: among those
    /// with the most links, which the graph shows too.
    fn similar_pairs_of_many(
        &self,
        options: &SimilarOptions,
    ) -> Result<Vec<SimilarPair>, VaultError> {
        let graph = self.kept_graph(&GraphOptions {
            limit: PAIRED,
            ..GraphOptions::for_app(None, 1)
        })?;
        let shown = graph.nodes.into_iter().filter(|node| !node.ghost);
        let paths: Vec<String> = shown.map(|node| node.id).collect();
        if let Some(pairs) = self.near_pairs_of(options, &paths)? {
            return Ok(pairs);
        }
        let notes: Vec<SimilarNote> = paths
            .into_iter()
            .filter_map(|path| {
                let text = self.read_note(&path).ok()?.source().to_owned();
                Some(SimilarNote { path, text })
            })
            .collect();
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
