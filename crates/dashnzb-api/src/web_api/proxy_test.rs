use std::{error::Error, io::ErrorKind, time::Duration};

use dashnzb_engine::http_client::ProxyRouteExplanation;
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Failure {
    Timeout,
    ProxyRefused,
    ProxyUnavailable,
    ProxyAuth,
    AuthMethod,
    TargetUnreachable,
    TargetRefused,
    Dns,
    Tls,
    Handshake,
    HttpStatus,
    Connection,
}

impl Failure {
    fn message(self) -> &'static str {
        match self {
            Self::Timeout => "Connection test timed out.",
            Self::ProxyRefused => "Proxy refused the connection. Check the address and port.",
            Self::ProxyUnavailable => "Cannot reach the proxy server.",
            Self::ProxyAuth => "Proxy authentication failed. Check the username and password.",
            Self::AuthMethod => {
                "Proxy rejected the authentication method. Check whether credentials are required."
            }
            Self::TargetUnreachable => "Could not reach the target through the proxy.",
            Self::TargetRefused => "The target refused the proxy connection.",
            Self::Dns => "DNS lookup failed",
            Self::Tls => "TLS handshake failed. Check the certificate and protocol.",
            Self::Handshake => "Proxy handshake failed. Check the proxy protocol.",
            Self::HttpStatus => "The test request returned an HTTP error.",
            Self::Connection => "Connection test failed.",
        }
    }

    pub(super) fn response(
        self,
        route: &ProxyRouteExplanation,
        elapsed: Duration,
        status: Option<u16>,
    ) -> Value {
        json!({
            "status": false, "error_code": self, "error": self.message(),
            "route": route, "http_status": status, "latency_ms": elapsed.as_millis() as u64,
        })
    }

    pub(super) fn http(status: u16, proxied: bool) -> Self {
        match status {
            407 if proxied => Self::ProxyAuth,
            _ => Self::HttpStatus,
        }
    }

    pub(super) async fn request(
        err: &reqwest::Error,
        route: &ProxyRouteExplanation,
        socks: Option<&str>,
    ) -> Self {
        if err.is_timeout() {
            return Self::Timeout;
        }
        let mut cause = err.source();
        while let Some(e) = cause {
            if let Some(io) = e.downcast_ref::<std::io::Error>() {
                match io.kind() {
                    ErrorKind::TimedOut => return Self::Timeout,
                    ErrorKind::ConnectionRefused if route.proxy_url.is_some() => {
                        return Self::ProxyRefused
                    }
                    _ => {}
                }
                if io
                    .get_ref()
                    .is_some_and(|inner| inner.is::<rustls::Error>())
                {
                    return Self::Tls;
                }
            }
            if e.is::<rustls::Error>() {
                return Self::Tls;
            }
            // hyper-util's tunnel and SOCKS error types are private. Match only
            // their fixed protocol messages; never send the error chain to the UI.
            match e.to_string().as_str() {
                "dns error" | "error resolving for socks proxy" => return Self::Dns,
                "tunnel error: proxy authorization required"
                | "SOCKS error: credentials not accepted" => return Self::ProxyAuth,
                "SOCKS error: server does not support user/pass authentication"
                | "SOCKS error: server implements authentication incorrectly" => {
                    return Self::AuthMethod
                }
                "SOCKS error: connection refused" => return Self::TargetRefused,
                "tunnel error: unsuccessful"
                | "SOCKS error: general server failure"
                | "SOCKS error: connection not allowed"
                | "SOCKS error: network unreachable"
                | "SOCKS error: host unreachable"
                | "SOCKS error: ttl expired" => return Self::TargetUnreachable,
                "SOCKS error: failed to create underlying connection" => {
                    return diagnose_socket(socks).await
                }
                "tunnel error: failed to create underlying connection" => {}
                msg if msg.starts_with("SOCKS error: ") || msg.starts_with("tunnel error: ") => {
                    return Self::Handshake
                }
                _ => {}
            }
            cause = e.source();
        }
        Self::Connection
    }
}

// hyper-util drops the source of SOCKS transport errors. Only in this case
// recheck the configured proxy socket, without sending credentials or data.
async fn diagnose_socket(socks: Option<&str>) -> Failure {
    let Some(url) = socks.and_then(|s| url::Url::parse(s).ok()) else {
        return Failure::ProxyUnavailable;
    };
    let Some(host) = url.host_str() else {
        return Failure::ProxyUnavailable;
    };
    let addr = (host.trim_matches(['[', ']']), url.port().unwrap_or(1080));
    let test = async {
        let addresses = tokio::net::lookup_host(addr)
            .await
            .map_err(|_| Failure::Dns)?
            .collect::<Vec<_>>();
        tokio::net::TcpStream::connect(&addresses[..])
            .await
            .map_err(|e| match e.kind() {
                ErrorKind::ConnectionRefused => Failure::ProxyRefused,
                ErrorKind::TimedOut => Failure::Timeout,
                _ => Failure::ProxyUnavailable,
            })
    };
    match tokio::time::timeout(Duration::from_secs(2), test).await {
        Err(_) => Failure::Timeout,
        Ok(Err(failure)) => failure,
        Ok(Ok(_)) => Failure::ProxyUnavailable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::web_api::handle_proxy_test;
    use dashnzb_core::config::Config;
    use dashnzb_engine::engine::NzbEngine;
    use std::collections::HashMap;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    async fn check(engine: &NzbEngine, endpoint: String, expected: &str) {
        let params = HashMap::from([
            ("global_proxy".to_string(), endpoint),
            (
                "target_url".to_string(),
                "https://example.invalid/".to_string(),
            ),
        ]);
        let (_, body) = handle_proxy_test(engine, &params).await;
        assert!(!body.to_string().contains("secret"));
        assert_eq!(body["error_code"], expected, "{body}");
    }

    #[tokio::test]
    async fn proxy_socket_and_tunnel_failures_are_distinct() {
        let dir = tempfile::tempdir().unwrap();
        let engine = NzbEngine::new(Config::with_base_dir(dir.path())).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        for (code, expected) in [(407, "proxy_auth"), (502, "target_unreachable")] {
            let respond = async {
                let mut stream = BufReader::new(listener.accept().await.unwrap().0);
                let mut line = String::new();
                stream.read_line(&mut line).await.unwrap();
                assert!(line.starts_with("CONNECT example.invalid:443 "));
                while line != "\r\n" {
                    line.clear();
                    assert!(stream.read_line(&mut line).await.unwrap() > 0);
                }
                stream
                    .get_mut()
                    .write_all(format!("HTTP/1.1 {code} Test\r\n\r\n").as_bytes())
                    .await
                    .unwrap();
            };
            tokio::join!(
                respond,
                check(&engine, format!("http://user:secret@{addr}"), expected)
            );
        }
        for (method, reply, expected) in [
            (2, 1, "proxy_auth"),
            (255, 0, "auth_method"),
            (0, 4, "target_unreachable"),
            (0, 5, "target_refused"),
        ] {
            let respond = async {
                let mut s = listener.accept().await.unwrap().0;
                let mut greeting = [0; 3];
                s.read_exact(&mut greeting).await.unwrap();
                s.write_all(&[5, method]).await.unwrap();
                if method == 2 {
                    let mut auth = [0; 13];
                    s.read_exact(&mut auth).await.unwrap();
                    s.write_all(&[1, reply]).await.unwrap();
                } else if method == 0 {
                    let mut connect = [0; 5];
                    s.read_exact(&mut connect).await.unwrap();
                    let mut rest = vec![0; connect[4] as usize + 2];
                    s.read_exact(&mut rest).await.unwrap();
                    s.write_all(&[5, reply, 0, 1, 0, 0, 0, 0, 0, 0])
                        .await
                        .unwrap();
                }
            };
            let auth = if method == 2 { "user:secret@" } else { "" };
            tokio::join!(
                respond,
                check(&engine, format!("socks5h://{auth}{addr}"), expected)
            );
        }
        drop(listener);
        for scheme in ["http", "socks5h"] {
            check(&engine, format!("{scheme}://{addr}"), "proxy_refused").await;
        }
    }

    #[tokio::test]
    async fn stalled_proxy_times_out() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut proxy = dashnzb_core::config::ProxyConfig::default();
        super::super::set_global_endpoint(
            &mut proxy,
            &format!("http://{}", listener.local_addr().unwrap()),
        )
        .unwrap();
        let target = "https://example.invalid/";
        let route = dashnzb_engine::http_client::explain_http_proxy_route(&proxy, target);
        let client =
            dashnzb_engine::http_client::build_http_client_no_redirect(&proxy, target, 1).unwrap();
        let err = client.get(target).send().await.unwrap_err();
        assert!(matches!(
            Failure::request(&err, &route, None).await,
            Failure::Timeout
        ));
    }
}
