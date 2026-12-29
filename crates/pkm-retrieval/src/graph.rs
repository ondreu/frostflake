//! The note graph from explicit links: notes, ghost nodes for links to
//! notes that do not exist, and directed edges, for the whole vault or the
//! neighbourhood of one note. No I/O: the caller passes the notes it may
//! read, natively or in WebAssembly, and the apps only lay it out.

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::backlink_context::{self, BacklinkContext};
use crate::links::{LinkResolver, Resolved};
pub use crate::metadata::Link;
use crate::metadata::{self, LinkKind};

/// A note as the graph reads it.
#[derive(Debug, Clone, Deserialize)]
pub struct GraphNote {
    pub path: String,
    pub text: String,
}

/// What the graph takes from a note's text. Reading it is most of the work,
/// so a host may keep it for as long as the text stays the same.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NoteLinks {
    tags: Vec<String>,
    links: Vec<metadata::Link>,
}

impl NoteLinks {
    pub fn read(text: &str) -> Self {
        Self {
            tags: metadata::tags(text),
            links: with_property_links(metadata::links(text), &properties(text)),
        }
    }
}

/// A note's properties, read only when one of them can hold a link.
fn properties(text: &str) -> Map<String, Value> {
    let holds = pkm_syntax::front::block(text).is_some_and(|block| text[block.body].contains("[["));
    match holds.then(|| metadata::frontmatter(text)).flatten() {
        Some(metadata::Frontmatter {
            value: Some(Value::Object(properties)),
            ..
        }) => properties,
        _ => Map::new(),
    }
}

/// The links of a note's text and, after them, those of its properties. Each
/// of the latter has its number among them for a place, and no length.
pub fn with_property_links(mut links: Vec<Link>, properties: &Map<String, Value>) -> Vec<Link> {
    let found = metadata::property_links(properties).into_iter().enumerate();
    links.extend(found.map(|(at, (_, link))| Link {
        start_byte: at,
        end_byte: at,
        ..link
    }));
    links
}

/// A note with its links already read; they are those of this `text`.
#[derive(Debug, Clone, Copy)]
pub struct ReadNote<'a> {
    pub path: &'a str,
    pub text: &'a str,
    pub links: &'a NoteLinks,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Node {
    /// The note's path, or the link target as written for a ghost.
    pub id: String,
    /// The file name without `.md`, or the ghost's target.
    pub name: String,
    /// A link target with no note behind it.
    pub ghost: bool,
    pub tags: Vec<String>,
    /// Edges from and to this node in the whole graph.
    pub degree: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Edge {
    /// Indexes into `nodes`.
    pub source: usize,
    pub target: usize,
    /// The block the link sits in, for showing its sentence; empty
    /// without [`GraphOptions::contexts`].
    pub context: BacklinkContext,
}

/// One link before node limiting, with indexes into the unfiltered nodes, so
/// several links between the same two notes stay separate. A large vault has
/// millions, so it is small.
struct Hit {
    source: u32,
    target: u32,
    /// Where it is in the note's text; see [`with_property_links`].
    link: std::ops::Range<u32>,
}

/// The notes of a graph, for a host that does not have them all in memory.
pub trait Notes {
    fn count(&self) -> usize;
    fn path(&self, at: usize) -> &str;
    /// Gives `visit` the tags and the links of a note, if it is still there.
    fn read(&self, at: usize, visit: &mut dyn FnMut(&[String], &[Link]));
    /// The text its links were read from.
    fn text(&self, at: usize) -> Option<Arc<str>>;
    /// Whether nobody waits for the graph any more; it is not finished then.
    fn stopped(&self) -> bool {
        false
    }
}

impl Notes for [&ReadNote<'_>] {
    fn count(&self) -> usize {
        self.len()
    }
    fn path(&self, at: usize) -> &str {
        self[at].path
    }
    fn read(&self, at: usize, visit: &mut dyn FnMut(&[String], &[Link])) {
        visit(&self[at].links.tags, &self[at].links.links);
    }
    fn text(&self, at: usize) -> Option<Arc<str>> {
        Some(Arc::from(self[at].text))
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Graph {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    /// Nodes in the requested graph before `limit`.
    pub total: usize,
}

/// What [`build`] shows.
#[derive(Debug, Clone, Deserialize)]
pub struct GraphOptions {
    /// Only the notes within `depth` links of this note, either direction.
    #[serde(default)]
    pub center: Option<String>,
    #[serde(default = "default_depth")]
    pub depth: usize,
    /// Show links to notes that do not exist.
    #[serde(default = "yes")]
    pub ghosts: bool,
    /// The most nodes returned, best connected first (the center always).
    #[serde(default = "default_limit")]
    pub limit: usize,
    /// Whether each edge says which block its link sits in.
    #[serde(default = "yes")]
    pub contexts: bool,
}

fn default_depth() -> usize {
    1
}
fn yes() -> bool {
    true
}
fn default_limit() -> usize {
    400
}
/// The app shows a whole vault up to this many notes.
pub const WHOLE_LIMIT: usize = 20_000;

impl GraphOptions {
    /// What the app's graph asks for. It shows a whole vault without the
    /// links' sentences: they would be most of a large vault's text again.
    pub fn for_app(center: Option<String>, depth: usize) -> Self {
        let whole = center.is_none();
        Self {
            center,
            depth: depth.clamp(1, 3),
            limit: if whole { WHOLE_LIMIT } else { default_limit() },
            contexts: !whole,
            ..Self::default()
        }
    }
}

impl Default for GraphOptions {
    fn default() -> Self {
        Self {
            center: None,
            depth: default_depth(),
            ghosts: true,
            limit: default_limit(),
            contexts: true,
        }
    }
}

fn is_note(path: &str) -> bool {
    std::path::Path::new(path)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

/// Files that links point to but that are not notes.
const ATTACHMENTS: &[&str] = &[
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "svg",
    "bmp",
    "avif",
    "pdf",
    "mp3",
    "wav",
    "ogg",
    "m4a",
    "flac",
    "mp4",
    "webm",
    "mov",
    "mkv",
    "canvas",
    "base",
    "csv",
    "tsv",
    "html",
    "htm",
    "excalidraw",
    "zip",
];

/// Whether an unresolved target names a note (not an attachment such as
/// `pic.png`).
fn names_a_note(target: &str) -> bool {
    std::path::Path::new(target.trim())
        .extension()
        .is_none_or(|extension| {
            let extension = extension.to_string_lossy().to_lowercase();
            !ATTACHMENTS.contains(&extension.as_str())
        })
}

fn name_of(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.strip_suffix(".md")
        .or_else(|| name.strip_suffix(".MD"))
        .unwrap_or(name)
        .to_owned()
}

/// Builds the graph of `notes` (other files are ignored).
pub fn build(notes: &[GraphNote], options: &GraphOptions) -> Graph {
    let notes: Vec<(&GraphNote, NoteLinks)> = notes
        .iter()
        .filter(|note| is_note(&note.path))
        .map(|note| (note, NoteLinks::read(&note.text)))
        .collect();
    let read: Vec<ReadNote> = notes
        .iter()
        .map(|(note, links)| ReadNote {
            path: &note.path,
            text: &note.text,
            links,
        })
        .collect();
    build_read(&read, options)
}

/// [`build`] over notes whose links are read already.
pub fn build_read(notes: &[ReadNote], options: &GraphOptions) -> Graph {
    let notes: Vec<&ReadNote> = notes.iter().filter(|note| is_note(note.path)).collect();
    build_from(&notes[..], options)
}

/// [`build`] over `notes`, all of them notes, which are read one at a time.
pub fn build_from<N: Notes + ?Sized>(notes: &N, options: &GraphOptions) -> Graph {
    let count = notes.count();
    let resolver = LinkResolver::new((0..count).map(|at| notes.path(at).to_owned()));
    // After the notes come the ghosts, by the target as first written.
    let mut ghosts: Vec<String> = Vec::new();
    let mut ghost_of: HashMap<String, u32> = HashMap::new();
    let mut hits: Vec<Hit> = Vec::new();
    for from in 0..count {
        if notes.stopped() {
            return Graph {
                nodes: Vec::new(),
                edges: Vec::new(),
                total: 0,
            };
        }
        let path = notes.path(from);
        notes.read(from, &mut |_, links| {
            for link in links {
                let to = match resolver.find(path, link) {
                    Some(Resolved::Itself) => from as u32,
                    Some(Resolved::At(to)) => to as u32,
                    None => {
                        if !options.ghosts
                            || link.kind == LinkKind::Markdown
                            || !names_a_note(&link.target)
                        {
                            continue;
                        }
                        let key = link.target.trim().to_lowercase();
                        let key = key.strip_suffix(".md").unwrap_or(&key).to_owned();
                        *ghost_of.entry(key).or_insert_with(|| {
                            ghosts.push(link.target.trim().to_owned());
                            (count + ghosts.len() - 1) as u32
                        })
                    }
                };
                if to != from as u32 {
                    hits.push(Hit {
                        source: from as u32,
                        target: to,
                        link: link.start_byte as u32..link.end_byte as u32,
                    });
                }
            }
        });
    }
    drop((resolver, ghost_of));
    let mut degrees = vec![0u32; count + ghosts.len()];
    let mut pairs: Vec<(u32, u32)> = hits.iter().map(|hit| (hit.source, hit.target)).collect();
    pairs.sort_unstable();
    pairs.dedup();
    for (from, to) in pairs {
        degrees[from as usize] += 1;
        degrees[to as usize] += 1;
    }
    // The nodes to show: the neighbourhood of the center, or all.
    let center = options
        .center
        .as_ref()
        .map(|center| (0..count).find(|&at| notes.path(at) == center));
    let most = |node: u32| (std::cmp::Reverse(degrees[node as usize]), node);
    let mut keep: Vec<u32> = match center {
        Some(Some(center)) => {
            let center = center as u32;
            let mut near: HashMap<u32, Vec<u32>> = HashMap::new();
            for hit in &hits {
                near.entry(hit.source).or_default().push(hit.target);
                near.entry(hit.target).or_default().push(hit.source);
            }
            let mut distance = HashMap::from([(center, 0)]);
            let mut queue = VecDeque::from([center]);
            while let Some(node) = queue.pop_front() {
                if distance[&node] >= options.depth {
                    continue;
                }
                for &next in near.get(&node).into_iter().flatten() {
                    if !distance.contains_key(&next) {
                        distance.insert(next, distance[&node] + 1);
                        queue.push_back(next);
                    }
                }
            }
            let mut keep: Vec<u32> = distance.into_keys().collect();
            keep.sort_unstable_by_key(|&node| (node != center, most(node)));
            keep
        }
        Some(None) => Vec::new(),
        None => {
            let mut keep: Vec<u32> = (0..degrees.len() as u32).collect();
            keep.sort_unstable_by_key(|&node| most(node));
            keep
        }
    };
    let total = keep.len();
    keep.truncate(options.limit.max(1));
    keep.sort_unstable();
    let position: HashMap<u32, usize> = keep
        .iter()
        .enumerate()
        .map(|(i, &node)| (node, i))
        .collect();
    // Only the links that are shown need their sentence. Those of one note
    // follow each other, so its blocks are found once.
    let mut edges = Vec::new();
    for of_note in hits.chunk_by(|a, b| a.source == b.source) {
        let Some(&source) = position.get(&of_note[0].source) else {
            continue;
        };
        let shown: Vec<(usize, &Hit)> = of_note
            .iter()
            .filter_map(|hit| Some((*position.get(&hit.target)?, hit)))
            .collect();
        let text = (options.contexts && !shown.is_empty())
            .then(|| notes.text(of_note[0].source as usize))
            .flatten();
        let contexts = text.as_deref().map(backlink_context::Contexts::new);
        let of_properties = (shown.iter().any(|(_, hit)| hit.link.is_empty()))
            .then(|| text.as_deref().map(properties))
            .flatten()
            .unwrap_or_default();
        let in_properties = metadata::property_links(&of_properties);
        let context = |link: &std::ops::Range<u32>| {
            if link.is_empty() {
                let (key, link) = in_properties.get(link.start as usize)?;
                return Some(backlink_context::in_property(key, link));
            }
            Some(
                contexts
                    .as_ref()?
                    .link(link.start as usize, link.end as usize),
            )
        };
        edges.extend(shown.into_iter().map(|(target, hit)| Edge {
            source,
            target,
            context: context(&hit.link).unwrap_or_default(),
        }));
    }
    let nodes = keep.into_iter().map(|node| {
        let degree = degrees[node as usize] as usize;
        let node = node as usize;
        if node >= count {
            let target = &ghosts[node - count];
            return Node {
                id: target.clone(),
                name: name_of(target),
                ghost: true,
                tags: Vec::new(),
                degree,
            };
        }
        let mut tags = Vec::new();
        notes.read(node, &mut |of_note, _| tags = of_note.to_vec());
        Node {
            id: notes.path(node).to_owned(),
            name: name_of(notes.path(node)),
            ghost: false,
            tags,
            degree,
        }
    });
    Graph {
        nodes: nodes.collect(),
        edges,
        total,
    }
}

/// The request [`graph_json`] reads.
#[derive(Debug, Deserialize)]
pub struct GraphRequest {
    pub notes: Vec<GraphNote>,
    #[serde(flatten)]
    pub options: GraphOptions,
}

/// Builds a graph from JSON (for WebAssembly and the desktop):
/// [`GraphRequest`] in, [`Graph`] out. Errors are in words.
pub fn graph_json(request: &str) -> Result<String, String> {
    let request: GraphRequest = serde_json::from_str(request)
        .map_err(|error| format!("The graph request is invalid: {error}"))?;
    serde_json::to_string(&build(&request.notes, &request.options))
        .map_err(|error| error.to_string())
}
