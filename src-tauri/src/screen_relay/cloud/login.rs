//! WorkOS public-client browser flow. No loopback listener exists outside a user-initiated login.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    time::timeout,
};
use url::Url;
use zeroize::Zeroizing;

const FAILED: &str = "Chat couldn’t receive the sign-in response. Try signing in again.";
const EXPIRED: &str = "Sign-in timed out. Start again and finish in your browser.";
const MAX_LINE: usize = 8192;

fn nonce() -> Result<String, String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| FAILED)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn start_url(client: &str, port: u16, state: &str, verifier: &str) -> Result<Url, String> {
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url =
        Url::parse("https://api.workos.com/user_management/authorize").map_err(|_| FAILED)?;
    url.query_pairs_mut()
        .append_pair("provider", "authkit")
        // Explicit login and switching must not silently reuse a browser session.
        .append_pair("max_age", "0")
        .append_pair("prompt", "login")
        .append_pair("client_id", client)
        .append_pair("response_type", "code")
        .append_pair("redirect_uri", &format!("http://127.0.0.1:{port}/callback"))
        .append_pair("state", state)
        .append_pair("code_challenge_method", "S256")
        .append_pair("code_challenge", &challenge);
    Ok(url)
}

// Ignore unrelated local requests, including a browser fetching its favicon.
// A valid state is required for both success and denial.
fn callback(request: &str, host: &str, state: &str) -> Option<Result<String, String>> {
    let mut lines = request.split("\r\n");
    let path = lines
        .next()?
        .strip_prefix("GET /callback?")?
        .strip_suffix(" HTTP/1.1")?;
    let mut hosts = lines
        .filter_map(|line| line.split_once(':'))
        .filter(|(k, _)| k.eq_ignore_ascii_case("host"));
    if hosts.next()?.1.trim() != host || hosts.next().is_some() {
        return None;
    }
    let mut params = url::form_urlencoded::parse(path.as_bytes()).collect::<Vec<_>>();
    let mut states = params.iter().filter(|(n, _)| n == "state");
    if states.next()?.1 != state || states.next().is_some() {
        return None;
    }
    if params.iter().any(|(n, _)| n == "error") {
        return Some(Err("Sign-in was declined. You can try again.".into()));
    }
    let mut codes = params.drain(..).filter(|(n, _)| n == "code");
    let code = codes.next()?.1;
    if code.is_empty() || code.len() > 4096 || codes.next().is_some() {
        return None;
    }
    Some(Ok(code.into_owned()))
}

async fn receive(socket: TcpStream, host: &str, state: &str) -> Option<Result<String, String>> {
    use tokio::io::AsyncReadExt;
    let mut reader = BufReader::new(socket.take(MAX_LINE as u64));
    let mut request = String::new();
    while !request.ends_with("\r\n\r\n") {
        if reader.read_line(&mut request).await.ok()? == 0 {
            return None;
        }
    }
    let result = callback(&request, host, state);
    let (status, text) = match &result {
        Some(Ok(_)) => (
            "200 OK",
            "Return to Coven Chat to finish signing in. You can close this tab.",
        ),
        _ => (
            "400 Bad Request",
            "Sign-in could not be completed. Return to Coven Chat.",
        ),
    };
    let response=format!("HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'\r\nConnection: close\r\n\r\n{text}");
    let _ = reader
        .get_mut()
        .get_mut()
        .write_all(response.as_bytes())
        .await;
    result
}

pub(super) async fn authorize(
    client: &str,
) -> Result<(Zeroizing<String>, Zeroizing<String>), String> {
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|_| FAILED)?;
    let address = listener.local_addr().map_err(|_| FAILED)?;
    let verifier = Zeroizing::new(nonce()?);
    let state = nonce()?;
    let url = start_url(client, address.port(), &state, &verifier)?;
    crate::link_opener::open_reviewed_link(url.into()).await?;
    let code = timeout(Duration::from_secs(180), async {
        loop {
            let (socket, _) = listener.accept().await.map_err(|_| FAILED.to_owned())?;
            if let Ok(Some(result)) = timeout(
                Duration::from_secs(2),
                receive(socket, &address.to_string(), &state),
            )
            .await
            {
                return result;
            }
        }
    })
    .await
    .map_err(|_| EXPIRED)??;
    Ok((Zeroizing::new(code), verifier))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pkce_s256_challenge_and_loopback_are_bound_to_attempt() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let url = start_url("client_test", 5555, "nonce", verifier).unwrap();
        assert!(!url.as_str().contains(verifier));
        let params = url
            .query_pairs()
            .collect::<std::collections::HashMap<_, _>>();
        assert_eq!(
            params["code_challenge"],
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert_eq!(params["redirect_uri"], "http://127.0.0.1:5555/callback");
        assert_eq!(params["state"], "nonce");
        assert_eq!(params["max_age"], "0");
        assert_eq!(params["prompt"], "login");
        assert_eq!(params["provider"], "authkit");
        assert_ne!(nonce().unwrap(), nonce().unwrap());
    }

    #[test]
    fn ignore_unrelated_callbacks_and_ambiguous_fields() {
        let host = "127.0.0.1:4567";
        let request = |path: &str| format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n");
        for path in [
            "/",
            "/callback?code=x",
            "/callback?state=wrong&code=x",
            "/callback?state=s&state=s&code=x",
            "/callback?state=s&code=x&code=y",
            "/callback?state=s&code=",
        ] {
            assert!(callback(&request(path), host, "s").is_none());
        }
        assert!(callback(&request("/callback?state=s&code=test"), "invalid", "s").is_none());
        assert!(
            callback(&request("/callback?state=s&error=denied"), host, "s")
                .unwrap()
                .is_err()
        );
    }

    #[tokio::test]
    async fn real_loopback_callback_returns_code_only_to_native_caller() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mut client = TcpStream::connect(addr).await.unwrap();
        let (socket, _) = listener.accept().await.unwrap();
        client
            .write_all(
                format!(
                    "GET /callback?state=bound&code=test%2Bcode HTTP/1.1\r\nHost: {addr}\r\n\r\n"
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        assert_eq!(
            receive(socket, &addr.to_string(), "bound")
                .await
                .unwrap()
                .unwrap(),
            "test+code"
        );
        let mut response = String::new();
        tokio::io::AsyncReadExt::read_to_string(&mut client, &mut response)
            .await
            .unwrap();
        assert!(!response.contains("test+code"));
        assert!(response.contains("no-store"));
    }
}
