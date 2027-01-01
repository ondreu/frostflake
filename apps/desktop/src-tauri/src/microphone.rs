//! The microphone on Linux. WebKitGTK's own recorder gives nothing but MP4,
//! and only where the right encoder happens to be installed, so the app
//! records through GStreamer itself: the library the web view plays sound
//! with, which the AppImage and the Flatpak bring along. It is opened at run
//! time, because building against it would need its headers everywhere.
//!
//! The sound goes straight into an Ogg file (Opus) whose pages each stand
//! alone: cut off anywhere, it plays up to there.

use std::{
    ffi::{CStr, CString, c_char, c_int, c_uint, c_void},
    fs::File,
    path::Path,
    ptr,
    sync::{
        Arc, Mutex, OnceLock, PoisonError,
        atomic::{AtomicU32, Ordering},
        mpsc::{Receiver, Sender, channel},
    },
    time::{Duration, Instant},
};

use gtk::glib::{ffi as glib, gobject_ffi as gobject};

type Object = *mut c_void;

macro_rules! gstreamer {
    ($($name:ident($($arg:ty),*) $(-> $out:ty)?;)*) => {
        /// The functions used here, as the C header declares them.
        #[derive(Clone, Copy)]
        struct Gst { $($name: unsafe extern "C" fn($($arg),*) $(-> $out)?,)* }
        impl Gst {
            fn load() -> Option<Self> {
                // SAFETY: the types are those of GStreamer 1.x, whose ABI is stable.
                unsafe {
                    let library = libc::dlopen(c"libgstreamer-1.0.so.0".as_ptr(), libc::RTLD_NOW);
                    if library.is_null() {
                        return None;
                    }
                    $(let $name = libc::dlsym(library, concat!(stringify!($name), "\0").as_ptr().cast());
                    if $name.is_null() {
                        return None;
                    })*
                    Some(Self { $($name: std::mem::transmute::<*mut c_void, unsafe extern "C" fn($($arg),*) $(-> $out)?>($name),)* })
                }
            }
        }
    };
}

gstreamer! {
    gst_init_check(*mut c_int, *mut *mut *mut c_char, *mut *mut glib::GError) -> c_int;
    gst_device_monitor_new() -> Object;
    gst_device_monitor_add_filter(Object, *const c_char, Object) -> c_uint;
    gst_device_monitor_get_devices(Object) -> *mut glib::GList;
    gst_device_get_properties(Object) -> Object;
    gst_device_create_element(Object, *const c_char) -> Object;
    gst_structure_get_string(Object, *const c_char) -> *const c_char;
    gst_structure_get_boolean(Object, *const c_char, *mut c_int) -> c_int;
    gst_structure_get_name(Object) -> *const c_char;
    gst_structure_get_value(Object, *const c_char) -> *const gobject::GValue;
    gst_structure_free(Object);
    gst_parse_launch(*const c_char, *mut *mut glib::GError) -> Object;
    gst_bin_add(Object, Object) -> c_int;
    gst_bin_get_by_name(Object, *const c_char) -> Object;
    gst_element_link(Object, Object) -> c_int;
    gst_element_set_state(Object, c_int) -> c_int;
    gst_element_get_bus(Object) -> Object;
    gst_element_send_event(Object, Object) -> c_int;
    gst_event_new_eos() -> Object;
    gst_bus_timed_pop_filtered(Object, u64, c_uint) -> Object;
    gst_message_get_structure(Object) -> Object;
    gst_message_parse_error(Object, *mut *mut glib::GError, *mut *mut c_char);
    gst_mini_object_unref(Object);
    gst_object_unref(Object);
}

const NULL: c_int = 1;
const PAUSED: c_int = 3;
const PLAYING: c_int = 4;
/// `GST_STATE_CHANGE_FAILURE`.
const FAILED: c_int = 0;
/// End of stream, an error, or what an element says (the level).
const MESSAGES: c_uint = (1 << 0) | (1 << 1) | (1 << 15);
/// `GST_RESOURCE_ERROR_NO_SPACE_LEFT`.
const NO_SPACE: c_int = 14;

/// How long the microphone may take to give its first sound.
const FIRST_SOUND: Duration = Duration::from_secs(10);
/// How long the end of the file may take to be written.
const LAST_SOUND: Duration = Duration::from_secs(5);
/// What a power cut can take at most.
const TO_DISK: Duration = Duration::from_secs(2);

/// Every 100 ms a level; a page of the file twice a second, written at once.
const REST: &str = "queue name=into ! audioconvert ! audioresample \
    ! audio/x-raw,rate=48000,channels=1 ! level interval=100000000 \
    ! opusenc bitrate=48000 ! oggmux max-page-delay=500000000 max-delay=500000000 \
    ! filesink name=file buffer-mode=unbuffered";

enum Ask {
    Pause(bool),
    Stop,
}

pub struct Microphone {
    ask: Sender<Ask>,
    /// The bits of an `f32`.
    level: Arc<AtomicU32>,
    over: Arc<Mutex<Option<&'static str>>>,
    thread: Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl Microphone {
    /// Returns once sound comes in, or says why none does.
    pub fn start(path: &Path) -> Result<Self, &'static str> {
        Self::from(path, default_microphone)
    }

    fn from(
        path: &Path,
        source: fn(&Gst) -> Result<Object, &'static str>,
    ) -> Result<Self, &'static str> {
        static GST: OnceLock<Option<Gst>> = OnceLock::new();
        let gst = GST
            .get_or_init(|| {
                let gst = Gst::load()?;
                // SAFETY: null is allowed for all three.
                let ready = unsafe {
                    (gst.gst_init_check)(ptr::null_mut(), ptr::null_mut(), ptr::null_mut())
                };
                (ready != 0).then_some(gst)
            })
            .ok_or("microphone_parts")?;
        let (ask, asked) = channel();
        let (started, start) = channel();
        let level = Arc::new(AtomicU32::new(0));
        let over = Arc::new(Mutex::new(None));
        let (path, to_level, to_over) = (path.to_owned(), level.clone(), over.clone());
        let thread = std::thread::Builder::new()
            .name("microphone".into())
            .spawn(move || match Pipeline::open(gst, &path, source) {
                Ok(pipeline) => {
                    let end = pipeline.run(&asked, &to_level, &path, &started);
                    // Before the first sound nothing was there that could go away.
                    let _ = started.send(Err(match end {
                        Some("recording_full") => "recording_full",
                        _ => "microphone_failed",
                    }));
                    *to_over.lock().unwrap_or_else(PoisonError::into_inner) = end;
                }
                Err(code) => {
                    let _ = started.send(Err(code));
                }
            })
            .map_err(|_| "microphone_failed")?;
        start.recv().map_err(|_| "microphone_failed")??;
        Ok(Self {
            ask,
            level,
            over,
            thread: Mutex::new(Some(thread)),
        })
    }

    /// 0 to 1; an error once the microphone or the disk ended it.
    pub fn level(&self) -> Result<f32, &'static str> {
        match *self.over.lock().unwrap_or_else(PoisonError::into_inner) {
            Some(code) => Err(code),
            None => Ok(f32::from_bits(self.level.load(Ordering::Relaxed))),
        }
    }

    pub fn pause(&self, paused: bool) {
        let _ = self.ask.send(Ask::Pause(paused));
    }

    /// Returns when the file is whole and on the disk.
    pub fn stop(&self) {
        let _ = self.ask.send(Ask::Stop);
        let thread = self
            .thread
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(thread) = thread {
            let _ = thread.join();
        }
    }
}

impl Drop for Microphone {
    fn drop(&mut self) {
        self.stop();
    }
}

/// The microphone the system would take, or the first one. The sound a
/// computer plays is listed as a source too; it is none.
fn default_microphone(gst: &Gst) -> Result<Object, &'static str> {
    // SAFETY: each object is released once, after its last use.
    unsafe {
        let monitor = (gst.gst_device_monitor_new)();
        (gst.gst_device_monitor_add_filter)(monitor, c"Audio/Source".as_ptr(), ptr::null_mut());
        let devices = (gst.gst_device_monitor_get_devices)(monitor);
        let (mut best, mut best_is_default) = (ptr::null_mut::<c_void>(), false);
        let mut item = devices;
        while !item.is_null() {
            let device: Object = (*item).data;
            item = (*item).next;
            let about = (gst.gst_device_get_properties)(device);
            let (mut plays, mut default) = (false, 0);
            if !about.is_null() {
                let class = (gst.gst_structure_get_string)(about, c"device.class".as_ptr());
                plays = !class.is_null() && CStr::from_ptr(class) == c"monitor";
                (gst.gst_structure_get_boolean)(about, c"is-default".as_ptr(), &mut default);
                (gst.gst_structure_free)(about);
            }
            if !plays && (best.is_null() || (default != 0 && !best_is_default)) {
                (best, best_is_default) = (device, default != 0);
            }
        }
        let source = if best.is_null() {
            Err("microphone_missing")
        } else {
            let source = (gst.gst_device_create_element)(best, ptr::null());
            if source.is_null() {
                Err("microphone_failed")
            } else {
                Ok(source)
            }
        };
        glib::g_list_free_full(
            devices,
            Some(std::mem::transmute::<
                unsafe extern "C" fn(Object),
                unsafe extern "C" fn(*mut c_void),
            >(gst.gst_object_unref)),
        );
        (gst.gst_object_unref)(monitor);
        source
    }
}

struct Pipeline {
    gst: Gst,
    pipeline: Object,
    bus: Object,
}

impl Drop for Pipeline {
    fn drop(&mut self) {
        // SAFETY: both are owned here; the pipeline is stopped before it goes.
        unsafe {
            (self.gst.gst_element_set_state)(self.pipeline, NULL);
            (self.gst.gst_object_unref)(self.bus);
            (self.gst.gst_object_unref)(self.pipeline);
        }
    }
}

enum Said {
    Level(f32),
    End,
    Broken(&'static str),
}

impl Pipeline {
    fn open(
        gst: Gst,
        path: &Path,
        source: fn(&Gst) -> Result<Object, &'static str>,
    ) -> Result<Self, &'static str> {
        let source = source(&gst)?;
        let description = CString::new(REST).map_err(|_| "microphone_failed")?;
        let path =
            CString::new(path.as_os_str().as_encoded_bytes()).map_err(|_| "microphone_failed")?;
        // SAFETY: `source` is a new element, which the pipeline takes over.
        unsafe {
            let mut error = ptr::null_mut();
            let pipeline = (gst.gst_parse_launch)(description.as_ptr(), &mut error);
            if !error.is_null() || pipeline.is_null() {
                // An element is missing: a plug-in is not installed.
                if !error.is_null() {
                    glib::g_error_free(error);
                }
                if !pipeline.is_null() {
                    (gst.gst_object_unref)(pipeline);
                }
                gobject::g_object_ref_sink(source.cast());
                (gst.gst_object_unref)(source);
                return Err("microphone_parts");
            }
            let this = Self {
                gst,
                pipeline,
                bus: (gst.gst_element_get_bus)(pipeline),
            };
            let file = (gst.gst_bin_get_by_name)(pipeline, c"file".as_ptr());
            gobject::g_object_set(
                file.cast(),
                c"location".as_ptr(),
                path.as_ptr(),
                ptr::null::<c_char>(),
            );
            (gst.gst_object_unref)(file);
            (gst.gst_bin_add)(pipeline, source);
            let into = (gst.gst_bin_get_by_name)(pipeline, c"into".as_ptr());
            let linked = (gst.gst_element_link)(source, into);
            (gst.gst_object_unref)(into);
            if linked == 0 {
                return Err("microphone_failed");
            }
            Ok(this)
        }
    }

    fn set(&self, state: c_int) -> bool {
        // SAFETY: the pipeline lives as long as `self`.
        unsafe { (self.gst.gst_element_set_state)(self.pipeline, state) != FAILED }
    }

    /// Runs until it is stopped (`None`) or ends by itself, with why.
    fn run(
        &self,
        asked: &Receiver<Ask>,
        level: &AtomicU32,
        path: &Path,
        started: &Sender<Result<(), &'static str>>,
    ) -> Option<&'static str> {
        if !self.set(PLAYING) {
            return Some("microphone_failed");
        }
        let begun = Instant::now();
        let (mut sounds, mut ending, mut synced) = (false, None::<Instant>, Instant::now());
        let disk = File::options().append(true).open(path).ok();
        let end = loop {
            match self.next() {
                Some(Said::Level(now)) => {
                    level.store(now.to_bits(), Ordering::Relaxed);
                    if !sounds {
                        sounds = true;
                        let _ = started.send(Ok(()));
                    }
                }
                Some(Said::End) => break ending.is_none().then_some("microphone_gone"),
                // Stopped anyway: what there is, is written.
                Some(Said::Broken(_)) if ending.is_some() => break None,
                Some(Said::Broken(code)) => break Some(code),
                None => {}
            }
            if !sounds && begun.elapsed() > FIRST_SOUND {
                break Some("microphone_failed");
            }
            if ending.is_some_and(|since| since.elapsed() > LAST_SOUND) {
                break None;
            }
            if synced.elapsed() > TO_DISK {
                let _ = disk.as_ref().map(File::sync_data);
                synced = Instant::now();
            }
            match asked.try_recv() {
                Ok(Ask::Pause(paused)) => {
                    level.store(0, Ordering::Relaxed);
                    self.set(if paused { PAUSED } else { PLAYING });
                }
                Ok(Ask::Stop) => {
                    // The end goes through the whole pipeline only while it runs.
                    self.set(PLAYING);
                    // SAFETY: the event is new, and given away.
                    unsafe {
                        (self.gst.gst_element_send_event)(
                            self.pipeline,
                            (self.gst.gst_event_new_eos)(),
                        )
                    };
                    ending = Some(Instant::now());
                }
                Err(_) => {}
            }
        };
        self.set(NULL);
        let _ = disk.as_ref().map(File::sync_data);
        end
    }

    /// What the pipeline says within a tenth of a second.
    fn next(&self) -> Option<Said> {
        let gst = &self.gst;
        // SAFETY: the message is released once, after its structure was read.
        unsafe {
            let message = (gst.gst_bus_timed_pop_filtered)(self.bus, 100_000_000, MESSAGES);
            if message.is_null() {
                return None;
            }
            let about = (gst.gst_message_get_structure)(message);
            let said = if about.is_null() {
                Some(Said::End)
            } else {
                match CStr::from_ptr((gst.gst_structure_get_name)(about)).to_bytes() {
                    b"level" => loudness((gst.gst_structure_get_value)(about, c"rms".as_ptr()))
                        .map(Said::Level),
                    b"GstMessageError" => {
                        let mut error = ptr::null_mut();
                        (gst.gst_message_parse_error)(message, &mut error, ptr::null_mut());
                        let full = !error.is_null()
                            && (*error).code == NO_SPACE
                            && CStr::from_ptr(glib::g_quark_to_string((*error).domain))
                                == c"gst-resource-error-quark";
                        if !error.is_null() {
                            glib::g_error_free(error);
                        }
                        Some(Said::Broken(if full {
                            "recording_full"
                        } else {
                            "microphone_gone"
                        }))
                    }
                    _ => None,
                }
            };
            (gst.gst_mini_object_unref)(message);
            said
        }
    }
}

/// The level of the one channel, from decibels: -60 is nothing, -6 is full.
/// As `loudness` in `microphone.ts`.
///
/// # Safety
/// `value` is null or a value that is alive.
unsafe fn loudness(value: *const gobject::GValue) -> Option<f32> {
    // SAFETY: GStreamer's `level` documents its "rms" as a `GValueArray` of doubles.
    unsafe {
        if value.is_null() {
            return None;
        }
        let channels = gobject::g_value_get_boxed(value).cast::<gobject::GValueArray>();
        if channels.is_null() || (*channels).n_values == 0 {
            return None;
        }
        let decibels = gobject::g_value_get_double((*channels).values);
        Some((((decibels + 60.0) / 54.0) as f32).clamp(0.0, 1.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A sound that needs no microphone.
    fn tone(gst: &Gst) -> Result<Object, &'static str> {
        // SAFETY: the description is a constant.
        let source = unsafe {
            (gst.gst_parse_launch)(
                c"audiotestsrc is-live=true volume=0.5".as_ptr(),
                ptr::null_mut(),
            )
        };
        (!source.is_null())
            .then_some(source)
            .ok_or("microphone_parts")
    }

    /// The position of the last whole page, in samples at 48 kHz, and whether it is the last of the file.
    fn end_of(bytes: &[u8]) -> (u64, bool) {
        let (mut at, mut end) = (0, (0, false));
        while let Some(head) = bytes.get(at..at + 27) {
            assert_eq!(&head[..4], b"OggS");
            let Some(table) = bytes.get(at + 27..at + 27 + usize::from(head[26])) else {
                break;
            };
            let size = 27 + table.len() + table.iter().map(|one| usize::from(*one)).sum::<usize>();
            if bytes.len() < at + size {
                break;
            }
            end = (
                u64::from_le_bytes(head[6..14].try_into().unwrap()),
                head[5] & 4 != 0,
            );
            at += size;
        }
        end
    }

    fn wait(seconds: f32) {
        std::thread::sleep(Duration::from_secs_f32(seconds));
    }

    #[test]
    fn it_is_on_the_disk_while_it_goes_on_and_whole_at_the_end() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("with \"quotes\" and \u{161}.ogg");
        let microphone = match Microphone::from(&path, tone) {
            // The plug-ins are not on every computer that runs the tests; `scripts/desktop_recording.mjs` needs them.
            Err("microphone_parts") => return eprintln!("skipped: no GStreamer plug-ins"),
            started => started.unwrap(),
        };
        wait(2.5);
        assert!(microphone.level().unwrap() > 0.5);
        // What a crash would leave now.
        let (so_far, done) = end_of(&std::fs::read(&path).unwrap());
        assert!(so_far > 48_000 && !done, "{so_far}");
        microphone.pause(true);
        wait(1.5);
        assert_eq!(microphone.level().unwrap(), 0.0);
        microphone.pause(false);
        wait(0.5);
        microphone.stop();
        let (samples, done) = end_of(&std::fs::read(&path).unwrap());
        assert!(done);
        assert!(
            (120_000..200_000).contains(&samples),
            "the pause is not in it: {samples}"
        );
    }

    #[test]
    fn a_disk_that_cannot_take_it_is_said() {
        // Every write to this file fails as on a full disk.
        match Microphone::from(Path::new("/dev/full"), tone) {
            Err("microphone_parts") => eprintln!("skipped: no GStreamer plug-ins"),
            Err(code) => assert_eq!(code, "recording_full"),
            Ok(microphone) => {
                wait(2.0);
                assert_eq!(microphone.level(), Err("recording_full"));
            }
        }
    }
}
