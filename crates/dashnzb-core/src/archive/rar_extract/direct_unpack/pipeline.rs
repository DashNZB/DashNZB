//! Checksums and writes on helper threads for large stored members.
//!
//! Stored data is only copied, but one thread that reads, decrypts, checksums and writes it cannot
//! keep up with a fast download. Here the calling thread reads and decrypts while one helper
//! computes the checksums and another writes. Compressed members stay on one thread because
//! decoding takes over 90% of their time.
//!
//! A fixed number of buffers circulates, each owned by one stage at a time:
//!
//! ```text
//! caller -> dashnzb-du-hash -> dashnzb-du-write -> caller
//! ```
//!
//! A stage that stops for any reason drops its channel ends, which stops its neighbours, so an
//! error or a panic never leaves another stage waiting.

use super::DirectUnpackOutputSink;
use crate::error::Result;
use crate::par2::NestedPar2Cache;
use std::io::{self, Write};
use std::panic::resume_unwind;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;

/// Smaller chunks stay on the calling thread. Starting the helpers pays off from about 1.5 MiB on
/// an Apple M5; the rest is a margin for systems that start threads more slowly.
const MIN_CHUNK_BYTES: u64 = 4 * 1024 * 1024;

/// Buffers in circulation, in addition to the one the caller fills.
const BUFFERS: usize = 4;

/// The caller's end of the pipeline.
struct HelperInput {
    filled: Sender<Vec<u8>>,
    reusable: Receiver<Vec<u8>>,
}

impl HelperInput {
    /// Passes `buf` to the helpers and leaves a used buffer with stale contents in its place.
    ///
    /// Fails only once a helper has stopped. `write_on_helper_threads` then reports the cause.
    fn send(&self, buf: &mut Vec<u8>) -> io::Result<()> {
        let stopped = || io::Error::other("Direct Unpack helper thread stopped");
        let next = self.reusable.recv().map_err(|_| stopped())?;
        self.filled
            .send(std::mem::replace(buf, next))
            .map_err(|_| stopped())
    }
}

impl DirectUnpackOutputSink {
    /// Writes a stored chunk of `chunk_bytes`. `copy` reads it and passes on each buffer it fills.
    ///
    /// Passing on a buffer may leave another one with stale contents in its place.
    pub(super) fn write_stored<T>(
        &mut self,
        chunk_bytes: u64,
        cache: &Arc<Mutex<NestedPar2Cache>>,
        mut copy: impl FnMut(&mut dyn FnMut(&mut Vec<u8>) -> io::Result<()>) -> Result<T>,
    ) -> Result<T> {
        if chunk_bytes >= MIN_CHUNK_BYTES
            && thread::available_parallelism().is_ok_and(|cores| cores.get() > 1)
        {
            let result =
                self.write_on_helper_threads(cache, |input| copy(&mut |buf| input.send(buf)));
            if let Some(result) = result {
                return result;
            }
        }
        copy(&mut |buf| self.write_plain_chunk(buf, cache))
    }

    /// Runs `fill` on the calling thread while the helpers process the buffers it sends.
    ///
    /// Both helpers have finished when this returns, so the sink is in the same state as after
    /// passing the same data to [`write_plain_chunk`](Self::write_plain_chunk). Returns `None`
    /// without calling `fill` if there is no output file or a helper cannot be started.
    fn write_on_helper_threads<T>(
        &mut self,
        cache: &Mutex<NestedPar2Cache>,
        fill: impl FnOnce(&HelperInput) -> Result<T>,
    ) -> Option<Result<T>> {
        let out = self.out_file.as_mut()?;
        // The helper writes whole buffers straight to the file.
        if let Err(e) = out.flush() {
            return Some(Err(e.into()));
        }
        let file = out.get_mut();
        let hasher = &mut self.hasher;
        let mut blake2sp_hasher = self.blake2sp_hasher.as_mut();
        let par2_obs = &mut self.par2_obs;

        let (filled_tx, filled_rx) = channel::<Vec<u8>>();
        let (hashed_tx, hashed_rx) = channel::<Vec<u8>>();
        let (reusable_tx, reusable_rx) = channel();
        for _ in 0..BUFFERS {
            let _ = reusable_tx.send(Vec::new());
        }

        let (filled, write_result, written) = thread::scope(|scope| {
            let writer = thread::Builder::new()
                .name("dashnzb-du-write".into())
                .spawn_scoped(scope, move || {
                    let mut written = 0;
                    for buf in hashed_rx {
                        if let Err(e) = file.write_all(&buf) {
                            return (Err(e), written);
                        }
                        written += buf.len() as u64;
                        // The caller no longer listens once it has sent everything.
                        let _ = reusable_tx.send(buf);
                    }
                    (Ok(()), written)
                })
                .ok()?;
            // Hashing ahead of the write is safe: nothing here is used before the member is
            // complete, flushed and verified.
            let hash = thread::Builder::new()
                .name("dashnzb-du-hash".into())
                .spawn_scoped(scope, move || {
                    for buf in filled_rx {
                        hasher.update(&buf);
                        if let Some(b2) = blake2sp_hasher.as_mut() {
                            b2.update(&buf);
                        }
                        par2_obs.on_chunk(&buf, cache);
                        if hashed_tx.send(buf).is_err() {
                            break;
                        }
                    }
                })
                .ok()?;

            let input = HelperInput {
                filled: filled_tx,
                reusable: reusable_rx,
            };
            let filled = fill(&input);
            drop(input);
            hash.join().unwrap_or_else(|panic| resume_unwind(panic));
            let (write_result, written) =
                writer.join().unwrap_or_else(|panic| resume_unwind(panic));
            Some((filled, write_result, written))
        })?;
        self.written += written;
        // A write error comes first: it is also why `fill` could not go on.
        Some(write_result.map_err(Into::into).and(filled))
    }
}

#[cfg(test)]
mod tests {
    use super::super::{DirectUnpackMemberPar2Observer, LatePar2BackfillBuffer};
    use super::*;
    use crate::archive::rar::{create_rar5_hp_volumes, Blake2spHasher};
    use crate::archive::{create_rar4_volumes, DirectUnpacker};
    use crate::error::NzbError;
    use std::fs::{self, File};
    use std::io::BufWriter;
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::path::Path;
    use tempfile::tempdir;

    fn sink(path: &Path, file: File) -> DirectUnpackOutputSink {
        let dir = path.parent().unwrap();
        DirectUnpackOutputSink {
            out_file: Some(BufWriter::new(file)),
            hasher: crc32fast::Hasher::new(),
            blake2sp_hasher: Some(Blake2spHasher::new()),
            written: 0,
            par2_obs: DirectUnpackMemberPar2Observer::new(path, dir, dir, true, None),
        }
    }

    fn cache() -> Arc<Mutex<NestedPar2Cache>> {
        Arc::new(Mutex::new(NestedPar2Cache::new()))
    }

    #[test]
    fn helpers_leave_the_sink_as_inline_writes_do() {
        let dir = tempdir().unwrap();
        let cache = cache();
        let pieces: Vec<Vec<u8>> = (0..3 * BUFFERS)
            .map(|i| (0..1 + i * 7919).map(|j| (i * 31 + j) as u8).collect())
            .collect();

        let [inline, helpers] = [false, true].map(|on_helpers| {
            let path = dir.path().join(format!("out-{on_helpers}"));
            let mut sink = sink(&path, File::create(&path).unwrap());
            // Still in the `BufWriter` when the helpers start.
            sink.write_plain_chunk(b"head", &cache).unwrap();
            if on_helpers {
                sink.write_on_helper_threads(&cache, |input| {
                    for piece in &pieces {
                        input.send(&mut piece.clone())?;
                    }
                    Ok(())
                })
                .unwrap()
                .unwrap();
            } else {
                for piece in &pieces {
                    sink.write_plain_chunk(piece, &cache).unwrap();
                }
            }
            sink.write_plain_chunk(b"tail", &cache).unwrap();
            sink.flush().unwrap();
            // The PAR2 observer keeps a small file only if it has seen all of its bytes.
            let late_files = Mutex::new(LatePar2BackfillBuffer::default());
            sink.par2_obs.finalize_verified(&cache, &late_files);
            assert!(late_files.into_inner().unwrap().contains_actual_path(&path));
            (
                fs::read(&path).unwrap(),
                sink.written,
                sink.hasher.finalize(),
                sink.blake2sp_hasher.unwrap().finalize(),
            )
        });

        let expected = [b"head", pieces.concat().as_slice(), b"tail"].concat();
        assert!(inline.0 == expected);
        assert!(inline == helpers);
    }

    #[test]
    fn write_error_stops_the_caller_and_is_returned() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("out");
        fs::write(&path, b"").unwrap();
        let mut sink = sink(&path, File::open(&path).unwrap());

        let result = sink.write_on_helper_threads(&cache(), |input| -> Result<()> {
            loop {
                input.send(&mut vec![0; 64])?;
            }
        });

        // Only the error from the operating system has a code.
        assert!(
            matches!(&result, Some(Err(NzbError::Io(e))) if e.raw_os_error().is_some()),
            "{result:?}"
        );
        assert_eq!(sink.written, 0);
    }

    #[test]
    fn data_sent_before_a_read_error_is_written() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("out");
        let mut sink = sink(&path, File::create(&path).unwrap());

        let result = sink.write_on_helper_threads(&cache(), |input| -> Result<()> {
            for _ in 0..2 * BUFFERS {
                input.send(&mut vec![7; 1000])?;
            }
            Err(NzbError::Archive("read failed".into()))
        });

        assert!(
            matches!(&result, Some(Err(NzbError::Archive(m))) if m == "read failed"),
            "{result:?}"
        );
        assert_eq!(sink.written, 2000 * BUFFERS as u64);
        assert_eq!(fs::metadata(&path).unwrap().len(), sink.written);
    }

    #[test]
    fn panic_in_the_caller_ends_the_helpers() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("out");
        let mut sink = sink(&path, File::create(&path).unwrap());

        let result = catch_unwind(AssertUnwindSafe(|| {
            sink.write_on_helper_threads(&cache(), |input| -> Result<()> {
                input.send(&mut vec![0; 64])?;
                panic!("expected by this test");
            })
        }));

        assert!(result.is_err());
    }

    #[test]
    fn large_stored_volumes_unpack_and_damage_is_detected() {
        // Each of the two volumes is large enough for the helpers.
        let data: Vec<u8> = (0..2 * MIN_CHUNK_BYTES as u32 + 100_003)
            .map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8)
            .collect();
        let files = [("big.bin", data.as_slice())];
        let names = [1, 2].map(|i| format!("big.part{i}.rar"));
        for encrypted in [false, true] {
            let dir = tempdir().unwrap();
            let volumes = if encrypted {
                create_rar5_hp_volumes(&files, dir.path(), &names, "secret").unwrap()
            } else {
                create_rar4_volumes(&files, dir.path(), &names, None).unwrap()
            };
            let unpack = |to: &str| {
                let to = dir.path().join(to);
                let mut du =
                    DirectUnpacker::with_password_strings(to, false, vec!["secret".into()]);
                let accepted = volumes.iter().all(|volume| du.feed_volume(volume).unwrap());
                (du, accepted)
            };

            let (du, accepted) = unpack("intact");
            assert!(accepted, "{:?}", du.abort_reason());
            let report = du.finish().unwrap();
            assert!(fs::read(&report.extracted_files[0]).unwrap() == data);

            let mut damaged = fs::read(&volumes[1]).unwrap();
            let middle = damaged.len() / 2;
            damaged[middle] ^= 1;
            fs::write(&volumes[1], damaged).unwrap();
            let (du, accepted) = unpack("damaged");
            assert!(!accepted);
            let reason = du.abort_reason().unwrap_or_default();
            assert!(reason.contains("mismatch"), "{reason}");
        }
    }
}
