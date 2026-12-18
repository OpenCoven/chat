//! Read-only Chat profile for an already enrolled peer. No listener is started here.
//! The owner supplies a current Chat grant lookup and serialized routing storage.
//! A matching transport proof alone never authorizes an application operation.
use anyhow::{ensure, Result};
use coven_mobile_transport::{
    routing::{
        channel::{accept, HostAdmission, VerifiedDeviceProof},
        HostProof,
    },
    Pairing, Records,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use uuid::Uuid;

#[cfg(feature = "companion-fixture")]
pub mod fixture;

/// Called on a blocking worker. Look up the full pairing in Chat's own enrollment
/// registry, including both keys, grant, epoch, enabled state and allowed path.
/// Recheck under the storage lock on commit. Never adapt a memory grant here.
pub trait ChatAuthority {
    fn authorize_snapshot(&self, peer: &Pairing, direct: bool) -> Result<()>;
    fn refresh(&self, proof: HostProof, deadline: Instant) -> Result<HostProof>;
    fn commit(&self, verified: VerifiedDeviceProof) -> Result<()>;
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    request_id: Uuid,
    operation: Operation,
}

#[derive(Deserialize)]
enum Operation {
    #[serde(rename = "chat.snapshot.v2")]
    Snapshot,
}

fn parse(bytes: &[u8]) -> Result<Uuid> {
    let Request {
        request_id,
        operation: Operation::Snapshot,
    } = serde_json::from_slice(bytes)?;
    ensure!(!request_id.is_nil(), "missing request identity");
    Ok(request_id)
}

/// One request per authenticated connection. The read callback has no route,
/// bearer, command or request body argument. Never retry a failed exchange here.
pub fn serve_snapshot<R: Records>(
    records: R,
    admission: HostAdmission<'_>,
    authority: &impl ChatAuthority,
    read: impl FnOnce() -> Result<Value>,
) -> Result<()> {
    let peer = admission.pairing;
    let direct = admission.direct;
    let mut live = accept(
        records,
        admission,
        |peer, direct| authority.authorize_snapshot(peer, direct),
        |proof, deadline| authority.refresh(proof, deadline),
        |verified| authority.commit(verified),
    )?;
    let deadline = Instant::now() + Duration::from_secs(15);
    let request_id = parse(&live.receive_message(1024, deadline)?)?;
    authority.authorize_snapshot(peer, direct)?;
    let value = read()?;
    let response = serde_json::to_vec(&json!({"requestId":request_id, "snapshot":value}))?;
    ensure!(response.len() <= 2 * 1024 * 1024, "snapshot too large");
    authority.authorize_snapshot(peer, direct)?;
    live.send_message(&response, 2 * 1024 * 1024, deadline)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_an_identified_snapshot() {
        let id = Uuid::new_v4();
        let mut request = json!({"operation":"chat.snapshot.v2","requestId":id});
        assert_eq!(parse(&serde_json::to_vec(&request).unwrap()).unwrap(), id);
        request["bearer"] = json!("legacy");
        assert!(parse(&serde_json::to_vec(&request).unwrap()).is_err());
        for op in ["chat.send", "memory.snapshot", "shell", "GET /v1/snapshot"] {
            assert!(
                parse(&serde_json::to_vec(&json!({"operation":op,"requestId":id})).unwrap())
                    .is_err()
            );
        }
        assert!(parse(br#"{"operation":"chat.snapshot.v2","requestId":"00000000-0000-0000-0000-000000000000"}"#).is_err());
    }
}
