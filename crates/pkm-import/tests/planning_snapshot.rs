//! Pure planning parity: the browser snapshot path must produce exactly the
//! same probe, plan, prepared bytes and report as the native filesystem path.
//! Synthetic fixtures only; every tree is removed on drop.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};

use pkm_import::{
    plan_import,
    planning::{SourceEntry, read_source},
    planning_pure::{
        build_snapshot, plan_snapshot, probe_snapshot, rebuild_snapshot, validate_path,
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
        let entries = vec![SourceEntry {
            path: path.to_owned(),
            bytes: b"x".to_vec(),
        }];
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
    let entries = vec![SourceEntry {
        path: "Note.md".to_owned(),
        bytes: b"# One\n".to_vec(),
    }];
    let snapshot = build_snapshot(entries, Vec::new(), Vec::new(), false).unwrap();
    let (expected, _) = plan_snapshot("pick", "New vault", &snapshot).unwrap();
    let changed = vec![
        SourceEntry {
            path: "Note.md".to_owned(),
            bytes: b"# Two\n".to_vec(),
        },
        SourceEntry {
            path: "Extra.md".to_owned(),
            bytes: b"# Extra\n".to_vec(),
        },
    ];
    let fresh = build_snapshot(changed, Vec::new(), Vec::new(), false).unwrap();
    let error = rebuild_snapshot("pick", "New vault", &fresh, &expected)
        .err()
        .unwrap();
    assert!(error.to_string().contains("stale"), "{error}");
}
