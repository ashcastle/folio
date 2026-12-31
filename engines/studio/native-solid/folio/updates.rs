//! Schedule optional progress pictures without blocking progress delivery.
//! The caller keeps ownership of the actual model and the final reply.
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

const UPDATE: Duration = Duration::from_millis(250);
const PICTURE_INTERVAL: Duration = Duration::from_secs(3);

enum Event {
    Picture(Vec<u8>),
    Finished,
}

// A renderer can still own a sender when the open finishes. Wake the writer
// and stop that renderer even when the operation unwinds.
struct Finish<'a> {
    stop: &'a AtomicBool,
    notify: &'a mpsc::Sender<Event>,
}

impl Drop for Finish<'_> {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.notify.send(Event::Finished);
    }
}

pub(super) fn during<R, P: Send>(
    operation: impl FnOnce() -> R,
    mut publish: impl FnMut(&[u8]) -> bool + Send,
    mut snapshot: impl FnMut(bool) -> Option<P> + Send,
    draw: impl Fn(P, &AtomicBool) -> Option<Vec<u8>> + Sync,
) -> R {
    let (notify, events) = mpsc::channel();
    let stop = AtomicBool::new(false);
    let (notify, stop, draw) = (&notify, &stop, &draw);
    thread::scope(|scope| {
        let finish = Finish { stop, notify };
        let writer = thread::Builder::new()
            .name("folio-progress".into())
            .spawn_scoped(scope, move || {
                let mut last = None;
                let mut drawing = false;
                loop {
                    let rgba = match events.recv_timeout(UPDATE) {
                        Ok(Event::Finished) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Ok(Event::Picture(bytes)) => {
                            last = Some(Instant::now());
                            drawing = false;
                            bytes
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => Vec::new(),
                    };
                    if stop.load(Ordering::Relaxed) || !publish(&rgba) {
                        stop.store(true, Ordering::Relaxed);
                        break;
                    }
                    // Tessellation can take seconds. Keep at most one picture
                    // in flight, and leave newer snapshots with the evaluator.
                    if !drawing
                        && last.is_none_or(|t: Instant| t.elapsed() >= PICTURE_INTERVAL)
                        && let Some(frame) = snapshot(last.is_none())
                    {
                        drawing = thread::Builder::new()
                            .name("folio-picture".into())
                            .stack_size(8 << 20)
                            .spawn_scoped(scope, move || {
                                let bytes =
                                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                        draw(frame, stop)
                                    }))
                                    .ok()
                                    .flatten()
                                    .unwrap_or_default();
                                let _ = notify.send(Event::Picture(bytes));
                            })
                            .is_ok();
                    }
                }
            });
        let result = operation();
        drop(finish);
        if let Ok(job) = writer {
            let _ = job.join();
        }
        result
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    const TIMEOUT: Duration = Duration::from_secs(5);

    #[test]
    fn a_slow_picture_does_not_hold_up_progress_or_queue_more_pictures() {
        let rendering = AtomicBool::new(false);
        let release = AtomicBool::new(false);
        let requests = AtomicUsize::new(0);
        let (sent, events) = mpsc::channel::<(bool, Vec<u8>)>();
        let result = during(
            || {
                // The renderer cannot finish until progress is delivered again.
                let since = Instant::now();
                let receive = || {
                    events
                        .recv_timeout(TIMEOUT.saturating_sub(since.elapsed()))
                        .unwrap()
                };
                while let (false, _) = receive() {}
                release.store(true, Ordering::Release);
                loop {
                    let (_, picture) = receive();
                    if !picture.is_empty() {
                        assert_eq!(picture, [1, 2, 3, 4]);
                        break;
                    }
                }
                42
            },
            |bytes| {
                sent.send((rendering.load(Ordering::Acquire), bytes.to_vec()))
                    .is_ok()
            },
            |_| Some(requests.fetch_add(1, Ordering::Relaxed)),
            |_, stopped| {
                rendering.store(true, Ordering::Release);
                while !release.load(Ordering::Acquire) {
                    if stopped.load(Ordering::Relaxed) {
                        return None;
                    }
                    thread::sleep(Duration::from_millis(1));
                }
                Some(vec![1, 2, 3, 4])
            },
        );
        assert_eq!(result, 42);
        assert_eq!(requests.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn returning_the_model_cancels_and_joins_the_picture_before_the_reply() {
        let (start, ready) = mpsc::channel();
        let finished = AtomicBool::new(false);
        let result = during(
            || ready.recv_timeout(TIMEOUT),
            |bytes| bytes.is_empty(),
            |_| Some(()),
            |(), stop| {
                start.send(7).unwrap();
                let since = Instant::now();
                while !stop.load(Ordering::Relaxed) && since.elapsed() < TIMEOUT {
                    thread::sleep(Duration::from_millis(1));
                }
                finished.store(stop.load(Ordering::Relaxed), Ordering::Release);
                None
            },
        );
        assert_eq!(result, Ok(7));
        assert!(finished.load(Ordering::Acquire));
    }
}
