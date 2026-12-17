//! Direct screens: `vnc://` addresses for Macs on the owner's tailnet.
//!
//! macOS Screen Sharing speaks RFB over plain TCP, not through a WebSocket
//! bridge, so the host opens the TCP connection itself and passes the bytes
//! through, under the same connection policy as Coven Remote:
//!
//! - the name is resolved once, and every address must be a Tailscale
//!   address, or nothing is opened; a name that does not resolve fails
//!   closed;
//! - the host connects only to the addresses it checked, so a second lookup
//!   cannot send it elsewhere;
//! - the local Tailscale client must associate all answers with one online
//!   Mac and identify both socket ends. Recheck during viewing;
//! - only Apple Remote Desktop sign-in (RFB security type 30) is offered to
//!   the viewer. A server that offers only no sign-in or a plain VNC password
//!   is refused, and so is a viewer that picks any other type.
//!
//! To enforce the last rule the host reads the start of the RFB handshake:
//! the two 12-byte version strings, the server's list of security types, and
//! the viewer's one-byte choice. Everything after that passes through
//! untouched, as with WebSocket screens.
//!
//! VNC does not encrypt the screen or the input; Tailscale's WireGuard
//! tunnel is the only encryption. The route check is not server identity
//! verification.

use std::net::{IpAddr, SocketAddr};

use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::mpsc,
};

use super::{
    close_payload, deliver, peers, Sessions, Upstream, MAX_URL_LEN, READ_CHUNK, TAG_CLOSE,
    TAG_DATA, TAG_ERROR,
};

/// The Screen Sharing port, used when a `vnc://` address names none.
pub(super) const DEFAULT_PORT: u16 = 5900;
/// RFB security type 30: Apple Remote Desktop (Diffie-Hellman) sign-in.
pub(super) const SECURITY_ARD: u8 = 30;
const VERSION_LEN: usize = 12;

pub(super) const BAD_ADDRESS: &str =
    "A vnc:// address takes only a host and an optional port, such as vnc://mac.your-tailnet.ts.net:5900.";
pub(super) const USERINFO: &str =
    "Remove the user name and password from the screen address. Enter them in the fields below it.";
pub(super) const NOT_FOUND: &str =
    "Could not find that Mac. Check the name and that Tailscale is connected on this computer.";
pub(super) const NOT_TAILNET: &str =
    "That address is outside the ranges used by Tailscale. Use the Mac's Tailscale name or its 100.x address.";
pub(super) const NOT_ROUTED: &str =
    "The local connection does not have a Tailscale address. Check that Tailscale is connected on this computer, then try again.";
pub(super) const UNREACHABLE: &str =
    "Could not reach the Mac's screen. Check that Screen Sharing is on and that both computers are connected to Tailscale.";
pub(super) const TIMED_OUT: &str = "The Mac did not answer in time.";
pub(super) const NOT_VNC: &str = "That address did not answer as a VNC screen server.";
pub(super) const UNSUPPORTED_VERSION: &str =
    "This screen server uses an unsupported VNC version. Use a server that speaks RFB 3.7 or a later 3.x version.";
pub(super) const NO_ARD: &str =
    "This screen server does not offer Apple Remote Desktop sign-in, which vnc:// addresses require. On the Mac, turn on Screen Sharing in System Settings > General > Sharing. For another VNC server, use its wss:// websockify address.";
pub(super) const WRONG_CHOICE: &str =
    "The viewer chose a sign-in other than Apple Remote Desktop, so the screen was closed.";
const ENDED: &str = "The screen connection ended.";

/// A `vnc://` address, checked for shape but not yet resolved.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct DirectTarget {
    /// A DNS name or an IP literal, without brackets.
    pub(super) host: String,
    pub(super) port: u16,
}

/// Whether an address belongs to Tailscale: `100.64.0.0/10`, or
/// `fd7a:115c:a1e0::/48`. An IPv4-mapped IPv6 address is judged as IPv4.
///
/// `100.64.0.0/10` is also the carrier-grade NAT range, so an ISP's address
/// can pass. The local-address check narrows that, but cannot establish a tunnel or peer identity.
pub(super) fn is_tailscale(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v4) => {
            let [first, second, ..] = v4.octets();
            first == 100 && (second & 0xC0) == 0x40
        }
        IpAddr::V6(v6) => {
            let [a, b, c, ..] = v6.segments();
            a == 0xfd7a && b == 0x115c && c == 0xa1e0
        }
    }
}

/// Which addresses a direct connection may use.
#[derive(Clone, Copy)]
pub(super) enum RoutePolicy {
    Tailnet,
    #[cfg(test)]
    Fixture {
        remote: fn(IpAddr) -> bool,
        local: fn(IpAddr) -> bool,
    },
}

pub(super) const TAILNET: RoutePolicy = RoutePolicy::Tailnet;

/// Each production socket carries the identity and endpoints verified before
/// the RFB handshake. Only loopback unit tests may run without a peer.
#[cfg_attr(test, derive(Debug))]
pub(super) struct DirectStream {
    stream: TcpStream,
    identity: Identity,
}

#[cfg_attr(test, derive(Debug))]
enum Identity {
    Verified {
        id: String,
        remote: IpAddr,
        local: IpAddr,
    },
    #[cfg(test)]
    Loopback,
    #[cfg(test)]
    Revoked,
}

impl DirectStream {
    pub(super) fn endpoints(&self) -> Option<(IpAddr, IpAddr)> {
        match &self.identity {
            Identity::Verified { remote, local, .. } => Some((*remote, *local)),
            #[cfg(test)]
            _ => None,
        }
    }

    pub(super) fn verified(stream: TcpStream, id: &str, remote: IpAddr, local: IpAddr) -> Self {
        Self {
            stream,
            identity: Identity::Verified {
                id: id.to_owned(),
                remote,
                local,
            },
        }
    }
}

async fn monitor(identity: Identity) -> String {
    let (id, remote, local) = match identity {
        Identity::Verified { id, remote, local } => (id, remote, local),
        #[cfg(test)]
        Identity::Loopback => return std::future::pending().await,
        #[cfg(test)]
        Identity::Revoked => return NOT_ROUTED.into(),
    };
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(15)).await;
        if let Err(problem) = peers::verify_peer(&id, remote, local).await {
            return problem;
        }
    }
}

/// Whether the address is meant for this module: it starts with `vnc://`.
pub(super) fn is_direct(input: &str) -> bool {
    input
        .trim()
        .get(..6)
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("vnc://"))
}

/// Accepts `vnc://host[:port]`, with nothing else. Messages never repeat the
/// address.
pub(super) fn direct_target(input: &str) -> Result<DirectTarget, String> {
    if input.len() > MAX_URL_LEN {
        return Err("The screen address is too long.".into());
    }
    let target = url::Url::parse(input.trim()).map_err(|_| BAD_ADDRESS.to_string())?;
    if target.scheme() != "vnc" || super::invalid_port(input, &target) {
        return Err(BAD_ADDRESS.into());
    }
    if !target.username().is_empty() || target.password().is_some() {
        return Err(USERINFO.into());
    }
    if !matches!(target.path(), "" | "/") || target.query().is_some() || target.fragment().is_some()
    {
        return Err(BAD_ADDRESS.into());
    }
    let host = match target.host() {
        Some(url::Host::Domain(name)) if !name.is_empty() => name.to_string(),
        Some(url::Host::Ipv4(ip)) => ip.to_string(),
        Some(url::Host::Ipv6(ip)) => ip.to_string(),
        _ => return Err("The screen address needs a host.".into()),
    };
    Ok(DirectTarget {
        host,
        port: target.port().unwrap_or(DEFAULT_PORT),
    })
}

/// Resolves the name once and keeps the addresses only if every one passes.
async fn resolve_checked(
    target: &DirectTarget,
    policy: RoutePolicy,
) -> Result<Vec<SocketAddr>, String> {
    let lookup = tokio::net::lookup_host((target.host.as_str(), target.port));
    let addresses: Vec<SocketAddr> = lookup.await.map_err(|_| NOT_FOUND.to_string())?.collect();
    if addresses.is_empty() {
        return Err(NOT_FOUND.into());
    }
    let remote = match policy {
        RoutePolicy::Tailnet => is_tailscale,
        #[cfg(test)]
        RoutePolicy::Fixture { remote, .. } => remote,
    };
    if !addresses.iter().all(|address| remote(address.ip())) {
        return Err(NOT_TAILNET.into());
    }
    Ok(addresses)
}

/// Opens the TCP connection to a checked address and checks the route it
/// took. Nothing is read or written yet.
pub(super) async fn open_direct(
    target: &DirectTarget,
    policy: RoutePolicy,
) -> Result<DirectStream, String> {
    let addresses = resolve_checked(target, policy).await?;
    match policy {
        RoutePolicy::Tailnet => peers::open_manual(target, &addresses).await,
        #[cfg(test)]
        RoutePolicy::Fixture { local, .. } => {
            let stream = TcpStream::connect(addresses.as_slice())
                .await
                .map_err(|_| UNREACHABLE)?;
            if !local(stream.local_addr().map_err(|_| NOT_ROUTED)?.ip()) {
                return Err(NOT_ROUTED.into());
            }
            Ok(DirectStream {
                stream,
                identity: Identity::Loopback,
            })
        }
    }
}

/// Reads `RFB 003.008\n` and accepts major version 3, minor 7 or later
/// (Apple's servers say 3.889). Older versions let the server pick the
/// security type, which would bypass the sign-in check.
fn check_version(bytes: &[u8]) -> Result<(), String> {
    let digits = |range: std::ops::Range<usize>| -> Option<u32> {
        let part = bytes.get(range)?;
        if !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        std::str::from_utf8(part).ok()?.parse().ok()
    };
    if bytes.len() != VERSION_LEN
        || &bytes[..4] != b"RFB "
        || bytes[7] != b'.'
        || bytes[11] != b'\n'
    {
        return Err(NOT_VNC.into());
    }
    let (Some(major), Some(minor)) = (digits(4..7), digits(8..11)) else {
        return Err(NOT_VNC.into());
    };
    if major != 3 || minor < 7 {
        return Err(UNSUPPORTED_VERSION.into());
    }
    Ok(())
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
enum ServerStep {
    #[default]
    Version,
    SecurityTypes,
    Through,
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
enum ClientStep {
    #[default]
    Version,
    Choice,
    Through,
}

/// Watches the start of the RFB handshake in both directions and narrows the
/// sign-in to Apple Remote Desktop. Bytes may arrive split or joined in any
/// way; nothing is released until the step it belongs to is complete.
#[derive(Default)]
pub(super) struct RfbGate {
    server: ServerStep,
    client: ClientStep,
    server_held: Vec<u8>,
    client_held: Vec<u8>,
}

impl RfbGate {
    /// The viewer has selected ARD and the server has offered it.
    fn settled(&self) -> bool {
        self.server == ServerStep::Through && self.client == ClientStep::Through
    }

    /// Bytes from the screen server; returns what the viewer may see.
    pub(super) fn server_bytes(&mut self, mut input: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        loop {
            match self.server {
                ServerStep::Through => {
                    out.extend_from_slice(input);
                    return Ok(out);
                }
                ServerStep::Version => {
                    let take = (VERSION_LEN - self.server_held.len()).min(input.len());
                    self.server_held.extend_from_slice(&input[..take]);
                    input = &input[take..];
                    if self.server_held.len() < VERSION_LEN {
                        return Ok(out);
                    }
                    check_version(&self.server_held)?;
                    out.append(&mut self.server_held);
                    self.server = ServerStep::SecurityTypes;
                }
                ServerStep::SecurityTypes => {
                    self.server_held.extend_from_slice(input);
                    let Some(&count) = self.server_held.first() else {
                        return Ok(out);
                    };
                    if count == 0 {
                        // The server refuses the connection and says why;
                        // the viewer shows its reason.
                        out.append(&mut self.server_held);
                        self.server = ServerStep::Through;
                        return Ok(out);
                    }
                    let end = 1 + usize::from(count);
                    if self.server_held.len() < end {
                        return Ok(out);
                    }
                    if !self.server_held[1..end].contains(&SECURITY_ARD) {
                        return Err(NO_ARD.into());
                    }
                    out.extend_from_slice(&[1, SECURITY_ARD]);
                    out.extend_from_slice(&self.server_held[end..]);
                    self.server_held.clear();
                    self.server = ServerStep::Through;
                    return Ok(out);
                }
            }
        }
    }

    /// Bytes from the viewer; returns what may go to the server.
    pub(super) fn client_bytes(&mut self, mut input: &[u8]) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        loop {
            match self.client {
                ClientStep::Through => {
                    out.extend_from_slice(input);
                    return Ok(out);
                }
                ClientStep::Version => {
                    let take = (VERSION_LEN - self.client_held.len()).min(input.len());
                    self.client_held.extend_from_slice(&input[..take]);
                    input = &input[take..];
                    if self.client_held.len() < VERSION_LEN {
                        return Ok(out);
                    }
                    check_version(&self.client_held)?;
                    out.append(&mut self.client_held);
                    self.client = ClientStep::Choice;
                }
                ClientStep::Choice => {
                    let Some((&choice, rest)) = input.split_first() else {
                        return Ok(out);
                    };
                    if choice != SECURITY_ARD {
                        return Err(WRONG_CHOICE.into());
                    }
                    out.push(choice);
                    input = rest;
                    self.client = ClientStep::Through;
                }
            }
        }
    }
}

/// Carries one direct screen until either side closes, like the WebSocket
/// pump but with no framing: the bytes are the RFB stream itself.
pub(super) async fn pump_direct(
    id: String,
    stream: DirectStream,
    upstream: mpsc::UnboundedReceiver<Upstream>,
    channel: Channel<InvokeResponseBody>,
    sessions: Sessions,
    deadline: tokio::time::Instant,
) {
    // Revocation must interrupt even a stalled socket write.
    let result = tokio::select! {
        biased;
        problem = monitor(stream.identity) => Err(problem),
        end = relay_rfb(stream.stream, upstream, &channel, deadline) => end,
    };
    if let Ok(mut sessions) = sessions.lock() {
        sessions.remove(&id);
    }
    let (code, reason) = result.unwrap_or_else(|problem| {
        deliver(&channel, TAG_ERROR, problem.as_bytes());
        (1008, problem)
    });
    deliver(&channel, TAG_CLOSE, &close_payload(code, &reason));
}

async fn relay_rfb(
    stream: TcpStream,
    mut upstream: mpsc::UnboundedReceiver<Upstream>,
    channel: &Channel<InvokeResponseBody>,
    deadline: tokio::time::Instant,
) -> Result<(u16, String), String> {
    let (mut reader, mut writer) = stream.into_split();
    let mut gate = RfbGate::default();
    let mut chunk = vec![0u8; READ_CHUNK];
    // The sign-in choice needs no one at the keyboard, so a server that has
    // not got that far by now will not. The viewer bounds subsequent sign-in.
    let handshake = tokio::time::sleep_until(deadline);
    tokio::pin!(handshake);
    loop {
        tokio::select! {
            () = &mut handshake, if !gate.settled() => return Err(TIMED_OUT.into()),
            read = reader.read(&mut chunk) => {
                let count = match read {
                    Ok(0) | Err(_) => break,
                    Ok(count) => count,
                };
                let bytes = gate.server_bytes(&chunk[..count])?;
                if !bytes.is_empty() && !deliver(channel, TAG_DATA, &bytes) {
                    break;
                }
            }
            request = upstream.recv() => {
                match request {
                    Some(Upstream::Data(payload)) => {
                        let bytes = gate.client_bytes(&payload)?;
                        let limit = std::time::Duration::from_secs(5);
                        if !bytes.is_empty() && !matches!(tokio::time::timeout(limit, writer.write_all(&bytes)).await, Ok(Ok(()))) {
                            break;
                        }
                    }
                    Some(Upstream::Close | Upstream::Renew(_)) | None => {
                        return Ok((1000, "Disconnected.".into()));
                    }
                }
            }
        }
    }
    Ok((1006, ENDED.into()))
}

#[cfg(test)]
mod tests {
    use super::super::CONNECT_TIMEOUT;
    use super::*;
    use std::time::Duration;
    use std::{
        net::{Ipv4Addr, Ipv6Addr},
        sync::{Arc, Mutex},
    };
    use tokio::io::AsyncReadExt;

    const LOOPBACK: RoutePolicy = RoutePolicy::Fixture {
        remote: is_loopback,
        local: is_loopback,
    };

    fn is_loopback(ip: IpAddr) -> bool {
        ip.is_loopback()
    }

    fn never(_: IpAddr) -> bool {
        false
    }

    #[test]
    fn tailscale_ranges_are_exact() {
        for (ip, expected) in [
            (IpAddr::V4(Ipv4Addr::new(100, 64, 0, 0)), true),
            (IpAddr::V4(Ipv4Addr::new(100, 101, 102, 103)), true),
            (IpAddr::V4(Ipv4Addr::new(100, 127, 255, 255)), true),
            (IpAddr::V4(Ipv4Addr::new(100, 63, 255, 255)), false),
            (IpAddr::V4(Ipv4Addr::new(100, 128, 0, 0)), false),
            (IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1)), false),
            (IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10)), false),
            (IpAddr::V4(Ipv4Addr::LOCALHOST), false),
            ("fd7a:115c:a1e0::1".parse().unwrap(), true),
            (
                "fd7a:115c:a1e0:ab12:4843:cd96:6258:b240".parse().unwrap(),
                true,
            ),
            ("fd7a:115c:a1e1::1".parse().unwrap(), false),
            ("fd00::1".parse().unwrap(), false),
            (IpAddr::V6(Ipv6Addr::LOCALHOST), false),
            ("::ffff:100.64.0.1".parse().unwrap(), true),
            ("::ffff:192.168.1.1".parse().unwrap(), false),
        ] {
            assert_eq!(is_tailscale(ip), expected, "{ip}");
        }
    }

    #[test]
    fn only_a_host_and_port_make_a_vnc_address() {
        let target = |host: &str, port| DirectTarget {
            host: host.into(),
            port,
        };
        assert_eq!(
            direct_target("vnc://mac.tail-1234.ts.net").unwrap(),
            target("mac.tail-1234.ts.net", 5900)
        );
        assert_eq!(
            direct_target(" VNC://100.101.102.103:5901/ ").unwrap(),
            target("100.101.102.103", 5901)
        );
        assert_eq!(
            direct_target("vnc://[fd7a:115c:a1e0::1]").unwrap(),
            target("fd7a:115c:a1e0::1", 5900)
        );
        for rejected in [
            "vnc://",
            "vnc://user@mac.ts.net",
            "vnc://user:pw@mac.ts.net",
            "vnc://mac.ts.net/desktop",
            "vnc://mac.ts.net?token=1",
            "vnc://mac.ts.net#frag",
            "vnc://mac.ts.net:0",
            "vnc://mac.ts.net:",
            "vnc://[fd7a:115c:a1e0::1]:0",
            "vnc://mac.ts.net:99999",
            "vnc:mac.ts.net",
            "wss://mac.ts.net",
        ] {
            assert!(direct_target(rejected).is_err(), "{rejected} was accepted");
        }
        assert!(direct_target(&format!("vnc://{}", "a".repeat(MAX_URL_LEN))).is_err());
        assert!(is_direct("  Vnc://mac"));
        assert!(!is_direct("wss://mac"));
        assert!(!is_direct("vnc:"));
    }

    #[test]
    fn address_errors_never_echo_the_address() {
        for input in [
            "vnc://secret-user:secret-pass@private-mac.ts.net",
            "vnc://private-mac.ts.net/secret-path",
        ] {
            let error = direct_target(input).unwrap_err();
            assert!(!error.contains("secret"), "{error}");
            assert!(!error.contains("private-mac"), "{error}");
        }
    }

    #[tokio::test]
    async fn an_address_off_the_tailnet_is_refused_before_connecting() {
        let target = direct_target("vnc://127.0.0.1:1").unwrap();
        assert_eq!(
            open_direct(&target, TAILNET).await.unwrap_err(),
            NOT_TAILNET
        );
        let target = direct_target("vnc://192.168.1.10").unwrap();
        assert_eq!(
            open_direct(&target, TAILNET).await.unwrap_err(),
            NOT_TAILNET
        );
    }

    #[tokio::test]
    async fn a_name_that_does_not_resolve_fails_closed() {
        let target = direct_target("vnc://no-such-mac.invalid").unwrap();
        let error = open_direct(&target, TAILNET).await.unwrap_err();
        assert!(error == NOT_FOUND || error == TIMED_OUT, "{error}");
        assert!(!error.contains("no-such-mac"));
    }

    #[tokio::test]
    async fn a_connection_whose_local_end_is_off_the_tailnet_is_refused() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let target = direct_target(&format!("vnc://127.0.0.1:{port}")).unwrap();
        let policy = RoutePolicy::Fixture {
            remote: is_loopback,
            local: never,
        };
        assert_eq!(open_direct(&target, policy).await.unwrap_err(), NOT_ROUTED);
    }

    #[tokio::test]
    async fn a_refused_connection_says_what_to_check() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let target = direct_target(&format!("vnc://127.0.0.1:{port}")).unwrap();
        assert_eq!(
            open_direct(&target, LOOPBACK).await.unwrap_err(),
            UNREACHABLE
        );
    }

    /// Feeds a whole input one byte at a time and joins the output.
    fn trickle(gate: &mut RfbGate, input: &[u8], server: bool) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        for byte in input {
            let step = if server {
                gate.server_bytes(std::slice::from_ref(byte))?
            } else {
                gate.client_bytes(std::slice::from_ref(byte))?
            };
            out.extend(step);
        }
        Ok(out)
    }

    #[test]
    fn the_gate_offers_only_apple_remote_desktop_however_the_bytes_arrive() {
        let server: Vec<u8> = b"RFB 003.889\n"
            .iter()
            .copied()
            .chain([3, 2, 30, 35])
            .chain(*b"after")
            .collect();
        let expected: Vec<u8> = b"RFB 003.889\n"
            .iter()
            .copied()
            .chain([1, 30])
            .chain(*b"after")
            .collect();
        assert_eq!(RfbGate::default().server_bytes(&server).unwrap(), expected);
        assert_eq!(
            trickle(&mut RfbGate::default(), &server, true).unwrap(),
            expected
        );

        let client: Vec<u8> = b"RFB 003.008\n".iter().copied().chain([30, 9, 9]).collect();
        assert_eq!(RfbGate::default().client_bytes(&client).unwrap(), client);
        assert_eq!(
            trickle(&mut RfbGate::default(), &client, false).unwrap(),
            client
        );
    }

    #[test]
    fn the_gate_refuses_servers_without_apple_remote_desktop_sign_in() {
        for types in [vec![1u8, 1], vec![1, 2], vec![2, 1, 2], vec![3, 16, 19, 2]] {
            let server: Vec<u8> = b"RFB 003.008\n".iter().copied().chain(types).collect();
            assert_eq!(
                RfbGate::default().server_bytes(&server).unwrap_err(),
                NO_ARD
            );
        }
    }

    #[test]
    fn the_gate_passes_a_server_refusal_through_for_the_viewer_to_show() {
        let server: Vec<u8> = b"RFB 003.008\n"
            .iter()
            .copied()
            .chain([0, 0, 0, 0, 4])
            .chain(*b"busy")
            .collect();
        assert_eq!(RfbGate::default().server_bytes(&server).unwrap(), server);
    }

    #[test]
    fn the_gate_refuses_old_versions_and_non_vnc_servers() {
        assert_eq!(
            RfbGate::default()
                .server_bytes(b"RFB 003.003\n")
                .unwrap_err(),
            UNSUPPORTED_VERSION
        );
        assert_eq!(
            RfbGate::default()
                .server_bytes(b"RFB 004.000\n")
                .unwrap_err(),
            UNSUPPORTED_VERSION
        );
        assert_eq!(
            RfbGate::default()
                .server_bytes(b"HTTP/1.1 400")
                .unwrap_err(),
            NOT_VNC
        );
        assert_eq!(
            RfbGate::default()
                .server_bytes(b"RFB 00a.008\n")
                .unwrap_err(),
            NOT_VNC
        );
        assert_eq!(
            RfbGate::default()
                .client_bytes(b"RFB 003.003\n")
                .unwrap_err(),
            UNSUPPORTED_VERSION
        );
        // Nothing is released before the version is whole.
        assert!(RfbGate::default()
            .server_bytes(b"RFB 003.88")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn the_gate_refuses_a_viewer_that_picks_another_sign_in() {
        for choice in [1u8, 2, 16, 19] {
            let client: Vec<u8> = b"RFB 003.008\n".iter().copied().chain([choice]).collect();
            assert_eq!(
                RfbGate::default().client_bytes(&client).unwrap_err(),
                WRONG_CHOICE
            );
        }
    }

    type Collected = Arc<Mutex<Vec<Vec<u8>>>>;

    fn collecting_channel() -> (Channel<InvokeResponseBody>, Collected) {
        let collected: Collected = Arc::default();
        let sink = Arc::clone(&collected);
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Raw(bytes) = body {
                sink.lock().unwrap().push(bytes);
            }
            Ok(())
        });
        (channel, collected)
    }

    /// Joins the data messages and returns them with the close, if any.
    fn split(messages: &[Vec<u8>]) -> (Vec<u8>, Vec<String>, Option<(u16, String)>) {
        let mut data = Vec::new();
        let mut errors = Vec::new();
        let mut close = None;
        for message in messages {
            match message[0] {
                TAG_DATA => data.extend_from_slice(&message[1..]),
                TAG_ERROR => errors.push(String::from_utf8(message[1..].to_vec()).unwrap()),
                TAG_CLOSE => {
                    close = Some((
                        u16::from_be_bytes([message[1], message[2]]),
                        String::from_utf8(message[3..].to_vec()).unwrap(),
                    ));
                }
                _ => {}
            }
        }
        (data, errors, close)
    }

    async fn read_exact(stream: &mut TcpStream, count: usize) -> Vec<u8> {
        let mut bytes = vec![0u8; count];
        stream.read_exact(&mut bytes).await.unwrap();
        bytes
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn relays_a_mac_screen_both_ways_over_a_real_socket_and_closes_cleanly() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            stream.write_all(b"RFB 003.889\n").await.unwrap();
            let client_version = read_exact(&mut stream, 12).await;
            stream.write_all(&[2, 2, 30]).await.unwrap();
            let choice = read_exact(&mut stream, 1).await;
            stream.write_all(b"ard-parameters").await.unwrap();
            let mut rest = Vec::new();
            stream.read_to_end(&mut rest).await.unwrap();
            (client_version, choice, rest)
        });

        let target = direct_target(&format!("vnc://127.0.0.1:{port}")).unwrap();
        let stream = open_direct(&target, LOOPBACK).await.unwrap();
        let (channel, collected) = collecting_channel();
        let (sender, receiver) = mpsc::unbounded_channel();
        let sessions: Sessions = Arc::default();
        sessions.lock().unwrap().insert(
            "s".into(),
            crate::screen_relay::Session {
                sender: sender.clone(),
                peer: None,
                endpoints: None,
            },
        );
        let relay = tokio::spawn(pump_direct(
            "s".into(),
            stream,
            receiver,
            channel,
            Arc::clone(&sessions),
            tokio::time::Instant::now() + CONNECT_TIMEOUT,
        ));

        sender
            .send(Upstream::Data(b"RFB 003.008\n".to_vec()))
            .unwrap();
        sender.send(Upstream::Data(vec![30])).unwrap();
        sender.send(Upstream::Data(b"sign-in".to_vec())).unwrap();
        tokio::time::timeout(CONNECT_TIMEOUT, async {
            while !split(&collected.lock().unwrap())
                .0
                .ends_with(b"ard-parameters")
            {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("viewer did not receive sign-in parameters");
        sender.send(Upstream::Close).unwrap();
        relay.await.unwrap();
        let (client_version, choice, rest) = server.await.unwrap();

        assert_eq!(client_version, b"RFB 003.008\n");
        assert_eq!(choice, vec![30]);
        assert_eq!(rest, b"sign-in");
        let (data, errors, close) = split(&collected.lock().unwrap());
        let expected: Vec<u8> = b"RFB 003.889\n"
            .iter()
            .copied()
            .chain([1, 30])
            .chain(*b"ard-parameters")
            .collect();
        assert_eq!(data, expected);
        assert!(errors.is_empty(), "{errors:?}");
        assert_eq!(close, Some((1000, "Disconnected.".into())));
        assert!(sessions.lock().unwrap().is_empty());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_server_offering_only_a_vnc_password_is_closed_with_a_reason() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            stream.write_all(b"RFB 003.008\n").await.unwrap();
            let _ = read_exact(&mut stream, 12).await;
            stream.write_all(&[1, 2]).await.unwrap();
            let mut rest = Vec::new();
            stream.read_to_end(&mut rest).await.unwrap();
            rest
        });

        let target = direct_target(&format!("vnc://127.0.0.1:{port}")).unwrap();
        let stream = open_direct(&target, LOOPBACK).await.unwrap();
        let (channel, collected) = collecting_channel();
        let (sender, receiver) = mpsc::unbounded_channel();
        let sessions: Sessions = Arc::default();
        sessions.lock().unwrap().insert(
            "s".into(),
            crate::screen_relay::Session {
                sender: sender.clone(),
                peer: None,
                endpoints: None,
            },
        );
        let relay = tokio::spawn(pump_direct(
            "s".into(),
            stream,
            receiver,
            channel,
            Arc::clone(&sessions),
            tokio::time::Instant::now() + CONNECT_TIMEOUT,
        ));
        // The viewer answers the server's version, as noVNC does. Sent sooner,
        // both server messages can arrive in one read, and the refusal then
        // drops the version too.
        tokio::time::timeout(CONNECT_TIMEOUT, async {
            while split(&collected.lock().unwrap()).0.len() < VERSION_LEN {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("viewer did not receive the server version");
        sender
            .send(Upstream::Data(b"RFB 003.008\n".to_vec()))
            .unwrap();
        relay.await.unwrap();

        assert!(server.await.unwrap().is_empty(), "the viewer chose nothing");
        let (data, errors, close) = split(&collected.lock().unwrap());
        assert_eq!(
            data, b"RFB 003.008\n",
            "the security list never reached the viewer"
        );
        assert_eq!(errors, vec![NO_ARD.to_string()]);
        assert_eq!(close, Some((1008, NO_ARD.into())));
        assert!(sessions.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn revoked_identity_drops_the_socket_and_removes_the_session() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let stream = TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (mut server, _) = listener.accept().await.unwrap();
        let (channel, collected) = collecting_channel();
        let (sender, receiver) = mpsc::unbounded_channel();
        let sessions: Sessions = Arc::default();
        sessions.lock().unwrap().insert(
            "s".into(),
            crate::screen_relay::Session {
                sender: sender,
                peer: None,
                endpoints: None,
            },
        );
        pump_direct(
            "s".into(),
            DirectStream {
                stream,
                identity: Identity::Revoked,
            },
            receiver,
            channel,
            Arc::clone(&sessions),
            tokio::time::Instant::now() + CONNECT_TIMEOUT,
        )
        .await;
        let (data, errors, close) = split(&collected.lock().unwrap());
        assert!(data.is_empty());
        assert_eq!(errors, vec![NOT_ROUTED.to_string()]);
        assert_eq!(close, Some((1008, NOT_ROUTED.into())));
        assert!(sessions.lock().unwrap().is_empty());
        assert_eq!(server.read(&mut [0; 1]).await.unwrap(), 0);
    }

    #[tokio::test]
    async fn a_server_that_never_speaks_is_closed_in_time() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let (_silent, _) = listener.accept().await.unwrap();
        let (channel, collected) = collecting_channel();
        let (sender, receiver) = mpsc::unbounded_channel();
        let sessions: Sessions = Arc::default();
        sessions.lock().unwrap().insert(
            "s".into(),
            crate::screen_relay::Session {
                sender: sender,
                peer: None,
                endpoints: None,
            },
        );
        pump_direct(
            "s".into(),
            DirectStream {
                stream,
                identity: Identity::Loopback,
            },
            receiver,
            channel,
            Arc::clone(&sessions),
            tokio::time::Instant::now() + Duration::from_millis(50),
        )
        .await;
        let (_, errors, close) = split(&collected.lock().unwrap());
        assert_eq!(errors, vec![TIMED_OUT.to_string()]);
        assert_eq!(close, Some((1008, TIMED_OUT.into())));
        assert!(sessions.lock().unwrap().is_empty());
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_server_that_hangs_up_ends_the_session() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            drop(stream);
        });
        let target = direct_target(&format!("vnc://127.0.0.1:{port}")).unwrap();
        let stream = open_direct(&target, LOOPBACK).await.unwrap();
        let (channel, collected) = collecting_channel();
        let (sender, receiver) = mpsc::unbounded_channel();
        let sessions: Sessions = Arc::default();
        sessions.lock().unwrap().insert(
            "s".into(),
            crate::screen_relay::Session {
                sender: sender,
                peer: None,
                endpoints: None,
            },
        );
        server.await.unwrap();
        pump_direct(
            "s".into(),
            stream,
            receiver,
            channel,
            Arc::clone(&sessions),
            tokio::time::Instant::now() + CONNECT_TIMEOUT,
        )
        .await;
        let (_, _, close) = split(&collected.lock().unwrap());
        assert_eq!(close, Some((1006, ENDED.into())));
        assert!(sessions.lock().unwrap().is_empty());
    }
}
