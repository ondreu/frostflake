use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct BatchRequest {
    /// Stable client-generated ID. Resend the original request to resume or replay.
    #[schemars(length(min = 1, max = 128))]
    pub batch_id: String,
    #[schemars(length(min = 1, max = 5))]
    pub items: Vec<BatchItem>,
}

#[derive(Deserialize, Serialize, JsonSchema)]
pub struct BatchItem {
    #[schemars(length(min = 1, max = 128))]
    pub item_id: String,
    /// Vault-relative Markdown path using '/' separators.
    pub path: String,
    #[serde(default)]
    pub citations: Vec<Citation>,
    #[serde(flatten)]
    pub operation: Operation,
}

#[derive(Deserialize, Serialize, JsonSchema)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Operation {
    Create {
        source: String,
    },
    Edit {
        expected_revision: String,
        start_byte: usize,
        end_byte: usize,
        replacement: String,
    },
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct BatchResult {
    pub batch_id: String,
    pub status: BatchStatus,
    pub items: Vec<ItemResult>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BatchStatus {
    Completed,
    Partial,
    Rejected,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct ItemResult {
    pub item_id: String,
    pub path: String,
    #[serde(flatten)]
    pub outcome: ItemOutcome,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ItemOutcome {
    Applied {
        previous_revision: Option<String>,
        revision: String,
    },
    Skipped {
        reason: String,
        existing_path: String,
        revision: String,
    },
    Rejected {
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        expected_revision: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        current_revision: Option<String>,
    },
}

#[derive(Debug, Clone, Deserialize, Serialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Citation {
    pub path: String,
    pub revision: String,
    pub start_byte: usize,
    pub end_byte: usize,
    pub quote_sha256: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum CitationResult {
    Valid { quote: String },
    Stale { current_revision: Option<String> },
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SearchRequest {
    #[schemars(length(min = 1, max = 120))]
    pub query: String,
    pub folder: Option<String>,
    #[schemars(range(min = 1, max = 20))]
    pub limit: Option<usize>,
    pub cursor: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SearchPage {
    pub hits: Vec<SearchHit>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SearchHit {
    pub path: String,
    pub score: usize,
    pub snippet: String,
    pub citation: Citation,
}
