//! The note graph from explicit links: notes, ghost nodes for links to
//! notes that do not exist, and directed edges, for the whole vault or the
//! neighbourhood of one note. No I/O: the caller passes the notes it may
//! read, natively or in WebAssembly, and the apps only lay it out.

use std::collections::{BTreeMap, HashMap, VecDeque};

use serde::{Deserialize, Serialize};

use crate::backlink_context::{self, BacklinkContext};
use crate::links::LinkResolver;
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
            links: metadata::links(text),
        }
    }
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
/// several links between the same two notes stay separate.
struct Hit {
    source: usize,
    target: usize,
    /// Where it is in the note's text.
    link: std::ops::Range<usize>,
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
    let resolver = LinkResolver::new(notes.iter().map(|note| note.path.to_owned()));
    let mut nodes: Vec<Node> = notes
        .iter()
        .map(|note| Node {
            id: note.path.to_owned(),
            name: name_of(note.path),
            ghost: false,
            tags: note.links.tags.clone(),
            degree: 0,
        })
        .collect();
    let index: HashMap<String, usize> = nodes
        .iter()
        .enumerate()
        .map(|(i, node)| (node.id.clone(), i))
        .collect();
    let mut ghosts: HashMap<String, usize> = HashMap::new();
    let mut hits: Vec<Hit> = Vec::new();
    for (from, note) in notes.iter().enumerate() {
        for link in &note.links.links {
            let to = match resolver.resolve(note.path, link) {
                Some(path) => match index.get(&path) {
                    Some(&to) => to,
                    None => continue,
                },
                None => {
                    if !options.ghosts
                        || link.kind == LinkKind::Markdown
                        || !names_a_note(&link.target)
                    {
                        continue;
                    }
                    let key = link.target.trim().to_lowercase();
                    let key = key.strip_suffix(".md").unwrap_or(&key).to_owned();
                    *ghosts.entry(key).or_insert_with(|| {
                        let target = link.target.trim();
                        nodes.push(Node {
                            id: target.to_owned(),
                            name: name_of(target),
                            ghost: true,
                            tags: Vec::new(),
                            degree: 0,
                        });
                        nodes.len() - 1
                    })
                }
            };
            if to != from {
                hits.push(Hit {
                    source: from,
                    target: to,
                    link: link.start_byte..link.end_byte,
                });
            }
        }
    }
    let degrees: BTreeMap<(usize, usize), ()> = hits
        .iter()
        .map(|hit| ((hit.source, hit.target), ()))
        .collect();
    for &(from, to) in degrees.keys() {
        nodes[from].degree += 1;
        nodes[to].degree += 1;
    }
    // The nodes to show: the neighbourhood of the center, or all.
    let mut keep: Vec<usize> = match options.center.as_ref().and_then(|center| index.get(center)) {
        Some(&center) => {
            let mut near: HashMap<usize, Vec<usize>> = HashMap::new();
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
            let mut keep: Vec<usize> = distance.into_keys().collect();
            keep.sort_by_key(|&node| (node != center, std::cmp::Reverse(nodes[node].degree), node));
            keep
        }
        None if options.center.is_some() => Vec::new(),
        None => {
            let mut keep: Vec<usize> = (0..nodes.len()).collect();
            keep.sort_by_key(|&node| (std::cmp::Reverse(nodes[node].degree), node));
            keep
        }
    };
    let total = keep.len();
    keep.truncate(options.limit.max(1));
    keep.sort_unstable();
    let position: HashMap<usize, usize> = keep
        .iter()
        .enumerate()
        .map(|(i, &node)| (node, i))
        .collect();
    // Only the links that are shown need their sentence. Those of one note
    // follow each other, so its blocks are found once.
    let mut open: Option<(usize, backlink_context::Contexts)> = None;
    Graph {
        edges: hits
            .iter()
            .filter_map(|hit| {
                let (source, target) = (*position.get(&hit.source)?, *position.get(&hit.target)?);
                let context = if options.contexts {
                    if open.as_ref().is_none_or(|(note, _)| *note != hit.source) {
                        let text = notes[hit.source].text;
                        open = Some((hit.source, backlink_context::Contexts::new(text)));
                    }
                    let (_, contexts) = open.as_ref()?;
                    contexts.link(hit.link.start, hit.link.end)
                } else {
                    BacklinkContext::default()
                };
                Some(Edge {
                    source,
                    target,
                    context,
                })
            })
            .collect(),
        nodes: keep.into_iter().map(|node| nodes[node].clone()).collect(),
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
