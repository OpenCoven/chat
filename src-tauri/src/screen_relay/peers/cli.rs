//! Use only the local Tailscale client. Discovery must not contact the peers,
//! run a shell or search the current directory / caller-controlled PATH.

use std::{path::Path, process::Stdio, time::Duration};

use serde::de::DeserializeOwned;
use tokio::{io::AsyncReadExt, process::Command, sync::Semaphore, time::timeout};

#[cfg(target_os = "macos")]
const CLIENTS: &[&str] = &[
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    "/opt/homebrew/bin/tailscale",
    "/usr/local/bin/tailscale",
];
#[cfg(windows)]
const CLIENTS: &[&str] = &[r"C:\Program Files\Tailscale\tailscale.exe"];
#[cfg(not(any(windows, target_os = "macos")))]
const CLIENTS: &[&str] = &["/usr/bin/tailscale", "/usr/local/bin/tailscale"];

const INSTALL: &str = "Install Tailscale on this computer to find your devices.";
pub(super) const UNAVAILABLE: &str =
    "Open Tailscale and check that it’s connected, then refresh devices.";
const LIMIT: u64 = 4 * 1024 * 1024;
static RUNNING: Semaphore = Semaphore::const_new(4);

pub(super) async fn query<T: DeserializeOwned>(args: &[&str]) -> Result<T, String> {
    let path = CLIENTS
        .iter()
        .find(|path| Path::new(path).is_file())
        .ok_or(INSTALL)?;
    timeout(Duration::from_secs(4), async {
        let _permit = RUNNING.acquire().await.map_err(|_| UNAVAILABLE)?;
        let mut command = Command::new(path);
        // Finder-launched apps have no terminal. The macOS app bundle
        // otherwise tries to start its GUI instead of returning JSON.
        #[cfg(target_os = "macos")]
        command.env("TAILSCALE_BE_CLI", "1");
        #[cfg(windows)]
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        command
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let mut child = {
            let _turn = crate::coven_runtime::child_env::start_turn();
            command.spawn().map_err(|_| UNAVAILABLE)?
        };
        let mut raw = Vec::new();
        child
            .stdout
            .take()
            .ok_or(UNAVAILABLE)?
            .take(LIMIT + 1)
            .read_to_end(&mut raw)
            .await
            .map_err(|_| UNAVAILABLE)?;
        if raw.len() > LIMIT as usize || !child.wait().await.map_err(|_| UNAVAILABLE)?.success() {
            return Err(UNAVAILABLE);
        }
        serde_json::from_slice(&raw).map_err(|_| UNAVAILABLE)
    })
    .await
    .map_err(|_| UNAVAILABLE.to_string())?
    .map_err(String::from)
}
