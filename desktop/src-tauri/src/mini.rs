use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, WebviewWindow};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};

static LOCKED: AtomicBool = AtomicBool::new(false);
fn unlock_key() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyK)
}

#[cfg(windows)]
fn apply(window: &WebviewWindow, percent: u8, locked: bool) -> Result<(), String> {
    // Only alter the two flags we own on the existing top-level window.
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetWindowLongW(hwnd: *mut std::ffi::c_void, index: i32) -> i32;
        fn SetWindowLongW(hwnd: *mut std::ffi::c_void, index: i32, value: i32) -> i32;
        fn SetLayeredWindowAttributes(
            hwnd: *mut std::ffi::c_void,
            key: u32,
            alpha: u8,
            flags: u32,
        ) -> i32;
    }
    const LAYERED: i32 = 0x80000;
    const TRANSPARENT: i32 = 0x20;
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    // SAFETY: hwnd belongs to the live Tauri main window. No pointers retained.
    unsafe {
        let old = GetWindowLongW(hwnd, -20);
        let mut style = old & !(TRANSPARENT | LAYERED);
        if percent < 100 || locked {
            style |= LAYERED;
        }
        if locked {
            style |= TRANSPARENT;
        }
        if style != old {
            SetWindowLongW(hwnd, -20, style);
        }
        if GetWindowLongW(hwnd, -20) & (LAYERED | TRANSPARENT) != style & (LAYERED | TRANSPARENT)
            || (style & LAYERED != 0
                && SetLayeredWindowAttributes(hwnd, 0, (percent as u16 * 255 / 100) as u8, 2) == 0)
        {
            SetWindowLongW(hwnd, -20, old);
            return Err("opacity".into());
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn apply(window: &WebviewWindow, _percent: u8, locked: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(locked)
        .map_err(|e| e.to_string())
}

pub fn restore(window: &WebviewWindow) {
    if LOCKED.load(Ordering::Acquire) && apply(window, 100, false).is_ok() {
        LOCKED.store(false, Ordering::Release);
        let _ = window.global_shortcut().unregister(unlock_key());
        let _ = window.emit("mini-unlocked", ());
    }
}

pub fn reset(window: &WebviewWindow) {
    restore(window);
    let _ = apply(window, 100, false);
}

#[tauri::command]
pub fn mini_style(
    window: WebviewWindow,
    state: tauri::State<'_, super::AppState>,
    opacity: u8,
    locked: bool,
) -> Result<(), String> {
    if !state.settings.lock().winamp_window {
        return Err("mini".into());
    }
    if locked && !LOCKED.load(Ordering::Acquire) {
        window
            .global_shortcut()
            .register(unlock_key())
            .map_err(|e| e.to_string())?;
    }
    if let Err(e) = apply(&window, opacity.clamp(30, 100), locked) {
        if locked && !LOCKED.load(Ordering::Acquire) {
            let _ = window.global_shortcut().unregister(unlock_key());
        }
        return Err(e);
    }
    if LOCKED.swap(locked, Ordering::AcqRel) && !locked {
        let _ = window.global_shortcut().unregister(unlock_key());
    }
    Ok(())
}
