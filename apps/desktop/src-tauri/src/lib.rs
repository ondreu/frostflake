use std::{env, io, path::PathBuf, sync::Arc};

use pkm_core::{EditError, Note, Revision};
use pkm_mesh_native::{
    config::MeshConfig,
    map::{DeviceMap, device_map},
    service::MeshService,
    state::MeshState,
};
use pkm_sync_native::{FileStateStore, SyncConfig, SyncService, SyncStatus};
use pkm_vault_fs::{
    BatchPreview, BatchRequest, BatchResult, Citation, CitationResult, ConflictCopy, ListKind,
    ListPage, NoteTypes, RecoveryReport, RecoverySummary, Resolution, ResolveReceipt, SearchPage,
    Vault, VaultError,
};
use serde::Serialize;

struct Session {
    vault: Arc<Vault>,
    allow_write: bool,
    /// Background sync, when the app owns the vault's replica (`--sync`).
    sync: Option<Arc<SyncService>>,
    /// Serverless sync between the user's devices (`--mesh`), with its
    /// seconds between rounds.
    mesh: Option<(Arc<MeshService>, u64)>,
}

impl Session {
    /// Starts a sync round soon after a write.
    fn wrote(&self) {
        if let Some(sync) = &self.sync {
            sync.notify_write();
        }
    }
}

#[derive(Serialize)]
struct Snapshot {
    path: String,
    source: String,
    revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery_id: Option<String>,
}

impl Snapshot {
    fn new(path: String, note: Note) -> Self {
        Self {
            path,
            revision: note.revision().to_string(),
            source: note.into_source(),
            recovery_id: None,
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum CommandError {
    Conflict { current_revision: String },
    RecoveryRequired { recovery_id: String },
    Failed { code: &'static str, message: String },
}

impl From<VaultError> for CommandError {
    fn from(error: VaultError) -> Self {
        match error {
            VaultError::Edit(EditError::StaleRevision { actual }) => Self::Conflict {
                current_revision: actual.to_string(),
            },
            VaultError::RecoveryRequired { id } => Self::RecoveryRequired { recovery_id: id },
            other => Self::Failed {
                code: other.code(),
                message: other.to_string(),
            },
        }
    }
}

#[tauri::command]
fn can_write(session: tauri::State<'_, Session>) -> bool {
    session.allow_write
}

#[tauri::command]
fn can_batch(session: tauri::State<'_, Session>) -> bool {
    session.allow_write && session.vault.can_batch()
}

#[tauri::command]
fn can_recover(session: tauri::State<'_, Session>) -> bool {
    session.allow_write && session.vault.can_recover()
}

#[tauri::command]
async fn list_recoveries(
    session: tauri::State<'_, Session>,
) -> Result<Vec<RecoverySummary>, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.recovery_summaries()).await
}

#[tauri::command]
async fn read_recovery(
    session: tauri::State<'_, Session>,
    id: String,
) -> Result<RecoveryReport, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.recovery_report(&id)).await
}

#[tauri::command]
async fn acknowledge_recovery(
    session: tauri::State<'_, Session>,
    id: String,
    review_revision: String,
) -> Result<RecoveryReport, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.acknowledge_recovery(&id, &review_revision)).await
}

#[tauri::command]
async fn prune_recovery(
    session: tauri::State<'_, Session>,
    dry_run: bool,
    quiet_days: u32,
    keep_per_path: usize,
    ids: Option<Vec<String>>,
) -> Result<pkm_vault_fs::PruneReport, CommandError> {
    let vault = Arc::clone(&session.vault);
    let options = pkm_vault_fs::PruneOptions {
        quiet: std::time::Duration::from_secs(u64::from(quiet_days) * 24 * 60 * 60),
        keep_per_path,
        dry_run,
        only: ids,
    };
    vault_task(move || vault.prune_recovery(&options, Some("desktop cleanup"))).await
}

/// One folder's direct children for the file explorer: folders, then
/// notes, by name, paginated; hidden entries and links are skipped.
#[tauri::command]
async fn list_folder(
    session: tauri::State<'_, Session>,
    folder: String,
    cursor: Option<String>,
) -> Result<ListPage, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.list_notes(&folder, ListKind::All, cursor.as_deref(), 100)).await
}

/// Every note, base, and sheet this session may read, for the quick
/// switcher.
#[tauri::command]
async fn list_paths(session: tauri::State<'_, Session>) -> Result<Vec<String>, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.list_paths()).await
}

#[tauri::command]
async fn search(
    session: tauri::State<'_, Session>,
    query: String,
    cursor: Option<String>,
) -> Result<SearchPage, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.search(&query, cursor.as_deref(), 5)).await
}

#[tauri::command]
async fn resolve_citation(
    session: tauri::State<'_, Session>,
    citation: Citation,
) -> Result<CitationResult, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.resolve_citation(&citation)).await
}

#[tauri::command]
async fn apply_batch(
    session: tauri::State<'_, Session>,
    request: BatchRequest,
) -> Result<BatchResult, CommandError> {
    if !session.allow_write {
        return Err(CommandError::Failed {
            code: "read_only",
            message: "The vault is open in read-only mode.".into(),
        });
    }
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || vault.apply_batch(request)).await;
    session.wrote();
    result
}

/// What sync is doing, or `None` without `--sync`.
#[tauri::command]
fn sync_status(session: tauri::State<'_, Session>) -> Option<SyncStatus> {
    session.sync.as_ref().map(|sync| sync.status())
}

/// The device map (Settings → Sync), or `None` without `--mesh`.
#[tauri::command]
fn mesh_devices(session: tauri::State<'_, Session>) -> Option<DeviceMap> {
    session.mesh.as_ref().map(|(mesh, interval)| {
        device_map(&mesh.status(), pkm_mesh_native::contacts::now(), *interval)
    })
}

/// Conflict copies in the vault, found by name.
#[tauri::command]
async fn sync_conflicts(
    session: tauri::State<'_, Session>,
) -> Result<Vec<ConflictCopy>, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.conflict_copies()).await
}

/// A conflict copy beside its note, for review.
#[derive(Serialize)]
struct ConflictComparison {
    copy_revision: String,
    /// `None` when the note no longer exists.
    note_revision: Option<String>,
    /// `compare_json` of the note and the copy, or `None` when either is
    /// not UTF-8 text (an image, a PDF).
    comparison: Option<String>,
}

fn parse_revision(revision: &str) -> Result<Revision, CommandError> {
    revision
        .parse::<Revision>()
        .map_err(|error| CommandError::Failed {
            code: "invalid_revision",
            message: error.to_string(),
        })
}

/// Reads a conflict copy and its note and compares them line by line when
/// both are text.
#[tauri::command]
async fn compare_conflict(
    session: tauri::State<'_, Session>,
    copy: String,
) -> Result<ConflictComparison, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        let note_path =
            pkm_core::paths::conflict_note(&copy).ok_or(VaultError::NotAConflictCopy)?;
        let copy = vault.sync_read(&copy)?;
        let note = match vault.sync_read(&note_path) {
            Ok(note) => Some(note),
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
        let text = |bytes: &[u8]| std::str::from_utf8(bytes).ok().map(str::to_owned);
        let comparison = match (note.as_deref().map(text), text(&copy)) {
            (None, Some(copy)) => Some(pkm_core::compare::compare_json("", &copy)),
            (Some(Some(note)), Some(copy)) => Some(pkm_core::compare::compare_json(&note, &copy)),
            _ => None,
        };
        Ok(ConflictComparison {
            copy_revision: Revision::of(&copy).to_string(),
            note_revision: note.map(|note| Revision::of(&note).to_string()),
            comparison,
        })
    })
    .await
}

/// Keeps the note (`keep` = `note`), takes the copy's version into it
/// (`copy`), or restores an orphan copy as its note (`restore`). The
/// version not kept goes to `Conflicts/Resolved/`.
#[tauri::command]
async fn resolve_conflict(
    session: tauri::State<'_, Session>,
    copy: String,
    copy_revision: String,
    keep: String,
    note_revision: Option<String>,
) -> Result<ResolveReceipt, CommandError> {
    if !session.allow_write {
        return Err(CommandError::Failed {
            code: "read_only",
            message: "The vault is open in read-only mode.".into(),
        });
    }
    let copy_revision = parse_revision(&copy_revision)?;
    let note_revision = note_revision.as_deref().map(parse_revision).transpose()?;
    let resolution = match (keep.as_str(), note_revision) {
        ("note", note_revision) => Resolution::KeepNote { note_revision },
        ("copy", Some(note_revision)) => Resolution::UseCopy { note_revision },
        ("restore", None) => Resolution::RestoreNote,
        _ => {
            return Err(CommandError::Failed {
                code: "invalid_request",
                message: "Keep the note, use the copy with the note's revision, or restore an orphan copy.".into(),
            });
        }
    };
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || vault.resolve_conflict(&copy, copy_revision, resolution)).await;
    session.wrote();
    result
}

/// The note's edit units as JSON, the same as the web build computes.
#[tauri::command]
fn note_blocks(source: String) -> String {
    pkm_core::blocks::blocks_json(&source)
}

/// The note's properties for the editor, as JSON (the same as the web build).
#[tauri::command]
fn note_properties(source: String) -> String {
    pkm_retrieval::metadata::properties_json(&source)
}

/// Plans a property edit as one byte patch (JSON, or `null` for no
/// change); the editor writes it with `edit_note`. Errors are
/// `set_frontmatter`'s codes.
#[tauri::command]
fn plan_property_edit(source: String, request: String) -> Result<String, String> {
    pkm_retrieval::metadata::frontmatter_edit_json(&source, &request).map_err(str::to_owned)
}

/// A sheet (CSV text) as a grid: JSON `{"delimiter", "rows"}` or
/// `{"error"}` in words.
#[tauri::command]
fn sheet_grid(source: String) -> String {
    pkm_core::sheet::sheet_json(&source)
}

/// Plans one cell edit as a byte patch (JSON, `null` for no change, or
/// `{"error"}`); the grid writes it with `edit_note`.
#[tauri::command]
fn plan_cell_edit(source: String, row: usize, column: usize, value: String) -> String {
    pkm_core::sheet::cell_edit_json(&source, row, column, &value)
}

/// Plans one Markdown table cell edit in the table unit at `start..end`
/// (JSON patch, `null`, or `{"error"}`); the preview writes it with
/// `edit_note`.
#[tauri::command]
fn plan_table_cell_edit(
    source: String,
    start: usize,
    end: usize,
    row: usize,
    column: usize,
    value: String,
) -> String {
    pkm_core::table::table_cell_edit_json(&source, start, end, row, column, &value)
}

/// Plans one canvas card edit (move, resize, or text) as a byte patch
/// (JSON, `null` for no change, or `{"error", "message"}`); the canvas view
/// writes it with `edit_note`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn plan_canvas_edit(
    source: String,
    id: String,
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    text: Option<String>,
) -> String {
    let edit = pkm_core::canvas::CardEdit {
        x,
        y,
        width,
        height,
        text,
    };
    pkm_core::canvas::card_edit_json(&source, &id, &edit)
}

/// Evaluates a base over the notes this session may read: the `.base` file
/// at `base`, or the automatic base. `now_ms` and `utc_offset_minutes` come
/// from the window, so dates follow the user's clock.
#[tauri::command]
async fn query_base(
    session: tauri::State<'_, Session>,
    base: Option<String>,
    view: usize,
    now_ms: i64,
    utc_offset_minutes: i32,
) -> Result<pkm_retrieval::bases::QueryResult, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.query_base(base.as_deref(), view, now_ms, utc_offset_minutes)).await
}

/// The note graph from explicit links over the notes this session may
/// read: the whole vault, or the notes within `depth` links of `center`.
#[tauri::command]
async fn note_graph(
    session: tauri::State<'_, Session>,
    center: Option<String>,
    depth: usize,
) -> Result<pkm_retrieval::graph::Graph, CommandError> {
    let vault = Arc::clone(&session.vault);
    let options = pkm_retrieval::graph::GraphOptions {
        center,
        depth: depth.clamp(1, 3),
        ..Default::default()
    };
    vault_task(move || vault.graph(&options)).await
}

/// Where a wikilink in `source` leads (file, heading, block), among the
/// files this session may read, or `None` when no file matches.
#[tauri::command]
async fn resolve_link(
    session: tauri::State<'_, Session>,
    source: String,
    target: String,
) -> Result<Option<pkm_retrieval::links::Target>, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        let paths = vault.list_paths()?;
        Ok(pkm_retrieval::links::resolve_wikilink(
            paths, &source, &target,
        ))
    })
    .await
}

/// The vault profile's note types; a batch item of kind `create_note`
/// creates one. Available in read-only mode, where no type is available.
#[tauri::command]
async fn note_types(session: tauri::State<'_, Session>) -> Result<NoteTypes, CommandError> {
    let vault = Arc::clone(&session.vault);
    let can_create = session.allow_write && vault.can_batch();
    vault_task(move || vault.note_types(can_create)).await
}

/// Plans a batch without writing; available in read-only mode too.
#[tauri::command]
async fn preview_batch(
    session: tauri::State<'_, Session>,
    request: BatchRequest,
) -> Result<BatchPreview, CommandError> {
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.preview_batch(&request)).await
}

async fn vault_task<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, VaultError> + Send + 'static,
) -> Result<T, CommandError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| CommandError::Failed {
            code: "worker_failed",
            message: error.to_string(),
        })?
        .map_err(CommandError::from)
}

#[tauri::command]
fn read_note(session: tauri::State<'_, Session>, path: String) -> Result<Snapshot, CommandError> {
    let note = session.vault.read_note(&path)?;
    Ok(Snapshot::new(path, note))
}

#[tauri::command]
async fn edit_note(
    session: tauri::State<'_, Session>,
    path: String,
    revision: String,
    start_byte: usize,
    end_byte: usize,
    replacement: String,
) -> Result<Snapshot, CommandError> {
    if !session.allow_write {
        return Err(CommandError::Failed {
            code: "read_only",
            message: "The vault is open in read-only mode.".into(),
        });
    }
    let revision = revision
        .parse::<Revision>()
        .map_err(|error| CommandError::Failed {
            code: "invalid_revision",
            message: error.to_string(),
        })?;
    let vault = Arc::clone(&session.vault);
    let result = vault_task(move || {
        let receipt =
            vault.edit_note_with_receipt(&path, revision, start_byte..end_byte, &replacement)?;
        let mut snapshot = Snapshot::new(path, receipt.note);
        snapshot.recovery_id = receipt.recovery_id;
        Ok(snapshot)
    })
    .await;
    session.wrote();
    result
}

struct Arguments {
    vault: PathBuf,
    allow_write: bool,
    sync: Option<PathBuf>,
    mesh: Option<PathBuf>,
    profile: Option<PathBuf>,
}

fn arguments() -> io::Result<Arguments> {
    let invalid = || {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "usage: pkm-desktop VAULT [--allow-write] [--sync SETTINGS_FILE | --mesh SETTINGS_FILE] \
             [--profile PROFILE_FILE]",
        )
    };
    let mut args = env::args_os().skip(1);
    let vault = args
        .next()
        .filter(|value| !value.is_empty() && !value.to_string_lossy().starts_with("--"))
        .ok_or_else(invalid)?;
    let mut parsed = Arguments {
        vault: vault.into(),
        allow_write: false,
        sync: None,
        mesh: None,
        profile: None,
    };
    while let Some(flag) = args.next() {
        match flag.to_str() {
            Some("--allow-write") if !parsed.allow_write => parsed.allow_write = true,
            Some("--sync") if parsed.sync.is_none() => {
                parsed.sync = Some(args.next().ok_or_else(invalid)?.into());
            }
            Some("--mesh") if parsed.mesh.is_none() => {
                parsed.mesh = Some(args.next().ok_or_else(invalid)?.into());
            }
            Some("--profile") if parsed.profile.is_none() => {
                parsed.profile = Some(args.next().ok_or_else(invalid)?.into());
            }
            _ => return Err(invalid()),
        }
    }
    if parsed.sync.is_some() && !parsed.allow_write {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "--sync writes what other devices changed into the vault: pass --allow-write",
        ));
    }
    if parsed.mesh.is_some() && !parsed.allow_write {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "--mesh writes what other devices changed into the vault: pass --allow-write",
        ));
    }
    if parsed.mesh.is_some() && parsed.sync.is_some() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "--sync and --mesh are two ways to sync the vault: choose one",
        ));
    }
    Ok(parsed)
}

fn with_commands(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.invoke_handler(tauri::generate_handler![
        can_write,
        can_batch,
        can_recover,
        list_recoveries,
        read_recovery,
        acknowledge_recovery,
        prune_recovery,
        read_note,
        edit_note,
        search,
        resolve_citation,
        preview_batch,
        apply_batch,
        note_types,
        note_blocks,
        list_folder,
        list_paths,
        note_graph,
        note_properties,
        plan_property_edit,
        sheet_grid,
        plan_cell_edit,
        plan_table_cell_edit,
        plan_canvas_edit,
        resolve_link,
        query_base,
        sync_status,
        mesh_devices,
        sync_conflicts,
        compare_conflict,
        resolve_conflict
    ])
}

/// Enables hybrid search when the default model is cached (shared with MCP
/// through `pkm_embed::open_default`); otherwise search stays BM25.
fn with_search_model(mut vault: Vault, index_dir: Option<PathBuf>) -> Vault {
    match pkm_embed::open_default() {
        Ok(Some(embedder)) => {
            vault.set_embedder(Arc::new(embedder));
            if let Some(dir) = index_dir {
                match vault.persist_vectors(&dir) {
                    Ok(loaded) => eprintln!("pkm-desktop: loaded {loaded} cached passage vectors"),
                    Err(error) => eprintln!("pkm-desktop: vectors stay in memory: {error}"),
                }
            }
        }
        Ok(None) => {}
        Err(error) => eprintln!("pkm-desktop: no embedding model, search uses BM25: {error}"),
    }
    eprintln!("pkm-desktop: search ranking {}", vault.ranking());
    vault
}

/// Embeds the vault in the background so the first search does not wait.
fn warm_search_index(vault: &Arc<Vault>) {
    let vault = Arc::clone(vault);
    std::thread::spawn(move || match vault.warm_index() {
        Ok(warmed) if warmed.passages > 0 => eprintln!(
            "pkm-desktop: search index ready: {} passages, {} newly embedded",
            warmed.passages, warmed.embedded
        ),
        Ok(_) => {}
        Err(error) => eprintln!("pkm-desktop: embedding failed, search uses BM25: {error}"),
    });
}

/// Desktop entry point: `pkm-desktop VAULT [--allow-write]`.
pub fn run_desktop() -> Result<(), Box<dyn std::error::Error>> {
    let Arguments {
        vault: path,
        allow_write,
        sync,
        mesh,
        profile,
    } = arguments()?;
    // Take the replica before anything else, so a second owner fails fast.
    let sync = match sync {
        Some(file) => {
            let config = SyncConfig::load(&file).map_err(io::Error::other)?;
            let store = FileStateStore::open_owned(&config.state)?;
            Some((config, store))
        }
        None => None,
    };
    // The mesh device too: opening it takes its owner lock.
    let mesh = match mesh {
        Some(file) => {
            let config = MeshConfig::load(&file).map_err(io::Error::other)?;
            let state = MeshState::open(&config.state)
                .map_err(|error| io::Error::other(format!("mesh state: {error}")))?;
            Some((config, state))
        }
        None => None,
    };
    let session_state = |name| env::var_os(name).filter(|_| allow_write).map(PathBuf::from);
    let index_dir = pkm_vault_fs::default_index_dir(&path);
    let mut vault = Vault::open_session(
        path.clone(),
        session_state("PKM_BATCH_STATE"),
        session_state("PKM_TEST_RECOVERY_STATE"),
    )?;
    // The vault profile lives in app config, outside the vault, shared with MCP.
    if let Some(profile) = pkm_vault_fs::find_profile(&path, profile.as_deref())? {
        eprintln!(
            "pkm-desktop: vault profile {}",
            pkm_vault_fs::profile_hash(&profile)
        );
        vault.set_profile(profile);
    }
    let mut audit_log = None;
    if let Some(log) = session_state("PKM_AUDIT_LOG") {
        let log = Arc::new(pkm_vault_fs::FileAuditLog::open(log, &path)?);
        let client = env::var("PKM_CLIENT_ID").unwrap_or_else(|_| "desktop".into());
        eprintln!("pkm-desktop: recording writes in {}", log.path().display());
        vault.set_audit(log.clone(), &client, &pkm_vault_fs::vault_id(&path));
        audit_log = Some(log);
    }
    let sync = match sync {
        Some((config, store)) => {
            let mut replica = vault.view()?;
            replica.set_scopes(None, None)?;
            if let Some(log) = &audit_log {
                replica.set_audit(log.clone(), "sync", &pkm_vault_fs::vault_id(&path));
            }
            eprintln!(
                "pkm-desktop: syncing the vault as device {} with {}",
                config.device, config.server
            );
            Some(Arc::new(SyncService::start(replica, config, store)))
        }
        None => None,
    };
    let mesh = match mesh {
        Some((config, state)) => {
            // Every file, outside any scope, audited as the mesh's writes.
            let mut replica = vault.view()?;
            replica.set_scopes(None, None)?;
            if let Some(log) = &audit_log {
                replica.set_audit(log.clone(), "mesh", &pkm_vault_fs::vault_id(&path));
            }
            let service = MeshService::start(
                state,
                replica,
                config.settings(),
                Box::new(|message| eprintln!("pkm-desktop: mesh: {message}")),
            )
            .map_err(io::Error::other)?;
            eprintln!(
                "pkm-desktop: serverless sync, listening on {}",
                service.listening()
            );
            service.spawn();
            Some((service, config.interval))
        }
        None => None,
    };
    let vault = Arc::new(with_search_model(vault, index_dir));
    warm_search_index(&vault);
    with_commands(tauri::Builder::default())
        .manage(Session {
            vault,
            allow_write,
            sync,
            mesh,
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

/// Mobile spike entry point. Mobile apps receive no command-line vault, so the
/// spike seeds the synthetic English fixture into an app-private directory on
/// first launch and opens it with test writes enabled. It never touches other
/// storage on the device.
#[cfg(mobile)]
#[tauri::mobile_entry_point]
pub fn run_mobile() {
    use tauri::Manager;

    with_commands(tauri::Builder::default())
        .setup(|app| {
            let path = app.path().app_data_dir()?.join("spike-vault");
            seed_fixture(&path)?;
            let vault = Vault::open_session(path, None, None)?;
            app.manage(Session {
                vault: Arc::new(vault),
                allow_write: true,
                sync: None,
                mesh: None,
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the mobile spike failed to start");
}

#[cfg(mobile)]
fn seed_fixture(path: &std::path::Path) -> io::Result<()> {
    #[derive(serde::Deserialize)]
    struct Fixture {
        files: std::collections::BTreeMap<String, String>,
    }

    if path.exists() {
        return Ok(());
    }
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../../scripts/fixtures/web_fixture.json"
    ))
    .map_err(io::Error::other)?;
    let staging = path.with_extension("seeding");
    if staging.exists() {
        std::fs::remove_dir_all(&staging)?;
    }
    for (relative, source) in fixture.files {
        let target = staging.join(relative);
        std::fs::create_dir_all(target.parent().expect("fixture paths have a parent"))?;
        std::fs::write(target, source)?;
    }
    std::fs::rename(staging, path)
}
