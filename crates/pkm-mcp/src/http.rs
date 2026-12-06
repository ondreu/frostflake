//! Streamable HTTP transport with bearer-token authentication. The same tools
//! as over stdio are served at `/mcp`. TLS is left to a reverse proxy.

use std::{fs, io, net::SocketAddr, path::Path};

use axum::{
    Router,
    body::Body,
    extract::{Request, State},
    http::{HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};

use crate::Server;

/// Reads the token from a private file: owner-only permissions on Unix,
/// at least 32 bytes after trimming the final newline.
pub(crate) fn read_token(path: &Path) -> io::Result<String> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the token file must be a regular file",
        ));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "the token file must not be readable by group or others (chmod 600)",
            ));
        }
    }
    let token = fs::read_to_string(path)?;
    let token = token.trim_end_matches(['\r', '\n']).to_owned();
    if token.len() < 32 || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the token must be at least 32 printable characters without spaces",
        ));
    }
    Ok(token)
}

/// Compares in time independent of where the inputs differ.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut difference = a.len() ^ b.len();
    for (index, byte) in a.iter().enumerate() {
        difference |= usize::from(byte ^ b.get(index).copied().unwrap_or(0));
    }
    difference == 0
}

fn authorized(request: &Request, token: &str) -> bool {
    request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            value
                .strip_prefix("Bearer ")
                .or_else(|| value.strip_prefix("bearer "))
        })
        .is_some_and(|given| constant_time_eq(given.trim().as_bytes(), token.as_bytes()))
}

async fn require_token(State(token): State<String>, request: Request, next: Next) -> Response {
    if authorized(&request, &token) {
        return next.run(request).await;
    }
    let mut response =
        (StatusCode::UNAUTHORIZED, "missing or invalid bearer token").into_response();
    response.headers_mut().insert(
        header::WWW_AUTHENTICATE,
        HeaderValue::from_static("Bearer realm=\"pkm-mcp\""),
    );
    response
}

/// Serves `server` at `http://ADDR/mcp` until Ctrl-C. `allowed_hosts` are
/// the `Host` values accepted (DNS rebinding protection); loopback names are
/// always allowed.
pub(crate) async fn serve(
    server: Server,
    address: SocketAddr,
    token: String,
    allowed_hosts: Vec<String>,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut hosts: Vec<String> = vec!["localhost".into(), "127.0.0.1".into(), "::1".into()];
    hosts.extend(allowed_hosts);
    let config = StreamableHttpServerConfig::default().with_allowed_hosts(hosts.clone());
    let service = StreamableHttpService::new(
        move || Ok(server.clone()),
        LocalSessionManager::default().into(),
        config,
    );
    let app: Router = Router::new()
        .nest_service("/mcp", service)
        .layer(middleware::from_fn_with_state(token, require_token))
        .fallback(|| async { (StatusCode::NOT_FOUND, Body::from("not found")) });
    let listener = tokio::net::TcpListener::bind(address).await?;
    eprintln!(
        "pkm-mcp: serving Streamable HTTP at http://{}/mcp (hosts: {})",
        listener.local_addr()?,
        hosts.join(", ")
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
}
