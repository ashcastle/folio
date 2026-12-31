//! Opt-in, display-only updates while opening a design. No intermediate
//! state can be selected, edited, measured or written back to the document.
use super::{Design, Result, Value, json, send};
use solidcraft_engine::{doc::progress, folio_preview};
use std::{
    io::Write,
    sync::{Arc, atomic::Ordering},
};

#[path = "updates.rs"]
mod updates;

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
    updates::during(
        || progress::watch(progress.clone(), || design.handle(request)),
        |rgba| {
            let (done, total) = progress.features();
            let work = progress.work().map(|(_, n, total)| [n, total]);
            let head = json!({"v":1,"progress":true,"features":[done.min(total),total],
                "work":work,"bytes":rgba.len()})
            .to_string();
            if let Err(error) = send(output, head.as_bytes(), rgba) {
                // The host may have quit before its polling thread could kill
                // us. This private worker is doing a read-only open.
                if error.kind() == std::io::ErrorKind::BrokenPipe {
                    std::process::exit(0);
                }
                progress.cancel();
                return false;
            }
            true
        },
        |first| {
            let (done, total) = progress.features();
            if images && (first || done < total) {
                progress.take_partial()
            } else {
                None
            }
        },
        |partial, stop| folio_preview::partial(&partial.world, || stop.load(Ordering::Relaxed)),
    )
}
