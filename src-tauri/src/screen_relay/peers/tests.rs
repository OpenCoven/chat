use super::*;
use serde_json::{json, Value};

fn fixture() -> Value {
    json!({
        "BackendState":"Running", "TUN":true, "CurrentTailnet":{"StableID":"private-net"},
        "Self":{"ID":"private-me","PublicKey":"mykey","TailscaleIPs":["100.64.0.1"],"Online":true},
        "Peer":{
            "key":{"ID":"private-mac","PublicKey":"key","DNSName":"studio.private-net.ts.net.",
                "OS":"macOS","TailscaleIPs":["100.64.0.2","fd7a:115c:a1e0::2"],"Online":true,"InNetworkMap":true}
        }
    })
}

fn inventory(raw: Value) -> Result<Inventory, String> {
    Inventory::from_status(serde_json::from_value(raw).unwrap())
}

fn handle() -> String {
    inventory(fixture()).unwrap().devices().remove(0).id
}

#[test]
fn exposes_only_display_fields_sorts_disambiguates_and_excludes_self() {
    let mut raw = fixture();
    raw["Peer"]["mykey"] = raw["Self"].clone();
    raw["Peer"]["duplicate"] = json!({"ID":"second","PublicKey":"duplicate",
        "DNSName":"studio.private-net.", "OS":"linux", "TailscaleIPs":["100.64.0.3"]});
    raw["Peer"]["other"] = json!({"ID":"third","PublicKey":"other",
        "DNSName":"bad\nname.", "OS":"private","TailscaleIPs":["100.64.0.4"]});
    let devices = inventory(raw).unwrap().devices();
    assert_eq!(devices.len(), 3);
    assert!(devices[0].name.starts_with("Device ("));
    assert_eq!(devices[0].os, "Other");
    assert!(devices[1].name.starts_with("studio ("));
    assert_ne!(devices[1].name, devices[2].name);
    assert_eq!(
        devices.iter().filter(|d| d.online && d.compatible).count(),
        1
    );
    let wire = serde_json::to_string(&devices).unwrap();
    for secret in ["100.64.", "private", "fd7a:", "bad", "PublicKey"] {
        assert!(!wire.contains(secret));
    }
}

#[test]
fn disallows_disconnected_ambiguous_or_non_tailnet_addresses() {
    for (path, value) in [
        ("/BackendState", json!("NeedsLogin")),
        ("/TUN", json!(false)),
        ("/Self/Online", json!(false)),
        ("/Peer/key/TailscaleIPs", json!([])),
        ("/Peer/key/TailscaleIPs", json!(["100.64.0.1"])),
        ("/Peer/key/TailscaleIPs", json!(["100.64.0.2", "127.0.0.1"])),
    ] {
        let mut raw = fixture();
        *raw.pointer_mut(path).unwrap() = value;
        assert_eq!(inventory(raw).err().as_deref(), Some(UNAVAILABLE));
    }
}

#[test]
fn selection_is_bound_to_three_stable_ids_and_current_socket_ends() {
    let id = handle();
    let remote = "100.64.0.2".parse().unwrap();
    let local = "100.64.0.1".parse().unwrap();
    let mut raw = fixture();
    raw["Peer"]["key"]["DNSName"] = json!("renamed.");
    assert!(inventory(raw)
        .unwrap()
        .endpoints(&id, remote, local)
        .is_ok());
    for (path, value) in [
        ("/CurrentTailnet/StableID", json!("new")),
        ("/Self/ID", json!("new")),
        ("/Peer/key/ID", json!("new")),
        ("/Self/TailscaleIPs/0", json!("100.64.0.4")),
        ("/Peer/key/TailscaleIPs/0", json!("100.64.0.4")),
        ("/Peer/key/OS", json!("iOS")),
        ("/Peer/key/Online", json!(false)),
        ("/Peer/key/InNetworkMap", json!(false)),
        ("/Peer", json!(null)),
    ] {
        let mut raw = fixture();
        *raw.pointer_mut(path).unwrap() = value;
        assert!(inventory(raw)
            .unwrap()
            .endpoints(&id, remote, local)
            .is_err());
    }
    let mut raw = fixture();
    raw["Peer"]["key"]["Expired"] = json!(true);
    assert!(!inventory(raw).unwrap().devices()[0].online);
}

#[test]
fn manual_addresses_must_all_identify_the_named_mac() {
    let inventory = inventory(fixture()).unwrap();
    let ipv4 = "100.64.0.2:5900".parse().unwrap();
    let ipv6 = "[fd7a:115c:a1e0::2]:5900".parse().unwrap();
    let unknown = "100.64.0.3:5900".parse().unwrap();
    for name in ["studio", "Studio.Private-net.ts.net."] {
        assert!(inventory.manual(name, &[ipv4, ipv6]).is_ok());
        assert_eq!(inventory.manual(name, &[ipv4, unknown]).unwrap_err(), GONE);
    }
    assert!(inventory.manual("100.64.0.2", &[ipv4]).is_ok());
    assert!(inventory.manual("other", &[ipv4]).is_err());
    assert!(inventory.manual("100.64.0.4", &[ipv4]).is_err());
}

#[test]
fn whois_must_match_the_stable_id_current_key_and_exact_host_route() {
    let inventory = inventory(fixture()).unwrap();
    let peer = inventory.selected(&handle()).unwrap();
    let ip = "100.64.0.2".parse().unwrap();
    let mut identity: Identity = serde_json::from_value(json!({
        "StableID":"private-mac","Key":"key","Addresses":["100.64.0.2/32"]
    }))
    .unwrap();
    assert!(identity.matches(peer, ip));
    identity.key = "different".into();
    assert!(!identity.matches(peer, ip));
    identity.key = "key".into();
    identity.id = "other".into();
    assert!(!identity.matches(peer, ip));
    identity.id = "private-mac".into();
    identity.addresses[0] = "100.64.0.2/24".into();
    assert!(!identity.matches(peer, ip));
}

#[tokio::test]
#[ignore = "requires a connected local Tailscale client, no peer connections"]
async fn local_inventory_counts_only() {
    let start = std::time::Instant::now();
    let devices = coven_screen_devices().await.unwrap();
    eprintln!(
        "Discovery elapsed {:?}, {} peers, {} compatible, {} online compatible",
        start.elapsed(),
        devices.len(),
        devices.iter().filter(|d| d.compatible).count(),
        devices.iter().filter(|d| d.compatible && d.online).count()
    );
    if let Some(mac) = devices.iter().find(|d| d.compatible && d.online) {
        let start = std::time::Instant::now();
        let inventory = Inventory::read().await.unwrap();
        let peer = inventory.selected(&mac.id).unwrap();
        confirm(peer, peer.ips[0]).await.unwrap();
        eprintln!("Local identity verification elapsed {:?}", start.elapsed());
    }
}
