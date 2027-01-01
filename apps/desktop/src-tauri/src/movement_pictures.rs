//! What only the window can tell the recorder of movements (Settings, About):
//! when it got each picture of the page. `WebKitGTK` moves things without the
//! page, so the page itself does not know which of its pictures were shown.
//! Times and facts about the screen only; nothing of the page is read.

use serde::Serialize;

#[derive(Default, Serialize)]
pub struct Seen {
    /// In milliseconds since 1970, the page's own clock.
    pictures: Vec<f64>,
    about: Vec<(&'static str, String)>,
}

#[cfg(target_os = "linux")]
mod watch {
    use std::cell::RefCell;
    use std::time::SystemTime;

    use gtk::gdk::prelude::MonitorExt as _;
    use gtk::glib::SignalHandlerId;
    use gtk::prelude::*;

    use super::Seen;

    /// Two minutes at 240 pictures a second: a recording takes half a minute.
    const MOST: usize = 30_000;

    thread_local! {
        /// The window's thread keeps it: the signal comes there.
        static WATCH: RefCell<Option<(SignalHandlerId, Vec<f64>)>> = const { RefCell::new(None) };
    }

    pub fn start(view: &webkit2gtk::WebView) {
        stop(view);
        let signal = view.connect_draw(|_, _| {
            let now = SystemTime::now()
                .duration_since(SystemTime::UNIX_EPOCH)
                .map_or(0.0, |time| time.as_secs_f64() * 1000.0);
            WATCH.with_borrow_mut(|watch| {
                if let Some((_, pictures)) = watch
                    && pictures.len() < MOST
                {
                    pictures.push(now);
                }
            });
            gtk::glib::Propagation::Proceed
        });
        WATCH.set(Some((signal, Vec::new())));
    }

    /// What draws: the graphics card by its name, or `llvmpipe`, which is the
    /// processor. `WebKit` tells the page the same words on every computer.
    fn renderer(window: &gtk::gdk::Window) -> Option<String> {
        const GL_RENDERER: u32 = 0x1F01;
        type GetString = unsafe extern "C" fn(u32) -> *const std::ffi::c_char;
        let context = window.create_gl_context().ok()?;
        context.realize().ok()?;
        context.make_current();
        // SAFETY: GTK is linked with libepoxy, whose `epoxy_glGetString` is a
        // variable that holds a function of this type. It is called with a
        // context that is current on this thread, and its answer is a text that
        // lives as long as the context, or null.
        let name = unsafe {
            let held = libc::dlsym(libc::RTLD_DEFAULT, c"epoxy_glGetString".as_ptr())
                .cast::<Option<GetString>>();
            let text = held.as_ref().copied().flatten()?(GL_RENDERER);
            (!text.is_null()).then(|| {
                std::ffi::CStr::from_ptr(text)
                    .to_string_lossy()
                    .into_owned()
            })
        };
        gtk::gdk::GLContext::clear_current();
        name
    }

    pub fn stop(view: &webkit2gtk::WebView) -> Seen {
        let Some((signal, pictures)) = WATCH.take() else {
            return Seen::default();
        };
        view.disconnect(signal);
        let mut about = vec![("WebKitGTK", tauri::webview_version().unwrap_or_default())];
        let display = view.display();
        about.push(("Window system", display.type_().name().to_owned()));
        if let Some(monitor) = view
            .window()
            .and_then(|window| display.monitor_at_window(&window))
        {
            about.push((
                "Refresh rate of the screen",
                match monitor.refresh_rate() {
                    0 => "unknown".to_owned(),
                    rate => format!("{:.1} Hz", f64::from(rate) / 1000.0),
                },
            ));
        }
        about.push((
            "Renderer",
            view.window()
                .and_then(|window| renderer(&window))
                .unwrap_or_else(|| "no OpenGL".to_owned()),
        ));
        about.push(("Scale of the window", view.scale_factor().to_string()));
        if crate::frame_rate::draws_only_changes() {
            about.push(("Draws only what changed", "yes".to_owned()));
        }
        about.push((
            "Flatpak",
            if std::path::Path::new("/.flatpak-info").exists() {
                "yes"
            } else {
                "no"
            }
            .to_owned(),
        ));
        // Without these the graphics card is out of reach and the processor draws.
        let cards = std::fs::read_dir("/dev/dri").map_or(0, |files| {
            files
                .flatten()
                .filter(|file| file.file_name().to_string_lossy().starts_with("renderD"))
                .count()
        });
        about.push(("Graphics cards in reach", cards.to_string()));
        for name in [
            "WEBKIT_DISABLE_DMABUF_RENDERER",
            "WEBKIT_DISABLE_COMPOSITING_MODE",
            "LIBGL_ALWAYS_SOFTWARE",
        ] {
            if std::env::var_os(name).is_some() {
                about.push(("Set in the environment", name.to_owned()));
            }
        }
        Seen { pictures, about }
    }
}

/// Starts to note when the window gets a picture.
#[tauri::command]
pub fn movement_pictures_start(window: tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    let _ = window.with_webview(|webview| watch::start(&webview.inner()));
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

/// Ends it and tells what was noted; nothing where the window cannot tell.
#[tauri::command]
pub async fn movement_pictures_stop(window: tauri::WebviewWindow) -> Seen {
    #[cfg(target_os = "linux")]
    {
        let (sender, receiver) = std::sync::mpsc::channel();
        let asked = window.with_webview(move |webview| {
            let _ = sender.send(watch::stop(&webview.inner()));
        });
        if asked.is_err() {
            return Seen::default();
        }
        tauri::async_runtime::spawn_blocking(move || receiver.recv().unwrap_or_default())
            .await
            .unwrap_or_default()
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        Seen::default()
    }
}
