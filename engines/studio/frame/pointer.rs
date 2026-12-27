/// WebKit can deliver a whole stroke between two egui updates. In that case
/// egui clears its potential drag on button-up before it evaluates the move.
/// Give hit-testing the actual down position, then the motion, then the up.
/// Never make an event from hover, guess a button, or synthesize a release.
fn folio_pointer_frames(ctx: &egui::Context, raw: &mut egui::RawInput) {
    use egui::{Event, PointerButton::Primary};

    let slot = egui::Id::unique("folio.queued-input");
    if let Some(mut events) = ctx.data_mut(|d| d.remove_temp::<Vec<Event>>(slot)) {
        events.append(&mut raw.events);
        raw.events = events;
    }
    if raw.events.is_empty() || raw.events.iter().any(|e| matches!(
        e, Event::WindowFocused(false) | Event::Touch { .. } | Event::PointerGone
    )) {
        return;
    }

    let mut origin = ctx.input(|i| {
        let p = &i.pointer;
        if p.primary_down() { p.press_origin() } else { None }
    });
    let distance = ctx.options(|o| o.input_options.max_click_dist);
    let mut down = None;
    let mut moved = false;
    let mut split = None;
    let mut endpoint = None;
    for (n, event) in raw.events.iter().enumerate() {
        match *event {
            Event::PointerButton { button: Primary, pressed: true, pos, modifiers } => {
                // On macOS a control-click is the secondary action.
                if modifiers.ctrl { return; }
                origin = Some(pos);
                down = Some(n);
                moved = false;
            }
            Event::PointerMoved(p) => {
                moved |= origin.is_some_and(|start| start.distance(p) > distance);
            }
            Event::PointerButton { button: Primary, pressed: false, pos, .. } => {
                if moved {
                    // Egui does not send a drag update on the release frame.
                    // Preserve the actual up coordinate if WebKit coalesced
                    // the last move. The original up itself still runs once.
                    if down.is_none() && !matches!(raw.events.get(n.wrapping_sub(1)),
                        Some(Event::PointerMoved(last)) if *last == pos) {
                        endpoint = Some(pos);
                    }
                    split = Some(down.map_or(n, |start| start + 1));
                    break;
                }
                origin = None;
                down = None;
                moved = false;
            }
            Event::PointerButton { .. } => return,
            _ => {}
        }
    }
    if let Some(split) = split {
        let rest = raw.events.split_off(split);
        if let Some(last) = endpoint {
            raw.events.push(Event::PointerMoved(last));
        }
        ctx.data_mut(|d| d.insert_temp(slot, rest));
        ctx.request_repaint();
    }
}
