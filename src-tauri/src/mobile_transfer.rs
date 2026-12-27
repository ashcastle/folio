//! Android WebView transports commands as JSON. Never materialize a 32 MiB file
//! as 33 million JSON numbers. Copies here stay bounded to one base64 block.
//! Tickets identify bytes only. The picker and the original save command still
//! authorize URIs, validate formats, and own the actual file operations.
use super::{DocumentFile, MAX_DOCUMENT_BYTES};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const BLOCK: usize = 3 * 128 * 1024;
const IDLE: Duration = Duration::from_secs(120);
const FAILED: &str = "문서를 전송하지 못했습니다. 다시 시도해 주세요.";
const BUSY: &str = "다른 문서를 처리하고 있습니다. 잠시 후 다시 시도해 주세요.";

#[derive(Default)]
pub(crate) struct Transfers(Arc<Mutex<Book>>);

#[derive(Default)]
struct Book {
    next: u32,
    entries: Vec<Entry>,
    #[cfg(target_os = "android")]
    reaping: bool,
}

struct Entry {
    id: u32,
    last: Instant,
    bytes: Vec<u8>,
    direction: Direction,
}

enum Direction {
    Read { offset: usize },
    Write { length: usize },
}

#[derive(Serialize)]
pub(crate) struct Opened {
    path: String,
    name: String,
    length: usize,
    first: String,
    ticket: Option<u32>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Part {
    Read {
        ticket: u32,
        offset: usize,
    },
    Append {
        ticket: Option<u32>,
        length: usize,
        offset: usize,
        data: String,
    },
    Cancel {
        ticket: u32,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Reply {
    Block(String),
    Ticket(u32),
    Done,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(crate) enum Payload {
    Inline(Vec<u8>),
    Uploaded { ticket: u32 },
}

impl Book {
    fn expire(&mut self) {
        self.entries.retain(|e| e.last.elapsed() < IDLE);
    }

    fn find(&self, ticket: u32) -> Result<usize, &'static str> {
        self.entries
            .iter()
            .position(|e| e.id == ticket)
            .ok_or(FAILED)
    }

    fn insert(&mut self, bytes: Vec<u8>, direction: Direction) -> Result<u32, &'static str> {
        if self.entries.len() >= 2 {
            return Err(BUSY);
        }
        // Never recycle an active or stale id within a process.
        self.next = self.next.checked_add(1).ok_or(FAILED)?;
        self.entries.push(Entry {
            id: self.next,
            last: Instant::now(),
            bytes,
            direction,
        });
        Ok(self.next)
    }

    fn read(&mut self, ticket: u32, offset: usize) -> Result<Reply, &'static str> {
        let index = self.find(ticket)?;
        let entry = &mut self.entries[index];
        let Direction::Read { offset: cursor } = &mut entry.direction else {
            return Err(FAILED);
        };
        if *cursor != offset {
            return Err(FAILED);
        }
        let end = (offset + BLOCK).min(entry.bytes.len());
        let data = STANDARD.encode(&entry.bytes[offset..end]);
        if end == entry.bytes.len() {
            self.entries.swap_remove(index);
        } else {
            entry.last = Instant::now();
            *cursor = end;
        }
        Ok(Reply::Block(data))
    }

    fn append(
        &mut self,
        ticket: Option<u32>,
        length: usize,
        offset: usize,
        data: &str,
    ) -> Result<Reply, &'static str> {
        if length > MAX_DOCUMENT_BYTES
            || offset >= length
            || !offset.is_multiple_of(BLOCK)
            || ticket.is_some() != (offset > 0)
        {
            return Err(FAILED);
        }
        let expected = (length - offset).min(BLOCK);
        if data.len() != expected.div_ceil(3) * 4 {
            return Err(FAILED);
        }
        let decoded = STANDARD.decode(data).map_err(|_| FAILED)?;
        if decoded.len() != expected {
            return Err(FAILED);
        }
        let id = if let Some(id) = ticket {
            let index = self.find(id)?;
            let entry = &mut self.entries[index];
            if !matches!(entry.direction, Direction::Write {length: total} if total == length)
                || entry.bytes.len() != offset
            {
                return Err(FAILED);
            }
            entry.bytes.extend_from_slice(&decoded);
            entry.last = Instant::now();
            id
        } else {
            // Do not reserve the declared total until an upload is admitted.
            if self.entries.len() >= 2 {
                return Err(BUSY);
            }
            let mut bytes = Vec::new();
            bytes.try_reserve_exact(length).map_err(|_| FAILED)?;
            bytes.extend_from_slice(&decoded);
            self.insert(bytes, Direction::Write { length })?
        };
        Ok(Reply::Ticket(id))
    }
}

impl Transfers {
    fn with<T>(&self, f: impl FnOnce(&mut Book) -> Result<T, &'static str>) -> Result<T, String> {
        let mut book = self.0.lock().map_err(|_| FAILED)?;
        book.expire();
        let result = f(&mut book).map_err(str::to_string);
        #[cfg(target_os = "android")]
        if !book.reaping && !book.entries.is_empty() {
            book.reaping = true;
            // A WebView reload can interrupt an open or save between commands.
            // Keep no app handle or file grant alive for abandoned transfers.
            let weak = Arc::downgrade(&self.0);
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(IDLE).await;
                    let Some(state) = weak.upgrade() else { break };
                    let Ok(mut book) = state.lock() else { break };
                    book.expire();
                    if book.entries.is_empty() {
                        book.reaping = false;
                        break;
                    }
                }
            });
        }
        result
    }

    pub(crate) fn open(&self, document: DocumentFile) -> Result<Opened, String> {
        let DocumentFile {
            path, name, bytes, ..
        } = document;
        let length = bytes.len();
        if length > MAX_DOCUMENT_BYTES {
            return Err(FAILED.into());
        }
        let first = STANDARD.encode(&bytes[..BLOCK.min(length)]);
        let ticket = if length > BLOCK {
            Some(self.with(|book| book.insert(bytes, Direction::Read { offset: BLOCK }))?)
        } else {
            None
        };
        Ok(Opened {
            path,
            name,
            length,
            first,
            ticket,
        })
    }

    fn request(&self, part: Part) -> Result<Reply, String> {
        self.with(|book| match part {
            Part::Read { ticket, offset } => book.read(ticket, offset),
            Part::Append {
                ticket,
                length,
                offset,
                data,
            } => book.append(ticket, length, offset, &data),
            Part::Cancel { ticket } => {
                book.entries.retain(|e| e.id != ticket);
                Ok(Reply::Done)
            }
        })
    }

    pub(crate) fn consume(&self, payload: Payload) -> Result<Vec<u8>, String> {
        match payload {
            Payload::Inline(bytes) => Ok(bytes),
            Payload::Uploaded {ticket} => self.with(|book| {
                let index = book.find(ticket)?;
                let item = &book.entries[index];
                if !matches!(item.direction, Direction::Write {length} if length == item.bytes.len()) {
                    return Err(FAILED);
                }
                Ok(book.entries.swap_remove(index).bytes)
            })
        }
    }
}

#[cfg(target_os = "android")]
#[tauri::command]
pub(crate) async fn mobile_document_part(
    transfers: tauri::State<'_, Transfers>,
    part: Part,
) -> Result<Reply, String> {
    transfers.request(part)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(bytes: Vec<u8>) -> DocumentFile {
        DocumentFile {
            path: "content://fixture/1".into(),
            name: "검토 자료.pdf".into(),
            bytes,
            #[cfg(not(target_os = "android"))]
            version: String::new(),
        }
    }
    fn append(
        book: &Transfers,
        data: &[u8],
        ticket: Option<u32>,
        offset: usize,
    ) -> Result<u32, String> {
        let reply = book.request(Part::Append {
            ticket,
            length: data.len(),
            offset,
            data: STANDARD.encode(&data[offset..(offset + BLOCK).min(data.len())]),
        })?;
        let Reply::Ticket(id) = reply else {
            panic!("expected ticket")
        };
        Ok(id)
    }

    #[test]
    fn android_json_parts_roundtrip_empty_boundaries_and_multiblock_data() {
        for size in [
            0,
            1,
            2,
            3,
            BLOCK - 1,
            BLOCK,
            BLOCK + 1,
            2 * BLOCK,
            2 * BLOCK + 2,
        ] {
            let bytes: Vec<u8> = (0..size).map(|i| (i % 251) as u8).collect();
            let transfers = Transfers::default();
            let opened = transfers.open(doc(bytes.clone())).unwrap();
            assert_eq!(opened.length, size);
            assert_eq!(opened.ticket.is_some(), size > BLOCK);
            let encoded = serde_json::to_string(&opened).unwrap();
            assert!(encoded.len() <= BLOCK * 4 / 3 + 256);
            let mut out = STANDARD.decode(opened.first).unwrap();
            if let Some(ticket) = opened.ticket {
                while out.len() < size {
                    let Reply::Block(block) = transfers
                        .request(Part::Read {
                            ticket,
                            offset: out.len(),
                        })
                        .unwrap()
                    else {
                        panic!()
                    };
                    assert!(block.len() <= BLOCK * 4 / 3);
                    out.extend(STANDARD.decode(block).unwrap());
                }
                assert!(transfers
                    .request(Part::Read {
                        ticket,
                        offset: size
                    })
                    .is_err());
            }
            assert_eq!(out, bytes);
            if size > 0 {
                let mut ticket = None;
                for offset in (0..size).step_by(BLOCK) {
                    ticket = Some(append(&transfers, &out, ticket, offset).unwrap());
                }
                let ticket = ticket.unwrap();
                let payload: Payload =
                    serde_json::from_value(serde_json::json!({"ticket":ticket})).unwrap();
                assert_eq!(transfers.consume(payload).unwrap(), bytes);
                assert!(transfers.consume(Payload::Uploaded { ticket }).is_err());
            }
            assert!(transfers.0.lock().unwrap().entries.is_empty());
        }
    }

    #[test]
    fn incomplete_wrong_direction_stale_and_replayed_parts_are_rejected() {
        let transfers = Transfers::default();
        let bytes = vec![20; 2 * BLOCK + 1];
        let read = transfers.open(doc(bytes.clone())).unwrap().ticket.unwrap();
        let id = append(&transfers, &bytes, None, 0).unwrap();
        assert_ne!(read, id);
        assert!(transfers.open(doc(bytes.clone())).is_err());
        assert!(transfers.consume(Payload::Uploaded { ticket: id }).is_err());
        assert!(transfers
            .consume(Payload::Uploaded { ticket: read })
            .is_err());
        assert!(transfers
            .request(Part::Read {
                ticket: read,
                offset: 0
            })
            .is_err());
        assert!(transfers
            .request(Part::Read {
                ticket: id,
                offset: BLOCK
            })
            .is_err());
        assert!(append(&transfers, &bytes, Some(read), BLOCK).is_err());
        assert!(append(&transfers, &bytes, Some(id), 2 * BLOCK).is_err());
        assert!(append(&transfers, &bytes[..2 * BLOCK], Some(id), BLOCK).is_err());
        assert!(append(&transfers, &bytes, Some(id), BLOCK).is_ok());
        assert!(append(&transfers, &bytes, Some(id), BLOCK).is_err());
        transfers.request(Part::Cancel { ticket: read }).unwrap();
        assert!(transfers
            .request(Part::Read {
                ticket: read,
                offset: BLOCK
            })
            .is_err());
        transfers.0.lock().unwrap().entries[0].last = Instant::now() - IDLE;
        assert!(append(&transfers, &bytes, Some(id), 2 * BLOCK).is_err());
        assert!(transfers.0.lock().unwrap().entries.is_empty());
    }

    #[test]
    fn json_protocol_checks_size_encoding_and_fields() {
        let transfers = Transfers::default();
        let request = |length, offset, data| {
            serde_json::from_value::<Part>(serde_json::json!({
                "action":"append", "ticket":null, "length":length,"offset":offset,"data":data
            }))
            .unwrap()
        };
        for part in [
            request(0, 0, ""),
            request(MAX_DOCUMENT_BYTES + 1, 0, ""),
            request(1, 0, "!!!!"),
            request(3, 0, "YQ=="),
            request(1, 0, "YWE="),
            request(4, 2, "YQ=="),
            request(1, 0, "YQ==YQ=="),
        ] {
            assert!(transfers.request(part).is_err());
        }
        assert!(transfers.0.lock().unwrap().entries.is_empty());
        let Reply::Ticket(ticket) = transfers.request(request(1, 0, "YQ==")).unwrap() else {
            panic!()
        };
        assert_eq!(
            transfers.consume(Payload::Uploaded { ticket }).unwrap(),
            b"a"
        );
        assert!(serde_json::from_str::<Payload>(r#"{"ticket":1,"path":"x"}"#).is_err());
        let inline: Payload = serde_json::from_str("[0,1,255]").unwrap();
        assert_eq!(transfers.consume(inline).unwrap(), vec![0, 1, 255]);
    }
}
