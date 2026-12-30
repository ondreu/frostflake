//! Which versions a device keeps the bytes of, and which bytes a merge reads.
//!
//! Every save is a version, and while someone types there is one a second, so
//! what is kept must not grow with their number. Three things are kept:
//!
//! 1. What the note shows: its heads, and what merging them reads.
//! 2. What a later merge may read. A version M by device X is a nearest common
//!    ancestor of two heads only when M is the newest version by X in the
//!    history of at least one of them: the versions by X at a path follow each
//!    other, so if both histories held a newer one, the older of those two
//!    would be a nearer common ancestor. A device that keeps, for its own
//!    heads, the newest version of each author therefore holds every base the
//!    other side does not. The same goes for the bases of the bases, down to
//!    [`DEEPEST`].
//! 3. A thinned history for the user ([`Replica::history`]).
//!
//! Everything else keeps its log entry (path, parents, digest, signature) and
//! gives up its bytes. A device that needs bytes it dropped asks the next peer
//! for them, and leaves the file on disk alone until it has them
//! ([`Replica::is_waiting`]).

use std::collections::{BTreeMap, BTreeSet, BinaryHeap, HashMap, VecDeque};
use std::sync::Mutex;

use pkm_core::merge::Merge;
use pkm_core::paths::path_key;
use sha2::{Digest, Sha256};

use crate::{Hash, MemberKey, Replica, VersionId};

/// How many times the bases of a merge are themselves merged over older ones.
/// Below that the first of them stands in, unless it conflicts with another. A
/// merge rule, so changing it needs a new `MERGE_ALGORITHM`.
const LEVELS: usize = 8;

/// How deep it goes when they conflict. The one that stands in at the bottom is
/// a little off, which looks like a conflict where a sentence was begun anew
/// just there; from another depth it does not. What conflicts from every depth
/// is in dispute. As much a merge rule as [`LEVELS`].
const DEEPEST: usize = LEVELS + 4;

/// The newest versions of a note, all of them listed and kept.
const RECENT: u32 = 16;

/// Of the older ones, how many are kept each time the history doubles.
const PER_DOUBLING: u32 = 4;

/// Whether files at `path` are ever merged as text.
pub(crate) fn merges(path: &str) -> bool {
    path_key(path).ends_with(".md")
        || path == pkm_core::hearth::LAYOUT_PATH
        || pkm_core::hearth::is_card_path(path)
}

type MemoKey = [[u8; 32]; 3];

/// The last merges and their results. While two people type at once, the bases
/// below the newest ones are the same texts at every save; only the top level
/// is new. Bounded by [`MEMO_BYTES`], the oldest goes first.
static MEMO: Mutex<VecDeque<(MemoKey, Merge)>> = Mutex::new(VecDeque::new());
const MEMO_BYTES: usize = 4 << 20;

/// [`pkm_core::hearth::merge3_for_path`], which is a pure function of the three
/// texts for every path but the Hearth layout's, remembered.
pub(crate) fn merge3(path: &str, base: &str, ours: &str, theirs: &str) -> Merge {
    if path == pkm_core::hearth::LAYOUT_PATH {
        return pkm_core::hearth::merge3_for_path(path, base, ours, theirs);
    }
    let key = [base, ours, theirs].map(|text| Sha256::digest(text).into());
    let mut memo = MEMO.lock().unwrap_or_else(|broken| broken.into_inner());
    if let Some(at) = memo.iter().position(|(known, _)| *known == key)
        && let Some(hit) = memo.remove(at)
    {
        memo.push_back(hit.clone());
        return hit.1;
    }
    drop(memo);
    let merged = pkm_core::hearth::merge3_for_path(path, base, ours, theirs);
    let size = |merge: &Merge| match merge {
        Merge::Clean(text) => text.len(),
        Merge::Conflict => 0,
    } + size_of::<(MemoKey, Merge)>();
    let mut memo = MEMO.lock().unwrap_or_else(|broken| broken.into_inner());
    memo.push_back((key, merged.clone()));
    let mut held: usize = memo.iter().map(|(_, merge)| size(merge)).sum();
    while held > MEMO_BYTES {
        held -= memo.pop_front().map_or(held, |(_, merge)| size(&merge));
    }
    merged
}

/// What [`Replica::walk_to_common`] knows of a version.
#[derive(Clone)]
struct Seen {
    /// The groups that descend from it or hold it.
    of: BTreeSet<usize>,
    /// Older than a common ancestor already found.
    passed: bool,
}

impl Replica {
    /// How many versions are on the longest way back from `id`.
    pub(crate) fn generation(&self, id: &VersionId) -> u32 {
        self.generations.get(id).copied().unwrap_or(0)
    }

    /// The nearest versions that every one of `groups` descends from or holds,
    /// in version-id order. Walks back from the newest and stops once nothing
    /// nearer can come, so the cost is the distance to the ancestors, not the
    /// length of the history.
    pub(crate) fn nearest_common(&self, groups: &[&[VersionId]]) -> Vec<VersionId> {
        self.walk_to_common(groups).0
    }

    /// The nearest common ancestors, and everything met on the way to them.
    fn walk_to_common(
        &self,
        groups: &[&[VersionId]],
    ) -> (Vec<VersionId>, HashMap<VersionId, Seen>) {
        let mut seen: HashMap<VersionId, Seen> = HashMap::new();
        let mut queue: BinaryHeap<(u32, VersionId)> = BinaryHeap::new();
        let mut open = 0usize;
        for (group, ids) in groups.iter().enumerate() {
            for id in *ids {
                seen.entry(*id)
                    .or_insert_with(|| {
                        queue.push((self.generation(id), *id));
                        open += 1;
                        Seen {
                            of: BTreeSet::new(),
                            passed: false,
                        }
                    })
                    .of
                    .insert(group);
            }
        }
        let mut found = Vec::new();
        while open > 0 {
            // Every descendant has a higher generation, so what is known of
            // this version is final.
            let Some((_, id)) = queue.pop() else { break };
            let mut here = seen[&id].clone();
            if !here.passed {
                open -= 1;
                if here.of.len() == groups.len() {
                    found.push(id);
                    here.passed = true;
                }
            }
            let Some(version) = self.versions.get(&id) else {
                continue;
            };
            for parent in &version.parents {
                match seen.get_mut(parent) {
                    Some(known) => {
                        if here.passed && !known.passed {
                            known.passed = true;
                            open -= 1;
                        }
                        known.of.extend(&here.of);
                    }
                    None => {
                        queue.push((self.generation(parent), *parent));
                        open += usize::from(!here.passed);
                        seen.insert(*parent, here.clone());
                    }
                }
            }
        }
        found.sort_unstable();
        (found, seen)
    }

    /// Where each head's own line begins: the first version on it that the
    /// other heads do not all have. It stays the same while a user writes on.
    fn beginnings(&self, heads: &[VersionId]) -> HashMap<VersionId, VersionId> {
        let groups: Vec<&[VersionId]> = heads.iter().map(std::slice::from_ref).collect();
        let (_, seen) = self.walk_to_common(&groups);
        let own = |id: &VersionId| {
            seen.get(id)
                .filter(|seen| !seen.passed && seen.of.len() < heads.len())
        };
        let mut begins: HashMap<VersionId, VersionId> = HashMap::new();
        for id in seen.keys() {
            let Some(line) = own(id) else { continue };
            let parents = self.versions.get(id).map(|version| &version.parents);
            if parents.into_iter().flatten().any(|id| own(id).is_some()) {
                continue;
            }
            for head in &line.of {
                let first = begins.entry(heads[*head]).or_insert(*id);
                *first = (*first).min(*id);
            }
        }
        begins
    }

    /// For merging `ids` one after the other: what each one after the first
    /// shares with everything before it, as nearest common ancestors.
    pub(crate) fn fold_bases(&self, ids: &[VersionId]) -> Vec<Vec<VersionId>> {
        (1..ids.len())
            .map(|next| self.nearest_common(&[&ids[..next], &ids[next..=next]]))
            .collect()
    }

    /// The text both sides of a merge started from, given its nearest common
    /// ancestors in version-id order. Two devices that go on writing while
    /// their changes cross leave several, whose own bases may be several
    /// again. Each level is merged over the one below it, as git's recursive
    /// merge does: over any single older version, text one device took from
    /// the other would look like its own change to the same words.
    ///
    /// `None` when bytes are missing, and when candidates conflict with each
    /// other or share nothing: any one of them in place of both would make the
    /// text of the other look like something only one side ever had, and the
    /// merge above would drop it without asking. A pure function of the versions.
    pub(crate) fn base_text(&self, path: &str, bases: &[VersionId]) -> Option<String> {
        (LEVELS..=DEEPEST)
            .step_by(2)
            .find_map(|levels| self.text_below(path, bases, levels, &mut HashMap::new()))
    }

    fn text_below(
        &self,
        path: &str,
        ids: &[VersionId],
        levels: usize,
        known: &mut HashMap<(Vec<VersionId>, usize), String>,
    ) -> Option<String> {
        let text = |id: &VersionId| -> Option<String> {
            let bytes = self.versions[id].content_bytes()?;
            std::str::from_utf8(&bytes).ok().map(str::to_owned)
        };
        let first = text(ids.first()?)?;
        if ids.len() == 1 {
            return Some(first);
        }
        if levels == 0 {
            // Deep enough: the first stands for all, unless another one says
            // otherwise at the same words. Where the versions below are the
            // same texts again, two people keep answering against each other,
            // and either one as the base would let the other win.
            let texts = |ids: &[VersionId]| -> BTreeSet<Option<[u8; 32]>> {
                ids.iter()
                    .map(|id| self.versions[id].content.content_digest())
                    .collect()
            };
            for (id, below) in ids[1..].iter().zip(self.fold_bases(ids)) {
                let (theirs, base) = (text(id)?, text(below.first()?)?);
                if theirs == first {
                    continue;
                }
                if texts(&below) == texts(ids)
                    || matches!(merge3(path, &base, &first, &theirs), Merge::Conflict)
                {
                    return None;
                }
            }
            return Some(first);
        }
        let key = (ids.to_vec(), levels);
        if let Some(text) = known.get(&key) {
            return Some(text.clone());
        }
        let mut merged = first;
        for (id, below) in ids[1..].iter().zip(self.fold_bases(ids)) {
            let theirs = text(id)?;
            if theirs == merged {
                continue;
            }
            let base = self.text_below(path, &below, levels - 1, known)?;
            match merge3(path, &base, &merged, &theirs) {
                Merge::Clean(both) => merged = both,
                Merge::Conflict => return None,
            }
        }
        known.insert(key, merged.clone());
        Some(merged)
    }

    /// Every version whose bytes merging the heads `live` may read: all that
    /// [`Replica::base_text`] could look at for them.
    fn merge_reads(&self, live: &[VersionId]) -> BTreeSet<VersionId> {
        let mut reads: BTreeSet<VersionId> = live.iter().copied().collect();
        let Some(first) = live.first() else {
            return reads;
        };
        if live.len() < 2 || !merges(&self.versions[first].path) {
            return reads;
        }
        let mut level: BTreeSet<Vec<VersionId>> = self.fold_bases(live).into_iter().collect();
        for left in (0..=DEEPEST).rev() {
            let mut below = BTreeSet::new();
            for ids in level {
                reads.extend(ids.iter().copied());
                if left == 0 {
                    let below = self.fold_bases(&ids);
                    reads.extend(below.iter().filter_map(|ids| ids.first()));
                    continue;
                }
                if ids.len() > 1 {
                    below.extend(self.fold_bases(&ids));
                }
            }
            level = below;
        }
        reads
    }

    /// What a merge of `heads` with a version still to come may read and the
    /// other side may no longer have (point 2 above).
    fn future_reads(&self, heads: &[VersionId]) -> BTreeSet<VersionId> {
        // The newest version of each author in the history of each version.
        let mut history: Vec<VersionId> = self.history_of(heads).into_iter().collect();
        history.sort_unstable_by_key(|id| (self.generation(id), *id));
        let mut numbers: HashMap<&crate::Author, usize> = HashMap::new();
        let mut newest: HashMap<VersionId, BTreeMap<usize, (u64, VersionId)>> = HashMap::new();
        for id in &history {
            let mut mine: BTreeMap<usize, (u64, VersionId)> = BTreeMap::new();
            let mut take = |author: usize, at: (u64, VersionId)| {
                let held = mine.entry(author).or_insert(at);
                *held = (*held).max(at);
            };
            for parent in &self.versions[id].parents {
                for (author, at) in newest.get(parent).into_iter().flatten() {
                    take(*author, *at);
                }
            }
            for (author, seq) in self.carriers.get(id).into_iter().flatten() {
                let next = numbers.len();
                take(*numbers.entry(author).or_insert(next), (*seq, *id));
            }
            newest.insert(*id, mine);
        }
        let mut reads: BTreeSet<VersionId> = heads.iter().copied().collect();
        let mut level = reads.clone();
        for _ in 0..=DEEPEST + 1 {
            let next: BTreeSet<VersionId> = level
                .iter()
                .filter_map(|id| newest.get(id))
                .flat_map(|each| each.values().map(|(_, id)| *id))
                .collect();
            level = next.difference(&reads).copied().collect();
            reads.extend(&level);
        }
        reads
    }

    /// The versions of the path identities `keys` that make up their history
    /// for the user, newest first: the heads, the last [`RECENT`] steps, and
    /// from there on ever fewer, [`PER_DOUBLING`] each time the history
    /// doubles. While someone types every second is a version; without a clock
    /// in the log, distance is what tells an old one from a superseded one.
    ///
    /// A version left out once is never needed again, so the bytes of the
    /// others may go for good. The same history gives the same list everywhere.
    pub(crate) fn history(&self, keys: &[String]) -> Vec<VersionId> {
        let mut ids: Vec<VersionId> = keys
            .iter()
            .filter_map(|key| self.by_path.get(key))
            .flatten()
            .copied()
            .filter(|id| !self.hidden(*id))
            .collect();
        // A version comes after everything that descends from it.
        ids.sort_unstable_by_key(|id| (std::cmp::Reverse(self.generation(id)), *id));
        ids.dedup();
        let heads: BTreeSet<VersionId> = keys.iter().flat_map(|key| self.heads(key)).collect();
        let newest = ids.first().map_or(0, |id| self.generation(id));
        let mut last = None;
        ids.retain(|id| {
            let generation = self.generation(id);
            let first_of_step = last.replace(generation) != Some(generation);
            let age = newest - generation;
            if heads.contains(id) || age < RECENT {
                return true;
            }
            let doublings = (age / RECENT).ilog2();
            let every = (RECENT / PER_DOUBLING) << doublings;
            first_of_step && generation.is_multiple_of(every)
        });
        ids
    }

    /// The versions whose bytes compaction keeps: see the module's text. The
    /// number per path is bounded by its authors, not by its versions, apart
    /// from the few more the history keeps each time it doubles.
    pub fn keep_set(&self) -> BTreeSet<VersionId> {
        let mut keep = BTreeSet::new();
        for key in self.by_path.keys() {
            let heads = self.heads(key);
            let live = self.live(&heads);
            for head in &heads {
                keep.insert(*head);
                keep.extend(&self.versions[head].parents);
                // Rename collapse merges over what the deletion replaced.
                if !self.versions[head].has_content() {
                    keep.extend(self.deleted_base(*head));
                }
            }
            keep.extend(self.merge_reads(&live));
            if heads.iter().any(|head| merges(&self.versions[head].path)) {
                keep.extend(self.future_reads(&heads));
                keep.extend(self.history(std::slice::from_ref(key)));
            }
        }
        keep
    }

    pub(crate) fn live(&self, heads: &[VersionId]) -> Vec<VersionId> {
        let mut live: Vec<VersionId> = heads
            .iter()
            .copied()
            .filter(|id| self.versions[id].has_content())
            .collect();
        self.sort_heads(&mut live);
        live
    }

    /// The one order in which heads are merged and shown: by where each line
    /// begins, so that the side shown stays the one the user writes on, and
    /// those whose bytes are missing last. They are never the side shown.
    pub(crate) fn sort_heads(&self, heads: &mut [VersionId]) {
        if heads.len() < 2 {
            return;
        }
        let begins = self.beginnings(heads);
        let begin = |id: &VersionId| begins.get(id).copied().unwrap_or(*id);
        heads.sort_unstable_by_key(|id| (begin(id), *id));
        // Lines that begin together part later: the same question again, among
        // those alone.
        let all = heads.len();
        for line in heads.chunk_by_mut(|a, b| begin(a) == begin(b)) {
            if line.len() < all {
                self.sort_heads(line);
            }
        }
        heads.sort_by_key(|id| !self.versions[id].content_loaded());
    }

    /// The newest versions behind `lost` whose bytes are here, for a note none
    /// of whose heads can be read by anyone any more.
    pub(crate) fn readable_before(&self, lost: &[VersionId]) -> Vec<VersionId> {
        let mut found = Vec::new();
        let mut seen = BTreeSet::new();
        let mut queue: BinaryHeap<(u32, VersionId)> = BinaryHeap::new();
        let mut from = lost.to_vec();
        loop {
            for id in from.drain(..) {
                for parent in self.versions.get(&id).into_iter().flat_map(|v| &v.parents) {
                    if seen.insert(*parent) {
                        queue.push((self.generation(parent), *parent));
                    }
                }
            }
            let Some((_, id)) = queue.pop() else {
                return found;
            };
            let here = self
                .versions
                .get(&id)
                .is_some_and(|version| version.has_content() && version.content_loaded());
            if here {
                found.push(id);
                return found;
            }
            from.push(id);
        }
    }

    /// Versions whose bytes what is shown needs and this replica does not
    /// have. Sessions exchange these, and whoever holds them sends them again.
    pub fn missing_content_wants(&self) -> Vec<VersionId> {
        let mut wants = BTreeSet::new();
        for key in self.by_path.keys() {
            wants.extend(self.missing_at(key));
            for head in self.heads(key) {
                if !self.versions[&head].has_content() {
                    wants.extend(
                        self.deleted_base(head)
                            .into_iter()
                            .filter(|id| !self.versions[id].content_loaded()),
                    );
                }
            }
        }
        wants.into_iter().collect()
    }

    fn missing_at(&self, key: &str) -> Vec<VersionId> {
        let live = self.live(&self.heads(key));
        self.merge_reads(&live)
            .into_iter()
            .filter(|id| !self.versions[id].content_loaded())
            .collect()
    }

    /// Whether what `path` shows is not known yet, because bytes it is made of
    /// are missing here. The file on disk stays as it is meanwhile, and what is
    /// written there goes on from what it held. It ends when a peer sends the
    /// bytes. When every member was asked and none has them, the versions are
    /// shown as a conflict instead, a head without bytes as the other side.
    pub fn is_waiting(&self, path: &str) -> bool {
        self.missing_at(path)
            .iter()
            .any(|id| !self.nobody_has(id))
            // Nothing to show at all is not a deletion: the file stays.
            || self
                .distinct_live(&self.heads(path))
                .first()
                .is_some_and(|id| !self.versions[id].content_loaded())
    }

    /// The path identities [`Replica::is_waiting`] is true for.
    pub(crate) fn waiting(&self) -> BTreeSet<String> {
        self.by_path
            .keys()
            .filter(|key| self.is_waiting(key))
            .cloned()
            .collect()
    }

    pub(crate) fn nobody_has(&self, id: &VersionId) -> bool {
        let asked = self.asked.get(id);
        self.peers
            .iter()
            .all(|peer| asked.is_some_and(|asked| asked.contains(peer)))
    }

    /// The other members, for [`Replica::is_waiting`].
    pub(crate) fn set_peers(&mut self, peers: BTreeSet<MemberKey>) {
        self.peers = peers;
    }

    /// `peer` has sent all it has of what this replica asked for.
    pub(crate) fn was_answered_by(&mut self, peer: MemberKey) {
        for id in self.missing_content_wants() {
            self.asked.entry(id).or_default().insert(peer);
        }
    }

    /// `peer` said that it does not have the bytes of `ids` either.
    pub(crate) fn was_answered_without(&mut self, peer: MemberKey, ids: &[VersionId]) {
        if ids.is_empty() {
            return;
        }
        for id in self.missing_content_wants() {
            if ids.contains(&id) {
                self.asked.entry(id).or_default().insert(peer);
            }
        }
    }

    /// Takes over what a session on a snapshot of this replica was sent again,
    /// and what it asked for in vain.
    pub fn take_answers(&mut self, session: &Replica) {
        for id in self.missing_content_wants() {
            if let Some(bytes) = session.version_content(&id) {
                self.resolve_content(&id, bytes);
            } else if let Some(asked) = session.asked.get(&id) {
                self.asked.entry(id).or_default().extend(asked);
            }
        }
    }

    fn resolve_content(&mut self, id: &Hash, bytes: std::sync::Arc<[u8]>) {
        if let Some(version) = self.versions.get(id) {
            version.content.resolve(bytes.clone());
        }
        for (author, seq) in self.carriers.get(id).into_iter().flatten() {
            if let Some((entry, _)) = self.logs.get(author).and_then(|log| log.get(*seq as usize)) {
                entry.version.content.resolve(bytes.clone());
            }
        }
    }
}
