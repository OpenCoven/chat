//! Only public client configuration belongs in Chat. WorkOS validates the
//! exchange and the gateway independently authorizes every listing and grant.
use super::{now, Account, StoredSession, DENIED, DISABLED, EXPIRED, UNAVAILABLE};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, RequestBuilder, StatusCode};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::json;
use std::time::Duration;
use url::Url;
use zeroize::Zeroizing;

const WORKOS: &str = "https://api.workos.com/user_management/authenticate";
const LIMIT: usize = 256 * 1024;

pub(super) struct Service {
    pub client_id: &'static str,
    origin: Url,
    http: Client,
}

#[derive(Deserialize)]
struct Authentication {
    access_token: String,
    refresh_token: String,
    user: User,
}
#[derive(Deserialize)]
struct User {
    id: String,
    email: String,
}
#[derive(Deserialize)]
struct Claims {
    client_id: String,
    sub: String,
    exp: u64,
    iat: u64,
    sid: String,
    iss: String,
    act: Option<serde_json::Value>,
}

fn valid_id(id: &str, prefix: &str) -> bool {
    id.strip_prefix(prefix).is_some_and(|part| {
        !part.is_empty() && part.len() <= 120 && part.bytes().all(|b| b.is_ascii_alphanumeric())
    })
}

// Used for proactive refresh and browser logout, never as local proof of entitlement.
fn hints(token: &str) -> Result<Claims, String> {
    let mut parts = token.split('.');
    let payload = parts.nth(1).ok_or(EXPIRED)?;
    if parts.next().is_none() || parts.next().is_some() {
        return Err(EXPIRED.into());
    }
    let bytes = Zeroizing::new(URL_SAFE_NO_PAD.decode(payload).map_err(|_| EXPIRED)?);
    serde_json::from_slice(&bytes).map_err(|_| EXPIRED.into())
}

fn client() -> Result<Client, String> {
    Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| UNAVAILABLE.into())
}

enum RequestKind {
    Authentication,
    Inventory,
    Grant,
}

async fn response<T: DeserializeOwned>(
    request: RequestBuilder,
    kind: RequestKind,
) -> Result<T, String> {
    let mut res = request.send().await.map_err(|_| UNAVAILABLE)?;
    match res.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED => return Err(EXPIRED.into()),
        StatusCode::BAD_REQUEST | StatusCode::FORBIDDEN
            if matches!(kind, RequestKind::Authentication) =>
        {
            return Err(EXPIRED.into())
        }
        StatusCode::TOO_MANY_REQUESTS if matches!(kind, RequestKind::Grant) => {
            return Err(crate::screen_relay::cloud_refusal(res.status()).into())
        }
        StatusCode::FORBIDDEN | StatusCode::NOT_FOUND | StatusCode::CONFLICT => {
            return Err(DENIED.into())
        }
        _ => return Err(UNAVAILABLE.into()),
    }
    let mut bytes = Zeroizing::new(Vec::new());
    while let Some(chunk) = res.chunk().await.map_err(|_| UNAVAILABLE)? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err(UNAVAILABLE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE.into())
}

pub(super) fn https_origin(origin: &str) -> Result<Url, String> {
    let origin = Url::parse(origin).map_err(|_| DISABLED)?;
    if origin.scheme() != "https"
        || origin.host_str().is_none()
        || !origin.username().is_empty()
        || origin.password().is_some()
        || origin.query().is_some()
        || origin.fragment().is_some()
        || origin.path() != "/"
    {
        return Err(DISABLED.into());
    }
    Ok(origin)
}

impl Service {
    pub fn configured() -> Result<Option<Self>, String> {
        let Some(id) = option_env!("OPENCOVEN_SCREEN_WORKOS_CLIENT_ID") else {
            return Ok(None);
        };
        let origin = option_env!("OPENCOVEN_SCREEN_GATEWAY").ok_or(DISABLED)?;
        Self::new(id, origin).map(Some)
    }

    fn new(client_id: &'static str, origin: &str) -> Result<Self, String> {
        if !valid_id(client_id, "client_") {
            return Err(DISABLED.into());
        }
        let origin = https_origin(origin)?;
        Ok(Self {
            client_id,
            origin,
            http: client()?,
        })
    }

    fn endpoint(&self, path: &str) -> Result<Url, String> {
        self.origin.join(path).map_err(|_| DISABLED.into())
    }
    pub fn stream(&self) -> Result<Url, String> {
        self.endpoint("/api/desktop/stream")
    }

    async fn authenticate(&self, params: serde_json::Value) -> Result<StoredSession, String> {
        let auth: Authentication = response(
            self.http.post(WORKOS).json(&params),
            RequestKind::Authentication,
        )
        .await?;
        self.validate_auth(
            auth,
            option_env!("OPENCOVEN_SCREEN_WORKOS_ISSUER_MODE").unwrap_or("client"),
        )
    }

    fn validate_auth(
        &self,
        auth: Authentication,
        issuer_mode: &str,
    ) -> Result<StoredSession, String> {
        let claims = hints(&auth.access_token)?;
        let issuer_ok = match issuer_mode {
            "client" => {
                claims.iss == format!("https://api.workos.com/user_management/{}", self.client_id)
            }
            "legacy" => matches!(
                claims.iss.as_str(),
                "https://api.workos.com" | "https://api.workos.com/"
            ),
            _ => return Err(DISABLED.into()),
        };
        if !issuer_ok
            || claims.client_id != self.client_id
            || claims.sub != auth.user.id
            || !valid_id(&claims.sub, "user_")
            || !valid_id(&claims.sid, "session_")
            || claims.act.is_some()
            || claims.iat > now() + 5
            || claims.exp <= now() + 60
            || claims.exp > claims.iat.saturating_add(3600)
            || auth.refresh_token.is_empty()
        {
            return Err(EXPIRED.into());
        }
        // The gateway validates the WorkOS signature, subject and live session before
        // the account is returned or a connection grant can be used.
        Ok(StoredSession {
            access_token: auth.access_token,
            refresh_token: auth.refresh_token,
            subject: claims.sub,
            email: auth.user.email,
            checked_at: now(),
            expires_at: claims.exp,
        })
    }
    pub async fn exchange(&self, code: &str, verifier: &str) -> Result<StoredSession, String> {
        self.authenticate(json!({"client_id":self.client_id,"code":code,
            "grant_type":"authorization_code","code_verifier":verifier}))
            .await
    }
    pub async fn refresh(&self, old: &StoredSession) -> Result<StoredSession, String> {
        let session = self
            .authenticate(json!({"client_id":self.client_id,
          "grant_type":"refresh_token","refresh_token":old.refresh_token}))
            .await?;
        if old.subject != session.subject
            || hints(&old.access_token)?.sid != hints(&session.access_token)?.sid
        {
            return Err(EXPIRED.into());
        }
        Ok(session)
    }
    pub async fn account(&self, session: &StoredSession) -> Result<Account, String> {
        let account: Account = response(
            self.http
                .get(self.endpoint("/api/desktop/machines")?)
                .bearer_auth(&session.access_token),
            RequestKind::Inventory,
        )
        .await?;
        account.validate()
    }
    pub async fn grant(
        &self,
        session: &StoredSession,
        account: &str,
        machine: &str,
        generation: u64,
        permission: &str,
    ) -> Result<Zeroizing<String>, String> {
        #[derive(Deserialize)]
        struct Grant {
            permission: String,
            grant: String,
        }
        let result: Grant = response(
            self.http
                .post(self.endpoint("/api/desktop/grant")?)
                .bearer_auth(&session.access_token)
                .json(&json!({"id":machine,"accountId":account,"generation":generation,"permission":permission})),
            RequestKind::Grant,
        )
        .await?;
        if result.permission != permission
            || result.grant.is_empty()
            || result.grant.len() > 4096
            || !result.grant.bytes().all(|c| c.is_ascii_graphic())
        {
            return Err(DENIED.into());
        }
        Ok(Zeroizing::new(result.grant))
    }
}

pub(super) async fn logout(old: &StoredSession) -> Result<(), String> {
    let session = hints(&old.access_token)?.sid;
    if !valid_id(&session, "session_") {
        return Err(EXPIRED.into());
    }
    let mut url = Url::parse("https://api.workos.com/user_management/sessions/logout")
        .map_err(|_| UNAVAILABLE)?;
    url.query_pairs_mut().append_pair("session_id", &session);
    crate::link_opener::open_reviewed_link(url.into())
        .await
        .map_err(|_| "Signed out locally. Sign out in your browser too.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn workos_exchange_requires_the_configured_issuer_and_user() {
        let service = Service::new("client_test", "https://desktop.example").unwrap();
        let client = "https://api.workos.com/user_management/client_test";
        let legacy = "https://api.workos.com";
        let response = |issuer: &str, subject: &str, expiry: u64| {
            let claims = json!({"client_id":"client_test","sub":subject,"sid":"session_a","exp":expiry,"iat":now(),"iss":issuer});
            Authentication {
                access_token: format!(
                    "fixture.{}.fixture",
                    URL_SAFE_NO_PAD.encode(claims.to_string())
                ),
                refresh_token: "fixture".into(),
                user: User {
                    id: "user_a".into(),
                    email: "a@example.test".into(),
                },
            }
        };
        let expiry = now() + 300;
        assert!(service
            .validate_auth(response(client, "user_a", expiry), "client")
            .is_ok());
        assert!(service
            .validate_auth(response(legacy, "user_a", expiry), "client")
            .is_err());
        assert!(service
            .validate_auth(response(legacy, "user_a", expiry), "legacy")
            .is_ok());
        assert!(service
            .validate_auth(
                response(
                    "https://api.workos.com/user_management/client_other",
                    "user_a",
                    expiry
                ),
                "client"
            )
            .is_err());
        assert!(service
            .validate_auth(response(client, "user_b", expiry), "client")
            .is_err());
        assert!(service
            .validate_auth(response(client, "user_a", now()), "client")
            .is_err());
    }

    #[test]
    fn configured_gateway_is_a_fixed_https_origin() {
        for target in [
            "http://example.com",
            "https://name@example.com",
            "https://example.com/api",
            "https://example.com/?x",
            "https://example.com/#x",
        ] {
            assert!(Service::new("client_test", target).is_err());
        }
        let service = Service::new("client_test", "https://screens.example.com").unwrap();
        assert_eq!(
            service.stream().unwrap().as_str(),
            "https://screens.example.com/api/desktop/stream"
        );
    }
}

#[cfg(test)]
mod gateway_test {
    use super::*;
    use crate::screen_relay::{
        encode_frame, handshake, mask_key, Decoder, Message, OP_BINARY, OP_PONG, OP_TEXT,
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn grant_rate_limit_gives_retry_guidance_without_server_text() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = Service {
            client_id: "client_test",
            origin: Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap(),
            http: Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap(),
        };
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0; b"POST /api/desktop/grant ".len()];
            socket.read_exact(&mut request).await.unwrap();
            assert_eq!(&request, b"POST /api/desktop/grant ");
            socket
                .write_all(b"HTTP/1.1 429 Too Many Requests\r\nContent-Length: 7\r\n\r\nprivate")
                .await
                .unwrap();
        });
        let session = StoredSession {
            access_token: "fixture".into(),
            refresh_token: String::new(),
            subject: String::new(),
            checked_at: now(),
            expires_at: now() + 300,
            email: String::new(),
        };
        let error = api
            .grant(&session, "test", "desktop", 1, "view")
            .await
            .unwrap_err();
        server.await.unwrap();
        assert_eq!(
            error,
            crate::screen_relay::cloud_refusal(StatusCode::TOO_MANY_REQUESTS)
        );
    }

    // The real gateway can interleave a heartbeat with any stage, including
    // the RFB greeting. Preserve buffered frames between reads on each peer.
    async fn fixture_message(
        socket: &mut (impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin),
        decoder: &mut Decoder,
    ) -> Option<Vec<u8>> {
        tokio::time::timeout(Duration::from_secs(5), async {
            let mut chunk = [0u8; 512];
            loop {
                while let Some(message) = decoder.next().unwrap() {
                    match message {
                        Message::Close(_, _) => return None,
                        Message::Ping(payload) => {
                            let pong = encode_frame(OP_PONG, &payload, mask_key().unwrap());
                            // Require a read to confirm any concurrent closure.
                            let _ = socket.write_all(&pong).await;
                        }
                        Message::Data(data) => return Some(data),
                    }
                }
                let count = match socket.read(&mut chunk).await {
                    Ok(0) => return None,
                    Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => {
                        return None
                    }
                    result => result.unwrap(),
                };
                decoder.feed(&chunk[..count]).unwrap();
            }
        })
        .await
        .unwrap()
    }

    // A disposable issuer and Daytona simulator, never a live bearer or URL.
    #[tokio::test]
    #[ignore = "requires the companion coven-agents loopback fixture"]
    async fn subscriber_gateway_loopback() {
        let path = std::path::PathBuf::from(std::env::var_os("CHAT_GATEWAY_FIXTURE").unwrap());
        #[derive(Deserialize)]
        struct Fixture {
            port: u16,
            token: String,
        }
        let config: Fixture = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let api = Service {
            client_id: "client_test",
            origin: Url::parse(&format!("http://127.0.0.1:{}", config.port)).unwrap(),
            http: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap(),
        };
        let session = StoredSession {
            access_token: config.token,
            refresh_token: String::new(),
            subject: String::new(),
            checked_at: now(),
            expires_at: now() + 300,
            email: String::new(),
        };
        let start = std::time::Instant::now();
        let account = api.account(&session).await.unwrap();
        assert!(account.subscribed);
        let machine = &account.machines[0].id;
        assert_eq!(
            account.ready(&account.handle(machine, 1)).unwrap().id,
            *machine
        );
        let grant = api
            .grant(&session, &account.account_id, machine, 1, "view")
            .await
            .unwrap();
        let request = || {
            api.http
                .get(api.stream().unwrap())
                .bearer_auth(grant.as_str())
        };
        let mut socket = handshake(request(), true).await.unwrap();
        let mut decoder = Decoder::default();
        assert_eq!(
            fixture_message(&mut socket, &mut decoder).await.unwrap(),
            b"RFB 003.008\n"
        );
        eprintln!(
            "Fixture list, grant, upgrade and RFB banner in {:?}",
            start.elapsed()
        );
        assert!(handshake(request(), true).await.is_err());
        let fresh = api
            .grant(&session, &account.account_id, machine, 1, "view")
            .await
            .unwrap();
        let frame = serde_json::to_vec(&json!({"grant":fresh.as_str()})).unwrap();
        socket
            .write_all(&encode_frame(OP_TEXT, &frame, [1, 2, 3, 4]))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        socket
            .write_all(&encode_frame(OP_BINARY, b"hello", [5, 6, 7, 8]))
            .await
            .unwrap();
        assert_eq!(
            fixture_message(&mut socket, &mut decoder).await.unwrap(),
            b"hello"
        );
        drop(socket);
        assert!(!account.machines[0].can_control);
        assert!(api
            .grant(&session, &account.account_id, machine, 1, "control")
            .await
            .is_err());
        // Transport-only timing ends at the server banner. Actual framebuffer
        // latency and canvas reclamation require the graphical rehearsal.
        let mut times = Vec::with_capacity(30);
        for _ in 0..30 {
            let started = std::time::Instant::now();
            let listed = api.account(&session).await.unwrap();
            let selection = listed.ready(&account.handle(machine, 1)).unwrap();
            let next = api
                .grant(
                    &session,
                    &listed.account_id,
                    &selection.id,
                    selection.generation,
                    "view",
                )
                .await
                .unwrap();
            let mut stream = handshake(
                api.http
                    .get(api.stream().unwrap())
                    .bearer_auth(next.as_str()),
                true,
            )
            .await
            .unwrap();
            assert_eq!(
                fixture_message(&mut stream, &mut Decoder::default())
                    .await
                    .unwrap(),
                b"RFB 003.008\n"
            );
            times.push(started.elapsed().as_micros());
        }
        eprintln!("Fixture reconnects to banner (microseconds): {times:?}");
        let current = api
            .grant(&session, &account.account_id, machine, 1, "view")
            .await
            .unwrap();
        let mut socket = handshake(
            api.http
                .get(api.stream().unwrap())
                .bearer_auth(current.as_str()),
            true,
        )
        .await
        .unwrap();
        let mut decoder = Decoder::default();
        assert_eq!(
            fixture_message(&mut socket, &mut decoder).await.unwrap(),
            b"RFB 003.008\n"
        );
        let start = std::time::Instant::now();
        std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(path.with_file_name("revoke"))
            .unwrap();
        assert!(fixture_message(&mut socket, &mut decoder).await.is_none());
        eprintln!("Fixture access revoked in {:?}", start.elapsed());
        assert!(api
            .grant(&session, &account.account_id, machine, 1, "view")
            .await
            .is_err());
    }
}
