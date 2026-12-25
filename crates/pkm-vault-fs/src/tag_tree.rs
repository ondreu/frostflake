//! The tag tree of the notes a client may read, from a cache of each
//! note's tags keyed by the file's size, times, and inode, so a repeated
//! call reads only notes that changed.

use std::{
    collections::HashMap,
    io,
    sync::{Arc, Mutex},
};

use pkm_retrieval::{
    metadata::{TagMatch, tag_matches},
    tags::TagTree,
};

use crate::{Vault, VaultError, load_note, search::visit_notes, sync_replica::Stamp};

/// Normalized tags by note path. Shared by every handle of a vault; a
/// handle uses only the entries of the notes it may read.
#[derive(Default)]
pub(crate) struct TagCache(Mutex<HashMap<String, CachedTags>>);

/// The file's stamp when its tags were read, and the tags.
type CachedTags = (Stamp, Arc<[String]>);

impl Vault {
    /// The paths of notes carrying `tag` or a descendant, from the same
    /// cached tags the tree counts. Read-only and scoped to readable notes.
    pub fn tag_notes(&self, tag: &str) -> Result<Vec<String>, VaultError> {
        let wanted = pkm_retrieval::metadata::normalize_tag(tag);
        if wanted.is_empty() {
            return Ok(Vec::new());
        }
        #[cfg(feature = "disk-index")]
        if let Some(notes) = self.kept_tags()? {
            // By path already.
            return Ok(notes
                .into_iter()
                .filter(|(_, tags)| {
                    tags.iter()
                        .any(|name| tag_matches(name, &wanted, TagMatch::Descendants))
                })
                .map(|(path, _)| path.into())
                .collect());
        }
        let mut cache = self
            .tag_cache
            .0
            .lock()
            .map_err(|_| io::Error::other("tag cache is poisoned"))?;
        let mut paths = Vec::new();
        visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, path| {
                let stamp = Stamp::read(directory, name)?;
                let tags = if let Some((known, tags)) = cache.get(path)
                    && *known == stamp
                {
                    Arc::clone(tags)
                } else {
                    let (note, file) = match load_note(directory, name.as_ref()) {
                        Ok(loaded) => loaded,
                        Err(VaultError::NotRegularFile) => return Ok(()),
                        Err(VaultError::Io(error))
                            if matches!(
                                error.kind(),
                                io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                            ) =>
                        {
                            return Ok(());
                        }
                        Err(error) => return Err(error),
                    };
                    let tags: Arc<[String]> = pkm_retrieval::metadata::tags(note.source()).into();
                    let after = Stamp::of_file(&file)?;
                    let kept = if after == stamp { stamp } else { Stamp::NEVER };
                    cache.insert(path.to_owned(), (kept, Arc::clone(&tags)));
                    tags
                };
                if tags
                    .iter()
                    .any(|name| tag_matches(name, &wanted, TagMatch::Descendants))
                {
                    paths.push(path.to_owned());
                }
                Ok(())
            },
        )?;
        drop(cache);
        paths.sort();
        Ok(paths)
    }

    /// The tag hierarchy of every note this client may read: for each name,
    /// the notes that carry it and the notes that carry it or a name below
    /// it (see `docs/tags.md`). With `prefix`, only that name's subtree.
    pub fn tag_tree(&self, prefix: Option<&str>) -> Result<TagTree, VaultError> {
        #[cfg(feature = "disk-index")]
        if let Some(notes) = self.kept_tags()? {
            return Ok(pkm_retrieval::tags::tag_tree(
                notes.iter().map(|(_, tags)| &tags[..]),
                prefix,
            ));
        }
        let mut cache = self
            .tag_cache
            .0
            .lock()
            .map_err(|_| io::Error::other("tag cache is poisoned"))?;
        let mut visited: Vec<Arc<[String]>> = Vec::new();
        let mut paths: Vec<String> = Vec::new();
        visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, path| {
                let stamp = Stamp::read(directory, name)?;
                if let Some((known, tags)) = cache.get(path)
                    && *known == stamp
                {
                    visited.push(Arc::clone(tags));
                    paths.push(path.to_owned());
                    return Ok(());
                }
                let (note, file) = match load_note(directory, name.as_ref()) {
                    Ok(loaded) => loaded,
                    // Removed meanwhile, not UTF-8, or not a regular file.
                    Err(VaultError::NotRegularFile) => return Ok(()),
                    Err(VaultError::Io(error))
                        if matches!(
                            error.kind(),
                            io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                        ) =>
                    {
                        return Ok(());
                    }
                    Err(error) => return Err(error),
                };
                let tags: Arc<[String]> = pkm_retrieval::metadata::tags(note.source()).into();
                // A note that changed while it was read is read again next time.
                let after = Stamp::of_file(&file)?;
                let kept = if after == stamp { stamp } else { Stamp::NEVER };
                cache.insert(path.to_owned(), (kept, Arc::clone(&tags)));
                visited.push(tags);
                paths.push(path.to_owned());
                Ok(())
            },
        )?;
        if cache.len() > 2 * visited.len() + 1024 {
            // Forget notes that are gone. A narrower client also evicts
            // entries a wider one reads again later, which costs only time.
            let live: std::collections::HashSet<&str> = paths.iter().map(String::as_str).collect();
            cache.retain(|path, _| live.contains(path.as_str()));
        }
        drop(cache);
        Ok(pkm_retrieval::tags::tag_tree(
            visited.iter().map(|tags| &tags[..]),
            prefix,
        ))
    }
}
