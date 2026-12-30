//! Serve validated OFB1 blocks in order while workers decode the next ones.
//! An aborted request drops its receivers. No decoder waits for a consumer.
use super::VerifiedPack;
use std::{
    collections::VecDeque,
    io::{self, Cursor, Read},
    ops::Range,
    sync::{Arc, Mutex},
    thread,
};

use std::sync::mpsc::{self, Receiver, Sender};

struct Job {
    input: Range<usize>,
    length: usize,
    buffer: Vec<u8>,
    ready: Sender<Vec<u8>>,
}

fn decode(src: &[u8], dest: &mut [u8]) -> bool {
    #[cfg(folio_linux_decoder)]
    if let Some(decoder) = super::linux::system() {
        return decoder.decode(src, dest);
    }
    super::packed::decode_block(src, dest)
}

fn worker(pack: Arc<VerifiedPack>, queue: Arc<Mutex<Receiver<Job>>>) {
    loop {
        // Drop the queue lock before entering the decoder.
        let next = queue.lock().expect("job queue").recv();
        let Ok(job) = next else { break };
        let mut buffer = job.buffer;
        buffer.resize(job.length, 0);
        if !decode(&pack.bytes[job.input], &mut buffer) || job.ready.send(buffer).is_err() {
            break;
        }
    }
}

struct Stream {
    pending: VecDeque<Receiver<Vec<u8>>>,
    queue: Option<Sender<Job>>,
    workers: Vec<thread::JoinHandle<()>>,
    blocks: std::vec::IntoIter<Range<usize>>,
    remaining: usize,
    step: usize,
    current: Cursor<Vec<u8>>,
}

impl Stream {
    fn submit(&mut self, buffer: Vec<u8>) -> io::Result<()> {
        if let Some(input) = self.blocks.next() {
            let length = self.remaining.min(self.step);
            self.remaining -= length;
            let (ready, result) = mpsc::channel();
            self.queue
                .as_ref()
                .ok_or(io::ErrorKind::BrokenPipe)?
                .send(Job {
                    input,
                    length,
                    buffer,
                    ready,
                })
                .map_err(|_| io::ErrorKind::BrokenPipe)?;
            self.pending.push_back(result);
            // Once the last block is assigned, idle workers can release the
            // verified pack even when the consumer is still reading slowly.
            if self.remaining == 0 {
                self.queue.take();
            }
        }
        Ok(())
    }

    fn advance(&mut self) -> io::Result<bool> {
        let Some(next) = self.pending.front() else {
            return Ok(false);
        };
        let bytes = next.recv().map_err(|_| io::ErrorKind::InvalidData)?;
        self.pending.pop_front();
        if self.pending.is_empty() && self.queue.is_none() {
            // All results have arrived. Finish worker teardown before handing
            // over the last bytes, even to a length-limited reader. Dropping
            // a cancelled stream still never waits on a running decoder.
            for worker in self.workers.drain(..) {
                worker.join().map_err(|_| io::ErrorKind::InvalidData)?;
            }
        }
        self.current = Cursor::new(bytes);
        Ok(true)
    }
}

impl Read for Stream {
    fn read(&mut self, dest: &mut [u8]) -> io::Result<usize> {
        if !dest.is_empty() && self.current.position() as usize == self.current.get_ref().len() {
            let previous = std::mem::take(&mut self.current).into_inner();
            self.submit(previous)?;
            if !self.advance()? {
                return Ok(0);
            }
        }
        self.current.read(dest)
    }
}

impl VerifiedPack {
    pub(crate) fn into_reader(self) -> Result<(usize, Box<dyn Read + Send>), String> {
        let size = self.size;
        let (step, blocks) = super::packed::blocks(&self.bytes, size)?;
        let count = blocks.len();
        // Keep the ordinary decoder for tiny packs and split WASM headers.
        if step < 8 || count < 4 {
            return Ok((size, Box::new(Cursor::new(self.unpack()?))));
        }
        let pack = Arc::new(self);
        let (queue, work) = mpsc::channel();
        let work = Arc::new(Mutex::new(work));
        let mut workers = Vec::new();
        for _ in 0..thread::available_parallelism()
            .map_or(1, usize::from)
            .min(count)
            .min(8)
        {
            let (pack, work) = (pack.clone(), work.clone());
            match thread::Builder::new().spawn(move || worker(pack, work)) {
                Ok(handle) => workers.push(handle),
                Err(_) => break,
            }
        }
        if workers.is_empty() {
            let pack = Arc::into_inner(pack).ok_or("편집기를 읽을 수 없습니다.")?;
            return Ok((size, Box::new(Cursor::new(pack.unpack()?))));
        }
        let mut stream = Stream {
            pending: VecDeque::new(),
            queue: Some(queue),
            workers,
            blocks: blocks.into_iter(),
            remaining: size,
            step,
            current: Cursor::default(),
        };
        // Reuse at most two 4 MiB buffers per decoder, including those queued.
        let error = super::packed::BAD;
        for _ in 0..count.min(stream.workers.len() * 2) {
            stream.submit(Vec::new()).map_err(|_| error)?;
        }
        if !stream.advance().map_err(|_| error)?
            || !stream.current.get_ref().starts_with(b"\0asm\x01\0\0\0")
        {
            return Err(error.into());
        }
        Ok((size, Box::new(stream)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> VerifiedPack {
        // 24 independent eight-byte blocks and a short tail. Quality-zero
        // Brotli stores these short literal runs without a dictionary.
        let mut bytes = b"OFB1".to_vec();
        for n in [195u32, 25, 8].into_iter().chain([12; 24]).chain([7]) {
            bytes.extend_from_slice(&n.to_le_bytes());
        }
        for id in 0..24 {
            bytes.extend_from_slice(&[139, 3, 128]);
            if id == 0 {
                bytes.extend_from_slice(b"\0asm\x01\0\0\0");
            } else {
                bytes.extend_from_slice(&[id; 8]);
            }
            bytes.push(3);
        }
        bytes.extend_from_slice(&[11, 1, 128, 120, 121, 122, 3]);
        VerifiedPack { bytes, size: 195 }
    }

    #[test]
    fn reading_exactly_content_length_releases_the_pack_without_an_eof_read() {
        let pack = Arc::new(sample());
        let weak = Arc::downgrade(&pack);
        let size = pack.size;
        let (step, blocks) = super::super::packed::blocks(&pack.bytes, size).unwrap();
        let (queue, jobs) = mpsc::channel();
        let handle = thread::spawn(move || worker(pack, Arc::new(Mutex::new(jobs))));
        let mut stream = Stream {
            pending: VecDeque::new(),
            queue: Some(queue),
            workers: vec![handle],
            blocks: blocks.into_iter(),
            remaining: size,
            step,
            current: Cursor::default(),
        };
        let mut bytes = vec![0; size];
        stream.read_exact(&mut bytes).unwrap();
        assert!(stream.queue.is_none());
        assert!(stream.workers.is_empty());
        assert!(weak.upgrade().is_none());
        assert_eq!(bytes, sample().unpack().unwrap());
    }

    #[test]
    fn consumer_can_pause_resume_or_cancel_across_block_boundaries() {
        let expected = sample().unpack().unwrap();
        for width in [1, 3, 8, 31, 512] {
            let (n, mut body) = sample().into_reader().unwrap();
            assert_eq!(n, expected.len());
            let mut result = vec![0; n];
            for part in result.chunks_mut(width) {
                assert_eq!(body.read(&mut []).unwrap(), 0);
                body.read_exact(part).unwrap();
            }
            assert_eq!(body.read(&mut [0; 4]).unwrap(), 0);
            assert_eq!(body.read(&mut [0; 4]).unwrap(), 0);
            assert_eq!(result, expected);
        }
        let (_, mut cancelled) = sample().into_reader().unwrap();
        cancelled.read_exact(&mut [0; 5]).unwrap();
        drop(cancelled);
        let (_, mut reopened) = sample().into_reader().unwrap();
        let mut bytes = Vec::new();
        reopened.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, expected);
    }

    #[test]
    fn metadata_and_header_fail_before_response_and_decode_errors_abort_in_order() {
        let mut pack = sample();
        pack.bytes.push(0);
        assert!(pack.into_reader().is_err());
        let mut pack = sample();
        pack.bytes[16 + 25 * 4 + 3] = 0x7f;
        assert!(pack.into_reader().is_err());
        let mut pack = sample();
        let end = pack.bytes.len();
        pack.bytes[end - 7..].fill(0);
        let (_, mut body) = pack.into_reader().unwrap();
        let mut partial = Vec::new();
        assert!(body.read_to_end(&mut partial).is_err());
        assert_eq!(partial.len(), 192);
        assert!(body.read(&mut [0]).is_err());
    }
}
