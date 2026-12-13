//! The CLI kit-restore path: a kit made with a passphrase is restored only
//! when the passphrase comes from a private file or piped stdin, never from
//! an argument. Nothing secret reaches output or errors.

use std::{
    fs,
    path::Path,
    process::{Command, Stdio},
};

use pkm_mesh::RecoveryKit;

const BIN: &str = env!("CARGO_BIN_EXE_pkm-sync-client");

fn private_file(dir: &Path, name: &str, text: &str) -> std::path::PathBuf {
    let path = dir.join(name);
    fs::write(&path, text).expect("write a private fixture");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).expect("chmod 600");
    }
    path
}

fn kit_file(dir: &Path, kit: &RecoveryKit) -> std::path::PathBuf {
    private_file(
        dir,
        "kit.txt",
        &format!(
            "Frostflake device group recovery kit.\n{}\n",
            kit.words().join(" ")
        ),
    )
}

fn key_of(kit: &RecoveryKit) -> String {
    kit.server_content_key("")
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[test]
fn a_passphrase_kit_restores_from_a_private_file_and_not_from_argv() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let kit = RecoveryKit::generate_with_passphrase("the right phrase");
    let kit_path = kit_file(dir.path(), &kit);
    let pass_path = private_file(dir.path(), "passphrase.txt", "the right phrase\n");

    let output = Command::new(BIN)
        .args(["kit-key"])
        .arg(&kit_path)
        .arg("--passphrase-file")
        .arg(&pass_path)
        .args(["--expect-fingerprint", &kit.recovery_public("")[..16]])
        .output()
        .expect("run kit-key");
    assert!(
        output.status.success(),
        "kit-key failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), key_of(&kit));

    // The passphrase is not in argv; only the private file's path is. The
    // wrong passphrase and the missing one give the same quiet refusal.
    let err = String::from_utf8_lossy(&output.stderr);
    assert!(
        !err.contains("the right phrase"),
        "the passphrase reached stderr"
    );
    let expected = kit.recovery_public("")[..16].to_owned();
    for wrong in ["a wrong phrase", ""] {
        let wrong_path = private_file(dir.path(), "wrong.txt", &format!("{wrong}\n"));
        let refused = Command::new(BIN)
            .args(["kit-key"])
            .arg(&kit_path)
            .arg("--passphrase-file")
            .arg(&wrong_path)
            .args(["--expect-fingerprint", &expected])
            .output()
            .expect("run kit-key with a wrong passphrase");
        assert!(!refused.status.success(), "a wrong passphrase was accepted");
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&refused.stdout),
            String::from_utf8_lossy(&refused.stderr)
        );
        assert!(
            !text.contains(&key_of(&kit)),
            "a wrong passphrase derived the key"
        );
        if !wrong.is_empty() {
            assert!(!text.contains(wrong), "the passphrase reached the output");
        }
        assert!(
            !text.contains(&expected),
            "the fingerprint is not a secret, but needs no display"
        );
    }
}

#[test]
fn a_kit_without_a_passphrase_still_restores_without_a_file() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let kit = RecoveryKit::generate();
    let kit_path = kit_file(dir.path(), &kit);
    let output = Command::new(BIN)
        .args(["kit-key"])
        .arg(&kit_path)
        .output()
        .expect("run kit-key");
    assert!(
        output.status.success(),
        "kit-key failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), key_of(&kit));
}

#[test]
fn a_passphrase_can_come_from_piped_stdin() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let kit = RecoveryKit::generate_with_passphrase("from a pipe");
    let kit_path = kit_file(dir.path(), &kit);
    let mut child = Command::new(BIN)
        .args(["kit-key"])
        .arg(&kit_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn kit-key");
    use std::io::Write;
    child
        .stdin
        .take()
        .expect("stdin is piped")
        .write_all(b"from a pipe\n")
        .expect("write the passphrase to stdin");
    let output = child.wait_with_output().expect("wait for kit-key");
    assert!(
        output.status.success(),
        "kit-key failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), key_of(&kit));
}
