//! Streamable HTTP transport with bearer-token authentication. The same tools
//! as over stdio are served at `/mcp`. TLS is left to a reverse proxy.
//!
//! Each token belongs to one client with its own server: its own folder
//! scopes, write permission, and audit client id. The client is derived from
//! the token alone, never from a header the client sends, and a session id
//! issued to one token is unknown to the others.

use std::{convert::Infallible, fs, io, net::SocketAddr, path::Path, sync::Arc};

use axum::{
    Router,
    body::Body,
    extract::{Request, State},
    http::{HeaderValue, StatusCode, header, uri::Authority},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::any,
};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tower_service::Service;

use crate::Server;

/// SHA-256 of a bearer token.
pub(crate) type TokenDigest = [u8; 32];

pub(crate) fn digest(token: &str) -> TokenDigest {
    Sha256::digest(token.as_bytes()).into()
}

/// One authenticated client and the server its requests reach.
pub(crate) struct Client {
    pub(crate) id: String,
    pub(crate) token: TokenDigest,
    pub(crate) server: Server,
}

/// Reads a private file: a regular file with owner-only permissions on Unix.
fn read_private(path: &Path, what: &str) -> io::Result<String> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("the {what} must be a regular file"),
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("the {what} must not be readable by group or others (chmod 600)"),
            ));
        }
    }
    fs::read_to_string(path)
}

/// Reads the token from a private file: at least 32 printable characters
/// after trimming the final newline.
pub(crate) fn read_token(path: &Path) -> io::Result<String> {
    let token = read_private(path, "token file")?;
    let token = token.trim_end_matches(['\r', '\n']).to_owned();
    if token.len() < 32 || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the token must be at least 32 printable characters without spaces",
        ));
    }
    Ok(token)
}

/// One client in the `PKM_MCP_CLIENTS` file. The file holds token digests,
/// not tokens: `printf %s "$TOKEN" | sha256sum`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ClientConfig {
    pub(crate) id: String,
    pub(crate) token_sha256: String,
    #[serde(default)]
    pub(crate) read_scope: Vec<String>,
    #[serde(default)]
    pub(crate) write_scope: Vec<String>,
    #[serde(default)]
    pub(crate) allow_write: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClientsFile {
    clients: Vec<ClientConfig>,
}

fn invalid(message: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

fn parse_digest(hex: &str) -> Option<TokenDigest> {
    if hex.len() != 64 || !hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    let mut digest = [0; 32];
    for (index, byte) in digest.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).ok()?;
    }
    Some(digest)
}

/// Reads and validates the private clients file: unique ids of 1 to 64
/// letters, digits, `.`, `_`, or `-`, and unique lowercase SHA-256 digests.
pub(crate) fn read_clients(path: &Path) -> io::Result<Vec<(ClientConfig, TokenDigest)>> {
    let text = read_private(path, "clients file")?;
    let file: ClientsFile = serde_json::from_str(&text)
        .map_err(|error| invalid(format!("invalid clients file: {error}")))?;
    if file.clients.is_empty() {
        return Err(invalid("the clients file lists no clients".into()));
    }
    let mut clients: Vec<(ClientConfig, TokenDigest)> = Vec::new();
    for client in file.clients {
        let valid_id = (1..=64).contains(&client.id.len())
            && client
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
        if !valid_id {
            return Err(invalid(format!("invalid client id {:?}", client.id)));
        }
        let digest = parse_digest(&client.token_sha256).ok_or_else(|| {
            invalid(format!(
                "client {}: token_sha256 must be 64 lowercase hex digits",
                client.id
            ))
        })?;
        if clients.iter().any(|(other, _)| other.id == client.id) {
            return Err(invalid(format!("duplicate client id {}", client.id)));
        }
        if clients.iter().any(|(_, other)| *other == digest) {
            return Err(invalid(format!("client {}: duplicate token", client.id)));
        }
        clients.push((client, digest));
    }
    Ok(clients)
}

/// Compares in time independent of where the inputs differ.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut difference = a.len() ^ b.len();
    for (index, byte) in a.iter().enumerate() {
        difference |= usize::from(byte ^ b.get(index).copied().unwrap_or(0));
    }
    difference == 0
}

/// The index of the client whose token the request carries. Every client is
/// compared, so the time does not depend on which one matches.
fn client_for(request: &Request, tokens: &[TokenDigest]) -> Option<usize> {
    let given = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            value
                .strip_prefix("Bearer ")
                .or_else(|| value.strip_prefix("bearer "))
        })
        .map(|given| digest(given.trim()))?;
    let mut found = None;
    for (index, token) in tokens.iter().enumerate() {
        if constant_time_eq(&given, token) {
            found = Some(index);
        }
    }
    found
}

/// Accepted `Host` values: a name alone accepts any port, `name:port` only
/// that port. Names compare case-insensitively, IPv6 without brackets.
#[derive(Clone)]
struct AllowedHosts(Arc<Vec<(String, Option<u16>)>>);

fn split_authority(value: &str) -> Option<(String, Option<u16>)> {
    let authority: Authority = value.trim().parse().ok()?;
    let host = authority
        .host()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    Some((host, authority.port_u16()))
}

impl AllowedHosts {
    fn new(hosts: &[String]) -> Self {
        Self(Arc::new(
            hosts
                .iter()
                .map(|host| {
                    // A bare IPv6 address such as `::1` is not an authority.
                    split_authority(host).unwrap_or_else(|| {
                        (host.trim_matches(['[', ']']).to_ascii_lowercase(), None)
                    })
                })
                .collect(),
        ))
    }

    fn allows(&self, request: &Request) -> bool {
        let Some((host, port)) = request
            .headers()
            .get(header::HOST)
            .and_then(|value| value.to_str().ok())
            .and_then(split_authority)
        else {
            return false;
        };
        self.0.iter().any(|(allowed, allowed_port)| {
            *allowed == host && allowed_port.is_none_or(|allowed| Some(allowed) == port)
        })
    }
}

/// Rejects an unknown `Host` with 421 before authentication (DNS rebinding
/// protection), and asks proxies not to buffer event streams.
async fn check_host(State(hosts): State<AllowedHosts>, request: Request, next: Next) -> Response {
    if !hosts.allows(&request) {
        return (StatusCode::MISDIRECTED_REQUEST, "unknown host").into_response();
    }
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        header::HeaderName::from_static("x-accel-buffering"),
        HeaderValue::from_static("no"),
    );
    response
}

type McpService = StreamableHttpService<Server, LocalSessionManager>;

#[derive(Clone)]
struct Clients {
    tokens: Arc<Vec<TokenDigest>>,
    services: Arc<Vec<McpService>>,
}

async fn dispatch(State(clients): State<Clients>, request: Request) -> Response {
    let Some(index) = client_for(&request, &clients.tokens) else {
        let mut response =
            (StatusCode::UNAUTHORIZED, "missing or invalid bearer token").into_response();
        response.headers_mut().insert(
            header::WWW_AUTHENTICATE,
            HeaderValue::from_static("Bearer realm=\"pkm-mcp\""),
        );
        return response;
    };
    let mut service = clients.services[index].clone();
    let response: Result<_, Infallible> = service.call(request).await;
    match response {
        Ok(response) => response.map(Body::new),
        Err(never) => match never {},
    }
}

/// Serves each client at `http://ADDR/mcp` until Ctrl-C. `allowed_hosts` are
/// the `Host` values accepted besides loopback names; `allowed_origins` the
/// browser origins accepted (none by default, so any request carrying an
/// `Origin` header is refused).
pub(crate) async fn serve(
    clients: Vec<Client>,
    address: SocketAddr,
    allowed_hosts: Vec<String>,
    allowed_origins: Vec<String>,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut hosts: Vec<String> = vec!["localhost".into(), "127.0.0.1".into(), "::1".into()];
    hosts.extend(allowed_hosts);
    let mut config = StreamableHttpServerConfig::default()
        .with_allowed_hosts(hosts.clone())
        .with_max_request_body_bytes(1024 * 1024);
    config = if allowed_origins.is_empty() {
        config.enforce_origin_validation()
    } else {
        config.with_allowed_origins(allowed_origins)
    };
    let mut tokens = Vec::new();
    let mut services = Vec::new();
    let mut ids = Vec::new();
    for client in clients {
        let server = client.server;
        tokens.push(client.token);
        ids.push(client.id);
        services.push(StreamableHttpService::new(
            move || Ok(server.clone()),
            LocalSessionManager::default().into(),
            config.clone(),
        ));
    }
    let clients = Clients {
        tokens: Arc::new(tokens),
        services: Arc::new(services),
    };
    let app: Router = Router::new()
        .route("/mcp", any(dispatch))
        .with_state(clients)
        .fallback(|| async { (StatusCode::NOT_FOUND, Body::from("not found")) })
        .layer(middleware::from_fn_with_state(
            AllowedHosts::new(&hosts),
            check_host,
        ));
    let listener = tokio::net::TcpListener::bind(address).await?;
    eprintln!(
        "pkm-mcp: serving Streamable HTTP at http://{}/mcp (hosts: {}; clients: {})",
        listener.local_addr()?,
        hosts.join(", "),
        ids.join(", ")
    );
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_compare_exactly() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
        assert!(!constant_time_eq(b"", b"a"));
    }

    #[test]
    fn token_files_must_be_private_and_long() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("token");
        fs::write(&path, format!("{}\n", "a".repeat(40))).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            assert!(read_token(&path).is_err());
            fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert_eq!(read_token(&path).unwrap(), "a".repeat(40));
        fs::write(&path, "short").unwrap();
        assert!(read_token(&path).is_err());
    }

    #[test]
    fn clients_files_are_validated() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clients.json");
        let hash = |token: &str| {
            digest(token)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        };
        let write = |text: String| {
            fs::write(&path, text).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
            }
        };
        write(format!(
            r#"{{"clients": [
                {{"id": "hermes", "token_sha256": "{}", "read_scope": ["Projects"],
                  "write_scope": ["Projects/Alpha"], "allow_write": true}},
                {{"id": "reader", "token_sha256": "{}"}}]}}"#,
            hash("first"),
            hash("second")
        ));
        let clients = read_clients(&path).unwrap();
        assert_eq!(clients[0].1, digest("first"));
        assert_eq!(clients[0].0.write_scope, ["Projects/Alpha"]);
        assert!(!clients[1].0.allow_write && clients[1].0.read_scope.is_empty());

        for bad in [
            format!(
                r#"{{"clients": [{{"id": "a b", "token_sha256": "{}"}}]}}"#,
                hash("x")
            ),
            format!(
                r#"{{"clients": [{{"id": "a", "token_sha256": "{}"}}]}}"#,
                "AB".repeat(32)
            ),
            format!(
                r#"{{"clients": [{{"id": "a", "token_sha256": "{0}"}}, {{"id": "b", "token_sha256": "{0}"}}]}}"#,
                hash("x")
            ),
            format!(
                r#"{{"clients": [{{"id": "a", "token_sha256": "{}", "token": "x"}}]}}"#,
                hash("x")
            ),
            r#"{"clients": []}"#.to_owned(),
        ] {
            write(bad.clone());
            assert!(read_clients(&path).is_err(), "{bad}");
        }
    }

    #[test]
    fn hosts_match_by_name_and_optional_port() {
        let hosts = AllowedHosts::new(&["localhost".into(), "pkm.example.internal:443".into()]);
        let request = |host: &str| {
            Request::builder()
                .header(header::HOST, host)
                .body(Body::empty())
                .unwrap()
        };
        assert!(hosts.allows(&request("localhost:8765")));
        assert!(hosts.allows(&request("LOCALHOST")));
        assert!(hosts.allows(&request("pkm.example.internal:443")));
        assert!(!hosts.allows(&request("pkm.example.internal:8443")));
        assert!(!hosts.allows(&request("attacker.example")));
        assert!(!hosts.allows(&Request::new(Body::empty())));
        let loopback = AllowedHosts::new(&["::1".into()]);
        assert!(loopback.allows(&request("[::1]:8765")));
    }
}
