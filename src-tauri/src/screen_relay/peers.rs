//! Local Tailscale inventory for Mac Screen Sharing. Discovery returns only
//! display data and opaque handles. Saved passwords require separate native
//! consent and an active, reverified peer connection.

mod cli;
mod credentials;
mod registry;
#[cfg(test)]
mod tests;

use std::{
    collections::{HashMap, HashSet},
    net::{IpAddr, SocketAddr},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;

use super::direct::{self, DirectStream, DirectTarget};
use cli::UNAVAILABLE;
use credentials::{Action, Credentials};
use registry::SavedDevice;

const GONE: &str =
    "Tailscale can’t confirm that device. Refresh devices and check the Mac you chose.";
const OFFLINE: &str = "That Mac is offline. Check Tailscale on the Mac, then refresh devices.";
const INCOMPATIBLE: &str = "Choose a Mac with Screen Sharing enabled.";

#[derive(Serialize)]
pub(crate) struct Device {
    id: String,
    name: String,
    os: String,
    online: bool,
    compatible: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Status {
    backend_state: String,
    #[serde(rename = "TUN")]
    tun: bool,
    current_tailnet: Network,
    #[serde(rename = "Self")]
    local: Node,
    peer: Option<HashMap<String, Node>>,
}

#[derive(Deserialize)]
struct Network {
    #[serde(rename = "StableID")]
    stable_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Node {
    #[serde(rename = "ID")]
    id: String,
    public_key: String,
    #[serde(rename = "DNSName", default)]
    dns_name: String,
    #[serde(rename = "OS", default)]
    os: String,
    #[serde(rename = "TailscaleIPs")]
    ips: Vec<IpAddr>,
    #[serde(default)]
    online: bool,
    #[serde(default)]
    expired: bool,
    #[serde(default)]
    in_network_map: bool,
}

impl Node {
    fn name(&self) -> &str {
        self.dns_name
            .split('.')
            .next()
            .filter(|name| {
                !name.is_empty()
                    && name.len() <= 63
                    && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
            .unwrap_or("Device")
    }

    fn compatible(&self) -> bool {
        self.os == "macOS"
    }

    fn available(&self) -> bool {
        self.online && !self.expired && self.in_network_map
    }

    fn check(&self) -> Result<(), String> {
        if !self.compatible() {
            return Err(INCOMPATIBLE.into());
        }
        if !self.available() {
            return Err(OFFLINE.into());
        }
        Ok(())
    }
}

struct Inventory {
    local: Vec<IpAddr>,
    peers: HashMap<String, Node>,
}

impl Inventory {
    fn from_status(status: Status) -> Result<Self, String> {
        let network = status.current_tailnet.stable_id;
        let local = status.local;
        if status.backend_state != "Running"
            || !status.tun
            || status.peer.as_ref().is_some_and(|peers| peers.len() > 4096)
            || network.is_empty()
            || !local.online
            || local.expired
            || local.id.is_empty()
            || local.public_key.is_empty()
            || local.ips.is_empty()
            || !local.ips.iter().copied().all(direct::is_tailscale)
        {
            return Err(UNAVAILABLE.into());
        }
        let mut addresses: HashSet<_> = local.ips.iter().map(IpAddr::to_canonical).collect();
        let mut peers = HashMap::new();
        for node in status.peer.into_iter().flat_map(HashMap::into_values) {
            if node.id == local.id || node.public_key == local.public_key {
                continue;
            }
            if node.id.is_empty()
                || node.public_key.is_empty()
                || node.ips.is_empty()
                || !node
                    .ips
                    .iter()
                    .all(|ip| direct::is_tailscale(*ip) && addresses.insert(ip.to_canonical()))
            {
                return Err(UNAVAILABLE.into());
            }
            // Bind credentials to stable identities, independent of names,
            // ordinary node key rotation and tailnet address reassignment.
            let tuple = (&network, &local.id, &node.id);
            let id = format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&tuple).map_err(|_| UNAVAILABLE)?)
            );
            if peers.insert(id, node).is_some() {
                return Err(UNAVAILABLE.into());
            }
        }
        Ok(Self {
            local: local.ips,
            peers,
        })
    }

    async fn read() -> Result<Self, String> {
        Self::from_status(cli::query(&["status", "--json"]).await?)
    }

    fn devices(self) -> Vec<Device> {
        let mut devices: Vec<_> = self
            .peers
            .into_iter()
            .map(|(id, node)| Device {
                id,
                name: node.name().to_owned(),
                os: match node.os.as_str() {
                    "macOS" | "iOS" | "linux" | "windows" | "android" | "freebsd" => {
                        node.os.clone()
                    }
                    _ => "Other".into(),
                },
                online: node.available(),
                compatible: node.compatible(),
            })
            .collect();
        devices.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
        for group in devices.chunk_by_mut(|a, b| a.name == b.name) {
            if group.len() > 1 || group[0].name == "Device" {
                for device in group {
                    device.name.push_str(&format!(" ({})", &device.id[..8]));
                }
            }
        }
        devices
    }

    fn selected(&self, id: &str) -> Result<&Node, String> {
        let peer = self.peers.get(id).ok_or(GONE)?;
        peer.check()?;
        Ok(peer)
    }

    fn endpoints(&self, id: &str, remote: IpAddr, local: IpAddr) -> Result<&Node, String> {
        let peer = self.selected(id)?;
        if !self.local.contains(&local) || !peer.ips.contains(&remote) {
            return Err(GONE.into());
        }
        Ok(peer)
    }

    fn manual(&self, host: &str, addresses: &[SocketAddr]) -> Result<&str, String> {
        let (id, peer) = self
            .peers
            .iter()
            .find(|(_, peer)| {
                !addresses.is_empty()
                    && addresses
                        .iter()
                        .all(|addr| peer.ips.contains(&addr.ip().to_canonical()))
            })
            .ok_or(GONE)?;
        let host = host.trim_end_matches('.');
        if let Ok(ip) = host.parse::<IpAddr>() {
            if !addresses
                .iter()
                .all(|addr| addr.ip().to_canonical() == ip.to_canonical())
            {
                return Err(GONE.into());
            }
        } else if host.is_empty()
            || (!host.eq_ignore_ascii_case(peer.dns_name.trim_end_matches('.'))
                && !host.eq_ignore_ascii_case(peer.dns_name.split('.').next().unwrap_or_default()))
        {
            return Err(GONE.into());
        }
        peer.check()?;
        Ok(id)
    }
}

#[derive(Deserialize)]
struct Whois {
    #[serde(rename = "Node")]
    node: Identity,
}

#[derive(Deserialize)]
struct Identity {
    #[serde(rename = "StableID")]
    id: String,
    #[serde(rename = "Key")]
    key: String,
    #[serde(rename = "Addresses")]
    addresses: Vec<String>,
}

impl Identity {
    fn matches(&self, peer: &Node, ip: IpAddr) -> bool {
        let prefix = if ip.is_ipv4() { 32 } else { 128 };
        self.id == peer.id
            && self.key == peer.public_key
            && peer.ips.contains(&ip)
            && self.addresses.contains(&format!("{ip}/{prefix}"))
    }
}

async fn confirm(peer: &Node, ip: IpAddr) -> Result<(), String> {
    let whois: Whois = cli::query(&["whois", "--json", &ip.to_string()]).await?;
    if !whois.node.matches(peer, ip) {
        return Err(GONE.into());
    }
    Ok(())
}

pub(super) async fn verify_peer(id: &str, remote: IpAddr, local: IpAddr) -> Result<(), String> {
    let inventory = Inventory::read().await?;
    confirm(inventory.endpoints(id, remote, local)?, remote).await
}

async fn connect(id: &str, addresses: &[SocketAddr]) -> Result<DirectStream, String> {
    for address in addresses {
        if let Ok(stream) = TcpStream::connect(address).await {
            let local = stream
                .local_addr()
                .map_err(|_| direct::NOT_ROUTED)?
                .ip()
                .to_canonical();
            let remote = stream.peer_addr().map_err(|_| GONE)?.ip().to_canonical();
            if remote != address.ip().to_canonical() {
                return Err(GONE.into());
            }
            verify_peer(id, remote, local).await?;
            let _ = stream.set_nodelay(true);
            return Ok(DirectStream::verified(stream, id, remote, local));
        }
    }
    Err(direct::UNREACHABLE.into())
}

pub(super) async fn open_peer(id: &str) -> Result<DirectStream, String> {
    let inventory = Inventory::read().await?;
    let peer = inventory.selected(id)?;
    let addresses: Vec<_> = peer
        .ips
        .iter()
        .map(|ip| SocketAddr::new(*ip, direct::DEFAULT_PORT))
        .collect();
    connect(id, &addresses).await
}

pub(super) async fn open_manual(
    target: &DirectTarget,
    addresses: &[SocketAddr],
) -> Result<DirectStream, String> {
    let inventory = Inventory::read().await?;
    let id = inventory.manual(&target.host, addresses)?;
    connect(id, addresses).await
}

#[tauri::command]
pub(crate) async fn coven_screen_devices() -> Result<Vec<Device>, String> {
    Ok(Inventory::read().await?.devices())
}

#[tauri::command]
pub(crate) async fn coven_screen_saved_devices() -> Result<Vec<SavedDevice>, String> {
    registry::saved_devices().await
}

#[tauri::command]
pub(crate) async fn coven_screen_credentials(
    window: tauri::WebviewWindow,
    id: String,
    action: String,
    username: Option<String>,
    password: Option<String>,
    relay_id: Option<String>,
) -> Result<Option<Credentials>, String> {
    Action::parse(&id, &action, username, password)?
        .run(window, id, relay_id)
        .await
}
