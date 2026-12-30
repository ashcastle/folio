#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
#[cfg(macos_ui)]
mod actions;
#[cfg(macos_ui)]
mod appkit;
#[cfg(macos_ui)]
mod desk;
mod document;
// Share the Office inspectors and sandbox runner with the compatibility shell.
// Only that shell builds its command macros and streaming save hooks.
// Format these four files in their owning Rust 2021 crate. The portable
// editor uses the inspectors alone, including in Mac portable-check builds.
#[cfg_attr(not(macos_ui), allow(dead_code))]
#[rustfmt::skip]
#[path = "../../src-tauri/src/document_import.rs"]
mod document_import;
mod legacy;
#[cfg_attr(not(macos_ui), allow(dead_code))]
#[rustfmt::skip]
#[path = "../../src-tauri/src/native_conversion.rs"]
mod native_conversion;
#[rustfmt::skip]
#[path = "../../src-tauri/src/office_package.rs"]
mod office_package;
#[cfg(macos_ui)]
#[rustfmt::skip]
#[path = "../../src-tauri/src/presentation_import.rs"]
mod presentation_import;
use {native_conversion::MAX_DOCUMENT_BYTES, office_package::is_zip_package, url::Url};
mod drop_files;
mod hangul;
mod history;
mod home;
mod markup;
mod package;
#[cfg(not(macos_ui))]
mod portable;
#[cfg(not(macos_ui))]
mod portable_tools;
#[cfg(macos_ui)]
#[cfg(feature = "visual-tests")]
mod qa;
mod recovery;
#[cfg(macos_ui)]
mod shell;
mod tools;
#[cfg(macos_ui)]
mod workspace;

#[cfg(macos_ui)]
use desk::Desk;
#[cfg(macos_ui)]
use gpui::{App, Application, Bounds, QuitMode, WindowBounds, WindowOptions, prelude::*, px, size};
#[cfg(macos_ui)]
use gpui_platform_macos::MacPlatform;
#[cfg(macos_ui)]
use std::{path::PathBuf, rc::Rc};

#[cfg(macos_ui)]
fn main() {
    let args = std::env::args_os()
        .skip(1)
        .filter(|v| !v.to_string_lossy().starts_with("-psn_"))
        .peekable();
    #[cfg(feature = "visual-tests")]
    let mut args = args;
    #[cfg(feature = "visual-tests")]
    let check = if args.peek().is_some_and(|v| v == "--native-check") {
        args.next();
        Some(PathBuf::from(args.next().expect("output path")))
    } else {
        None
    };
    #[cfg(not(feature = "visual-tests"))]
    let check: Option<PathBuf> = None;
    let paths = args.map(PathBuf::from).collect();
    let (send, incoming) = tokio::sync::mpsc::unbounded_channel();
    let app = Application::with_platform(Rc::new(MacPlatform::new(false)));
    app.on_open_urls(move |urls| {
        let paths = urls
            .iter()
            .filter_map(|s| url::Url::parse(s).ok()?.to_file_path().ok())
            .collect();
        let _ = send.send(paths);
    });
    app.run(move |cx: &mut App| {
        cx.set_quit_mode(if check.is_some() {
            QuitMode::Explicit
        } else {
            QuitMode::LastWindowClosed
        });
        let bounds = Bounds::centered(None, size(px(1120.), px(756.)), cx);
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            window_min_size: Some(size(px(625.), px(380.))),
            titlebar: None,
            show: check.is_none() || std::env::var_os("FOLIO_CHECK_PANEL").is_some(),
            focus: check.is_none(),
            app_owns_titlebar_drag: true,
            ..Default::default()
        };
        let next = cx.open_window(options, move |w, cx| {
            cx.new(|cx| Desk::new(paths, incoming, w, cx))
        });
        cx.spawn(async move |cx| {
            let handle = match next.await {
                Ok(handle) => handle,
                Err(e) => {
                    eprintln!("Folio 창을 열 수 없습니다. {e}");
                    cx.update(|cx| cx.quit());
                    return;
                }
            };
            cx.update(|cx| {
                actions::install(cx, handle);
                actions::edit_keys(cx, handle);
                if check.is_none() {
                    cx.activate(true);
                }
                #[cfg(feature = "visual-tests")]
                if let Some(out) = check {
                    qa::check(handle, out, cx);
                }
            });
        })
        .detach();
    });
}

#[cfg(not(macos_ui))]
fn main() {
    use gpui::{App, Bounds, WindowBounds, WindowOptions, prelude::*, px, size};
    #[cfg(target_os = "linux")]
    let app = gpui::Application::with_platform(gpui_platform_linux::current_platform(false));
    #[cfg(target_os = "windows")]
    let app = match gpui_platform_windows::WindowsPlatform::new(false) {
        Ok(platform) => gpui::Application::with_platform(std::rc::Rc::new(platform)),
        Err(error) => windows_startup_failure(error),
    };
    #[cfg(target_os = "macos")]
    let app = gpui::Application::with_platform(std::rc::Rc::new(
        gpui_platform_macos::MacPlatform::new(false),
    ));
    app.with_quit_mode(gpui::QuitMode::LastWindowClosed)
        .run(|cx: &mut App| {
            portable::prompt::install(cx);
            let paths = std::env::args_os()
                .skip(1)
                .map(std::path::PathBuf::from)
                .collect();
            let bounds = Bounds::centered(None, size(px(1120.), px(756.)), cx);
            let opening = cx.open_window(
                WindowOptions {
                    window_bounds: Some(WindowBounds::Windowed(bounds)),
                    window_min_size: Some(size(px(625.), px(380.))),
                    ..Default::default()
                },
                move |w, cx| cx.new(|cx| portable::Portable::new(paths, w, cx)),
            );
            cx.spawn(async move |cx| {
                if let Err(error) = opening.await {
                    #[cfg(target_os = "windows")]
                    if !retry_without_composition(&error) {
                        windows_startup_failure(error);
                    }
                    #[cfg(not(target_os = "windows"))]
                    eprintln!("Folio 창을 열 수 없습니다. {error:#}");
                    cx.update(|cx| cx.quit());
                } else {
                    cx.update(|cx| cx.activate(true));
                }
            })
            .detach();
        });
}

#[cfg(target_os = "windows")]
fn retry_without_composition(error: &anyhow::Error) -> bool {
    use std::{env, process::Command};

    // GPUI picks a swap chain when it creates the platform. Retry once in a
    // fresh process before opening any documents. Never mutate the environment
    // underneath GPUI's worker threads or override an explicit user setting.
    const OPTION: &str = "GPUI_DISABLE_DIRECT_COMPOSITION";
    if env::var_os(OPTION).is_some()
        || !error
            .chain()
            .any(|cause| cause.to_string() == "Creating DirectX renderer")
    {
        return false;
    }
    env::current_exe()
        .and_then(|exe| {
            Command::new(exe)
                .args(env::args_os().skip(1))
                .env(OPTION, "1")
                .spawn()
        })
        .is_ok()
}

#[cfg(target_os = "windows")]
fn windows_startup_failure(error: anyhow::Error) -> ! {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MB_ICONERROR, MB_OK, MessageBoxW};

    // This is a Windows GUI executable with no console to display diagnostics.
    let detail = format!("Folio 창을 열 수 없습니다.\n\n{error:#}");
    eprintln!("{detail}");
    let text: Vec<_> = detail.encode_utf16().chain([0]).collect();
    let title: Vec<_> = "Folio".encode_utf16().chain([0]).collect();
    // SAFETY: both UTF-16 buffers are terminated and live for the entire call.
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
    std::process::exit(1);
}
