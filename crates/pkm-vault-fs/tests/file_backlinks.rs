//! Backlinks to attachments and file info on a synthetic vault: every link
//! form to an image or a text file, the read scope, and a bounded scan time
//! on a large vault.

use std::fs;
use std::time::Instant;

use pkm_vault_fs::{FolderScope, Vault, VaultError};

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";

fn fixture() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    for folder in ["Assets", "Notes/Deep", "Private"] {
        fs::create_dir_all(root.path().join(folder)).unwrap();
    }
    fs::write(root.path().join("Assets/Chart.png"), PNG).unwrap();
    fs::write(root.path().join("Assets/My Chart.png"), PNG).unwrap();
    fs::write(root.path().join("Loose.txt"), "plain text\n").unwrap();
    fs::write(root.path().join("Never.txt"), "nobody links me\n").unwrap();
    fs::write(
        root.path().join("Notes/Report.md"),
        "# Report\n\nThe chart ![[Chart.png|300]] shows the trend.\n\n\
         Also [[Loose.txt]] and ![](../Assets/My%20Chart.png).\n",
    )
    .unwrap();
    fs::write(
        root.path().join("Notes/Deep/Summary.md"),
        "- A list item with ![chart](../../Assets/Chart.png) inline.\n",
    )
    .unwrap();
    fs::write(
        root.path().join("Private/Secret.md"),
        "Private mention of ![[Chart.png]].\n",
    )
    .unwrap();
    root
}

fn sources(vault: &Vault, path: &str) -> Vec<(String, String)> {
    vault
        .file_backlinks(path, 100)
        .unwrap()
        .links
        .into_iter()
        .map(|link| {
            let context = link.context;
            let shown = context.context[context.highlight.byte_start..context.highlight.byte_end]
                .to_owned();
            (link.path, shown)
        })
        .collect()
}

#[test]
fn attachments_have_backlinks_from_every_link_form() {
    let root = fixture();
    let vault = Vault::open(root.path()).unwrap();
    assert_eq!(
        sources(&vault, "Assets/Chart.png"),
        vec![
            (
                "Notes/Deep/Summary.md".to_owned(),
                "![chart](../../Assets/Chart.png)".to_owned()
            ),
            (
                "Notes/Report.md".to_owned(),
                "![[Chart.png|300]]".to_owned()
            ),
            ("Private/Secret.md".to_owned(), "![[Chart.png]]".to_owned()),
        ]
    );
    let chart = vault.file_backlinks("Assets/Chart.png", 100).unwrap();
    assert!(chart.links[1].context.context.contains("shows the trend"));
    assert!(chart.links.iter().all(|link| link.embed));
    assert_eq!(
        sources(&vault, "Loose.txt"),
        vec![("Notes/Report.md".to_owned(), "[[Loose.txt]]".to_owned())]
    );
    assert_eq!(sources(&vault, "Assets/My Chart.png").len(), 1);
    // The query ran and found nothing: a real empty answer, not an error.
    let never = vault.file_backlinks("Never.txt", 100).unwrap();
    assert_eq!((never.total, never.links.len()), (0, 0));
}

#[test]
fn missing_files_fail_and_the_read_scope_hides_notes() {
    let root = fixture();
    let mut vault = Vault::open(root.path()).unwrap();
    assert!(matches!(
        vault.file_backlinks("Assets/Gone.png", 10),
        Err(VaultError::Io(_))
    ));
    vault
        .set_scopes(Some(FolderScope::new(&["Notes", "Assets"]).unwrap()), None)
        .unwrap();
    let found = sources(&vault, "Assets/Chart.png");
    assert_eq!(found.len(), 2);
    assert!(found.iter().all(|(path, _)| !path.starts_with("Private/")));
    assert!(matches!(
        vault.file_backlinks("Loose.txt", 10),
        Err(VaultError::OutOfScope)
    ));
}

#[test]
fn file_info_reports_size_and_modified_time() {
    let root = fixture();
    let vault = Vault::open(root.path()).unwrap();
    let info = vault.file_info("Assets/Chart.png").unwrap();
    assert_eq!(info.size, PNG.len() as u64);
    let modified = info.modified.expect("a modification time");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    assert!(
        (now - modified).abs() < 10 * 60 * 1000,
        "{modified} vs {now}"
    );
    assert_eq!(
        vault.file_info("Notes/Report.md").unwrap().size,
        fs::metadata(root.path().join("Notes/Report.md"))
            .unwrap()
            .len()
    );
    assert!(vault.file_info(".hidden/x.png").is_err());
}

/// 4,000 notes, one in fifty embedding the chart: the scan is one read and
/// a substring test per note, parsing only notes that name the file, so a
/// cold call stays well inside the backlinks bound and a warm repeat (the
/// parse cache) is no slower than the cold one.
#[test]
fn a_large_vault_scan_is_bounded() {
    const NOTES: usize = 4000;
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("a/b")).unwrap();
    fs::write(root.path().join("a/Chart.png"), PNG).unwrap();
    for i in 0..NOTES {
        let link = if i % 50 == 0 {
            "![[Chart.png]]"
        } else {
            "[[Hub]]"
        };
        let body = format!(
            "---\ntags: [t{i}]\n---\n# Note {i}\n\nSome text about topic {i} and {link} here.\n\
             - [ ] Task {i} #ops\n"
        );
        fs::write(root.path().join(format!("a/b/Note {i:04}.md")), body).unwrap();
    }
    let vault = Vault::open(root.path()).unwrap();
    let started = Instant::now();
    let cold = vault.file_backlinks("a/Chart.png", 1000).unwrap();
    let cold_time = started.elapsed();
    assert_eq!(cold.total, NOTES / 50);
    let started = Instant::now();
    let warm = vault.file_backlinks("a/Chart.png", 1000).unwrap();
    let warm_time = started.elapsed();
    assert_eq!(warm, cold);
    assert!(
        cold_time < std::time::Duration::from_secs(10),
        "cold scan {cold_time:?}"
    );
    assert!(
        warm_time < std::time::Duration::from_secs(5),
        "warm scan {warm_time:?}"
    );
}
