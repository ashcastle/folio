//! Opt-in, display-only updates while opening a design. No intermediate
//! state can be selected, edited, measured or written back to the document.
use super::{Design, Result, Value, json, send};
use solidcraft_engine::{doc::progress, folio_preview};
use std::{
    io::Write,
    sync::{Arc, mpsc},
    thread,
    time::{Duration, Instant},
};

const UPDATE: Duration = Duration::from_millis(250);
const PICTURE_INTERVAL: Duration = Duration::from_secs(3);

pub(super) fn open(
    design: &mut Design,
    request: &Value,
    output: &mut (impl Write + Send),
) -> Result<(Vec<u8>, Vec<u8>)> {
    let progress = Arc::new(progress::Progress::default());
    let images = request["partial"] == true;
    if images {
        progress.want_partial();
    }
    thread::scope(|scope| {
        let (finish, done) = mpsc::channel::<()>();
        let watch = progress.clone();
        // Only this thread writes until it exits. The normal reply always
        // comes last, and a short open never waits for the first timer.
        let reporting = thread::Builder::new()
            .name("folio-progress".into())
            .stack_size(8 << 20)
            .spawn_scoped(scope, move || {
                let stopped = || !matches!(done.try_recv(), Err(mpsc::TryRecvError::Empty));
                let mut last = None;
                while let Err(mpsc::RecvTimeoutError::Timeout) = done.recv_timeout(UPDATE) {
                    let mut rgba = Vec::new();
                    if images
                        && last.is_none_or(|t: Instant| t.elapsed() >= PICTURE_INTERVAL)
                        && let Some(partial) = watch.take_partial()
                    {
                        last = Some(Instant::now());
                        // Failure of an optional picture cannot invalidate a design.
                        rgba = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            folio_preview::partial(&partial.world, stopped)
                        }))
                        .ok()
                        .flatten()
                        .unwrap_or_default();
                    }
                    if stopped() {
                        break;
                    }
                    let (done, total) = watch.features();
                    let work = watch.work().map(|(_, n, total)| [n, total]);
                    let head = json!({"v":1,"progress":true,"features":[done.min(total),total],
                        "work":work,"bytes":rgba.len()})
                    .to_string();
                    if let Err(error) = send(output, head.as_bytes(), &rgba) {
                        // The host may have quit before its polling thread
                        // could kill us. This private process only has one
                        // client and is doing a read-only open. Do not finish
                        // a long, non-interruptible operation for a dead pipe.
                        if error.kind() == std::io::ErrorKind::BrokenPipe {
                            std::process::exit(0);
                        }
                        watch.cancel();
                        break;
                    }
                }
            });
        let result = progress::watch(progress, || design.handle(request));
        drop(finish);
        if let Ok(job) = reporting {
            let _ = job.join();
        }
        result
    })
}
