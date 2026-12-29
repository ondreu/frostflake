//! The import contract, proven on synthetic fixtures only: no real vault,
//! no user data, no network. Every test creates and removes its own tree.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};

use pkm_import::{
    ImportError, ImportPlan, SourceKind, plan_import, plan_objects, probe, run_import, suggest,
};

static NEXT: AtomicUsize = AtomicUsize::new(0);

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("ff-import-{}-{n}", std::process::id()));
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

    fn read(&self, relative: &str) -> Vec<u8> {
        fs::read(self.0.join(relative)).unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn tree_hash(root: &Path) -> Vec<(String, Vec<u8>)> {
    fn walk(root: &Path, at: &Path, out: &mut Vec<(String, Vec<u8>)>) {
        let mut entries: Vec<_> = fs::read_dir(at)
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        entries.sort();
        for entry in entries {
            let name = entry
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if entry.is_dir() {
                walk(root, &entry, out);
            } else {
                out.push((name, fs::read(&entry).unwrap()));
            }
        }
    }
    let mut out = Vec::new();
    walk(root, root, &mut out);
    out
}

/// A stored (uncompressed) ZIP writer: enough to feed the detector a real
/// Notion export archive without pulling a zip crate into the test.
fn stored_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central = Vec::new();
    for (name, bytes) in files {
        let offset = out.len() as u32;
        let name = name.as_bytes();
        out.extend_from_slice(&0x04034b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&0u16.to_le_bytes()); // method: stored
        out.extend_from_slice(&0u16.to_le_bytes()); // time
        out.extend_from_slice(&0u16.to_le_bytes()); // date
        out.extend_from_slice(&0u32.to_le_bytes()); // crc
        out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name);
        out.extend_from_slice(bytes);

        central.extend_from_slice(&0x02014b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes()); // made by
        central.extend_from_slice(&20u16.to_le_bytes()); // needed
        central.extend_from_slice(&0u16.to_le_bytes()); // flags
        central.extend_from_slice(&0u16.to_le_bytes()); // method: stored
        central.extend_from_slice(&0u16.to_le_bytes()); // time
        central.extend_from_slice(&0u16.to_le_bytes()); // date
        central.extend_from_slice(&0u32.to_le_bytes()); // crc
        central.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        central.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // disk start
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name);
    }
    let central_offset = out.len() as u32;
    let central_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x06054b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&(files.len() as u16).to_le_bytes());
    out.extend_from_slice(&central_size.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[test]
fn detects_an_obsidian_vault_by_its_configuration_folder() {
    let fixture = Fixture::new();
    fixture.write(".obsidian/app.json", b"{}");
    fixture.write("Note.md", b"# Note\n");
    let result = probe(fixture.path()).unwrap();
    assert_eq!(result.kind, SourceKind::ObsidianVault);
    assert_eq!(result.counts.notes, 1);
}

#[test]
fn detects_a_plain_markdown_folder_without_configuration() {
    let fixture = Fixture::new();
    fixture.write("Journal/2026.md", b"# Today\n");
    fixture.write("photo.png", b"imagebytes");
    let result = probe(fixture.path()).unwrap();
    assert_eq!(result.kind, SourceKind::PlainMarkdown);
    assert_eq!(result.counts.notes, 1);
    assert_eq!(result.counts.attachments, 1);
}

#[test]
fn detects_a_notion_folder_by_its_id_suffixes() {
    let fixture = Fixture::new();
    fixture.write(
        "Project 0123456789abcdef0123456789abcdef.md",
        b"# Project\n",
    );
    fixture.write(
        "Tasks 0123456789abcdef0123456789abcdef.csv",
        b"Name,Status\n",
    );
    let result = probe(fixture.path()).unwrap();
    assert_eq!(result.kind, SourceKind::NotionFolder);
    assert_eq!(result.counts.notes, 2);
}

#[test]
fn detects_a_notion_zip_archive() {
    let fixture = Fixture::new();
    let zip = stored_zip(&[(
        "Export/Page 0123456789abcdef0123456789abcdef.md",
        b"# Page\n",
    )]);
    fixture.write("export.zip", &zip);
    let result = probe(&fixture.path().join("export.zip")).unwrap();
    assert_eq!(result.kind, SourceKind::NotionZip);
    assert_eq!(result.counts.notes, 1);
}

#[test]
fn detects_a_bear_style_export_by_its_resources_folder() {
    let fixture = Fixture::new();
    fixture.write("_resources/image.png", b"imagebytes");
    fixture.write("2026-03-07 Note.md", b"# Note\n#tag\n");
    let result = probe(fixture.path()).unwrap();
    assert_eq!(result.kind, SourceKind::BearMarkdown);
    assert_eq!(result.counts.notes, 1);
}

#[test]
fn repeated_probes_are_byte_identical() {
    let fixture = Fixture::new();
    fixture.write("A.md", b"# A\n");
    fixture.write("B.md", b"# B\n");
    let first = serde_json::to_string(&probe(fixture.path()).unwrap()).unwrap();
    let second = serde_json::to_string(&probe(fixture.path()).unwrap()).unwrap();
    assert_eq!(first, second);
}

#[test]
fn refuses_an_existing_destination_without_touching_it() {
    let source = Fixture::new();
    source.write("A.md", b"# A\n");
    let target = Fixture::new();
    target.write("keep.md", b"do not touch\n");
    let error = plan_import(source.path(), target.path()).err().unwrap();
    assert!(error.to_string().contains("destination"), "{error}");
    assert_eq!(target.read("keep.md"), b"do not touch\n");
}

#[test]
fn refuses_a_destination_inside_the_source() {
    let source = Fixture::new();
    source.write("A.md", b"# A\n");
    let target = source.path().join("Imported");
    let error = plan_import(source.path(), &target).err().unwrap();
    assert!(error.to_string().contains("source"), "{error}");
    assert!(!target.exists());
}

#[test]
fn round_trip_preserves_bytes_and_names_every_change() {
    let source = Fixture::new();
    source.write("Poznámka.md", b"---\ntitle: A\n---\r\n# A\r\n");
    source.write("Docs/Same.md", b"First body\n");
    source.write("Notes/Same.md", b"Second body, see [[Docs/Same]]\n");
    source.write("Notes/Missing target.md", b"See [[No such note]]\n");
    let target = Fixture::new();
    fs::remove_dir_all(target.path()).unwrap();
    let destination = target.path().join("Imported vault");

    let plan = plan_import(source.path(), &destination).unwrap();
    assert_eq!(plan.counts.notes, 4);
    assert_eq!(plan.counts.frontmatter, 1);
    assert!(plan.counts.links_broken >= 1);
    let run = run_import(&plan).unwrap();

    assert_eq!(run.notes_written, 5); // four notes plus the report
    assert_eq!(
        fs::read(destination.join("Poznámka.md")).unwrap(),
        b"---\ntitle: A\n---\r\n# A\r\n"
    );
    let names: Vec<_> = fs::read_dir(destination.join("Docs"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert!(names.contains(&"Same.md".to_owned()));
    let nested: Vec<_> = fs::read_dir(destination.join("Notes"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    // Two notes of one name in two folders keep it, and their links.
    assert!(nested.iter().any(|name| name == "Same.md"), "{nested:?}");
    assert_eq!(
        fs::read(destination.join("Notes/Same.md")).unwrap(),
        b"Second body, see [[Docs/Same]]\n"
    );

    let report = fs::read_to_string(destination.join(&plan.report_path)).unwrap();
    assert!(report.contains("Notes/Same.md"), "{report}");
    assert!(report.contains("No such note"), "{report}");
    assert_eq!(tree_hash(source.path()).len(), 4); // the source never changed
}

#[test]
fn notion_id_suffixes_are_stripped_and_links_rewritten() {
    let source = Fixture::new();
    let id = "0123456789abcdef0123456789abcdef";
    source.write(format!("Page {id}.md").as_str(), b"# Page\n");
    source.write("Index.md", format!("See [[Page {id}]]\n").as_bytes());
    let target = Fixture::new();
    fs::remove_dir_all(target.path()).unwrap();
    let destination = target.path().join("Imported");

    let plan = plan_import(source.path(), &destination).unwrap();
    assert!(
        plan.files
            .iter()
            .any(|file| file.destination == "Page.md" && file.changed)
    );
    assert!(plan.counts.links_resolved >= 1);
    let run = run_import(&plan).unwrap();
    assert_eq!(run.notes_written, 3);
    assert!(destination.join("Page.md").exists());
    let report = fs::read_to_string(destination.join(&plan.report_path)).unwrap();
    assert!(report.contains("Page.md"), "{report}");
}

#[test]
fn links_in_a_table_follow_a_renamed_note() {
    let source = Fixture::new();
    let id = "0123456789abcdef0123456789abcdef";
    source.write(format!("Pump {id}.md").as_str(), b"# Pump\n");
    let row = |name: &str| {
        format!("| a | b |\n| - | - |\n| [[{name}\\|the pump]] | ![[{name}#Use\\|200]] |\n")
    };
    source.write("Index.md", row(&format!("Pump {id}")).as_bytes());
    let target = Fixture::new();
    fs::remove_dir_all(target.path()).unwrap();
    let destination = target.path().join("Imported");

    let plan = plan_import(source.path(), &destination).unwrap();
    assert_eq!(plan.counts.links_broken, 0);
    run_import(&plan).unwrap();
    assert_eq!(
        fs::read_to_string(destination.join("Index.md")).unwrap(),
        row("Pump")
    );
}

#[test]
fn a_partial_run_names_every_skipped_item() {
    let source = Fixture::new();
    source.write("Good.md", b"# Good\n");
    source.write("Bad.md", b"\xff\xfe not utf-8\n");
    source.write(".DS_Store", b"junk");
    let target = Fixture::new();
    fs::remove_dir_all(target.path()).unwrap();
    let destination = target.path().join("Imported");

    let plan = plan_import(source.path(), &destination).unwrap();
    assert!(
        plan.skipped.iter().any(|skip| skip.path == ".DS_Store"),
        "{:?}",
        plan.skipped
    );
    let run = run_import(&plan).unwrap();
    assert_eq!(run.notes_written, 2);
    // A note that is not text is still the person's file.
    assert_eq!(
        fs::read(destination.join("Bad.md")).unwrap(),
        b"\xff\xfe not utf-8\n"
    );
    assert_eq!(run.attachments_written, 1);
    let report = fs::read_to_string(destination.join(&plan.report_path)).unwrap();
    assert!(
        report.contains("Bad.md") && report.contains(".DS_Store"),
        "{report}"
    );
}

#[test]
fn a_malformed_zip_is_refused() {
    let fixture = Fixture::new();
    fixture.write("broken.zip", b"not a zip at all");
    let error: ImportError = probe(&fixture.path().join("broken.zip")).err().unwrap();
    assert!(error.to_string().contains("zip"), "{error}");
}

#[test]
fn a_file_too_large_to_read_is_copied_from_the_source() {
    let source = Fixture::new();
    source.write("Note.md", b"![[film.mp4]]\n");
    let film = vec![7u8; 11 * 1024 * 1024];
    source.write("film.mp4", &film);
    source.write("Huge.md", &film);
    let target = Fixture::new();
    let destination = target.path().join("Imported");
    let plan = plan_import(source.path(), &destination).unwrap();
    assert_eq!(plan.skipped, []);
    run_import(&plan).unwrap();
    assert!(fs::read(destination.join("film.mp4")).unwrap() == film);
    assert!(fs::read(destination.join("Huge.md")).unwrap() == film);
}

#[test]
fn objects_are_written_as_a_copy_and_never_twice() {
    let source = Fixture::new();
    source.write(".obsidian/app.json", b"{}");
    source.write(
        "Books/Dune.md",
        b"---\nrating: 5\n---\n[[Emma]] ![[cover.png]]\n",
    );
    source.write("Books/Emma.md", b"[Dune](Dune.md)\n");
    source.write("Loose.md", b"Text\n");
    source.write("img/cover.png", &vec![1u8; 11 * 1024 * 1024]);
    let before = tree_hash(source.path());
    let (_, found) = suggest(source.path()).unwrap();
    let target = Fixture::new();
    let destination = target.path().join("Objects");
    let plan = plan_objects(source.path(), &destination, &found.as_suggested()).unwrap();
    assert!(!destination.exists(), "a plan writes nothing");
    let run = run_import(&plan).unwrap();
    assert_eq!(run.skipped.len(), plan.skipped.len(), "{:?}", run.skipped);
    assert_eq!(tree_hash(source.path()), before, "the source never changed");

    let written = tree_hash(&destination);
    let mut expected: Vec<&str> = plan
        .files
        .iter()
        .map(|file| file.destination.as_str())
        .chain([
            plan.report_path.as_str(),
            plan.objects.as_ref().unwrap().changes_path.as_str(),
        ])
        .collect();
    let mut found: Vec<&str> = written.iter().map(|(path, _)| path.as_str()).collect();
    expected.sort_unstable();
    found.sort_unstable();
    assert_eq!(found, expected);
    assert!(
        fs::read(destination.join("Attachments/cover.png")).unwrap() == vec![1u8; 11 * 1024 * 1024]
    );

    // A second run, or one after the source changed, is refused.
    assert!(run_import(&plan).is_err());
    source.write("Books/Emma.md", b"changed\n");
    let other = ImportPlan {
        destination: target.path().join("Again").to_string_lossy().into_owned(),
        ..plan
    };
    assert!(
        run_import(&other)
            .unwrap_err()
            .to_string()
            .contains("stale")
    );
    assert!(!target.path().join("Again").exists());
}

#[test]
fn refuses_a_destination_with_dot_parts() {
    let root = Fixture::new();
    let source = root.path().join("s");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("A.md"), "# A\n").unwrap();
    let cases = [
        source.join("..").join("s").join("Imported"),
        root.path()
            .join("missing")
            .join("..")
            .join("s")
            .join("Imported"),
    ];
    for target in cases {
        let error = plan_import(&source, &target).expect_err("refused");
        assert!(error.to_string().contains(".."), "{error}");
        assert!(!source.join("Imported").exists());
    }
}

#[test]
fn apply_refuses_dot_parts_and_a_symlinked_parent_inside_the_source() {
    let root = Fixture::new();
    let source = root.path().join("s");
    fs::create_dir_all(&source).unwrap();
    fs::write(source.join("A.md"), "# A\n").unwrap();
    let good = root.path().join("good").join("Imported");
    let plan = plan_import(&source, &good).unwrap();
    // The same plan pointed at a `..` path is refused on apply, and nothing
    // is created inside the source.
    let sneaky = root
        .path()
        .join("missing")
        .join("..")
        .join("s")
        .join("Imported");
    let bad = ImportPlan {
        destination: sneaky.to_string_lossy().into_owned(),
        ..plan
    };
    let error = run_import(&bad).unwrap_err();
    assert!(error.to_string().contains(".."), "{error}");
    assert!(!source.join("Imported").exists());
    // An existing folder that is not a stopped import is still refused.
    let taken = root.path().join("taken");
    fs::create_dir_all(&taken).unwrap();
    fs::write(taken.join("keep.md"), "keep\n").unwrap();
    assert!(plan_import(&source, &taken).is_err());
    assert_eq!(fs::read(taken.join("keep.md")).unwrap(), b"keep\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        // A symlink inside the source may not lead out of it.
        let outside = root.path().join("outside");
        fs::create_dir_all(&outside).unwrap();
        symlink(&outside, source.join("escape")).unwrap();
        let error =
            plan_import(&source, &source.join("escape").join("Imported")).expect_err("refused");
        assert!(error.to_string().contains("source"), "{error}");
        assert!(!outside.join("Imported").exists());
        // A symlinked parent outside the source that points into it is refused.
        let elsewhere = root.path().join("elsewhere");
        fs::create_dir_all(&elsewhere).unwrap();
        symlink(&source, elsewhere.join("into")).unwrap();
        let error =
            plan_import(&source, &elsewhere.join("into").join("Imported")).expect_err("refused");
        assert!(error.to_string().contains("source"), "{error}");
        assert!(!source.join("Imported").exists());
    }
}

#[test]
fn a_link_that_would_start_resolving_is_named_in_the_plan_and_report() {
    let source = Fixture::new();
    source.write("Page 0123456789abcdef0123456789abcdef.md", b"# Page\n");
    source.write("Other.md", b"See [[Page]].\n");
    let target = Fixture::new();
    fs::remove_dir_all(target.path()).unwrap();
    let destination = target.path().join("Imported");
    let plan = plan_import(source.path(), &destination).unwrap();
    let json = serde_json::to_value(&plan).unwrap();
    let named = json["link_problems"]
        .as_array()
        .expect("named link problems");
    assert!(
        named
            .iter()
            .any(|line| line.as_str() == Some("Other.md: [[Page]]")),
        "{named:?}"
    );
    let report = pkm_import::planning_pure::finish(&plan, Vec::new()).report_text;
    assert!(report.contains("Other.md: [[Page]]"), "{report}");
}

#[test]
fn a_stopped_import_can_be_finished_without_deleting_anything() {
    let source = Fixture::new();
    source.write("One.md", b"# One\n");
    source.write("Sub/Two.md", b"# Two\n");
    source.write("Three.md", b"# Three\n");
    let target = Fixture::new();
    fs::remove_dir_all(target.path()).unwrap();
    let destination = target.path().join("Imported");
    let plan = plan_import(source.path(), &destination).unwrap();
    // Simulate an import that stopped after the first file and its folder.
    fs::create_dir_all(destination.join("Sub")).unwrap();
    let first = plan
        .files
        .iter()
        .find(|file| file.destination == "One.md")
        .unwrap();
    fs::write(
        destination.join(&first.destination),
        fs::read(source.path().join(&first.source)).unwrap(),
    )
    .unwrap();
    // A retry sees the half-written folder as one that can be finished.
    let resumed = plan_import(source.path(), &destination).unwrap();
    assert_eq!(serde_json::to_value(&resumed).unwrap()["resume"], true);
    let run = run_import(&resumed).unwrap();
    assert!(run.skipped.is_empty(), "{:?}", run.skipped);
    assert_eq!(
        fs::read(destination.join("Sub/Two.md")).unwrap(),
        b"# Two\n"
    );
    assert_eq!(
        fs::read(destination.join("Three.md")).unwrap(),
        b"# Three\n"
    );
    assert_eq!(fs::read(destination.join("One.md")).unwrap(), b"# One\n");
    assert!(destination.join(&resumed.report_path).exists());
}

#[test]
fn a_stopped_import_with_an_extra_file_is_not_finished_or_deleted() {
    let source = Fixture::new();
    source.write("One.md", b"# One\n");
    source.write("Two.md", b"# Two\n");
    let target = Fixture::new();
    fs::remove_dir_all(target.path()).unwrap();
    let destination = target.path().join("Imported");
    let plan = plan_import(source.path(), &destination).unwrap();
    fs::create_dir_all(&destination).unwrap();
    let first = plan
        .files
        .iter()
        .find(|file| file.destination == "One.md")
        .unwrap();
    fs::write(
        destination.join(&first.destination),
        fs::read(source.path().join(&first.source)).unwrap(),
    )
    .unwrap();
    fs::write(destination.join("keep.md"), b"keep\n").unwrap();
    let error = plan_import(source.path(), &destination).unwrap_err();
    assert!(error.to_string().contains("destination"), "{error}");
    assert_eq!(fs::read(destination.join("keep.md")).unwrap(), b"keep\n");
    assert!(!destination.join("Two.md").exists());
}

#[test]
fn an_import_stopped_inside_a_file_can_be_finished() {
    let source = Fixture::new();
    source.write("One.md", b"# One\n");
    source.write("Two.md", b"# Two\n");
    let target = Fixture::new();
    let destination = target.path().join("Imported");
    fs::create_dir_all(&destination).unwrap();
    fs::write(destination.join("One.md"), b"# One\n").unwrap();
    fs::write(destination.join(".frostflake-import.part"), b"# T").unwrap();
    let plan = plan_import(source.path(), &destination).unwrap();
    assert!(plan.resume);
    let run = run_import(&plan).unwrap();
    assert!(run.skipped.is_empty(), "{:?}", run.skipped);
    assert_eq!(fs::read(destination.join("Two.md")).unwrap(), b"# Two\n");
    assert!(!destination.join(".frostflake-import.part").exists());
}

const PROPS: &[u8] =
    b"---\nstatus: Open\nabout: \"[[Page 0123456789abcdef0123456789abcdef]]\"\n---\n";
const FOLLOWED: &str = "---\nstatus: Open\nabout: \"[[Page]]\"\n---\n";
const ID: &str = "0123456789abcdef0123456789abcdef";

/// The properties of a canvas, drawing or table are in a hidden note beside it.
fn with_properties() -> Vec<(String, Vec<u8>)> {
    [
        (format!("Page {ID}.md"), b"# Page\n".to_vec()),
        ("A/Map.canvas".to_owned(), b"{}".to_vec()),
        ("A/.Map.canvas.properties.md".to_owned(), PROPS.to_vec()),
        (format!("A/Parts {ID}.csv"), b"a,b\n".to_vec()),
        (
            format!("A/.Parts {ID}.csv.properties.md"),
            b"---\nstatus: Parts\n---\n".to_vec(),
        ),
        // Properties without their file, and any other hidden note.
        ("A/.Gone.canvas.properties.md".to_owned(), PROPS.to_vec()),
        ("A/.secret.md".to_owned(), b"no\n".to_vec()),
    ]
    .into()
}

#[test]
fn hidden_properties_come_with_their_file_from_a_folder_and_a_zip() {
    let files = with_properties();
    let folder = Fixture::new();
    for (path, bytes) in &files {
        folder.write(path, bytes);
    }
    let borrowed: Vec<(&str, &[u8])> = files
        .iter()
        .map(|(path, bytes)| (path.as_str(), bytes.as_slice()))
        .collect();
    let zipped = Fixture::new();
    zipped.write("export.zip", &stored_zip(&borrowed));
    for source in [folder.path().to_owned(), zipped.path().join("export.zip")] {
        let out = Fixture::new();
        let target = out.path().join("New");
        let plan = plan_import(&source, &target).unwrap();
        assert_eq!((plan.counts.notes, plan.counts.attachments), (2, 1));
        let left: Vec<&str> = plan.skipped.iter().map(|skip| skip.path.as_str()).collect();
        assert_eq!(left.len(), 2, "{left:?}");
        assert!(left.contains(&"A/.Gone.canvas.properties.md") && left.contains(&"A/.secret.md"));
        run_import(&plan).unwrap();
        let text = |path: &str| fs::read_to_string(target.join(path)).unwrap();
        assert_eq!(text("A/.Map.canvas.properties.md"), FOLLOWED);
        // The table lost its id, and its properties went with it.
        assert_eq!(text("A/Parts.csv"), "a,b\n");
        assert_eq!(
            text("A/.Parts.csv.properties.md"),
            "---\nstatus: Parts\n---\n"
        );
        assert!(!target.join("A/.secret.md").exists());
    }
}

#[test]
fn a_file_renamed_by_the_import_keeps_its_own_properties() {
    let source = Fixture::new();
    // Two tables whose names are one without their ids.
    let other = "fedcba9876543210fedcba9876543210";
    for (id, status) in [(ID, "One"), (other, "Two")] {
        source.write(&format!("Parts {id}.csv"), status.as_bytes());
        source.write(
            &format!(".Parts {id}.csv.properties.md"),
            format!("---\nstatus: {status}\n---\n").as_bytes(),
        );
    }
    let out = Fixture::new();
    let target = out.path().join("New");
    run_import(&plan_import(source.path(), &target).unwrap()).unwrap();
    for name in ["Parts.csv", "Parts 1.csv"] {
        let status = fs::read_to_string(target.join(name)).unwrap();
        let kept = fs::read_to_string(target.join(format!(".{name}.properties.md"))).unwrap();
        assert_eq!(kept, format!("---\nstatus: {status}\n---\n"), "{name}");
    }
}

#[test]
fn an_exported_vault_that_is_imported_has_the_same_properties() {
    let source = Fixture::new();
    source.write("Ada.md", b"# Ada\n");
    source.write("A/Map.canvas", br#"{"nodes":[],"edges":[]}"#);
    source.write("A/Sketch.excalidraw", b"{}");
    source.write("Data.csv", b"a,b\n");
    let vault = pkm_vault_fs::Vault::open(source.path()).unwrap();
    for file in ["A/Map.canvas", "A/Sketch.excalidraw", "Data.csv"] {
        let text = format!("---\nis: {file}\nwho: \"[[Ada]]\"\n---\n");
        vault.create_companion(file, &text).unwrap();
    }
    let out = Fixture::new();
    let archive = out.path().join("export.zip");
    pkm_vault_fs::export_vault(source.path(), &archive, true, &mut |_| true).unwrap();
    for (name, from) in [("folder", source.path()), ("zip", archive.as_path())] {
        let target = out.path().join(name);
        run_import(&plan_import(from, &target).unwrap()).unwrap();
        for (path, bytes) in tree_hash(source.path()) {
            if !path.starts_with(".frostflake") {
                assert_eq!(
                    fs::read(target.join(&path)).ok(),
                    Some(bytes),
                    "{name}: {path}"
                );
            }
        }
    }
}
