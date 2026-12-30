//! `WebKitGTK` draws a page near 60 times a second whatever the screen can do,
//! so on a faster screen everything that moves looks rough beside other apps.
//! Its own switch for that has no property, only a name in the list of features.

use std::ffi::CStr;

use gtk::glib::translate::ToGlibPtr;
use webkit2gtk::{Settings, WebViewExt};
use webkit2gtk_sys as ffi;

const LIMIT: &CStr = c"PreferPageRenderingUpdatesNear60FPS";

/// Lets the page be drawn as often as the screen is. A webview without the
/// switch keeps its own way.
pub fn follow_screen(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| {
        if let Some(settings) = webview.inner().settings() {
            set_feature(&settings, LIMIT, false);
        }
    });
}

/// Stops GTK from filling the whole window with its own background before each
/// picture of the page, which then covers every bit of it. The processor did
/// that, and on a large screen it took longer than all the rest: 45 pictures a
/// second instead of 60, and far fewer on a small laptop.
pub fn page_is_the_background(window: &tauri::WebviewWindow) {
    use gtk::prelude::WidgetExt as _;
    if let Ok(window) = window.gtk_window() {
        window.set_app_paintable(true);
    }
}

/// Switches the feature of this name.
fn set_feature(settings: &Settings, name: &CStr, on: bool) {
    with_feature(name, |feature| {
        // SAFETY: the feature is alive during this call, and so are the settings.
        unsafe {
            ffi::webkit_settings_set_feature_enabled(
                settings.to_glib_none().0,
                feature,
                i32::from(on),
            );
        }
    });
}

/// Hands over the feature of this name; false when there is none.
fn with_feature(name: &CStr, mut visit: impl FnMut(*mut ffi::WebKitFeature)) -> bool {
    let mut found = false;
    // SAFETY: the list is this function's own until it is released below; the
    // features and their names belong to the list.
    unsafe {
        let all = ffi::webkit_settings_get_all_features();
        if all.is_null() {
            return false;
        }
        for index in 0..ffi::webkit_feature_list_get_length(all) {
            let feature = ffi::webkit_feature_list_get(all, index);
            let identifier = ffi::webkit_feature_get_identifier(feature);
            if !identifier.is_null() && CStr::from_ptr(identifier) == name {
                visit(feature);
                found = true;
            }
        }
        ffi::webkit_feature_list_unref(all);
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Asks the webview library that is installed: a new version may name the
    /// switch differently, and then nothing would tell.
    #[test]
    fn the_webview_knows_the_limit_by_this_name() {
        assert!(with_feature(LIMIT, |_| ()));
        assert!(!with_feature(c"NoSuchFeature", |_| ()));
    }
}
