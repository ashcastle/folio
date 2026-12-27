mod actions;
mod appkit;
mod desk;
mod document;
mod hangul;
mod markup;
mod package;
#[cfg(feature = "visual-tests")]
mod qa;
mod shell;

use desk::Desk;
use gpui::{App, Application, Bounds, QuitMode, WindowBounds, WindowOptions, prelude::*, px, size};
use gpui_platform_macos::MacPlatform;
use std::{path::PathBuf, rc::Rc, sync::mpsc};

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
    let (send, incoming) = mpsc::channel();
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
            show: check.is_none(),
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
