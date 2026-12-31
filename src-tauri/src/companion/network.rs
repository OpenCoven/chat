//! Which network the iPhone companion listens on: the private local network
//! (the default) or the Mac's Tailscale address.
//!
//! `100.64.0.0/10` is also carrier-grade NAT space, so a Tailscale address is
//! taken only from a tunnel interface (`utun*` on macOS, `tailscale*` on Linux).
//! Neither choice replaces the pinned certificate and bearer token; the address
//! rules only narrow who can reach the listener.
use std::net::Ipv4Addr;
use std::path::Path;

const CHOICE: &str = "network";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum Network {
    #[default]
    Lan,
    Tailscale,
}

impl Network {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Lan => "lan",
            Self::Tailscale => "tailscale",
        }
    }
    pub(crate) fn parse(value: &str) -> Option<Self> {
        match value {
            "lan" => Some(Self::Lan),
            "tailscale" => Some(Self::Tailscale),
            _ => None,
        }
    }
    /// The saved choice, or the local network when none was saved. A damaged
    /// file is an error, so a Tailscale listener never falls back to the LAN.
    pub(crate) fn load(data: &Path) -> Result<Self, String> {
        match std::fs::read_to_string(data.join(CHOICE)) {
            Ok(text) => Self::parse(text.trim().strip_prefix("restore:").unwrap_or(text.trim())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(Self::default()),
            Err(_) => None,
        }
        .ok_or_else(|| "Cannot read the companion network. Choose it again.".into())
    }
    pub(crate) fn restore(data: &Path) -> bool {
        matches!(
            std::fs::read_to_string(data.join(CHOICE)).as_deref(),
            Ok("restore:lan" | "restore:tailscale")
        )
    }
    pub(crate) fn save(self, data: &Path) -> Result<(), String> {
        self.persist(data, Self::restore(data))
    }
    pub(crate) fn persist(self, data: &Path, restore: bool) -> Result<(), String> {
        // The credentials share this folder and are refused unless it is private.
        super::credentials::private_directory(data)?;
        let value = if restore {
            format!("restore:{}", self.as_str())
        } else {
            self.as_str().to_owned()
        };
        let pending = data.join("network.pending");
        std::fs::write(&pending, value)
            .and_then(|()| std::fs::rename(pending, data.join(CHOICE)))
            .map_err(|_| "Cannot save the companion network.".into())
    }
}

/// Whether an IPv4 address is in Tailscale's `100.64.0.0/10`.
pub(crate) fn is_tailnet(ip: Ipv4Addr) -> bool {
    let [first, second, ..] = ip.octets();
    first == 100 && (second & 0xC0) == 0x40
}

fn is_tunnel(name: &str) -> bool {
    name.starts_with("utun") || name.starts_with("tailscale")
}

/// The first Tailscale address on a tunnel interface, in interface order.
pub(crate) fn pick_tailnet<'a>(
    interfaces: impl IntoIterator<Item = (&'a str, Ipv4Addr)>,
) -> Option<Ipv4Addr> {
    interfaces
        .into_iter()
        .find(|(name, ip)| is_tunnel(name) && is_tailnet(*ip))
        .map(|(_, ip)| ip)
}

/// The Mac's Tailscale IPv4 address, if Tailscale is connected.
pub(crate) fn tailnet_ip() -> Result<Ipv4Addr, String> {
    pick_tailnet(interfaces().iter().map(|(name, ip)| (name.as_str(), *ip))).ok_or_else(|| {
        "Tailscale isn't connected on this Mac. Open Tailscale and try again.".into()
    })
}

/// The companion runs only on macOS and Linux, so there is nothing to offer here.
#[cfg(not(unix))]
fn interfaces() -> Vec<(String, Ipv4Addr)> {
    Vec::new()
}

/// Every IPv4 interface address, read with `getifaddrs`.
#[cfg(unix)]
fn interfaces() -> Vec<(String, Ipv4Addr)> {
    let mut found = Vec::new();
    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `head` with a list we free below; every node
    // is read only while the list is alive.
    unsafe {
        if libc::getifaddrs(&mut head) != 0 {
            return found;
        }
        let mut node = head;
        while let Some(entry) = node.as_ref() {
            let is_ipv4 = entry
                .ifa_addr
                .as_ref()
                .is_some_and(|addr| i32::from(addr.sa_family) == libc::AF_INET);
            if is_ipv4 && !entry.ifa_name.is_null() {
                let addr = &*(entry.ifa_addr as *const libc::sockaddr_in);
                let ip = Ipv4Addr::from(u32::from_be(addr.sin_addr.s_addr));
                let name = std::ffi::CStr::from_ptr(entry.ifa_name)
                    .to_string_lossy()
                    .into_owned();
                found.push((name, ip));
            }
            node = entry.ifa_next;
        }
        libc::freeifaddrs(head);
    }
    found
}

/// Whether a phone at `peer` may connect to a listener on `host`. A Tailscale
/// listener admits only Tailscale peers; a local one admits only private peers.
pub(crate) fn allowed(host: Ipv4Addr, peer: Ipv4Addr) -> bool {
    if is_tailnet(host) {
        is_tailnet(peer)
    } else {
        peer.is_private()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn restore_requires_explicit_opt_in_and_tracks_network() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("companion");
        assert!(!Network::restore(&data));
        Network::Lan.persist(&data, true).unwrap();
        Network::Tailscale.save(&data).unwrap();
        assert!(Network::restore(&data));
        assert_eq!(Network::load(&data).unwrap(), Network::Tailscale);
        Network::Tailscale.persist(&data, false).unwrap();
        assert!(!Network::restore(&data));
        std::fs::write(data.join(CHOICE), "restore:broken").unwrap();
        assert!(!Network::restore(&data));
        assert!(Network::load(&data).is_err());
    }

    #[test]
    fn tailnet_range_is_exact() {
        for (ip, expected) in [
            ("100.64.0.0", true),
            ("100.100.100.100", true),
            ("100.127.255.255", true),
            ("100.63.255.255", false),
            ("100.128.0.0", false),
            ("10.0.0.1", false),
            ("192.168.1.5", false),
        ] {
            assert_eq!(is_tailnet(ip.parse().unwrap()), expected, "{ip}");
        }
    }

    #[test]
    fn tailnet_address_must_be_on_a_tunnel() {
        let ts: Ipv4Addr = "100.101.102.103".parse().unwrap();
        let lan: Ipv4Addr = "192.168.1.20".parse().unwrap();
        // Carrier-grade NAT on Wi-Fi or cellular is not Tailscale.
        assert_eq!(pick_tailnet([("en0", ts), ("pdp_ip0", ts)]), None);
        assert_eq!(pick_tailnet([("en0", lan), ("utun4", ts)]), Some(ts));
        assert_eq!(pick_tailnet([("tailscale0", ts)]), Some(ts));
        assert_eq!(pick_tailnet([("utun3", lan)]), None);
    }

    #[test]
    fn peers_must_match_the_listener_network() {
        let ts_host: Ipv4Addr = "100.100.1.1".parse().unwrap();
        let lan_host: Ipv4Addr = "192.168.1.2".parse().unwrap();
        let ts_peer: Ipv4Addr = "100.90.4.4".parse().unwrap();
        let lan_peer: Ipv4Addr = "192.168.1.9".parse().unwrap();
        let public: Ipv4Addr = "8.8.8.8".parse().unwrap();
        assert!(allowed(ts_host, ts_peer));
        assert!(!allowed(ts_host, lan_peer));
        assert!(!allowed(ts_host, public));
        assert!(allowed(lan_host, lan_peer));
        assert!(!allowed(lan_host, ts_peer));
        assert!(!allowed(lan_host, public));
    }

    /// Run on a Mac with Tailscale connected: `cargo test --lib live_tailnet -- --ignored`.
    #[test]
    #[ignore = "needs a connected Tailscale client"]
    fn live_tailnet_address_is_found() {
        let ip = tailnet_ip().expect("a Tailscale address on a tunnel interface");
        assert!(is_tailnet(ip));
        println!("tailnet address: {ip}");
    }

    #[cfg(unix)]
    #[test]
    fn choosing_a_network_first_leaves_storage_the_credentials_accept() {
        let dir = std::env::temp_dir().join(format!("companion-first-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        Network::Tailscale.save(&dir).unwrap();
        let loaded = super::super::credentials::Identity::load(&dir).map(|_| ());
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(loaded, Ok(()));
    }

    #[cfg(unix)]
    #[test]
    fn choice_round_trips_and_defaults_to_lan() {
        let dir = std::env::temp_dir().join(format!("companion-network-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(Network::load(&dir), Ok(Network::Lan));
        Network::Tailscale.save(&dir).unwrap();
        assert_eq!(Network::load(&dir), Ok(Network::Tailscale));
        std::fs::write(dir.join(CHOICE), "bogus").unwrap();
        assert!(Network::load(&dir).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
