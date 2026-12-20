//! Only compiled for the disposable native observer. No application data
//! crosses this boundary. Each process has an independent monotonic epoch.
use std::{
    io::{self, Write},
    sync::{
        atomic::{AtomicUsize, Ordering},
        OnceLock,
    },
    time::Instant,
};

static EPOCH: OnceLock<Instant> = OnceLock::new();
static NEXT: AtomicUsize = AtomicUsize::new(0);
const LIMIT: usize = 2048;

pub(crate) struct Span {
    stage: &'static str,
    start: Instant,
    sequence: usize,
}

pub(crate) fn begin(stage: &'static str) -> Option<Span> {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    if !*ENABLED.get_or_init(|| std::env::var("CHAT_SYNTHETIC_PROFILE").as_deref() == Ok("1")) {
        return None;
    }
    EPOCH.get_or_init(Instant::now);
    let sequence = NEXT
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
            (n < LIMIT).then_some(n + 1)
        })
        .ok()?;
    if sequence == LIMIT - 1 {
        let _ = writeln!(io::stdout().lock(), "chat-stage overflow");
        return None;
    }
    Some(Span {
        stage,
        start: Instant::now(),
        sequence,
    })
}

impl Drop for Span {
    fn drop(&mut self) {
        let elapsed = self.start.elapsed().as_micros();
        let offset = self
            .start
            .duration_since(*EPOCH.get_or_init(Instant::now))
            .as_micros();
        let _ = writeln!(
            io::stdout().lock(),
            "chat-stage {} {} {} {}",
            self.sequence,
            self.stage,
            offset,
            elapsed
        );
    }
}
