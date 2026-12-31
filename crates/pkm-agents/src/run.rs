//! Starts one program, gives it the job on standard input and waits.

use std::{
    env,
    ffi::OsString,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use crate::{
    Agent,
    stream::{Kind, Reader},
};

/// Most of an answer kept while the program runs.
const MAX_OUTPUT: usize = 1 << 20;

pub enum Outcome {
    Answered(String),
    Stopped,
    Failed(String),
}

/// Folders where agents install themselves that a desktop session often
/// leaves out of `PATH`.
fn search_path() -> OsString {
    let mut folders: Vec<PathBuf> = env::var_os("PATH")
        .map(|path| env::split_paths(&path).collect())
        .unwrap_or_default();
    let home = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE"));
    if let Some(home) = home.map(PathBuf::from) {
        for folder in [".local/bin", ".npm-global/bin", ".bun/bin", ".cargo/bin"] {
            folders.push(home.join(folder));
        }
    }
    for folder in [
        "/usr/local/bin",
        "/opt/homebrew/bin",
        "/home/linuxbrew/.linuxbrew/bin",
    ] {
        folders.push(folder.into());
    }
    env::join_paths(folders).unwrap_or_default()
}

/// The program's file: an absolute path as it is, a name from the search
/// path. A relative path is refused, because it would depend on a folder.
pub fn find_program(program: &str) -> Option<PathBuf> {
    let program = program.trim();
    let path = Path::new(program);
    if program.is_empty() {
        return None;
    }
    if path.is_absolute() {
        return path.is_file().then(|| path.to_owned());
    }
    if path.components().count() != 1 {
        return None;
    }
    let endings: &[&str] = if cfg!(windows) {
        &[".exe", ".cmd", ".bat", ""]
    } else {
        &[""]
    };
    env::split_paths(&search_path())
        .filter(|folder| folder.is_absolute())
        .flat_map(|folder| {
            endings
                .iter()
                .map(move |end| folder.join(format!("{program}{end}")))
        })
        .find(|file| file.is_file())
}

/// Runs the agent once. `live` gets what it wrote so far, whenever there is
/// more of it.
pub fn run(
    agent: &Agent,
    prompt: &str,
    stop: &AtomicBool,
    limit: Duration,
    mut live: impl FnMut(&str),
) -> Outcome {
    // Cut off, or closing, before it began.
    if stop.load(Ordering::SeqCst) {
        return Outcome::Stopped;
    }
    // These words sync to every device, so they name no path.
    let Some(program) = find_program(&agent.program) else {
        return Outcome::Failed(
            "The agent's program was not found on its computer. Connect the agent again there."
                .into(),
        );
    };
    if !agent.folder.is_dir() {
        return Outcome::Failed(
            "The agent's folder does not exist on its computer any more. Connect the agent again there."
                .into(),
        );
    }
    // What a script needs is often installed beside it (`node` of nvm).
    let mut folders: Vec<PathBuf> = env::split_paths(&search_path()).collect();
    folders.extend(program.parent().map(Path::to_owned));
    let mut command = Command::new(program);
    command
        .args(&agent.args)
        .current_dir(&agent.folder)
        .env("PATH", env::join_paths(folders).unwrap_or_default())
        .env("NO_COLOR", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // Not kept: it can hold more than an answer, and answers sync.
        .stderr(Stdio::null());
    for (name, _) in env::vars_os() {
        let text = name.to_string_lossy();
        if text.starts_with("PKM_") || text.starts_with("FROSTFLAKE_") || text == "CLAUDECODE" {
            command.env_remove(&name);
        }
    }
    // Its own process group, so stopping takes everything it started.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => return Outcome::Failed(format!("The program did not start: {error}")),
    };
    if let Some(mut input) = child.stdin.take() {
        let prompt = prompt.to_owned();
        // A program that never reads its input must not block this thread.
        std::thread::spawn(move || {
            let _ = input.write_all(prompt.as_bytes());
        });
    }
    let output = Arc::new(Mutex::new(Reader::new(Kind::of(agent), MAX_OUTPUT)));
    let reader = child.stdout.take().map(|mut stdout| {
        let output = Arc::clone(&output);
        std::thread::spawn(move || {
            let mut buffer = [0u8; 8192];
            while let Ok(read) = stdout.read(&mut buffer) {
                if read == 0 {
                    break;
                }
                output
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .take(&buffer[..read]);
            }
        })
    });
    let started = Instant::now();
    let mut looked = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(error) => {
                end(&mut child);
                return Outcome::Failed(format!("The program was lost: {error}"));
            }
        }
        if stop.load(Ordering::SeqCst) {
            end(&mut child);
            return Outcome::Stopped;
        }
        if started.elapsed() >= limit {
            end(&mut child);
            return Outcome::Failed("The agent took too long and was stopped.".into());
        }
        if looked.elapsed() >= Duration::from_millis(400) {
            let so_far = output
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .so_far();
            live(&so_far);
            looked = Instant::now();
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    // Something it left running may hold the output open: take what is there.
    let patience = Instant::now() + Duration::from_secs(2);
    while reader.as_ref().is_some_and(|reader| !reader.is_finished()) && Instant::now() < patience {
        std::thread::sleep(Duration::from_millis(10));
    }
    let reader = std::mem::replace(
        &mut *output.lock().unwrap_or_else(PoisonError::into_inner),
        Reader::new(Kind::Plain, 0),
    );
    if let (Some(text), true) = (reader.answer(), status.success()) {
        return Outcome::Answered(text);
    }
    // What it printed is not passed on: an error can hold a key, and this
    // syncs to every device.
    let code = status
        .code()
        .map_or_else(String::new, |code| format!(" (code {code})"));
    Outcome::Failed(format!(
        "The program ended with an error{code}. Run it in its folder on its computer to see why."
    ))
}

/// Stops a program and everything it started: asked first, then forced.
fn end(child: &mut Child) {
    #[cfg(unix)]
    {
        use rustix::process::{Pid, Signal, kill_process_group};
        if let Some(group) = i32::try_from(child.id()).ok().and_then(Pid::from_raw) {
            let _ = kill_process_group(group, Signal::TERM);
            let end = Instant::now() + Duration::from_secs(3);
            while Instant::now() < end && matches!(child.try_wait(), Ok(None)) {
                std::thread::sleep(Duration::from_millis(20));
            }
            let _ = kill_process_group(group, Signal::KILL);
        }
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn one_that_was_stopped_before_it_began_does_not_begin() {
        let folder = tempfile::tempdir().unwrap();
        let agent = Agent {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), "echo > began".into()],
            folder: folder.path().to_owned(),
            ..Agent::new("claude")
        };
        let run = |stop| {
            run(
                &agent,
                "",
                &AtomicBool::new(stop),
                Duration::from_secs(20),
                |_| {},
            )
        };
        assert!(matches!(run(true), Outcome::Stopped));
        assert!(!folder.path().join("began").exists());
        assert!(matches!(run(false), Outcome::Answered(_)));
        assert!(folder.path().join("began").exists());
    }
}
