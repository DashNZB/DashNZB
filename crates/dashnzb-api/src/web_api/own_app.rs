//! Requests to another program that the user runs, at an address the user entered.

use axum::http::StatusCode;
use dashnzb_core::config::ProxyConfig;
use dashnzb_engine::http_client::{build_http_client_for_own_app, read_bounded_response_bytes};
use dashnzb_engine::http_redirect::{is_local_or_lan_host, validate_credentialed_http_scheme};
use reqwest::{Method, RequestBuilder};
use serde_json::{json, Value};
use url::Url;

const REQUEST_TIMEOUT_SECS: u64 = 30;

pub(super) type Failure = (StatusCode, Value);

/// Always HTTP 400: a 401 would sign the user out of DashNZB, and reverse proxies replace
/// the body of a 502.
pub(super) fn failure(message: impl Into<String>) -> Failure {
    (
        StatusCode::BAD_REQUEST,
        json!({ "status": false, "error": message.into() }),
    )
}

pub(super) fn failure_message(failure: &Failure) -> &str {
    failure.1["error"].as_str().unwrap_or_default()
}

pub(super) struct OwnApp {
    name: &'static str,
    client: reqwest::Client,
    address: Url,
}

pub(super) struct Answer {
    pub(super) status: StatusCode,
    pub(super) body: Vec<u8>,
    /// Where a redirect leads to. It is not followed.
    pub(super) redirect: Option<Url>,
}

impl OwnApp {
    pub(super) fn new(
        proxy: &ProxyConfig,
        name: &'static str,
        default_port: u16,
        address: &str,
        trust_certificate: bool,
    ) -> Result<Self, Failure> {
        if address.is_empty() {
            return Err(failure(format!("Enter the address of {name}")));
        }
        let address = parse_address(address, default_port).ok_or_else(|| {
            failure(format!(
                "Invalid address. Example: http://192.168.1.10:{default_port}"
            ))
        })?;
        check_scheme(&address)?;
        let client =
            build_http_client_for_own_app(proxy, &address, REQUEST_TIMEOUT_SECS, trust_certificate)
                .map_err(|e| failure(e.to_string()))?;
        Ok(Self {
            name,
            client,
            address,
        })
    }

    /// Where the API may be: below the entered path, below a parent of it when the address was
    /// copied from a page, and below the path that the program uses by default.
    pub(super) fn endpoints(&self, endpoint: &str, usual_base: Option<&str>) -> Vec<Url> {
        endpoints(&self.address, endpoint, usual_base)
    }

    pub(super) fn request(&self, method: Method, url: &Url) -> RequestBuilder {
        self.client.request(method, url.clone())
    }

    pub(super) async fn send(
        &self,
        request: RequestBuilder,
        max_bytes: usize,
    ) -> Result<Answer, Failure> {
        let origin = self.origin();
        let mut response = request.send().await.map_err(|e| {
            let e = e.without_url();
            tracing::warn!(component = "own_app", app = self.name, %origin, error = ?e, "request failed");
            if is_certificate_error(&e) {
                let mut refusal = failure(format!("The certificate of {origin} is not trusted"));
                // The Web UI offers to trust it. Elsewhere that has no effect.
                refusal.1["can_trust_certificate"] = is_local_or_lan_host(&self.address).into();
                refusal
            } else {
                failure(format!(
                    "No answer from {origin}. Check the address and that {} is running",
                    self.name
                ))
            }
        })?;
        let redirect = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|location| response.url().join(location.to_str().ok()?).ok());
        let status = response.status();
        let body = read_bounded_response_bytes(&mut response, max_bytes, &origin, &origin)
            .await
            .map_err(|_| self.unreadable())?;
        Ok(Answer {
            status,
            body,
            redirect,
        })
    }

    pub(super) fn json(&self, answer: &Answer) -> Result<Value, Failure> {
        if !answer.status.is_success() {
            return Err(failure(format!(
                "{} answered with HTTP status {}",
                self.name,
                answer.status.as_u16()
            )));
        }
        serde_json::from_slice(&answer.body).map_err(|_| self.unreadable())
    }

    pub(super) fn unreadable(&self) -> Failure {
        failure(format!("Cannot read the answer of {}", self.name))
    }

    /// No endpoint answered as the program does. `redirects` is where they led to.
    pub(super) fn not_found(&self, redirects: &[Url]) -> Failure {
        let origin = self.origin();
        let elsewhere = redirects.iter().find(|target| {
            matches!(target.scheme(), "http" | "https") && target.origin() != self.address.origin()
        });
        failure(match elsewhere {
            Some(target) => {
                let target = target.origin().ascii_serialization();
                format!("{origin} redirects to {target}. Enter that address instead")
            }
            None => format!("{} was not found at {origin}", self.name),
        })
    }

    fn origin(&self) -> String {
        self.address.origin().ascii_serialization()
    }
}

fn is_certificate_error(error: &reqwest::Error) -> bool {
    let mut source = std::error::Error::source(error);
    while let Some(e) = source {
        if e.to_string().contains("invalid peer certificate") {
            return true;
        }
        source = e.source();
    }
    false
}

/// API keys go to a remote host only over HTTPS.
pub(super) fn check_scheme(address: &Url) -> Result<(), Failure> {
    validate_credentialed_http_scheme(address, true).map_err(|_| {
        failure(format!(
            "Refusing to send API credentials over insecure HTTP to remote host '{}'; use HTTPS",
            address.host_str().unwrap_or_default()
        ))
    })
}

/// The address with what people leave out filled in, and without what they copy too much.
pub(super) fn parse_address(raw: &str, default_port: u16) -> Option<Url> {
    let mut url = if raw.contains("://") {
        Url::parse(raw).ok()?
    } else {
        let mut url = Url::parse(&format!("http://{raw}")).ok()?;
        if is_local_or_lan_host(&url) {
            let authority = raw.split(['/', '?', '#']).next().unwrap_or(raw);
            let has_port = authority
                .rsplit_once(':')
                .is_some_and(|(_, port)| port.parse::<u16>().is_ok());
            if !has_port {
                url.set_port(Some(default_port)).ok()?;
            }
            url
        } else {
            Url::parse(&format!("https://{raw}")).ok()?
        }
    };
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
        return None;
    }
    url.set_username("").ok()?;
    url.set_password(None).ok()?;
    url.set_query(None);
    url.set_fragment(None);
    Some(url)
}

fn endpoints(address: &Url, endpoint: &str, usual_base: Option<&str>) -> Vec<Url> {
    let path = address.path().trim_end_matches('/');
    let path = path.strip_suffix(&format!("/{endpoint}")).unwrap_or(path);
    let mut segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    segments.truncate(5);
    let mut bases: Vec<String> = (0..=segments.len())
        .rev()
        .map(|n| segments[..n].iter().map(|s| format!("/{s}")).collect())
        .collect();
    if let Some(usual) = usual_base.filter(|usual| !bases.iter().any(|base| base == usual)) {
        bases.push(usual.into());
    }
    bases
        .into_iter()
        .map(|base| {
            let mut url = address.clone();
            url.set_path(&format!("{base}/{endpoint}"));
            url
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_get_the_usual_port_and_scheme() {
        let address = |raw| parse_address(raw, 8080).map(|url| url.to_string());
        for (raw, expected) in [
            ("192.168.1.10", "http://192.168.1.10:8080/"),
            ("nas", "http://nas:8080/"),
            ("nas:80", "http://nas/"),
            ("http://nas", "http://nas/"),
            ("[fd00::1]", "http://[fd00::1]:8080/"),
            ("[fd00::1]:81", "http://[fd00::1]:81/"),
            ("sab.example.com", "https://sab.example.com/"),
            (
                "host.docker.internal:8085",
                "http://host.docker.internal:8085/",
            ),
            (
                "https://me:pw@nas:9090/sabnzbd/?a=1#x",
                "https://nas:9090/sabnzbd/",
            ),
        ] {
            assert_eq!(address(raw).as_deref(), Some(expected), "{raw}");
        }
        for bad in ["ftp://nas", "http://", "a b", "file:///etc/passwd"] {
            assert_eq!(address(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_api_is_looked_for_from_the_entered_path_up() {
        let paths = |raw: &str, endpoint: &str, usual_base| {
            endpoints(&Url::parse(raw).unwrap(), endpoint, usual_base)
                .iter()
                .map(|url| url.path().to_owned())
                .collect::<Vec<_>>()
        };
        let sabnzbd = Some("/sabnzbd");
        assert_eq!(
            paths("http://nas", "api", sabnzbd),
            ["/api", "/sabnzbd/api"]
        );
        assert_eq!(
            paths("http://nas/sabnzbd/config/general/", "api", sabnzbd),
            [
                "/sabnzbd/config/general/api",
                "/sabnzbd/config/api",
                "/sabnzbd/api",
                "/api"
            ]
        );
        assert_eq!(
            paths("http://nas/get/jsonrpc", "jsonrpc", None),
            ["/get/jsonrpc", "/jsonrpc"]
        );
        assert_eq!(
            paths("http://nas/tv/api/v3/", "api/v3", None),
            ["/tv/api/v3", "/api/v3"]
        );
    }
}
