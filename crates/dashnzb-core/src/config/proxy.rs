use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Default, Deserialize)]
#[serde(default)]
struct ProxyConfigWire {
    named_proxies: BTreeMap<String, String>,
    socks5_url: Option<String>,
    http_proxy: Option<String>,
    https_proxy: Option<String>,
    https_ca_pem: String,
    no_proxy: Vec<String>,
}

/// Proxy settings.
#[derive(Clone, Default, PartialEq, Eq, Serialize)]
pub struct ProxyConfig {
    /// Explicit NNTP endpoints, independent of HTTP routing and no_proxy.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub named_proxies: BTreeMap<String, String>,
    /// Runtime-only dial policy resolved from the global settings.
    #[serde(skip)]
    pub nntp_ipv4_only: bool,
    #[serde(skip)]
    pub article_read_kib: usize,
    #[serde(skip)]
    pub outgoing_nntp_ip: String,
    /// SOCKS5 URL e.g. `socks5://user:pass@127.0.0.1:1080` or `socks5h://...`.
    pub socks5_url: Option<String>,
    /// HTTP/HTTPS forward proxy URL (DashNZB extension).
    pub http_proxy: Option<String>,
    pub https_proxy: Option<String>,
    /// Public trust anchors for outbound HTTPS, independent of proxy routing.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub https_ca_pem: String,
    /// Comma-separated host patterns bypassing proxy.
    pub no_proxy: Vec<String>,
}

impl std::fmt::Debug for ProxyConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProxyConfig")
            .field("has_https_ca", &!self.https_ca_pem.is_empty())
            .field("has_socks5", &self.socks5_url.is_some())
            .field("has_http_proxy", &self.http_proxy.is_some())
            .field("has_https_proxy", &self.https_proxy.is_some())
            .finish_non_exhaustive()
    }
}

fn normalized_url(opt: Option<String>) -> Option<String> {
    opt.and_then(|s| (!s.trim().is_empty()).then(|| s.trim().to_owned()))
}

impl<'de> Deserialize<'de> for ProxyConfig {
    fn deserialize<D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> std::result::Result<Self, D::Error> {
        let raw = ProxyConfigWire::deserialize(deserializer)?;
        // Expired anchors must not prevent a daemon restart.
        super::https_ca_roots(&raw.https_ca_pem).map_err(serde::de::Error::custom)?;
        let (socks5_url, http_proxy, https_proxy) = (
            normalized_url(raw.socks5_url),
            normalized_url(raw.http_proxy),
            normalized_url(raw.https_proxy),
        );
        Ok(Self {
            named_proxies: raw.named_proxies,
            socks5_url,
            http_proxy,
            https_proxy,
            https_ca_pem: raw.https_ca_pem,
            no_proxy: raw.no_proxy,
            ..Self::default()
        })
    }
}

/// Returns `true` if `proxy_url` begins with an `http://` or `https://` scheme prefix (case-insensitive).
pub fn has_http_scheme_prefix(proxy_url: &str) -> bool {
    let b = proxy_url.trim().as_bytes();
    (b.len() >= 7 && b[..7].eq_ignore_ascii_case(b"http://"))
        || (b.len() >= 8 && b[..8].eq_ignore_ascii_case(b"https://"))
}

/// Validate a configured `socks5_url` using `url::Url` across Web API, NNTP dialer, and diagnostics.
pub fn validate_socks5_proxy_url(raw: &str) -> std::result::Result<url::Url, String> {
    let trimmed = raw.trim();
    let Some((raw_scheme, after_scheme)) = trimmed.split_once("://") else {
        return Err("Invalid SOCKS5 proxy URL: missing scheme".into());
    };
    let scheme = raw_scheme.to_ascii_lowercase();
    if !matches!(scheme.as_str(), "socks5" | "socks5h") {
        return Err(format!(
            "Unsupported SOCKS proxy scheme '{scheme}' for NNTP (expected socks5:// or socks5h://)"
        ));
    }
    let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() {
        return Err("Invalid SOCKS5 proxy URL: missing host".into());
    }
    if authority.bytes().filter(|&b| b == b'@').count() > 1 {
        return Err(
            "Invalid SOCKS5 proxy URL: unencoded '@' in credentials (percent-encode as %40)".into(),
        );
    }
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);
    if host_port.is_empty() || host_port.starts_with(':') {
        return Err("Invalid SOCKS5 proxy URL: missing host".into());
    }
    if host_port.ends_with(':') {
        return Err("Invalid SOCKS5 proxy URL: invalid port".into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| "Invalid SOCKS5 proxy URL".to_string())?;
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err("Invalid SOCKS5 proxy URL: missing host".into());
    }
    if parsed.port() == Some(0) {
        return Err("Invalid SOCKS5 proxy URL: invalid port".into());
    }
    if !parsed.path().is_empty() && parsed.path() != "/" {
        return Err("Invalid SOCKS5 proxy URL: unexpected path component".into());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("Invalid SOCKS5 proxy URL: unexpected query or fragment".into());
    }
    Ok(parsed)
}

/// Validate a configured `http_proxy` or `https_proxy` URL using `url::Url`.
pub fn validate_http_proxy_url(raw: &str) -> std::result::Result<url::Url, String> {
    let trimmed = raw.trim();
    if !trimmed.contains("://") {
        return Err("missing scheme".into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!(
            "Unsupported proxy scheme '{}' (expected http:// or https://)",
            parsed.scheme()
        ));
    }
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err("missing host".into());
    }
    if parsed.port() == Some(0) {
        return Err("port cannot be 0".into());
    }
    Ok(parsed)
}

/// Validate an NNTP HTTP CONNECT proxy URL and resolve `(Url, host, port)`.
pub fn validate_nntp_http_connect_proxy_url(
    raw: &str,
) -> std::result::Result<(url::Url, String, u16), String> {
    let parsed = validate_http_proxy_url(raw)?;
    let host = parsed
        .host_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "missing host".to_string())?
        .to_string();
    let port = parsed.port_or_known_default().unwrap_or(80);
    if port == 0 {
        return Err("port cannot be 0".into());
    }
    Ok((parsed, host, port))
}

impl ProxyConfig {
    pub fn global_endpoint(&self) -> Option<&str> {
        self.socks5_url
            .as_deref()
            .or(self.http_proxy.as_deref())
            .or(self.https_proxy.as_deref())
    }

    fn named_endpoint(raw: &str) -> Option<url::Url> {
        if raw.len() > 4096 || raw.contains(super::SECRET_MASK) || raw.chars().any(char::is_control)
        {
            return None;
        }
        let url = validate_socks5_proxy_url(raw)
            .or_else(|_| validate_nntp_http_connect_proxy_url(raw).map(|(url, _, _)| url))
            .ok()?;
        (matches!(url.path(), "" | "/") && url.query().is_none() && url.fragment().is_none())
            .then_some(url)
    }

    pub fn valid_named_endpoint(raw: &str) -> bool {
        Self::named_endpoint(raw).is_some()
    }

    fn socket_policy(&self) -> Self {
        Self {
            nntp_ipv4_only: self.nntp_ipv4_only,
            article_read_kib: self.article_read_kib,
            outgoing_nntp_ip: self.outgoing_nntp_ip.clone(),
            ..Self::default()
        }
    }

    fn named_route(&self, name: &str) -> Option<Self> {
        let raw = self.named_proxies.get(name)?;
        let parsed = Self::named_endpoint(raw)?;
        let mut route = self.socket_policy();
        if matches!(parsed.scheme(), "http" | "https") {
            route.http_proxy = Some(raw.clone());
            route.https_ca_pem.clone_from(&self.https_ca_pem);
        } else {
            route.socks5_url = Some(raw.clone());
        }
        Some(route)
    }

    /// Return an explicit override, or None to inherit the global route.
    pub fn nntp_override(
        &self,
        server: &super::ServerConfig,
    ) -> Result<Option<Self>, &'static str> {
        if !server.use_proxy {
            Ok(Some(self.socket_policy()))
        } else if server.proxy_name.is_empty() {
            Ok(None)
        } else {
            self.named_route(&server.proxy_name)
                .map(Some)
                .ok_or("Missing or invalid named NNTP proxy")
        }
    }

    /// Bypass both configured and environment proxies without changing TLS trust.
    pub fn direct_http(&self) -> Self {
        Self {
            https_ca_pem: self.https_ca_pem.clone(),
            no_proxy: vec!["*".into()],
            ..Self::default()
        }
    }

    pub fn nntp_http_connect_proxy(&self) -> Option<&str> {
        self.socks5_url
            .as_deref()
            .filter(|s| has_http_scheme_prefix(s))
            .or(self.http_proxy.as_deref())
            .or(self.https_proxy.as_deref())
    }

    /// Indexers have their own opt-out. Bypass rules apply to other HTTP traffic.
    pub fn for_indexer(&self, use_proxy: bool) -> std::borrow::Cow<'_, Self> {
        if !use_proxy {
            return std::borrow::Cow::Owned(self.direct_http());
        }
        if self.global_endpoint().is_some()
            && (!self.no_proxy.is_empty() || self.https_proxy.is_some())
        {
            let mut route = self.clone();
            route.no_proxy.clear();
            // The global endpoint applies to both schemes, including redirects.
            if route.http_proxy.is_none() {
                route.http_proxy = route.https_proxy.take();
            } else {
                route.https_proxy = None;
            }
            return std::borrow::Cow::Owned(route);
        }
        std::borrow::Cow::Borrowed(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn named_nntp_proxy_survives_toml_and_overrides_global_settings() {
        let mut cfg = ProxyConfig {
            http_proxy: Some("http://localhost:8899".into()),
            no_proxy: vec!["*".into()],
            ..Default::default()
        };
        let url = "socks5h://u:pass@localhost:1080";
        cfg.named_proxies.insert("test".into(), url.into());
        let restored: ProxyConfig = toml::from_str(&toml::to_string(&cfg).unwrap()).unwrap();
        assert_eq!(cfg, restored);
        let mut server = crate::config::ServerConfig::default();
        assert!(restored.nntp_override(&server).unwrap().is_none());
        server.proxy_name = "test".into();
        let route = restored.nntp_override(&server).unwrap().unwrap();
        assert_eq!(route.socks5_url.as_deref(), Some(url));
        assert!(route.http_proxy.is_none() && route.no_proxy.is_empty());
        assert!(!ProxyConfig::valid_named_endpoint(
            "http://localhost:8080/?secret=test"
        ));
        assert!(ProxyConfig::valid_named_endpoint("https://localhost:8080"));
    }

    #[test]
    fn proxy_routing_prioritizes_endpoint_settings() {
        let proxy: ProxyConfig = toml::from_str(
            r#"
            http_proxy = "https://proxy.example"
            nntp_over_http_connect = false
            no_proxy = ["*"]
            socks5_url = "   "
            https_proxy = ""
        "#,
        )
        .unwrap();
        assert!(proxy.socks5_url.is_none() && proxy.https_proxy.is_none());
        assert_eq!(
            proxy.nntp_http_connect_proxy(),
            Some("https://proxy.example")
        );
        assert!(proxy.for_indexer(true).no_proxy.is_empty());
        assert!(proxy.for_indexer(false).global_endpoint().is_none());
        assert_eq!(proxy.no_proxy, ["*"]);
        let https_only = ProxyConfig {
            https_proxy: Some("https://proxy.example".into()),
            ..Default::default()
        };
        assert_eq!(
            https_only.for_indexer(true).http_proxy.as_deref(),
            Some("https://proxy.example")
        );
        assert!(!toml::to_string(&proxy)
            .unwrap()
            .contains("nntp_over_http_connect"));
    }
}
