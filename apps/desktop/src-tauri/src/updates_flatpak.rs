//! New versions of the Flatpak. The sandbox cannot replace itself: Flatpak's
//! own portal does, from the repository the app was installed from, and starts
//! the new version when it is asked to (docs/flatpak.md).

use std::{
    collections::HashMap,
    path::Path,
    sync::mpsc,
    time::{Duration, Instant},
};

use zbus::{
    blocking::{Connection, MessageIterator, Proxy},
    message::Type,
    zvariant::{Fd, OwnedObjectPath, OwnedValue, Value},
};

use super::Trouble;

const NAME: &str = "org.freedesktop.portal.Flatpak";
const PATH: &str = "/org/freedesktop/portal/Flatpak";
const MONITOR: &str = "org.freedesktop.portal.Flatpak.UpdateMonitor";
/// `Spawn` runs the newest installed version, not the one that asks.
const LATEST_VERSION: u32 = 2;
/// The system may ask the person whether the app may update itself.
const ANSWER: Duration = Duration::from_secs(10 * 60);

/// What `Progress` says of an update.
#[derive(Debug, PartialEq, Eq)]
enum Step {
    Running(Option<u8>),
    /// The repository has nothing newer.
    Empty,
    Done,
    Failed(String),
}

fn step(info: &HashMap<String, OwnedValue>) -> Step {
    let number = |key: &str| info.get(key).and_then(|value| u32::try_from(value).ok());
    match number("status") {
        Some(1) => Step::Empty,
        Some(2) => Step::Done,
        Some(3) => Step::Failed(
            info.get("error_message")
                .and_then(|value| <&str>::try_from(value).ok())
                .unwrap_or("no reason given")
                .to_owned(),
        ),
        _ => {
            // Each operation (the app, a runtime) counts to 100 on its own.
            let part = number("progress").map(|part| part.min(100));
            let (done, all) = (number("op").unwrap_or(0), number("n_ops").unwrap_or(1));
            let all = all.max(1);
            Step::Running(part.map(|part| ((done.min(all - 1) * 100 + part) / all) as u8))
        }
    }
}

fn trouble(error: &zbus::Error) -> Trouble {
    log_line!("updates: Flatpak's portal: {error}");
    Trouble::Failed
}

/// Whether a newer version was installed since this one started, by this app
/// or by the system. Flatpak leaves a file in the old one.
pub fn waits() -> bool {
    Path::new("/app/.updated").exists()
}

/// Installs the newest version beside the running one. `false`: the
/// repository has none yet.
pub fn update(mut told: impl FnMut(Option<u8>)) -> Result<bool, Trouble> {
    if waits() {
        return Ok(true);
    }
    let failed = |error: zbus::Error| trouble(&error);
    let bus = Connection::session().map_err(failed)?;
    let portal = Proxy::new(&bus, NAME, PATH, NAME).map_err(failed)?;
    let none: HashMap<&str, Value<'_>> = HashMap::new();
    let monitor: OwnedObjectPath = portal
        .call("CreateUpdateMonitor", &(&none,))
        .map_err(failed)?;
    let watch = Proxy::new(&bus, NAME, &monitor, MONITOR).map_err(failed)?;
    // Heard on a thread of its own, so that silence ends too.
    let (send, heard) = mpsc::channel();
    let rule = zbus::MatchRule::builder()
        .msg_type(Type::Signal)
        .interface(MONITOR)
        .and_then(|rule| rule.member("Progress"))
        .and_then(|rule| rule.path(monitor.as_ref()))
        .map_err(failed)?
        .build();
    let signals = MessageIterator::for_match_rule(rule, &bus, Some(64)).map_err(failed)?;
    std::thread::spawn(move || {
        for message in signals.flatten() {
            let read = message.body().deserialize::<HashMap<String, OwnedValue>>();
            let Ok(info) = read else { continue };
            if send.send(step(&info)).is_err() {
                break;
            }
        }
    });
    let result = (|| {
        watch
            .call::<_, _, ()>("Update", &("", &none))
            .map_err(failed)?;
        let mut last = Instant::now();
        loop {
            match heard.recv_timeout(ANSWER.saturating_sub(last.elapsed())) {
                Ok(Step::Running(percent)) => {
                    last = Instant::now();
                    told(percent);
                }
                Ok(Step::Empty) => return Ok(waits()),
                Ok(Step::Done) => return Ok(true),
                Ok(Step::Failed(why)) => {
                    log_line!("updates: Flatpak did not update the app: {why}");
                    return Err(Trouble::Flatpak);
                }
                Err(_) => return Err(Trouble::Interrupted),
            }
        }
    })();
    let _ = watch.call::<_, _, ()>("Close", &());
    result
}

/// Starts the version that is installed now, with the arguments of this one.
pub fn start_again() -> Result<(), Trouble> {
    let failed = |error: zbus::Error| trouble(&error);
    let bus = Connection::session().map_err(failed)?;
    let portal = Proxy::new(&bus, NAME, PATH, NAME).map_err(failed)?;
    // Byte strings with the zero they end in.
    let bytes = |text: &std::ffi::OsStr| {
        use std::os::unix::ffi::OsStrExt;
        let mut bytes = text.as_bytes().to_vec();
        bytes.push(0);
        bytes
    };
    let mut words = vec![bytes("pkm-desktop".as_ref())];
    words.extend(std::env::args_os().skip(1).map(|word| bytes(&word)));
    let files: HashMap<u32, Fd<'_>> = HashMap::new();
    let environment: HashMap<&str, &str> = HashMap::new();
    let options: HashMap<&str, Value<'_>> = HashMap::new();
    let _: u32 = portal
        .call(
            "Spawn",
            &(
                bytes("/".as_ref()),
                words,
                files,
                environment,
                LATEST_VERSION,
                options,
            ),
        )
        .map_err(failed)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_portals_words_are_read() {
        let info = |fields: &[(&str, u32)]| {
            fields
                .iter()
                .map(|(key, value)| ((*key).to_owned(), OwnedValue::from(*value)))
                .collect::<HashMap<_, _>>()
        };
        assert_eq!(step(&info(&[("status", 1)])), Step::Empty);
        assert_eq!(step(&info(&[("status", 2)])), Step::Done);
        assert_eq!(
            step(&info(&[("status", 3)])),
            Step::Failed("no reason given".into())
        );
        // The second of two operations, half done.
        let second = [("n_ops", 2), ("op", 1), ("progress", 50), ("status", 0)];
        assert_eq!(step(&info(&second)), Step::Running(Some(75)));
        assert_eq!(step(&info(&[("status", 0)])), Step::Running(None));
        let strange = [("n_ops", 0), ("op", 9), ("progress", 900), ("status", 0)];
        assert_eq!(step(&info(&strange)), Step::Running(Some(100)));
    }
}
