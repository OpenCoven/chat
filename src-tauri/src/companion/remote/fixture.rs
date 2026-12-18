//! Synthetic integration only. Local framing adapted from OpenCoven/coven 05873c48.
//! Use a private, fresh fixture directory. Never attach real enrollment or Chat data.
use super::super::{backend::Backend, fixture::FixtureBackend};
use super::{ChatAuthority, HostProof, VerifiedDeviceProof};
use anyhow::{ensure, Context, Result};
use coven_mobile_transport::{
    generate_noise_key, nonce,
    routing::{self, channel::HostAdmission, HostState, Transport},
    Pairing, Records, MAX_RECORD_BYTES,
};
use p256::ecdsa::SigningKey;
use std::cell::Cell;
use std::{
    env, fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    time::{Duration, Instant},
};
use uuid::Uuid;

struct Local(TcpStream);
impl Records for Local {
    fn send(&mut self, data: &[u8], deadline: Instant) -> Result<()> {
        self.0
            .set_write_timeout(Some(deadline.saturating_duration_since(Instant::now())))?;
        self.0
            .write_all(&u16::try_from(data.len())?.to_be_bytes())?;
        self.0.write_all(data)?;
        Ok(())
    }
    fn receive(&mut self, deadline: Instant) -> Result<Vec<u8>> {
        self.0
            .set_read_timeout(Some(deadline.saturating_duration_since(Instant::now())))?;
        let mut prefix = [0; 2];
        self.0.read_exact(&mut prefix)?;
        let n = u16::from_be_bytes(prefix) as usize;
        ensure!((1..=MAX_RECORD_BYTES).contains(&n), "record length");
        let mut record = vec![0; n];
        self.0.read_exact(&mut record)?;
        Ok(record)
    }
    fn receive_idle(&mut self) -> Result<Vec<u8>> {
        anyhow::bail!("idle")
    }
}

pub fn run() -> Result<()> {
    let path = std::path::PathBuf::from(env::args_os().nth(1).context("fixture destination")?);
    // Independent, ephemeral signing keys. Only the test device key goes to Swift.
    let host = SigningKey::from_slice(&nonce()?)?;
    let device = SigningKey::from_slice(&nonce()?)?;
    let (private, noise_key) = generate_noise_key()?;
    let pairing = Pairing {
        device_id: Uuid::from_u128(1),
        grant_id: Uuid::from_u128(2),
        revocation_epoch: 0,
        device_key: *device.verifying_key(),
        host_key: *host.verifying_key(),
        noise_key,
    };
    let seed = nonce()?;
    let ip: std::net::Ipv4Addr = env::args()
        .nth(2)
        .unwrap_or_else(|| "127.0.0.1".into())
        .parse()?;
    ensure!(
        ip.is_loopback() || ip.is_private(),
        "private test interface required"
    );
    let listener = TcpListener::bind((ip, 0))?;
    let info = serde_json::json!({
        "address":ip.to_string(), "port":listener.local_addr()?.port(),
        "host":pairing.host_key.to_sec1_point(false).as_bytes(),
        "device":device.to_bytes().as_slice(),
        "noise":noise_key,
        "binding":pairing.sign_noise_binding(&host)?,
        "seed":seed,
    });
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.write(true).create_new(true).open(path)?;
    file.write_all(&serde_json::to_vec(&info)?)?;
    file.sync_all()?;
    println!("ready");
    let backend = FixtureBackend::default();
    let runtime = tokio::runtime::Builder::new_current_thread().build()?;
    let mut floors = [0, 0];
    listener.set_nonblocking(true)?;
    let end = Instant::now() + Duration::from_secs(180);
    for case in [
        "wrong-pin",
        "wrong-device",
        "wrong-grant",
        "stale",
        "malformed",
        "cancel",
        "memory-only",
        "direct",
        "lost",
        "reconnect",
        "relay",
        "revoked",
    ] {
        let socket = loop {
            ensure!(Instant::now() < end, "fixture expired");
            match listener.accept() {
                Ok((s, _)) => break s,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(20))
                }
                Err(e) => return Err(e.into()),
            }
        };
        socket.set_nonblocking(false)?;
        socket.set_nodelay(true)?;
        if matches!(case, "malformed" | "cancel") {
            let mut stream = Local(socket);
            let deadline = Instant::now() + Duration::from_secs(10);
            stream.receive(deadline)?;
            if case == "malformed" {
                stream.send(b"malformed", deadline)?;
            } else {
                let mut byte = [0];
                stream.0.set_read_timeout(Some(Duration::from_secs(5)))?;
                ensure!(stream.0.read(&mut byte)? == 0, "expected cancelled stream");
            }
            println!("PASS {case}");
            continue;
        }
        let relay = case == "relay";
        let path = if relay {
            Transport::Relay
        } else {
            Transport::Direct
        };
        let floor = &mut floors[usize::from(relay)];
        let (context, _) = routing::derive(&seed, path, 1, *floor)?;
        let owner = Owner {
            peer: &pairing,
            direct: !relay,
            enabled: !matches!(case, "revoked" | "memory-only"),
            state: Cell::new(HostState {
                generation: 1,
                floor: *floor,
            }),
        };
        let mut read = false;
        let result = super::serve_snapshot(
            Local(socket),
            HostAdmission {
                pairing: &pairing,
                private: &private,
                host: &host,
                context: &context,
                direct: !relay,
                proof: owner.state.get().proof(*floor)?,
            },
            &owner,
            || {
                read = true;
                if case == "lost" {
                    anyhow::bail!("simulated interruption before response")
                }
                runtime
                    .block_on(backend.snapshot())
                    .map_err(anyhow::Error::msg)
            },
        );
        if case == "lost" {
            ensure!(
                read && result.is_err() && owner.state.get().floor == *floor + 1,
                "unexpected lost reply"
            );
            *floor = owner.state.get().floor;
        } else if matches!(
            case,
            "wrong-pin" | "wrong-device" | "wrong-grant" | "stale" | "memory-only" | "revoked"
        ) {
            ensure!(
                !read && result.is_err() && owner.state.get().floor == *floor,
                "invalid admission for {case}"
            );
        } else {
            result.context(case)?;
            *floor = owner.state.get().floor;
        }
        println!("PASS {case}");
    }
    ensure!(floors == [3, 1], "counter mismatch");
    Ok(())
}

// A single disposable pairing. Both sides discard these keys after the test.
struct Owner<'a> {
    peer: &'a Pairing,
    direct: bool,
    enabled: bool,
    state: Cell<HostState>,
}
impl ChatAuthority for Owner<'_> {
    fn authorize_snapshot(&self, peer: &Pairing, direct: bool) -> Result<()> {
        let expected = self.peer;
        ensure!(
            self.enabled
                && direct == self.direct
                && peer.device_id == expected.device_id
                && peer.grant_id == expected.grant_id
                && peer.revocation_epoch == expected.revocation_epoch
                && peer.device_key == expected.device_key
                && peer.host_key == expected.host_key
                && peer.noise_key == expected.noise_key,
            "Chat pairing unavailable"
        );
        Ok(())
    }
    fn refresh(&self, proof: HostProof, deadline: Instant) -> Result<HostProof> {
        ensure!(Instant::now() < deadline, "expired");
        self.state.get().proof(proof.counter)
    }
    fn commit(&self, verified: VerifiedDeviceProof) -> Result<()> {
        self.authorize_snapshot(
            verified.pairing(),
            verified.transport() == Transport::Direct,
        )?;
        ensure!(Instant::now() < verified.deadline(), "expired");
        self.state.set(self.state.get().consume(verified.route())?);
        Ok(())
    }
}
