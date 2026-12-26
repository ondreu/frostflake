//! Questions about the names of files. A window asks for the few it shows;
//! it never gets the list of a large vault.

use std::{
    collections::{BTreeSet, HashSet},
    ffi::OsStr,
    sync::{Arc, Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use crate::{Vault, VaultError, listing::is_listed};

/// Paths in one answer when the question does not say how many.
const SOME: usize = 2_000;
/// Paths in one answer at most.
const MOST: usize = 50_000;

/// The endings of two parts a name may be written without, as without any of one.
const ENDINGS: [&str; 2] = [".excalidraw.md", ".artifact.html"];

/// Which paths are asked for. Everything that is said must hold.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct PathAsk {
    /// Every one of these words is somewhere in the path. Case and accents
    /// make no difference.
    pub words: String,
    /// The file has one of these names, or lies at one of these paths; the
    /// ending may be left out. Case and accents make no difference.
    pub names: Option<Vec<String>>,
    /// The path ends in one of these.
    pub endings: Vec<String>,
    /// The path ends in none of these.
    pub without: Vec<String>,
    /// Below this folder, or with `direct` right in it.
    pub folder: Option<String>,
    pub direct: bool,
    /// Not below this folder.
    pub outside: Option<String>,
    /// Only notes still named by the time they were captured.
    pub captured: bool,
    /// Asks for the folders these files are in, and the ones above them.
    pub folders: bool,
    /// Pictures, PDFs and all other files too, not only what the app writes.
    pub every: bool,
    /// When there are more than `limit`: some from all over the vault, others
    /// for another number, instead of the first.
    pub spread: Option<u32>,
    pub limit: Option<usize>,
}

/// The first paths in order, and how many there are in all.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct PathsFound {
    pub paths: Vec<String>,
    pub total: usize,
}

/// The paths of all files outside hidden folders in one piece of text, in order.
#[derive(Default)]
struct Paths {
    text: String,
    ends: Vec<usize>,
    /// Whether [`Vault::list_paths`] gives it.
    listed: Vec<bool>,
}

/// The list the last questions were asked of, with the name they gave it.
#[derive(Default)]
pub(crate) struct PathList(Mutex<Option<(String, Arc<Paths>)>>);

impl Paths {
    fn of(vault: &Vault) -> Result<Self, VaultError> {
        let mut paths = Vec::new();
        crate::search::visit_files(
            &vault.root,
            "",
            &vault.access,
            false,
            &mut |_, name, path| {
                paths.push((path.to_owned().into_boxed_str(), is_listed(name)));
                Ok(())
            },
        )?;
        paths.sort_unstable();
        let mut list = Self {
            text: String::with_capacity(paths.iter().map(|(path, _)| path.len()).sum()),
            ends: Vec::with_capacity(paths.len()),
            listed: Vec::with_capacity(paths.len()),
        };
        for (path, listed) in paths {
            list.text.push_str(&path);
            list.ends.push(list.text.len());
            list.listed.push(listed);
        }
        Ok(list)
    }

    fn at(&self, index: usize) -> &str {
        let start = index.checked_sub(1).map_or(0, |before| self.ends[before]);
        &self.text[start..self.ends[index]]
    }

    /// The first path for which `before` does not hold.
    fn first(&self, before: impl Fn(&str) -> bool) -> usize {
        let (mut low, mut high) = (0, self.ends.len());
        while low < high {
            let middle = usize::midpoint(low, high);
            if before(self.at(middle)) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        low
    }

    fn find(&self, ask: &PathAsk) -> PathsFound {
        let mut folded = String::new();
        let words: Vec<String> = ask.words.split_whitespace().map(fold).collect();
        let names: Option<HashSet<String>> = ask
            .names
            .as_ref()
            .map(|names| names.iter().map(|name| fold(name)).collect());
        let folder = ask.folder.as_deref().map(below).unwrap_or_default();
        let outside = ask.outside.as_deref().map(below).unwrap_or_default();
        let limit = ask.limit.unwrap_or(SOME).min(MOST);
        let start = self.first(|path| path < folder.as_str());
        let mut found = PathsFound::default();
        let mut all = Vec::new();
        let mut folders = BTreeSet::new();
        for index in start..self.ends.len() {
            let path = self.at(index);
            let Some(rest) = path.strip_prefix(&folder) else {
                break;
            };
            if !ask.every && !self.listed[index]
                || ask.direct && rest.contains('/')
                || !outside.is_empty() && path.starts_with(&outside)
                || !ask.endings.is_empty() && !ask.endings.iter().any(|end| ends(path, end))
                || ask.without.iter().any(|end| ends(path, end))
                || ask.captured && !captured(path)
            {
                continue;
            }
            if !words.is_empty() || names.is_some() {
                fold_into(path, &mut folded);
                if !words.iter().all(|word| folded.contains(word.as_str()))
                    || names.as_ref().is_some_and(|names| !named(&folded, names))
                {
                    continue;
                }
            }
            if ask.folders {
                let mut parent = path;
                while let Some((above, _)) = parent.rsplit_once('/') {
                    if folders.contains(above) {
                        break;
                    }
                    folders.insert(above.to_owned());
                    parent = above;
                }
                continue;
            }
            found.total += 1;
            if ask.spread.is_some() {
                all.push(index);
            } else if found.paths.len() < limit {
                found.paths.push(path.to_owned());
            }
        }
        if let Some(number) = ask.spread {
            let step = (all.len() / limit.max(1)).max(1);
            let chosen = all.iter().skip(number as usize % step).step_by(step);
            found.paths = chosen
                .take(limit)
                .map(|index| self.at(*index).to_owned())
                .collect();
        }
        if ask.folders {
            found.total = folders.len();
            found.paths = folders.into_iter().take(limit).collect();
        }
        found
    }
}

/// What every path below a folder starts with.
fn below(folder: &str) -> String {
    let folder = folder.trim_matches('/');
    if folder.is_empty() {
        String::new()
    } else {
        format!("{folder}/")
    }
}

fn ends(path: &str, end: &str) -> bool {
    path.len()
        .checked_sub(end.len())
        .and_then(|at| path.get(at..))
        .is_some_and(|last| last.eq_ignore_ascii_case(end))
}

fn fold(text: &str) -> String {
    let mut folded = String::new();
    fold_into(text, &mut folded);
    folded
}

/// Lower case, without accents, and with one space where there are more.
fn fold_into(text: &str, into: &mut String) {
    into.clear();
    if text.is_ascii() {
        into.push_str(text);
        into.make_ascii_lowercase();
    } else {
        let bare: String = text.nfd().filter(|one| !is_combining_mark(*one)).collect();
        into.push_str(&bare.to_lowercase());
    }
    if into.contains("  ") || into.contains(|one: char| one.is_whitespace() && one != ' ') {
        let mut space = false;
        let single: String = into
            .chars()
            .filter_map(|one| {
                let again = std::mem::replace(&mut space, one.is_whitespace()) && space;
                (!again).then_some(if space { ' ' } else { one })
            })
            .collect();
        *into = single;
    }
}

fn named(folded: &str, names: &HashSet<String>) -> bool {
    let name = folded.rsplit_once('/').map_or(folded, |(_, name)| name);
    [folded, name].iter().any(|text| {
        names.contains(*text)
            || text
                .rsplit_once('.')
                .is_some_and(|(bare, _)| names.contains(bare))
            || ENDINGS.iter().any(|end| {
                text.strip_suffix(end)
                    .is_some_and(|bare| names.contains(bare))
            })
    })
}

/// Named `202612240905.md`, or with ` 2` or ` (2)` after the number.
fn captured(path: &str) -> bool {
    let name = path.rsplit_once('/').map_or(path, |(_, name)| name);
    if !ends(name, ".md") {
        return false;
    }
    let number = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let mut stem = &name[..name.len() - 3];
    if let Some((before, last)) = stem.rsplit_once(" (")
        && last.strip_suffix(')').is_some_and(number)
    {
        stem = before;
    }
    if let Some((before, last)) = stem.split_once(' ')
        && number(last)
    {
        stem = before;
    }
    stem.len() == 12 && number(stem)
}

impl Vault {
    /// Answers questions about the paths of [`Self::list_paths`]. The vault is
    /// looked through when `list` names another list than the last time, so
    /// who keeps asking while someone types, names the same one.
    pub fn find_paths(&self, list: &str, asks: &[PathAsk]) -> Result<Vec<PathsFound>, VaultError> {
        let paths = {
            // Who asks meanwhile waits for this one instead of looking too.
            let mut kept = self
                .path_list
                .0
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            match &*kept {
                Some((name, paths)) if name == list => Arc::clone(paths),
                _ => {
                    // The old one goes first: two of them are never needed.
                    *kept = None;
                    let paths = Arc::new(Paths::of(self)?);
                    *kept = Some((list.to_owned(), Arc::clone(&paths)));
                    paths
                }
            }
        };
        Ok(asks.iter().map(|ask| paths.find(ask)).collect())
    }

    /// Which of these paths [`Self::list_paths`] would give now. A name that
    /// differs in case is another one, on every file system.
    pub fn paths_there(&self, paths: &[String]) -> Result<Vec<String>, VaultError> {
        let mut there = Vec::new();
        for path in paths {
            if self.path_there(path)? {
                there.push(path.clone());
            }
        }
        Ok(there)
    }

    fn path_there(&self, path: &str) -> Result<bool, VaultError> {
        use cap_fs_ext::DirExt;
        let parts: Vec<&str> = path.split('/').collect();
        let Some((name, folders)) = parts.split_last() else {
            return Ok(false);
        };
        let hidden = |part: &&str| part.is_empty() || part.starts_with('.');
        if parts.iter().any(hidden) || !is_listed(name) || !self.access.can_read(path) {
            return Ok(false);
        }
        let mut directory = self.root.try_clone()?;
        for folder in folders {
            match directory.open_dir_nofollow(folder) {
                Ok(next) => directory = next,
                Err(_) => return Ok(false),
            }
        }
        if !directory
            .symlink_metadata(name)
            .is_ok_and(|found| found.is_file())
        {
            return Ok(false);
        }
        if cfg!(target_os = "linux") {
            return Ok(true);
        }
        // Elsewhere a file answers to a name in another case too.
        let wanted = OsStr::new(name);
        for entry in directory.entries()? {
            if entry?.file_name() == wanted {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    const FILES: [&str; 12] = [
        "Ideas.md",
        "Inbox/202612240905 2 (3).md",
        "Inbox/202612240905.md",
        "Inbox/2026122409051.md",
        "Plans/Café/Menu.md",
        "Plans/Café/ideas.MD",
        "Plans/Draw.excalidraw.md",
        "Plans/List.base",
        "Plans.md",
        "Plansmore/Ideas.csv",
        "Templates/Menu.md",
        "Work/A/B/Deep note.md",
    ];

    fn vault() -> (tempfile::TempDir, Vault) {
        let folder = tempfile::tempdir().unwrap();
        for path in FILES {
            let path = folder.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "").unwrap();
        }
        fs::create_dir(folder.path().join(".obsidian")).unwrap();
        fs::write(folder.path().join(".obsidian/x.md"), "").unwrap();
        fs::write(folder.path().join("photo.png"), "").unwrap();
        let vault = Vault::open(folder.path()).unwrap();
        (folder, vault)
    }

    fn ask(vault: &Vault, ask: PathAsk) -> Vec<String> {
        let found = vault.find_paths("one", &[ask]).unwrap().remove(0);
        assert_eq!(found.total, found.paths.len());
        found.paths
    }

    #[test]
    fn paths_are_found_by_words_names_endings_and_folders() {
        let (_folder, vault) = vault();
        let all = ask(&vault, PathAsk::default());
        assert_eq!(all, vault.list_paths().unwrap());
        assert_eq!(all.len(), FILES.len());
        let words = |words: &str| PathAsk {
            words: words.to_owned(),
            ..PathAsk::default()
        };
        assert_eq!(ask(&vault, words(" menu CAFE ")), ["Plans/Café/Menu.md"]);
        assert_eq!(ask(&vault, words("café")).len(), 2);
        let names = |name: &str| PathAsk {
            names: Some(vec![name.to_owned()]),
            ..PathAsk::default()
        };
        let ideas = ["Ideas.md", "Plans/Café/ideas.MD", "Plansmore/Ideas.csv"];
        assert_eq!(ask(&vault, names("IDEAS")), ideas);
        assert_eq!(ask(&vault, names("plans/cafe/ideas")), [ideas[1]]);
        assert_eq!(ask(&vault, names("ideas.csv")), [ideas[2]]);
        assert_eq!(ask(&vault, names("draw")), ["Plans/Draw.excalidraw.md"]);
        assert_eq!(ask(&vault, names("dea")), [""; 0]);
        assert_eq!(ask(&vault, names("DEEP  \u{a0}Note")), [FILES[11]]);
        let in_plans = PathAsk {
            folder: Some("Plans".to_owned()),
            ..PathAsk::default()
        };
        assert_eq!(ask(&vault, in_plans.clone()).len(), 4);
        let notes = PathAsk {
            direct: true,
            endings: vec![".md".to_owned()],
            without: vec![".excalidraw.md".to_owned()],
            ..in_plans
        };
        assert_eq!(ask(&vault, notes), [""; 0]);
        let folders = PathAsk {
            folders: true,
            outside: Some("Templates".to_owned()),
            ..PathAsk::default()
        };
        let there = [
            "Inbox",
            "Plans",
            "Plans/Café",
            "Plansmore",
            "Work",
            "Work/A",
            "Work/A/B",
        ];
        assert_eq!(ask(&vault, folders), there);
        let captured = PathAsk {
            captured: true,
            ..PathAsk::default()
        };
        assert_eq!(ask(&vault, captured), [FILES[1], FILES[2]]);
    }

    #[test]
    fn an_answer_has_some_paths_and_the_count_of_all() {
        let (folder, vault) = vault();
        let ask = PathAsk {
            limit: Some(1),
            ..PathAsk::default()
        };
        let found = vault.find_paths("one", std::slice::from_ref(&ask)).unwrap();
        assert_eq!(found[0].paths, ["Ideas.md"]);
        assert_eq!(found[0].total, FILES.len());
        // The same list is asked again; another name looks again.
        fs::write(folder.path().join("A.md"), "").unwrap();
        let found = vault.find_paths("one", std::slice::from_ref(&ask)).unwrap();
        assert_eq!(found[0].paths, ["Ideas.md"]);
        let found = vault.find_paths("two", &[ask]).unwrap();
        assert_eq!(found[0].paths, ["A.md"]);
        assert_eq!(found[0].total, FILES.len() + 1);
    }

    #[test]
    fn some_from_all_over_the_vault_are_others_for_another_number() {
        let (_folder, vault) = vault();
        let some = |spread, limit| {
            let ask = PathAsk {
                every: true,
                spread: Some(spread),
                limit: Some(limit),
                ..PathAsk::default()
            };
            vault.find_paths("one", &[ask]).unwrap().remove(0)
        };
        let all = some(7, 100);
        assert_eq!(all.paths.len(), FILES.len() + 1);
        assert!(all.paths.contains(&"photo.png".to_owned()));
        let (one, two) = (some(0, 4), some(1, 4));
        assert_eq!((one.paths.len(), one.total), (4, all.total));
        assert_eq!(two.paths.len(), 4);
        assert!(one.paths.iter().all(|path| !two.paths.contains(path)));
    }

    #[test]
    fn paths_that_are_there_are_the_listed_ones() {
        let (_folder, vault) = vault();
        let mut asked: Vec<String> = FILES.map(str::to_owned).to_vec();
        for other in [
            "ideas.md",
            "photo.png",
            ".obsidian/x.md",
            "Plans",
            "",
            "../a.md",
            "No/a.md",
        ] {
            asked.push(other.to_owned());
        }
        assert_eq!(vault.paths_there(&asked).unwrap(), FILES);
    }

    #[test]
    fn only_paths_the_client_may_read_are_found() {
        let (_folder, mut vault) = vault();
        vault.find_paths("one", &[PathAsk::default()]).unwrap();
        vault
            .set_scopes(Some(crate::FolderScope::new(&["Work"]).unwrap()), None)
            .unwrap();
        assert_eq!(ask(&vault, PathAsk::default()), ["Work/A/B/Deep note.md"]);
        let asked = ["Ideas.md".to_owned(), "Work/A/B/Deep note.md".to_owned()];
        assert_eq!(vault.paths_there(&asked).unwrap(), asked[1..]);
    }
}
