//! Sync between the user's devices while the app is closed (`docs/background-sync.md`).
//!
//! On Android a service in a process of its own (`SyncService.kt`) runs the
//! device group of every notebook that has one. The app and that service never
//! sync at the same time: whoever does holds `sync-turn.lock` in the app's
//! folder. The system lets go of it when the holder dies, whatever killed it.
//! The app comes first: when it opens it asks the service, over a socket next
//! to the lock, to end what it does, and the service waits until the app has
//! let go again. While the app is out of sight a save in it (the last words of
//! a note, a quick capture) is told over the same socket.
//!
//! Nothing here is about the files themselves. Both processes write notes as
//! the app and the MCP server do on a computer: through the vault, which
//! refuses a write over a version it was not made from.

use std::{
    io,
    path::{Path, PathBuf},
    sync::{
        Mutex, MutexGuard, OnceLock, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::{
    CommandError, Open, Session, failed, pairing,
    sync_setup::{self, SyncFiles},
};

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

const SETTINGS: &str = "background-sync.json";
/// Apart from the settings: the app writes those, and the notification's
/// button, in the other process, this.
const PAUSED: &str = "background-sync.paused";

/// What the user chose in Settings → Sync.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub on: bool,
    pub wifi_only: bool,
    pub charging_only: bool,
}

impl Settings {
    /// Off when there are none, or when they cannot be read.
    pub fn load(dir: &Path) -> Self {
        std::fs::read(dir.join(SETTINGS))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn save(self, dir: &Path) -> io::Result<()> {
        let bytes = serde_json::to_vec(&self)?;
        crate::durable_file::write_file_durably(&dir.join(SETTINGS), &bytes, None)
    }
}

pub fn paused(dir: &Path) -> bool {
    dir.join(PAUSED).exists()
}

pub fn pause(dir: &Path, pause: bool) -> io::Result<()> {
    let file = dir.join(PAUSED);
    if pause {
        return crate::durable_file::write_file_durably(&file, b"", None);
    }
    match std::fs::remove_file(file) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// How long the app waits for the service to end what it does. It cuts its
/// sessions, so what takes time is reading a large notebook to the end.
const WAIT: Duration = Duration::from_secs(30);

/// The app's side. There is none where the app has no such service: then it
/// syncs as long as it runs, and nobody else does.
struct Front {
    app: AppHandle,
    dir: PathBuf,
    turn: Mutex<Option<std::fs::File>>,
    /// One step at a time: what the app lets go, and what it takes up again.
    step: Mutex<()>,
}

static FRONT: OnceLock<Front> = OnceLock::new();
/// The app is out of sight. Android may say so before the app has started.
static HIDDEN: AtomicBool = AtomicBool::new(false);

/// Called once when the app starts on a system that has the service.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn install(app: &AppHandle, dir: &Path) {
    let _ = FRONT.set(Front {
        app: app.clone(),
        dir: dir.to_owned(),
        turn: Mutex::new(None),
        step: Mutex::new(()),
    });
    come_back();
}

/// Makes sure that the service syncs nothing, before the app syncs or changes
/// how a notebook syncs. Waits until it has ended.
pub fn take_turn() -> Result<(), CommandError> {
    let Some(front) = FRONT.get() else {
        return Ok(());
    };
    let mut turn = lock(&front.turn);
    if turn.is_none() {
        let taken = turn::ask(&front.dir, WAIT);
        *turn = Some(taken.map_err(|error| {
            log_line!("background sync did not end: {error}");
            failed(
                "vault_in_use",
                "Background sync is still finishing. Try again in a moment.",
            )
        })?);
        drop(turn);
        // The app went out of sight while it waited, and what that let go is
        // over: this turn goes back, too, once it was used.
        if HIDDEN.load(Ordering::SeqCst) {
            std::thread::spawn(|| {
                std::thread::sleep(Duration::from_secs(1));
                give(front);
            });
        }
    }
    Ok(())
}

/// The notebook's lock for syncing it, in the app's turn.
pub fn take_way(files: &SyncFiles) -> Result<std::fs::File, CommandError> {
    take_turn()?;
    patiently(|| files.lock_way(), || FRONT.get().is_some())
}

/// Tries for a few seconds: whoever had the notebook a moment ago may still be
/// letting go of it, and a question about its sync keeps it until it is
/// answered.
fn patiently<T, E>(
    mut attempt: impl FnMut() -> Result<T, E>,
    goes_on: impl Fn() -> bool,
) -> Result<T, E> {
    let until = Instant::now() + Duration::from_secs(3);
    loop {
        let result = attempt();
        if result.is_ok() || Instant::now() >= until || !goes_on() {
            return result;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Whether the notebook that is open has to wait for its turn to sync. It is
/// taken up as soon as the app has it, and opening does not wait for that.
pub fn waits() -> bool {
    FRONT
        .get()
        .is_some_and(|front| front.turn.try_lock().map_or(true, |turn| turn.is_none()))
}

/// Syncs the open notebook again, once it is the app's turn.
pub fn come_back() {
    if FRONT.get().is_none() || HIDDEN.load(Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| {
        let front = FRONT.get().expect("checked before");
        let _step = lock(&front.step);
        while !HIDDEN.load(Ordering::SeqCst) && take_turn().is_err() {
            // It may have failed at once.
            std::thread::sleep(Duration::from_secs(1));
        }
        if HIDDEN.load(Ordering::SeqCst) {
            return;
        }
        if let Some(open) = front.app.state::<Session>().get() {
            open.sync_again();
        }
    });
}

/// A notebook is open now. Its sync started with it, or waits for its turn;
/// and when the app went out of sight meanwhile, it is the service's.
pub fn opened() {
    // Each looks again whether it is its case.
    give_soon();
    come_back();
}

/// The app came into sight.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn shown() {
    HIDDEN.store(false, Ordering::SeqCst);
    come_back();
}

/// The app went out of sight: the service goes on, if the user wants one. A
/// device that is being added right now is added first.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn hidden() {
    HIDDEN.store(true, Ordering::SeqCst);
    give_soon();
}

fn give_soon() {
    if let Some(front) = FRONT.get()
        && HIDDEN.load(Ordering::SeqCst)
    {
        std::thread::spawn(|| give(front));
    }
}

fn give(front: &Front) {
    loop {
        let step = lock(&front.step);
        // Without a service the app syncs on until the system ends it.
        if !HIDDEN.load(Ordering::SeqCst) || !Settings::load(&front.dir).on {
            return;
        }
        let session = front.app.state::<Session>();
        if !pairing::going_on(&session)
            && !session.get().is_some_and(|open| sync_setup::busy(&open))
        {
            if let Some(open) = session.get() {
                open.rest();
            }
            *lock(&front.turn) = None;
            return;
        }
        drop(step);
        std::thread::sleep(Duration::from_millis(500));
    }
}

/// A file was written here. While the app is out of sight the service sends it
/// on; otherwise the app does.
pub fn wrote() {
    if let Some(front) = FRONT.get()
        // Taken right now: then the app sends it itself in a moment.
        && front.turn.try_lock().is_ok_and(|turn| turn.is_none())
    {
        turn::poke(&front.dir);
    }
}

/// The same from a part of the app that runs without its page: a quick
/// capture, a tick in the widget.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn wrote_without_app(dir: &Path) {
    turn::poke(dir);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    #[serde(flatten)]
    settings: Settings,
    paused: bool,
}

#[tauri::command]
pub fn background_sync(config: tauri::State<'_, crate::AppConfig>) -> Option<View> {
    cfg!(target_os = "android").then(|| View {
        settings: Settings::load(&config.dir),
        paused: paused(&config.dir),
    })
}

/// Keeps the choice; the page then tells the service (`SyncService.kt`).
#[tauri::command]
pub fn background_sync_set(
    config: tauri::State<'_, crate::AppConfig>,
    settings: Settings,
    paused: bool,
) -> Result<(), CommandError> {
    settings
        .save(&config.dir)
        .and_then(|()| pause(&config.dir, paused && settings.on))
        .map_err(|_| {
            failed(
                "config_failed",
                "The sync settings could not be saved. Check that the app's storage is writable, then try again.",
            )
        })
}

impl Open {
    /// Starts the notebook's sync unless it runs, or the notebook was closed
    /// meanwhile.
    pub fn sync_again(&self) {
        let closed = lock(&self.closed);
        if !*closed && self.sync().is_none() && self.mesh().is_none() {
            sync_setup::autostart(self);
            // Also when it did not start: Settings then says why.
            *lock(&self.resting) = None;
        }
    }

    /// Lets the service go on with this notebook's device group. Sync with a
    /// server stays: only the app does that.
    fn rest(&self) {
        let Some(run) = self.mesh() else { return };
        *lock(&self.resting) = Some(crate::shown_devices(&run));
        self.stop_mesh_now();
        sync_setup::let_go(self);
    }
}

#[cfg(unix)]
mod turn {
    //! Who syncs: a lock file, and a socket to ask its holder for it.

    use std::{
        fs::{File, OpenOptions, TryLockError},
        io::{self, Write},
        os::unix::net::UnixStream,
        path::{Path, PathBuf},
        time::{Duration, Instant},
    };

    use pkm_vault_fs::file_lock;

    /// The app wants to sync. It keeps the connection until it has the lock.
    pub const ASKS: u8 = b'a';
    /// A file was written.
    pub const WROTE: u8 = b'w';

    pub fn socket(dir: &Path) -> PathBuf {
        dir.join("sync-turn.sock")
    }

    pub fn open(dir: &Path) -> io::Result<File> {
        OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join("sync-turn.lock"))
    }

    fn say(dir: &Path, word: u8) -> io::Result<UnixStream> {
        let mut stream = UnixStream::connect(socket(dir))?;
        stream.write_all(&[word])?;
        Ok(stream)
    }

    /// Takes the lock, and asks for it when somebody else has it.
    pub fn ask(dir: &Path, most: Duration) -> io::Result<File> {
        let file = open(dir)?;
        let until = Instant::now() + most;
        let mut asked = None;
        loop {
            match file_lock::try_lock(&file) {
                Ok(()) => return Ok(file),
                Err(TryLockError::Error(error)) => return Err(error),
                Err(TryLockError::WouldBlock) => {}
            }
            if Instant::now() >= until {
                return Err(io::ErrorKind::TimedOut.into());
            }
            // It may just be starting.
            if asked.is_none() {
                asked = say(dir, ASKS).ok();
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Nobody there: then the service finds the file when it starts.
    pub fn poke(dir: &Path) {
        let _ = say(dir, WROTE);
    }
}

#[cfg(not(unix))]
mod turn {
    use std::{fs::File, io, path::Path, time::Duration};

    pub fn ask(_: &Path, _: Duration) -> io::Result<File> {
        Err(io::ErrorKind::Unsupported.into())
    }

    pub fn poke(_: &Path) {}
}

/// The service's side.
#[cfg(unix)]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub mod keeper {
    use std::{
        fs,
        io::{self, Read},
        os::unix::net::UnixListener,
        path::{Path, PathBuf},
        sync::{
            Arc, Condvar, Mutex, TryLockError,
            atomic::{AtomicBool, AtomicUsize, Ordering},
        },
        time::Duration,
    };

    use pkm_vault_fs::file_lock;
    use serde::Serialize;

    use super::{Settings, lock, patiently, paused, turn};
    use crate::{
        sync_setup::{self, MeshRun, SyncFiles, Way},
        vaults::{KnownVault, Registry},
    };

    /// Seconds between two visits when nothing happens; the phone's alarm
    /// (`SyncService.kt`) keeps the same time.
    pub const EVERY: u32 = 15 * 60;
    /// How long the way over the internet stays open on battery, so that who
    /// waited for this phone can come, and how long a visit may take in all.
    const LINGER: Duration = Duration::from_secs(20);
    const SHORT: Duration = Duration::from_secs(3);
    const MOST: Duration = Duration::from_secs(8 * 60);

    /// What the phone is like right now, as Android says.
    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub struct Conditions {
        pub network: bool,
        /// A network that costs nothing by the megabyte: Wi-Fi or a cable.
        pub wifi: bool,
        pub charging: bool,
    }

    /// What the notification says.
    #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
    #[serde(rename_all = "lowercase")]
    pub enum Standing {
        /// The app is open and syncs itself.
        App,
        Paused,
        /// Waits for Wi-Fi, or for the charger.
        Wifi,
        Charger,
        /// Ready, without any network.
        Offline,
        /// No notebook syncs between devices.
        Nothing,
        Working,
        Idle,
    }

    #[derive(Clone, Debug, PartialEq, Eq, Serialize)]
    pub struct Shown {
        pub state: Standing,
        /// The last session with another device (Unix seconds).
        pub last: Option<u64>,
        /// Notebooks that could not be synced.
        pub failed: usize,
    }

    /// Whether the choice and the phone allow syncing now; else what it waits
    /// for.
    pub fn held_back(settings: Settings, paused: bool, phone: Conditions) -> Option<Standing> {
        if paused {
            Some(Standing::Paused)
        } else if settings.wifi_only && !phone.wifi {
            Some(Standing::Wifi)
        } else if settings.charging_only && !phone.charging {
            Some(Standing::Charger)
        } else {
            None
        }
    }

    #[derive(Default)]
    struct Wish {
        settings: Settings,
        paused: bool,
        phone: Conditions,
        /// How many times the app asks for its turn.
        asked: usize,
        ended: bool,
    }

    impl Wish {
        fn runs(&self) -> bool {
            !self.ended
                && self.asked == 0
                && held_back(self.settings, self.paused, self.phone).is_none()
        }
    }

    #[derive(Default)]
    struct Seen {
        version: u64,
        shown: Option<Shown>,
    }

    pub struct Keeper {
        dir: PathBuf,
        data: PathBuf,
        wish: Mutex<Wish>,
        wished: Condvar,
        /// The notebooks that sync now, by their ids.
        runs: Mutex<Vec<(String, Arc<MeshRun>)>>,
        failed: AtomicUsize,
        /// The lock is this process's.
        mine: AtomicBool,
        /// Sessions and visits that run.
        working: AtomicUsize,
        /// Held while a visit runs; whether there may be one now.
        visiting: Mutex<bool>,
        seen: Mutex<Seen>,
        news: Condvar,
    }

    struct Work<'a>(&'a Keeper);

    impl<'a> Work<'a> {
        fn begin(keeper: &'a Keeper) -> Self {
            keeper.worked(true);
            Self(keeper)
        }
    }

    impl Drop for Work<'_> {
        fn drop(&mut self) {
            self.0.worked(false);
        }
    }

    impl Keeper {
        /// Starts to keep the notebooks of the app at `dir` and `data` in
        /// sync, whenever it may.
        pub fn start(dir: &Path, data: &Path, phone: Conditions) -> io::Result<Arc<Self>> {
            let file = turn::open(dir)?;
            let socket = turn::socket(dir);
            match fs::remove_file(&socket) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
                _ => {}
            }
            let listener = UnixListener::bind(&socket)?;
            let keeper = Arc::new(Self {
                dir: dir.to_owned(),
                data: data.to_owned(),
                wish: Mutex::new(Wish {
                    settings: Settings::load(dir),
                    paused: paused(dir),
                    phone,
                    ..Wish::default()
                }),
                wished: Condvar::new(),
                runs: Mutex::default(),
                failed: AtomicUsize::new(0),
                mine: AtomicBool::new(false),
                working: AtomicUsize::new(0),
                visiting: Mutex::default(),
                seen: Mutex::default(),
                news: Condvar::new(),
            });
            let listening = Arc::clone(&keeper);
            std::thread::spawn(move || listening.listen(&listener));
            let keeping = Arc::clone(&keeper);
            std::thread::spawn(move || keeping.keep(&file));
            Ok(keeper)
        }

        fn listen(self: &Arc<Self>, listener: &UnixListener) {
            for mut stream in listener.incoming().flatten() {
                let keeper = Arc::clone(self);
                std::thread::spawn(move || {
                    let mut word = [0];
                    if stream.read_exact(&mut word).is_err() {
                        return;
                    }
                    match word[0] {
                        turn::ASKS => {
                            keeper.change(|wish| wish.asked += 1);
                            // Until it has the lock, or is gone.
                            let _ = stream.read(&mut word);
                            keeper.change(|wish| wish.asked -= 1);
                        }
                        turn::WROTE => {
                            for run in keeper.running() {
                                run.service.round_soon();
                            }
                        }
                        _ => {}
                    }
                });
            }
        }

        fn change(&self, change: impl FnOnce(&mut Wish)) {
            change(&mut lock(&self.wish));
            self.wished.notify_all();
            self.show();
        }

        fn wait_until(&self, enough: impl Fn(&Wish) -> bool) -> bool {
            let wish = self
                .wished
                .wait_while(lock(&self.wish), |wish| !enough(wish))
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            !wish.ended
        }

        fn keep(self: &Arc<Self>, file: &fs::File) {
            self.show();
            while self.wait_until(|wish| wish.ended || wish.runs()) {
                // Sleeps while the app has it, and costs nothing meanwhile.
                if let Err(error) = file_lock::lock(file) {
                    log_line!("background sync: {error}");
                    return;
                }
                if lock(&self.wish).runs() {
                    self.mine.store(true, Ordering::SeqCst);
                    *lock(&self.visiting) = true;
                    let visiting = Arc::clone(self);
                    std::thread::spawn(move || visiting.visit());
                    self.wait_until(|wish| !wish.runs());
                    self.end();
                    self.mine.store(false, Ordering::SeqCst);
                }
                let _ = file_lock::unlock(file);
                self.show();
            }
        }

        fn running(&self) -> Vec<Arc<MeshRun>> {
            let runs = lock(&self.runs);
            runs.iter().map(|(_, run)| Arc::clone(run)).collect()
        }

        /// Starts every notebook that syncs between devices and does not run.
        /// One that could not start, as its card was not there yet, is tried
        /// again at the next visit.
        fn begin(self: &Arc<Self>) {
            let mut failed = 0;
            for known in Registry::new(self.dir.clone()).list() {
                // The app or a change of the phone does not wait for the rest.
                if !lock(&self.wish).runs() {
                    return;
                }
                if lock(&self.runs).iter().any(|(id, _)| *id == known.id) {
                    continue;
                }
                // The app gave it back a moment ago, and tries no second time.
                match patiently(|| self.begin_one(&known), || lock(&self.wish).runs()) {
                    Ok(None) => {}
                    Ok(Some(run)) => {
                        let working = Arc::clone(self);
                        run.service.on_busy(move |busy| working.worked(busy));
                        run.service.set_quiet(EVERY);
                        lock(&self.runs).push((known.id, run));
                    }
                    Err(error) => {
                        log_line!("background sync: a notebook does not sync: {error}");
                        failed += 1;
                    }
                }
            }
            self.failed.store(failed, Ordering::SeqCst);
        }

        fn begin_one(&self, known: &KnownVault) -> Result<Option<Arc<MeshRun>>, String> {
            let files = SyncFiles::for_vault(&self.dir, &known.id);
            if !known.writable || files.active() != Some(Way::Mesh) {
                return Ok(None);
            }
            // A card that was taken out would look like a notebook whose user
            // deleted everything.
            if !known.location.is_dir() {
                return Err("its folder is not there".into());
            }
            let held = files.lock_way().map_err(sync_setup::command_text)?;
            let (vault, audit) =
                crate::open_vault_at(&known.location, true, None, Some(&self.data), &known.id)
                    .map_err(|error| error.to_string())?;
            let run =
                sync_setup::mesh_of(&vault, &known.location, audit.as_ref(), &files, Some(held))?;
            Ok(Some(run))
        }

        fn end(&self) {
            loop {
                let runs = std::mem::take(&mut *lock(&self.runs));
                // Side by side: the app waits for the slowest, not for all.
                std::thread::scope(|scope| {
                    for (_, run) in &runs {
                        scope.spawn(|| run.stop_now());
                    }
                });
                // A visit holds them too, and may just have started one more.
                let may = match self.visiting.try_lock() {
                    Ok(may) => Some(may),
                    // A visit that panicked has ended, too.
                    Err(TryLockError::Poisoned(may)) => Some(may.into_inner()),
                    Err(TryLockError::WouldBlock) => None,
                };
                if let Some(mut may) = may
                    && lock(&self.runs).is_empty()
                {
                    *may = false;
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        /// A visit that panics while it holds what it holds.
        #[cfg(test)]
        pub fn panic_in_a_visit(self: &Arc<Self>) {
            let keeper = Arc::clone(self);
            let visit = std::thread::spawn(move || {
                let _may = lock(&keeper.visiting);
                panic!("a visit that panics, as the test wants");
            });
            assert!(visit.join().is_err());
        }

        /// Meets the other devices once, and returns when that is over. On
        /// battery the way over the internet is open only meanwhile: its
        /// server would otherwise wake the phone several times a minute.
        pub fn visit(self: &Arc<Self>) {
            let may = lock(&self.visiting);
            if !*may {
                return;
            }
            let _work = Work::begin(self);
            self.begin();
            let runs = self.running();
            std::thread::scope(|scope| {
                for run in &runs {
                    scope.spawn(|| {
                        let far = run.open_saved_relay_once();
                        let least = if far { LINGER } else { SHORT };
                        run.service.round_to_end(least, MOST);
                    });
                }
            });
            self.settle(&runs);
        }

        /// Closes the way over the internet, unless the phone charges.
        fn settle(&self, runs: &[Arc<MeshRun>]) {
            if !lock(&self.wish).phone.charging {
                for run in runs {
                    run.close_relay();
                }
            }
        }

        /// Android says that the phone changed. True when a visit is worth it
        /// now: it can be reached another way than before.
        pub fn phone(&self, phone: Conditions) -> bool {
            let mut before = Conditions::default();
            self.change(|wish| before = std::mem::replace(&mut wish.phone, phone));
            if before.charging && !phone.charging {
                // Unless a visit runs, which does it at its end.
                if let Ok(_one) = self.visiting.try_lock() {
                    self.settle(&self.running());
                }
            }
            (phone.network && (!before.network || before.wifi != phone.wifi))
                || (phone.charging && !before.charging)
        }

        /// Reads the user's choice again.
        pub fn read_settings(&self) {
            let (settings, paused) = (Settings::load(&self.dir), paused(&self.dir));
            self.change(|wish| (wish.settings, wish.paused) = (settings, paused));
        }

        /// It is not to go on; [`Self::stop`] waits until it does not.
        pub fn end_soon(&self) {
            self.change(|wish| wish.ended = true);
        }

        /// Whether it is ending, or has ended.
        pub fn ended(&self) -> bool {
            lock(&self.wish).ended
        }

        /// Ends for good. The process may go when this returns.
        pub fn stop(&self) {
            self.end_soon();
            while self.mine.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        fn worked(&self, begins: bool) {
            if begins {
                self.working.fetch_add(1, Ordering::SeqCst);
            } else {
                self.working.fetch_sub(1, Ordering::SeqCst);
            }
            self.show();
        }

        fn state(&self) -> Standing {
            let wish = lock(&self.wish);
            if wish.asked > 0 {
                return Standing::App;
            }
            if let Some(waits) = held_back(wish.settings, wish.paused, wish.phone) {
                return waits;
            }
            if !self.mine.load(Ordering::SeqCst) {
                return Standing::App;
            }
            if self.working.load(Ordering::SeqCst) > 0 {
                return Standing::Working;
            }
            if lock(&self.runs).is_empty() {
                return Standing::Nothing;
            }
            if wish.phone.network {
                Standing::Idle
            } else {
                Standing::Offline
            }
        }

        fn show(&self) {
            let state = self.state();
            let mut seen = lock(&self.seen);
            let last = match state {
                // Read only when it may have changed.
                Standing::Idle | Standing::Offline => self
                    .running()
                    .iter()
                    .flat_map(|run| run.service.status().devices)
                    .filter_map(|device| device.contact.map(|contact| contact.last))
                    .max(),
                _ => seen.shown.as_ref().and_then(|shown| shown.last),
            };
            let shown = Shown {
                state,
                last,
                failed: self.failed.load(Ordering::SeqCst),
            };
            if seen.shown.as_ref() != Some(&shown) {
                seen.version += 1;
                seen.shown = Some(shown);
                self.news.notify_all();
            }
        }

        /// What to show, as soon as it differs from version `seen`.
        pub fn next(&self, seen: u64) -> (u64, Shown) {
            let guard = self
                .news
                .wait_while(lock(&self.seen), |now| {
                    now.version == seen || now.shown.is_none()
                })
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            (guard.version, guard.shown.clone().expect("waited for"))
        }
    }
}

/// What `SyncService.kt` calls, in its own process, and what the app calls when
/// it comes into sight or goes.
#[cfg(target_os = "android")]
mod android {
    use std::{
        panic::{AssertUnwindSafe, catch_unwind},
        path::PathBuf,
        sync::{Arc, Mutex, Once},
    };

    use jni::{
        JNIEnv,
        objects::{JClass, JObject, JString},
        sys::{jboolean, jlong, jstring},
    };

    use super::keeper::{Conditions, Keeper};

    /// A service that was switched off and on again at once has a second one.
    static KEEPER: Mutex<Option<Arc<Keeper>>> = Mutex::new(None);
    static PROCESS: Once = Once::new();

    fn folder(env: &mut JNIEnv<'_>, value: &JString<'_>) -> PathBuf {
        let text: String = env.get_string(value).map(Into::into).unwrap_or_default();
        PathBuf::from(text)
    }

    /// Runs `work` on the keeper, once there is one. A panic must not cross
    /// into Java.
    fn with<T>(work: impl FnOnce(&Arc<Keeper>) -> T) -> Option<T> {
        let keeper = super::lock(&KEEPER).clone()?;
        catch_unwind(AssertUnwindSafe(|| work(&keeper))).ok()
    }

    fn phone(network: jboolean, wifi: jboolean, charging: jboolean) -> Conditions {
        Conditions {
            network: network != 0,
            wifi: wifi != 0,
            charging: charging != 0,
        }
    }

    /// Whether the user wants the service at all.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_syncWanted(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
    ) -> jboolean {
        super::Settings::load(&folder(&mut env, &data)).on.into()
    }

    /// Starts the keeper of this process, once. The app's configuration and
    /// data share one folder on Android.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_syncStart(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        context: JObject<'_>,
        data: JString<'_>,
        network: jboolean,
        wifi: jboolean,
        charging: jboolean,
    ) -> jboolean {
        let data = folder(&mut env, &data);
        let (Ok(vm), Ok(context)) = (env.get_java_vm(), env.new_global_ref(context)) else {
            return 0;
        };
        let phone = phone(network, wifi, charging);
        catch_unwind(AssertUnwindSafe(|| {
            PROCESS.call_once(|| {
                crate::panic_log::install(&data);
                // SAFETY: called once in this process, before anything of this
                // library runs here. The reference is never given back, so it
                // stays valid; the variable is read by this library alone.
                unsafe {
                    std::env::set_var("PKM_CONFIG_DIR", &data);
                    ndk_context::initialize_android_context(
                        vm.get_java_vm_pointer().cast(),
                        context.as_raw().cast(),
                    );
                }
                std::mem::forget(context);
            });
            let mut kept = super::lock(&KEEPER);
            if kept.as_ref().is_some_and(|keeper| !keeper.ended()) {
                return true;
            }
            match Keeper::start(&data, &data, phone) {
                Ok(keeper) => {
                    *kept = Some(keeper);
                    true
                }
                Err(error) => {
                    log_line!("background sync did not start: {error}");
                    false
                }
            }
        }))
        .unwrap_or(false)
        .into()
    }

    /// [`Keeper::phone`].
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_syncPhone(
        _env: JNIEnv<'_>,
        _class: JClass<'_>,
        network: jboolean,
        wifi: jboolean,
        charging: jboolean,
    ) -> jboolean {
        let phone = phone(network, wifi, charging);
        with(|keeper| keeper.phone(phone)).unwrap_or(false).into()
    }

    /// Keeps whether the user paused sync, and does so.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_syncPause(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        pause: jboolean,
    ) {
        let data = folder(&mut env, &data);
        if let Err(error) = super::pause(&data, pause != 0) {
            log_line!("background sync: {error}");
        }
        with(|keeper| keeper.read_settings());
    }

    /// The user changed the settings in the app.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_syncSettings(
        _env: JNIEnv<'_>,
        _class: JClass<'_>,
    ) {
        with(|keeper| keeper.read_settings());
    }

    /// [`Keeper::visit`]; the caller keeps the phone awake meanwhile.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_syncVisit(
        _env: JNIEnv<'_>,
        _class: JClass<'_>,
    ) {
        with(|keeper| keeper.visit());
    }

    /// [`Keeper::next`] as JSON, with its version; waits until there is one.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_syncNext(
        env: JNIEnv<'_>,
        _class: JClass<'_>,
        seen: jlong,
    ) -> jstring {
        with(|keeper| {
            let (version, shown) = keeper.next(seen as u64);
            serde_json::json!({ "version": version, "shown": shown }).to_string()
        })
        .and_then(|json| env.new_string(json).ok())
        .map_or(std::ptr::null_mut(), |json| json.into_raw())
    }

    /// [`Keeper::end_soon`]: from now on, a start makes another one.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_syncEnd(
        _env: JNIEnv<'_>,
        _class: JClass<'_>,
    ) {
        with(|keeper| keeper.end_soon());
    }

    /// Waits for the end that `syncEnd` began. The process ends after it.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_syncStop(
        _env: JNIEnv<'_>,
        _class: JClass<'_>,
    ) {
        with(|keeper| {
            // Otherwise it is the next one already.
            if keeper.ended() {
                keeper.stop();
            }
        });
    }

    /// In the app's process: it came into sight, or went.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_syncInSight(
        _env: JNIEnv<'_>,
        _class: JClass<'_>,
        sight: jboolean,
    ) {
        let _ = catch_unwind(|| {
            if sight != 0 {
                super::shown();
            } else {
                super::hidden();
            }
        });
    }
}

#[cfg(all(test, unix))]
#[path = "background_sync_tests.rs"]
mod tests;
