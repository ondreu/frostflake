//! An exported vault that is imported again. Here because this crate has both
//! sides; the import itself does not depend on the vault.

use std::fs;

use pkm_import::{plan_import, run_import};
use pkm_vault_fs::{Vault, export_vault};

const FILES: [(&str, &str); 4] = [
    ("Ada.md", "# Ada\n"),
    ("A/Map.canvas", r#"{"nodes":[],"edges":[]}"#),
    ("A/Sketch.excalidraw", "{}"),
    ("Data.csv", "a,b\n"),
];

#[test]
fn an_exported_vault_that_is_imported_has_the_same_properties() {
    let source = tempfile::tempdir().unwrap();
    let out = tempfile::tempdir().unwrap();
    let vault = {
        fs::create_dir(source.path().join("A")).unwrap();
        for (path, text) in FILES {
            fs::write(source.path().join(path), text).unwrap();
        }
        Vault::open(source.path()).unwrap()
    };
    let mut expected: Vec<(String, String)> =
        FILES.map(|(path, text)| (path.into(), text.into())).into();
    for (file, companion) in [
        ("A/Map.canvas", "A/.Map.canvas.properties.md"),
        ("A/Sketch.excalidraw", "A/.Sketch.excalidraw.properties.md"),
        ("Data.csv", ".Data.csv.properties.md"),
    ] {
        let text = format!("---\nis: {file}\nwho: \"[[Ada]]\"\n---\n");
        vault.create_companion(file, &text).unwrap();
        expected.push((companion.into(), text));
    }
    let archive = out.path().join("export.zip");
    export_vault(source.path(), &archive, true, &mut |_| true).unwrap();
    for (name, from) in [("folder", source.path()), ("zip", archive.as_path())] {
        let target = out.path().join(name);
        run_import(&plan_import(from, &target).unwrap()).unwrap();
        for (path, text) in &expected {
            assert_eq!(
                fs::read_to_string(target.join(path)).ok().as_ref(),
                Some(text),
                "{name}: {path}"
            );
        }
    }
}
