//! Local text embeddings for retrieval, computed with a pinned ONNX model.
//!
//! Inference uses `tract`, a pure-Rust ONNX runtime, so the same code can later
//! run on mobile and in WASM without a native ONNX Runtime library. Model files
//! are never bundled: callers fetch them into a cache outside the vault, and
//! [`Embedder::open`] checks every file against its pinned SHA-256 before use.

mod install;

use std::fmt;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use tokenizers::Tokenizer;
use tract_onnx::prelude::*;

pub use install::{InstallError, install, uninstall};

const BGE_QUERY: &str = "Represent this sentence for searching relevant passages: ";

/// How a model turns token states into one vector.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pooling {
    Cls,
    Mean,
}

/// One file of a model: where it is in the repository and in the cache, its
/// SHA-256, and its size, which bounds a download.
#[derive(Debug)]
pub struct ModelFile {
    pub name: &'static str,
    pub sha256: &'static str,
    pub bytes: u64,
}

/// A pinned model: repository, revision, files with their SHA-256, and the
/// prompts its model card prescribes for retrieval.
#[derive(Debug)]
pub struct ModelSpec {
    pub name: &'static str,
    pub repo: &'static str,
    pub revision: &'static str,
    pub license: &'static str,
    pub onnx: &'static str,
    pub files: &'static [ModelFile],
    pub pooling: Pooling,
    pub query_prefix: &'static str,
    pub document_prefix: &'static str,
    pub max_tokens: usize,
    /// The cosine below which two notes have nothing to do with each other,
    /// from the notes of the retrieval fixtures.
    pub unrelated: f32,
}

/// The default model until December 2026, an English one. Its files are removed
/// once [`MODEL`] is here, and the retrieval fixtures compare with it.
pub const SNOWFLAKE_ARCTIC_EMBED_XS: ModelSpec = ModelSpec {
    name: "snowflake-arctic-embed-xs",
    repo: "Snowflake/snowflake-arctic-embed-xs",
    revision: "d8c86521100d3556476a063fc2342036d45c106f",
    license: "Apache-2.0",
    onnx: "onnx/model_quantized.onnx",
    files: &[
        ModelFile {
            name: "onnx/model_quantized.onnx",
            sha256: "e6aa5e656466a73d7c3111e9a3378bd13e5b93af30eaac2b3f13fd56692589a1",
            bytes: 22_972_992,
        },
        ModelFile {
            name: "tokenizer.json",
            sha256: "91f1def9b9391fdabe028cd3f3fcc4efd34e5d1f08c3bf2de513ebb5911a1854",
            bytes: 711_649,
        },
    ],
    pooling: Pooling::Cls,
    query_prefix: BGE_QUERY,
    document_prefix: "",
    max_tokens: 512,
    unrelated: 0.86,
};

/// A model for many languages: seven times the download and a fifth of the
/// time per passage, as most of its size is the vocabulary.
pub const BEKKO_EMBEDDING_V1_A8M: ModelSpec = ModelSpec {
    name: "bekko-embedding-v1-a8m",
    repo: "hotchpotch/bekko-embedding-v1-a8m",
    revision: "c721113d59a1d91b447450324f51c4b3332c924a",
    license: "MIT",
    onnx: "onnx/model.onnx",
    files: &[
        ModelFile {
            name: "onnx/model.onnx",
            sha256: "96d8cc6199e96357b21b2fb12f6d7ffd2d4abc7b182fe94b5468fbd6dc819af7",
            bytes: 130_099_079,
        },
        ModelFile {
            name: "tokenizer.json",
            sha256: "8bd47075711f75a143d1b78e01a41cc65c1c591b00d3cfeffc23db07adce1392",
            bytes: 34_363_442,
        },
    ],
    pooling: Pooling::Mean,
    query_prefix: "",
    document_prefix: "",
    max_tokens: 512,
    unrelated: 0.45,
};

/// The model behind search by meaning and similar notes, on every platform.
pub const MODEL: ModelSpec = BEKKO_EMBEDDING_V1_A8M;

impl ModelSpec {
    /// The cache layout shared with `scripts/local_embeddings.py`:
    /// `<cache>/<owner>--<name>/<revision>/<file>`.
    pub fn directory(&self, cache: &Path) -> PathBuf {
        cache.join(self.repo.replace('/', "--")).join(self.revision)
    }

    /// A stable identifier for derived data: vectors from different models,
    /// revisions, or pooling never mix.
    pub fn version(&self) -> String {
        format!("{}@{}", self.name, &self.revision[..12])
    }

    /// Download URLs for every pinned file, for a fetcher outside this crate.
    pub fn urls(&self) -> impl Iterator<Item = (&'static str, String)> + '_ {
        self.files.iter().map(|file| {
            (
                file.name,
                format!(
                    "https://huggingface.co/{}/resolve/{}/{}",
                    self.repo, self.revision, file.name
                ),
            )
        })
    }

    /// The size of the whole download.
    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|file| file.bytes).sum()
    }
}

#[derive(Debug)]
pub enum EmbedError {
    /// A pinned file is not in the cache.
    Missing(PathBuf),
    /// A cached file does not match its pinned SHA-256.
    Checksum {
        path: PathBuf,
        actual: String,
    },
    Io(io::Error),
    Tokenizer(String),
    Model(String),
}

impl fmt::Display for EmbedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Missing(path) => write!(f, "model file is missing: {}", path.display()),
            Self::Checksum { path, actual } => {
                write!(f, "{} has unexpected SHA-256 {actual}", path.display())
            }
            Self::Io(error) => write!(f, "{error}"),
            Self::Tokenizer(error) => write!(f, "tokenizer: {error}"),
            Self::Model(error) => write!(f, "model: {error}"),
        }
    }
}

impl std::error::Error for EmbedError {}

impl From<io::Error> for EmbedError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

fn model_error(error: impl fmt::Display) -> EmbedError {
    EmbedError::Model(error.to_string())
}

/// Returns the lowercase hex SHA-256 of a file.
pub fn file_sha256(path: &Path) -> io::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut digest = Sha256::new();
    let mut buffer = vec![0; 1 << 20];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(hex(digest))
}

fn hex(digest: Sha256) -> String {
    digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Checks that every pinned file of `spec` is cached and intact.
pub fn verify_cache(spec: &ModelSpec, cache: &Path) -> Result<PathBuf, EmbedError> {
    let directory = spec.directory(cache);
    for file in spec.files {
        let path = directory.join(file.name);
        if !path.is_file() {
            return Err(EmbedError::Missing(path));
        }
        let actual = file_sha256(&path)?;
        if actual != file.sha256 {
            return Err(EmbedError::Checksum { path, actual });
        }
    }
    Ok(directory)
}

type Plan = Arc<TypedSimplePlan>;

/// A loaded model ready to embed queries and passages on the current thread.
pub struct Embedder {
    spec: &'static ModelSpec,
    tokenizer: Tokenizer,
    plan: Plan,
    token_types: bool,
}

/// Whether text is a search query or an indexed passage; they use different prompts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Query,
    Document,
}

impl Embedder {
    /// Loads a verified model from the cache. Fails without network access if
    /// any file is missing or altered.
    pub fn open(spec: &'static ModelSpec, cache: &Path) -> Result<Self, EmbedError> {
        let directory = spec.directory(cache);
        let mut files = Vec::with_capacity(spec.files.len());
        for file in spec.files {
            let path = directory.join(file.name);
            files.push(match fs::read(&path) {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    return Err(EmbedError::Missing(path));
                }
                Err(error) => return Err(error.into()),
            });
        }
        let files: Vec<&[u8]> = files.iter().map(Vec::as_slice).collect();
        Self::from_bytes(spec, &files)
    }

    /// Loads a model from its files' bytes, in the order of `spec.files`,
    /// after checking each against its pinned SHA-256.
    pub fn from_bytes(spec: &'static ModelSpec, files: &[&[u8]]) -> Result<Self, EmbedError> {
        for (at, file) in spec.files.iter().enumerate() {
            let Some(bytes) = files.get(at) else {
                return Err(EmbedError::Missing(file.name.into()));
            };
            let actual = hex(Sha256::new_with_prefix(bytes));
            if actual != file.sha256 {
                return Err(EmbedError::Checksum {
                    path: file.name.into(),
                    actual,
                });
            }
        }
        Self::from_checked(spec, files)
    }

    /// [`Embedder::from_bytes`] for a caller that has just checked the files:
    /// the browser does it seven times faster than this code can there.
    pub fn from_checked(spec: &'static ModelSpec, files: &[&[u8]]) -> Result<Self, EmbedError> {
        if files.len() < spec.files.len() {
            return Err(EmbedError::Missing(spec.files[files.len()].name.into()));
        }
        let bytes_of = |name: &str| {
            let at = spec.files.iter().position(|file| file.name == name);
            at.map(|at| files[at])
                .ok_or_else(|| EmbedError::Missing(name.into()))
        };
        let mut tokenizer = Tokenizer::from_bytes(bytes_of("tokenizer.json")?)
            .map_err(|error| EmbedError::Tokenizer(error.to_string()))?;
        tokenizer
            .with_truncation(Some(tokenizers::TruncationParams {
                max_length: spec.max_tokens,
                ..Default::default()
            }))
            .map_err(|error| EmbedError::Tokenizer(error.to_string()))?;
        // Some exported tokenizers pad to a fixed length; texts are encoded one at a time.
        tokenizer.with_padding(None);

        let mut model = tract_onnx::onnx()
            .model_for_read(&mut bytes_of(spec.onnx)?)
            .map_err(model_error)?;
        let inputs = model.input_outlets().map_err(model_error)?.len();
        let token_types = inputs == 3;
        // Keep the export's symbolic batch and sequence dimensions; only fix the type.
        for index in 0..inputs {
            let fact = model.input_fact(index).map_err(model_error)?.clone();
            model
                .set_input_fact(index, fact.with_datum_type(i64::datum_type()))
                .map_err(model_error)?;
        }
        let plan = model
            .into_optimized()
            .map_err(model_error)?
            .into_runnable()
            .map_err(model_error)?;
        Ok(Self {
            spec,
            tokenizer,
            plan,
            token_types,
        })
    }

    pub fn spec(&self) -> &'static ModelSpec {
        self.spec
    }

    /// Embeds one text with the prompt for its role and returns an L2-normalized vector.
    pub fn embed(&self, text: &str, role: Role) -> Result<Vec<f32>, EmbedError> {
        let prefix = match role {
            Role::Query => self.spec.query_prefix,
            Role::Document => self.spec.document_prefix,
        };
        let encoding = self
            .tokenizer
            .encode(format!("{prefix}{text}"), true)
            .map_err(|error| EmbedError::Tokenizer(error.to_string()))?;
        let length = encoding.get_ids().len();
        let ids: Vec<i64> = encoding.get_ids().iter().map(|&id| i64::from(id)).collect();
        let mask: Vec<i64> = encoding
            .get_attention_mask()
            .iter()
            .map(|&value| i64::from(value))
            .collect();
        let to_tensor = |values: Vec<i64>| -> Result<TValue, EmbedError> {
            Ok(tract_ndarray::Array2::from_shape_vec((1, length), values)
                .map_err(model_error)?
                .into_tensor()
                .into())
        };
        let mut feeds: TVec<TValue> = tvec![to_tensor(ids)?, to_tensor(mask.clone())?];
        if self.token_types {
            feeds.push(to_tensor(vec![0; length])?);
        }
        let outputs = self.plan.run(feeds).map_err(model_error)?;
        let hidden = outputs[0]
            .to_plain_array_view::<f32>()
            .map_err(model_error)?;
        let shape = hidden.shape();
        if shape.len() != 3 || shape[0] != 1 || shape[1] != length {
            return Err(EmbedError::Model(format!(
                "unexpected output shape {shape:?}"
            )));
        }
        let width = shape[2];
        let mut vector = vec![0f64; width];
        match self.spec.pooling {
            Pooling::Cls => {
                for (slot, value) in
                    vector
                        .iter_mut()
                        .zip(hidden.slice(tract_ndarray::s![0, 0, ..]))
                {
                    *slot = f64::from(*value);
                }
            }
            Pooling::Mean => {
                let mut count = 0f64;
                for (position, &weight) in mask.iter().enumerate() {
                    if weight == 0 {
                        continue;
                    }
                    count += 1.0;
                    for (slot, value) in
                        vector
                            .iter_mut()
                            .zip(hidden.slice(tract_ndarray::s![0, position, ..]))
                    {
                        *slot += f64::from(*value);
                    }
                }
                vector.iter_mut().for_each(|slot| *slot /= count.max(1.0));
            }
        }
        let norm = vector.iter().map(|value| value * value).sum::<f64>().sqrt();
        Ok(vector
            .into_iter()
            .map(|value| (value / norm.max(f64::MIN_POSITIVE)) as f32)
            .collect())
    }
}

/// Cosine similarity of two L2-normalized vectors.
pub fn cosine(left: &[f32], right: &[f32]) -> f32 {
    left.iter().zip(right).map(|(a, b)| a * b).sum()
}

impl pkm_retrieval::PassageEmbedder for Embedder {
    fn version(&self) -> String {
        self.spec.version()
    }

    fn identity(&self) -> String {
        let spec = self.spec;
        let files: Vec<String> = spec
            .files
            .iter()
            .map(|file| format!("{}={}", file.name, file.sha256))
            .collect();
        format!(
            "{}@{} pooling={:?} query_prefix={:?} document_prefix={:?} max_tokens={} {}",
            spec.repo,
            spec.revision,
            spec.pooling,
            spec.query_prefix,
            spec.document_prefix,
            spec.max_tokens,
            files.join(" ")
        )
    }

    fn unrelated(&self) -> f32 {
        self.spec.unrelated
    }

    fn embed_query(&self, text: &str) -> Result<Vec<f32>, String> {
        self.embed(text, Role::Query)
            .map_err(|error| error.to_string())
    }

    fn embed_document(&self, text: &str) -> Result<Vec<f32>, String> {
        self.embed(text, Role::Document)
            .map_err(|error| error.to_string())
    }
}

/// The model cache for clients: `PKM_MODEL_CACHE`, else `~/.cache/rust-pkm-models`.
pub fn default_cache() -> Option<PathBuf> {
    std::env::var_os("PKM_MODEL_CACHE")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache/rust-pkm-models"))
        })
}

/// Whether `PKM_SEARCH=bm25` keeps this process on search by words.
pub fn switched_off() -> bool {
    std::env::var_os("PKM_SEARCH").is_some_and(|value| value == "bm25")
}

/// Opens the default search model for desktop and MCP from [`default_cache`].
/// Returns `Ok(None)` when `PKM_SEARCH=bm25` keeps search lexical or no cache
/// directory is known. Never downloads: the app offers that ([`install`]),
/// and `scripts/fetch_model.sh` does it by hand.
pub fn open_default() -> Result<Option<Embedder>, EmbedError> {
    if switched_off() {
        return Ok(None);
    }
    match default_cache() {
        Some(cache) => Embedder::open(&MODEL, &cache).map(Some),
        None => Ok(None),
    }
}
