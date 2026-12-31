#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]
mod document;
// Share the Office inspectors and sandboxed importer. They are also compiled
// by the compatibility crate, which owns formatting of these Rust 2021 files.
#[cfg_attr(not(target_os="macos"), allow(dead_code))]
#[rustfmt::skip]
#[path = "../../src-tauri/src/document_import.rs"]
mod document_import;
mod legacy;
#[cfg_attr(not(target_os="macos"), allow(dead_code))]
#[rustfmt::skip]
#[path = "../../src-tauri/src/native_conversion.rs"]
mod native_conversion;
#[rustfmt::skip]
#[path = "../../src-tauri/src/office_package.rs"]
mod office_package;
#[cfg(target_os="macos")]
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
mod portable;
mod recovery;
// Exercise the worker's progress scheduler on all desktop CI hosts.
#[cfg(test)]
#[path = "../../engines/studio/native-solid/folio/updates.rs"]
mod solid_updates;
mod storage;
mod studio;
mod tools;

fn main() {
    use gpui::{App, Bounds, WindowBounds, WindowOptions, prelude::*, px, size};
    use std::path::PathBuf;
    let start = std::env::var_os("FOLIO_PROFILE").map(|_| std::time::Instant::now());
    // Decode external DWG files in a bounded child process, before creating
    // a platform application, any GPUI window or an OS open-file handler.
    if let Some(code) = cadcraft_io::dwg_worker::serve_if_asked() {
        std::process::exit(code);
    }
    cadcraft_io::dwg_worker::use_own_worker();
    #[cfg(target_os = "linux")]
    let app = gpui::Application::with_platform(gpui_platform_linux::current_platform(false));
    #[cfg(target_os = "windows")]
    let app = match gpui_platform_windows::WindowsPlatform::new(false) {
        Ok(platform) => gpui::Application::with_platform(std::rc::Rc::new(platform)),
        Err(error) => windows_startup_failure(error),
    };

    let args = std::env::args_os()
        .skip(1)
        .filter(|v| !v.to_string_lossy().starts_with("-psn_"));
    #[cfg(feature = "visual-tests")]
    let (check, args) = {
        let mut args = args.peekable();
        let output = if args.peek().is_some_and(|v| v == "--native-check") {
            args.next();
            Some(PathBuf::from(args.next().expect("output path")))
        } else {
            None
        };
        (output, args)
    };
    #[cfg(not(feature = "visual-tests"))]
    let check: Option<PathBuf> = None;
    #[cfg(target_os = "macos")]
    let app = {
        let platform = gpui_platform_macos::MacPlatform::new(false);
        // Verification must not select the app or flash a Dock icon even
        // briefly. Set the policy before AppKit starts its application loop.
        if check.is_some() {
            gpui::Platform::set_activation_policy(&platform, gpui::ActivationPolicy::Accessory);
        }
        gpui::Application::with_platform(std::rc::Rc::new(platform))
    };
    let paths: Vec<_> = args.map(PathBuf::from).collect();
    let home = paths.is_empty();
    #[cfg(target_os = "macos")]
    let incoming = {
        let (send, incoming) = async_channel::unbounded::<Vec<PathBuf>>();
        if check.is_none() {
            app.on_open_urls(move |urls| {
                let paths = urls
                    .iter()
                    .filter_map(|s| Url::parse(s).ok()?.to_file_path().ok())
                    .collect();
                let _ = send.try_send(paths);
            });
        }
        incoming
    };
    app.run(move |cx: &mut App| {
        cx.set_quit_mode(if check.is_some() {
            gpui::QuitMode::Explicit
        } else {
            gpui::QuitMode::LastWindowClosed
        });
        portable::prompt::install(cx);
        let dimensions = size(px(1180.), px(784.));
        #[cfg(feature = "visual-tests")]
        let dimensions = if check.is_some() && std::env::var_os("FOLIO_CHECK_NARROW").is_some() {
            size(px(625.), px(380.))
        } else if check.is_some() && std::env::var_os("FOLIO_CHECK_DESKTOP").is_some() {
            size(px(1920.), px(1018.))
        } else if check.is_some() && std::env::var_os("FOLIO_CHECK_MEDIUM").is_some() {
            size(px(900.), px(620.))
        } else {
            dimensions
        };
        let bounds = Bounds::centered(None, dimensions, cx);
        let opening = cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_min_size: Some(size(px(625.), px(380.))),
                show: check.is_none(),
                focus: check.is_none(),
                ..Default::default()
            },
            move |w, cx| cx.new(|cx| portable::Portable::new(paths, w, cx)),
        );
        cx.spawn(async move |cx| {
            let handle = match opening.await {
                Ok(handle) => handle,
                Err(error) => {
                    #[cfg(target_os = "windows")]
                    if !retry_without_composition(&error) {
                        windows_startup_failure(error);
                    }
                    #[cfg(not(target_os = "windows"))]
                    eprintln!("Folio 창을 열 수 없습니다. {error:#}");
                    cx.update(|cx| cx.quit());
                    return;
                }
            };
            if let Some(start) = start {
                // GPUI draws the root before resolving open_window. This
                // interval starts at main(), after OS loading and validation.
                eprintln!("Folio GPUI first window drawn in {:?}.", start.elapsed());
            }
            #[cfg(target_os = "macos")]
            let home = home && incoming.is_empty();
            if home {
                studio::prepare_home();
            }
            cx.update(|cx| {
                portable::install(cx, handle);
                if check.is_none() {
                    cx.activate(true);
                }
                #[cfg(feature = "visual-tests")]
                if let Some(output) = check {
                    portable::qa::check(handle, output, cx);
                }
            });
            #[cfg(target_os = "macos")]
            while let Ok(paths) = incoming.recv().await {
                if handle
                    .update(cx, |desk, w, cx| desk.load(paths, w, cx))
                    .is_err()
                {
                    break;
                }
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
