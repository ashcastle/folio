//! Link the editor's native undo cursor to the host's save point. Never reuse
//! an id when a new change replaces the redo branch.
#[derive(Default)]
pub(super) struct History {
    head: u64,
    serial: u64,
    past: Vec<u64>,
    future: Vec<u64>,
}
impl History {
    pub fn revision(&self) -> u64 {
        self.head
    }
    pub fn can_undo(&self) -> bool {
        !self.past.is_empty()
    }
    pub fn can_redo(&self) -> bool {
        !self.future.is_empty()
    }
    pub fn change(&mut self) {
        self.past.push(self.head);
        self.future.clear();
        self.serial += 1;
        self.head = self.serial;
    }
    /// During a typing or drag group the engine reuses its last undo step,
    /// but the host must still generate a fresh autosave and invalidate previews.
    pub fn amend(&mut self) {
        self.future.clear();
        self.serial += 1;
        self.head = self.serial;
    }
    pub fn step(&mut self, redo: bool) {
        let (take, put) = if redo {
            (&mut self.future, &mut self.past)
        } else {
            (&mut self.past, &mut self.future)
        };
        if let Some(next) = take.pop() {
            put.push(self.head);
            self.head = next;
        }
    }
}
