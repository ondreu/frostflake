//! Pure planning parity: the browser snapshot path must produce exactly the
//! same probe, plan, prepared bytes and report as the native filesystem path.
//! Synthetic fixtures only; every tree is removed on drop.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};

use pkm_import::{
    SourceKind, plan_import,
    planning::{SourceEntry, read_source},
    planning_pure::{
        build_snapshot, plan_snapshot, probe_snapshot, rebuild_snapshot, render_report,
        validate_path,
    },
    probe, run_import,
    zip::read_zip_bytes,
};

static NEXT: AtomicUsize = AtomicUsize::new(0);

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("ff-snapshot-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn path(&self) -> &Path {
        &self.0
    }
    fn write(&self, relative: &str, bytes: &[u8]) {
        let full = self.0.join(relative);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, bytes).unwrap();
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn stored_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, bytes) in files {
        let offset = out.len() as u32;
        let name = name.as_bytes();
        out.extend_from_slice(&0x04034b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        // flags, method, time, date
        out.extend_from_slice(&[0u8; 8]);
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name);
        out.extend_from_slice(bytes);
        central.extend_from_slice(&0x02014b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        // flags, method, time, date
        central.extend_from_slice(&[0u8; 8]);
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        central.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name.len() as u16).to_le_bytes());
        central.extend_from_slice(&[0u8; 12]);
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name);
    }
    let central_offset = out.len() as u32;
    let central_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x06054b50u32.to_le_bytes());
    out.extend_from_slice(&[0u8; 4]);
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

/// Same as `stored_zip`, but lets a test declare a size larger than the
/// stored bytes so the reader's bounds can be exercised without a 10 MiB
/// fixture.
fn stored_zip_decl(files: &[(&str, &[u8], u32)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, bytes, size) in files {
        let offset = out.len() as u32;
        let name = name.as_bytes();
        out.extend_from_slice(&0x04034b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        // flags, method, time, date
        out.extend_from_slice(&[0u8; 8]);
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name);
        out.extend_from_slice(bytes);
        central.extend_from_slice(&0x02014b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        // flags, method, time, date
        central.extend_from_slice(&[0u8; 8]);
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&size.to_le_bytes());
        central.extend_from_slice(&(name.len() as u16).to_le_bytes());
        central.extend_from_slice(&[0u8; 12]);
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name);
    }
    let central_offset = out.len() as u32;
    let central_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x06054b50u32.to_le_bytes());
    out.extend_from_slice(&[0u8; 4]);
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn parity(src: &Path, destination: &Path) {
    let snapshot = read_source(src).unwrap();
    let label = src.to_string_lossy();
    let target = destination.to_string_lossy();
    // Probe: same JSON bytes as native.
    assert_eq!(
        serde_json::to_string(&probe_snapshot(&label, &snapshot)).unwrap(),
        serde_json::to_string(&probe(src).unwrap()).unwrap(),
    );
    // Plan: same JSON bytes as native.
    let (pure, prepared) = plan_snapshot(&label, &target, &snapshot).unwrap();
    let native = plan_import(src, destination).unwrap();
    assert_eq!(
        serde_json::to_string(&pure).unwrap(),
        serde_json::to_string(&native).unwrap()
    );
    // Bytes: the native run writes exactly the pure prepared bytes.
    let outcome = run_import(&native).unwrap();
    assert_eq!(outcome.notes_written, pure.counts.notes + 1);
    for item in &prepared {
        let on_disk = fs::read(destination.join(&item.file.destination)).unwrap();
        assert_eq!(on_disk, item.bytes, "{}", item.file.destination);
    }
    assert_eq!(
        fs::read(destination.join(&pure.report_path)).unwrap(),
        outcome.report_text.as_bytes()
    );
}

type FixtureCase = Box<dyn Fn(&Fixture)>;

#[test]
fn pure_plan_matches_native_for_obsidian_plain_notion_and_bear_fixtures() {
    let cases: Vec<FixtureCase> = vec![
        Box::new(|f| {
            f.write(".obsidian/app.json", b"{}");
            f.write("Note.md", b"# Note\r\n");
            f.write("att.png", b"\x89PNG bytes");
        }),
        Box::new(|f| {
            f.write("Journal/2026.md", b"# Today\n");
            f.write("photo.png", b"imagebytes");
        }),
        Box::new(|f| {
            let id = "0123456789abcdef0123456789abcdef";
            f.write(&format!("Page {id}.md"), b"# Page\n");
            f.write("Index.md", format!("See [[Page {id}]]\n").as_bytes());
            f.write("Tasks.csv", b"Name,Status\n");
        }),
        Box::new(|f| {
            f.write("_resources/image.png", b"imagebytes");
            f.write("2026-03-07 Note.md", b"# Note\n#tag\n");
        }),
    ];
    for build in cases {
        let source = Fixture::new();
        build(&source);
        let parent = Fixture::new();
        fs::remove_dir_all(parent.path()).unwrap();
        parity(source.path(), &parent.path().join("Imported"));
    }
}

#[test]
fn unsafe_manifest_paths_are_refused_before_planning() {
    for path in [
        "../escape.md",
        "/absolute.md",
        "a\\b.md",
        "a/../b.md",
        "a//b.md",
        "",
        "a/./b.md",
    ] {
        assert!(validate_path(path).is_err(), "{path} should be refused");
        let entries = vec![declared(path, 1, b"x")];
        assert!(
            build_snapshot(entries, Vec::new(), Vec::new(), false).is_err(),
            "{path}"
        );
    }
    assert!(validate_path("Notes/A.md").is_ok());
}

#[test]
fn skips_duplicates_and_notion_rewrite_are_shared() {
    let source = Fixture::new();
    source.write("Docs/Same.md", b"First\n");
    source.write("Notes/Same.md", b"Second\n");
    source.write("Bad.md", b"\xff\xfe not utf-8\n");
    source.write(".DS_Store", b"junk");
    let snapshot = read_source(source.path()).unwrap();
    let (plan, _) = plan_snapshot("source", "New vault", &snapshot).unwrap();
    assert!(
        plan.files
            .iter()
            .any(|file| file.destination == "Notes/Same 1.md")
    );
    assert!(
        plan.skipped
            .iter()
            .any(|skip| skip.path == "Bad.md" && skip.reason == "not_utf8")
    );
    assert!(
        plan.skipped
            .iter()
            .any(|skip| skip.path == ".DS_Store" && skip.reason == "hidden_or_system")
    );
}

#[test]
fn zip_bytes_reader_is_bounded_and_refuses_malformed_archives() {
    let small = stored_zip(&[("Page.md", b"# Page\n")]);
    let read = read_zip_bytes(&small).unwrap();
    assert_eq!(read.entries.len(), 1);
    assert_eq!(read.entries[0].1, b"# Page\n");
    assert!(read_zip_bytes(b"not a zip at all").is_err());
    // A stored entry that declares more than the per-file limit is named as
    // a skip rather than allocated.
    let huge = stored_zip_decl(&[("big.md", b"tiny", 11 * 1024 * 1024)]);
    let read = read_zip_bytes(&huge).unwrap();
    assert!(read.entries.is_empty());
    assert!(
        read.skipped
            .iter()
            .any(|skip| skip.path == "big.md" && skip.reason == "too_large")
    );
}

#[test]
fn a_changed_snapshot_is_refused_as_stale() {
    let entries = vec![entry("Note.md", b"# One\n")];
    let snapshot = build_snapshot(entries, Vec::new(), Vec::new(), false).unwrap();
    let (expected, _) = plan_snapshot("pick", "New vault", &snapshot).unwrap();
    let changed = vec![
        entry("Note.md", b"# Two\n"),
        entry("Extra.md", b"# Extra\n"),
    ];
    let fresh = build_snapshot(changed, Vec::new(), Vec::new(), false).unwrap();
    let error = rebuild_snapshot("pick", "New vault", &fresh, &expected)
        .err()
        .unwrap();
    assert!(error.to_string().contains("stale"), "{error}");
}

fn entry(path: &str, bytes: &[u8]) -> SourceEntry {
    SourceEntry {
        path: path.to_owned(),
        bytes: bytes.to_vec(),
        size: bytes.len(),
    }
}

fn declared(path: &str, size: usize, bytes: &[u8]) -> SourceEntry {
    SourceEntry {
        path: path.to_owned(),
        bytes: bytes.to_vec(),
        size,
    }
}

/// Ruling t_094f7baa §1: any hidden/system segment is skipped, but every raw
/// validated path still feeds detection, so a manifest with `.obsidian/...`
/// is an Obsidian vault even when that file is not imported.
#[test]
fn hidden_and_system_manifest_entries_are_skipped_but_still_detected() {
    let entries = vec![
        entry(".obsidian/app.json", b"{}"),
        entry(".git/HEAD", b"ref: main"),
        entry(".hidden/note.md", b"secret"),
        entry("Thumbs.db", b"junk"),
        entry("Note.md", b"# Note\n"),
        entry("pic.png", b"img"),
    ];
    let snapshot = build_snapshot(entries, Vec::new(), Vec::new(), false).unwrap();
    let hidden: Vec<_> = snapshot
        .skipped
        .iter()
        .filter(|skip| skip.reason == "hidden_or_system")
        .map(|skip| skip.path.clone())
        .collect();
    assert_eq!(
        hidden,
        vec![
            ".obsidian/app.json",
            ".git/HEAD",
            ".hidden/note.md",
            "Thumbs.db",
        ]
    );
    assert_eq!(snapshot.entries.len(), 2);
    assert!(
        !snapshot
            .entries
            .iter()
            .any(|item| item.path.starts_with('.') || item.path == "Thumbs.db")
    );
    assert_eq!(
        probe_snapshot("pick", &snapshot).kind,
        SourceKind::ObsidianVault
    );
    let (plan, _) = plan_snapshot("pick", "New vault", &snapshot).unwrap();
    assert!(
        !plan
            .files
            .iter()
            .any(|file| file.source.starts_with('.') || file.source == "Thumbs.db")
    );
}

#[test]
fn only_hidden_manifest_still_detects_obsidian_with_zero_files() {
    let snapshot = build_snapshot(
        vec![entry(".obsidian/app.json", b"{}")],
        Vec::new(),
        Vec::new(),
        false,
    )
    .unwrap();
    assert!(snapshot.entries.is_empty());
    let probe = probe_snapshot("pick", &snapshot);
    assert_eq!(probe.kind, SourceKind::ObsidianVault);
    assert_eq!(probe.counts.notes, 0);
}

/// Ruling t_094f7baa §4.1: a file directly inside a folder at depth 32 is
/// kept; 33 folder segments are `too_deep`.
#[test]
fn depth_boundary_keeps_32_folder_segments_and_skips_33() {
    let folders = |count: usize| {
        (1..=count)
            .map(|at| format!("d{at}"))
            .collect::<Vec<_>>()
            .join("/")
    };
    let at32 = format!("{}/Note.md", folders(32));
    let at33 = format!("{}/Note.md", folders(33));
    let snapshot = build_snapshot(
        vec![entry(&at32, b"# kept\n"), entry(&at33, b"# deep\n")],
        Vec::new(),
        Vec::new(),
        false,
    )
    .unwrap();
    assert_eq!(snapshot.entries.len(), 1, "{:?}", snapshot.skipped);
    assert_eq!(snapshot.entries[0].path, at32);
    assert!(
        snapshot
            .skipped
            .iter()
            .any(|skip| skip.path == at33 && skip.reason == "too_deep"),
        "{:?}",
        snapshot.skipped
    );
}

#[test]
fn report_uses_the_neutral_undo_line() {
    let snapshot = build_snapshot(
        vec![entry("Note.md", b"# Note\n")],
        Vec::new(),
        Vec::new(),
        false,
    )
    .unwrap();
    let (plan, _) = plan_snapshot("pick", "New vault", &snapshot).unwrap();
    let text = render_report(&plan, &[], 1, 0, &["Note.md".to_owned()]);
    assert!(
        text.contains(
            "Undo: delete the destination folder or vault; the source was never changed.\n"
        ),
        "{text}"
    );
}

/// Ruling t_094f7baa §2: declared size drives both limits even when the
/// manifest carries no bytes. The 200 MiB total is exact, not rounded up.
#[test]
fn declared_size_boundaries_limit_per_file_and_total() {
    const MIB: usize = 1024 * 1024;
    let snapshot = build_snapshot(
        vec![
            declared("exact.md", 10 * MIB, b"tiny"),
            declared("over.md", 10 * MIB + 1, b"tiny"),
            declared("exact.png", 10 * MIB, b"tiny"),
            declared("over.png", 10 * MIB + 1, b"tiny"),
        ],
        Vec::new(),
        Vec::new(),
        false,
    )
    .unwrap();
    assert_eq!(snapshot.entries.len(), 2);
    for path in ["over.md", "over.png"] {
        assert!(
            snapshot
                .skipped
                .iter()
                .any(|skip| skip.path == path && skip.reason == "too_large"),
            "{path}: {:?}",
            snapshot.skipped
        );
    }
    let (plan, _) = plan_snapshot("pick", "New vault", &snapshot).unwrap();
    assert_eq!(plan.files.len(), 2);
    assert_eq!(plan.counts.skipped, 2);

    let mut entries = vec![declared("Note.md", 10 * MIB, b"tiny")];
    for at in 0..20 {
        entries.push(declared(&format!("att-{at:02}.png"), 10 * MIB, b"tiny"));
    }
    let snapshot = build_snapshot(entries, Vec::new(), Vec::new(), false).unwrap();
    assert_eq!(snapshot.entries.len(), 20, "{:?}", snapshot.skipped);
    assert!(
        snapshot
            .skipped
            .iter()
            .any(|skip| skip.path == "att-19.png" && skip.reason == "size_limit"),
        "{:?}",
        snapshot.skipped
    );
    let (plan, _) = plan_snapshot("pick", "New vault", &snapshot).unwrap();
    assert_eq!(plan.files.len(), 20);
}

#[test]
fn bytes_never_shrink_a_declared_size() {
    const MIB: usize = 1024 * 1024;
    let bytes = vec![b'x'; 10 * MIB + 1];
    let snapshot = build_snapshot(
        vec![declared("Note.md", 1, &bytes)],
        Vec::new(),
        Vec::new(),
        false,
    )
    .unwrap();
    assert!(snapshot.entries.is_empty());
    assert!(
        snapshot
            .skipped
            .iter()
            .any(|skip| skip.reason == "too_large")
    );
}
