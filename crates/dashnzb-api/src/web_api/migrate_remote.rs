//! Reads settings and history from a running SABnzbd or NZBGet.

use super::helpers::parse_bool_param;
use axum::http::StatusCode;
use dashnzb_core::config::ProxyConfig;
use dashnzb_core::migrate::{nzbget_history_record, sabnzbd_history_record};
use dashnzb_core::state::HistoryRecord;
use dashnzb_engine::engine::NzbEngine;
use dashnzb_engine::http_client::{build_http_client_for_own_app, read_bounded_response_bytes};
use dashnzb_engine::http_redirect::{is_local_or_lan_host, validate_credentialed_http_scheme};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use url::Url;

const REQUEST_TIMEOUT_SECS: u64 = 30;
const MAX_SMALL_BYTES: usize = 1024 * 1024;
const MAX_CONFIG_BYTES: usize = 8 * 1024 * 1024;
const MAX_HISTORY_BYTES: usize = 64 * 1024 * 1024;
const HISTORY_PAGE: usize = 200;
/// For the history and the archive each. It ends the paging when the other side never does.
const MAX_HISTORY_ITEMS: usize = 100_000;

pub(super) type Failure = (StatusCode, Value);

/// Always HTTP 400: a 401 would sign the user out of DashNZB, and reverse proxies replace
/// the body of a 502.
fn failure(message: impl Into<String>) -> Failure {
    (
        StatusCode::BAD_REQUEST,
        json!({ "status": false, "error": message.into() }),
    )
}

pub(super) fn failure_message(failure: &Failure) -> &str {
    failure.1["error"].as_str().unwrap_or_default()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum App {
    Sabnzbd,
    Nzbget,
}

impl App {
    fn name(self) -> &'static str {
        match self {
            Self::Sabnzbd => "SABnzbd",
            Self::Nzbget => "NZBGet",
        }
    }

    fn default_port(self) -> u16 {
        match self {
            Self::Sabnzbd => 8080,
            Self::Nzbget => 6789,
        }
    }

    fn endpoint(self) -> &'static str {
        match self {
            Self::Sabnzbd => "api",
            Self::Nzbget => "jsonrpc",
        }
    }
}

pub(super) enum RemoteSettings {
    /// The `config` object of SABnzbd.
    Sabnzbd(Value),
    /// The options of NZBGet as `nzbget.conf` text.
    Nzbget(String),
}

/// What the program has besides its settings.
pub(super) struct RemoteJobs {
    pub(super) queued: usize,
    pub(super) history: usize,
}

pub(super) struct RemoteApp {
    app: App,
    client: reqwest::Client,
    endpoint: Url,
    username: String,
    /// The API key of SABnzbd or the password of NZBGet.
    secret: String,
    found: bool,
}

struct Answer {
    status: StatusCode,
    location: Option<String>,
    body: Vec<u8>,
}

impl RemoteApp {
    /// Find the API at the address the user entered and check the credentials.
    pub(super) async fn connect(
        proxy: &ProxyConfig,
        params: &HashMap<String, String>,
    ) -> Result<Self, Failure> {
        let entered = |name: &str| params.get(name).map(String::as_str).unwrap_or_default();
        let param = |name: &str| entered(name).trim();
        let app = match param("source_app") {
            "sabnzbd" => App::Sabnzbd,
            "nzbget" => App::Nzbget,
            _ => return Err(failure("Choose SABnzbd or NZBGet")),
        };
        let name = app.name();
        if param("source_url").is_empty() {
            return Err(failure(format!("Enter the address of {name}")));
        }
        let secret = match app {
            App::Sabnzbd => param("source_key"),
            // Spaces around the username and password of NZBGet count.
            App::Nzbget => entered("source_password"),
        };
        if app == App::Sabnzbd && secret.is_empty() {
            return Err(failure("Enter the API key of SABnzbd"));
        }
        let address = parse_address(param("source_url"), app).ok_or_else(|| {
            failure(format!(
                "Invalid address. Example: http://192.168.1.10:{}",
                app.default_port()
            ))
        })?;
        validate_credentialed_http_scheme(&address, true).map_err(|_| {
            failure(format!(
                "Refusing to send API credentials over insecure HTTP to remote host '{}'; use HTTPS",
                address.host_str().unwrap_or_default()
            ))
        })?;
        let client = build_http_client_for_own_app(
            proxy,
            &address,
            REQUEST_TIMEOUT_SECS,
            parse_bool_param(params.get("source_trust_certificate"), false),
        )
        .map_err(|e| failure(e.to_string()))?;

        let mut remote = Self {
            app,
            client,
            endpoint: address.clone(),
            username: entered("source_username").to_owned(),
            secret: secret.to_owned(),
            found: false,
        };
        let mut redirect = None;
        for endpoint in endpoint_candidates(&address, app) {
            remote.endpoint = endpoint;
            let answer = match app {
                App::Sabnzbd => {
                    let form = [("mode", "version"), ("output", "json")];
                    remote
                        .send(remote.post().form(&form), MAX_SMALL_BYTES)
                        .await?
                }
                App::Nzbget => {
                    remote
                        .send(remote.rpc("version", json!([])), MAX_SMALL_BYTES)
                        .await?
                }
            };
            if let Some(refusal) = remote.refusal(&answer) {
                return Err(refusal);
            }
            let found = serde_json::from_slice::<Value>(&answer.body).is_ok_and(|v| match app {
                App::Sabnzbd => v["version"].is_string(),
                App::Nzbget => v["result"].is_string(),
            });
            if answer.status.is_success() && found {
                remote.found = true;
                remote.check_key().await?;
                return Ok(remote);
            }
            redirect = redirect.or_else(|| other_origin(&remote.endpoint, answer.location?));
        }
        let origin = address.origin().ascii_serialization();
        Err(match redirect {
            Some(target) => failure(format!(
                "{origin} redirects to {target}. Enter that address instead"
            )),
            None => failure(format!("{name} was not found at {origin}")),
        })
    }

    /// SABnzbd has a second key that only adds jobs and is easy to confuse with this one.
    async fn check_key(&self) -> Result<(), Failure> {
        if self.app != App::Sabnzbd {
            return Ok(());
        }
        let form = [("mode", "auth"), ("output", "json"), ("key", &self.secret)];
        let answer = self.send(self.post().form(&form), MAX_SMALL_BYTES).await?;
        let auth = serde_json::from_slice::<Value>(&answer.body).unwrap_or_default();
        match auth["auth"].as_str() {
            Some("nzbkey") => Err(failure(
                "This is the NZB key of SABnzbd. Enter the API key instead",
            )),
            Some("badkey") => Err(self.wrong_credentials()),
            // Reading the settings tells for any other answer.
            _ => Ok(()),
        }
    }

    pub(super) fn secret(&self) -> &str {
        &self.secret
    }

    pub(super) async fn settings(&self) -> Result<RemoteSettings, Failure> {
        match self.app {
            App::Sabnzbd => {
                let mut answer = self.sabnzbd("get_config", &[], MAX_CONFIG_BYTES).await?;
                match answer["config"].take() {
                    config if config["misc"].is_object() => Ok(RemoteSettings::Sabnzbd(config)),
                    _ => Err(self.unreadable()),
                }
            }
            App::Nzbget => {
                let options = self.nzbget("config", json!([]), MAX_CONFIG_BYTES).await?;
                // A restricted user gets every private option as asterisks, a user name too.
                let restricted = options.as_array().into_iter().flatten().any(|option| {
                    let ends = |suffix| {
                        option["Name"]
                            .as_str()
                            .is_some_and(|name| name.ends_with(suffix))
                    };
                    ends("Username") && option["Value"] == "***"
                });
                if restricted {
                    return Err(self.not_the_main_user());
                }
                Ok(RemoteSettings::Nzbget(
                    dashnzb_core::migrate::nzbget_conf_from_api(&options),
                ))
            }
        }
    }

    pub(super) async fn jobs(&self) -> Result<RemoteJobs, Failure> {
        match self.app {
            App::Sabnzbd => {
                let page = [("start", "0"), ("limit", "1")];
                let queue = self.sabnzbd("queue", &page, MAX_SMALL_BYTES).await?;
                let mut history = 0;
                for archive in [false, true] {
                    let page = self.sabnzbd_history(0, 1, archive).await?;
                    history += page.total - page.processing;
                }
                Ok(RemoteJobs {
                    queued: count(&queue["queue"]["noofslots"]),
                    history,
                })
            }
            App::Nzbget => {
                let queue = self
                    .nzbget("listgroups", json!([0]), MAX_HISTORY_BYTES)
                    .await?;
                Ok(RemoteJobs {
                    queued: queue.as_array().map_or(0, Vec::len),
                    history: self.nzbget_history().await?.len(),
                })
            }
        }
    }

    /// Copy the finished jobs into History. Returns how many were new, and why it stopped
    /// early if it did.
    pub(super) async fn import_history(&self, engine: &Arc<NzbEngine>) -> (usize, Option<Failure>) {
        let mut added = 0;
        let result = match self.app {
            App::Sabnzbd => self.import_sabnzbd_history(engine, &mut added).await,
            App::Nzbget => match self.nzbget_history().await {
                Ok(records) => save(engine, records, &mut added).await,
                Err(e) => Err(e),
            },
        };
        (added, result.err())
    }

    async fn import_sabnzbd_history(
        &self,
        engine: &Arc<NzbEngine>,
        added: &mut usize,
    ) -> Result<(), Failure> {
        let mut complete = true;
        for archive in [false, true] {
            let mut start = 0;
            loop {
                let page = self.sabnzbd_history(start, HISTORY_PAGE, archive).await?;
                save(engine, page.records, added).await?;
                start += HISTORY_PAGE;
                if start >= page.total {
                    break;
                }
                if start >= MAX_HISTORY_ITEMS {
                    complete = false;
                    break;
                }
            }
        }
        if complete {
            Ok(())
        } else {
            Err(failure(format!(
                "Only the newest {MAX_HISTORY_ITEMS} jobs were imported"
            )))
        }
    }

    async fn sabnzbd_history(
        &self,
        start: usize,
        limit: usize,
        archive: bool,
    ) -> Result<HistoryPage, Failure> {
        let (start, limit) = (start.to_string(), limit.to_string());
        let mut args = vec![
            ("start", start.as_str()),
            ("limit", limit.as_str()),
            // Always answer, also when nothing changed since the last request.
            ("last_history_update", "-1"),
        ];
        if archive {
            args.push(("archive", "1"));
        }
        let answer = self.sabnzbd("history", &args, MAX_HISTORY_BYTES).await?;
        let history = &answer["history"];
        let slots = history["slots"]
            .as_array()
            .ok_or_else(|| self.unreadable())?;
        // A version without an archive ignores the argument and repeats the history.
        if archive && !slots.iter().any(|slot| truthy(&slot["archive"])) {
            return Ok(HistoryPage::default());
        }
        let total = count(&history["noofslots"]);
        Ok(HistoryPage {
            records: slots.iter().filter_map(sabnzbd_history_record).collect(),
            total,
            processing: count(&history["ppslots"]).min(total),
        })
    }

    async fn nzbget_history(&self) -> Result<Vec<HistoryRecord>, Failure> {
        let history = self
            .nzbget("history", json!([false]), MAX_HISTORY_BYTES)
            .await?;
        let items = history.as_array().ok_or_else(|| self.unreadable())?;
        Ok(items.iter().filter_map(nzbget_history_record).collect())
    }

    async fn sabnzbd(
        &self,
        mode: &str,
        args: &[(&str, &str)],
        max_bytes: usize,
    ) -> Result<Value, Failure> {
        let mut form = vec![("mode", mode), ("output", "json"), ("apikey", &self.secret)];
        form.extend_from_slice(args);
        // In the body, so that the key stays out of access logs.
        let answer = self.send(self.post().form(&form), max_bytes).await?;
        self.json(&answer)
    }

    async fn nzbget(
        &self,
        method: &str,
        params: Value,
        max_bytes: usize,
    ) -> Result<Value, Failure> {
        let answer = self.send(self.rpc(method, params), max_bytes).await?;
        let mut answer = self.json(&answer)?;
        if !answer["error"].is_null() {
            return Err(self.not_the_main_user());
        }
        Ok(answer["result"].take())
    }

    fn post(&self) -> reqwest::RequestBuilder {
        self.client.post(self.endpoint.clone())
    }

    fn rpc(&self, method: &str, params: Value) -> reqwest::RequestBuilder {
        self.post()
            .basic_auth(&self.username, Some(&self.secret))
            .json(&json!({ "method": method, "params": params }))
    }

    async fn send(
        &self,
        request: reqwest::RequestBuilder,
        max_bytes: usize,
    ) -> Result<Answer, Failure> {
        let origin = self.endpoint.origin().ascii_serialization();
        let mut response = request.send().await.map_err(|e| {
            let e = e.without_url();
            tracing::warn!(component = "migrate", %origin, error = ?e, "request failed");
            if is_certificate_error(&e) {
                let mut refusal = failure(format!("The certificate of {origin} is not trusted"));
                // The wizard offers to trust it. Elsewhere that has no effect.
                refusal.1["can_trust_certificate"] = is_local_or_lan_host(&self.endpoint).into();
                refusal
            } else {
                failure(format!(
                    "No answer from {origin}. Check the address and that {} is running",
                    self.app.name()
                ))
            }
        })?;
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        let status = response.status();
        let body = read_bounded_response_bytes(&mut response, max_bytes, &origin, &origin)
            .await
            .map_err(|_| self.unreadable())?;
        Ok(Answer {
            status,
            location,
            body,
        })
    }

    fn json(&self, answer: &Answer) -> Result<Value, Failure> {
        if let Some(refusal) = self.refusal(answer) {
            return Err(refusal);
        }
        if !answer.status.is_success() {
            return Err(failure(format!(
                "{} answered with HTTP status {}",
                self.app.name(),
                answer.status.as_u16()
            )));
        }
        serde_json::from_slice(&answer.body).map_err(|_| self.unreadable())
    }

    /// The reason when the program itself turned the request down.
    fn refusal(&self, answer: &Answer) -> Option<Failure> {
        if self.app == App::Nzbget {
            return (answer.status == StatusCode::UNAUTHORIZED).then(|| self.wrong_credentials());
        }
        // Plain text, which SABnzbd leaves out when its API warnings are turned off.
        let text = String::from_utf8_lossy(&answer.body[..answer.body.len().min(4096)]);
        let silent = answer.status == StatusCode::FORBIDDEN && text.trim().is_empty();
        let by_name = matches!(self.endpoint.host(), Some(url::Host::Domain(_)));
        if text.contains("API Key Incorrect") || text.contains("API Key Required") {
            Some(self.wrong_credentials())
        } else if text.contains("Hostname verification failed")
            || (silent && by_name && !self.found)
        {
            Some(failure(
                "SABnzbd refuses this host name. Enter its IP address instead",
            ))
        } else if silent || text.contains("External internet access denied") {
            Some(failure(
                "SABnzbd refuses access from this computer. Set External internet access to Full API in its settings",
            ))
        } else {
            None
        }
    }

    fn wrong_credentials(&self) -> Failure {
        failure(match self.app {
            App::Sabnzbd => "SABnzbd rejected the API key",
            App::Nzbget => "NZBGet rejected the username or password",
        })
    }

    fn not_the_main_user(&self) -> Failure {
        failure(
            "This NZBGet user cannot read all settings. Enter the main username and password of NZBGet",
        )
    }

    fn unreadable(&self) -> Failure {
        failure(format!("Cannot read the answer of {}", self.app.name()))
    }
}

#[derive(Default)]
struct HistoryPage {
    records: Vec<HistoryRecord>,
    total: usize,
    /// Jobs at the top of the list that are not finished yet.
    processing: usize,
}

async fn save(
    engine: &Arc<NzbEngine>,
    mut records: Vec<HistoryRecord>,
    added: &mut usize,
) -> Result<(), Failure> {
    while !records.is_empty() {
        let rest = records.split_off(records.len().min(HISTORY_PAGE));
        let page = std::mem::replace(&mut records, rest);
        let engine = engine.clone();
        *added += tokio::task::spawn_blocking(move || engine.import_history_records(&page))
            .await
            .map_err(|e| failure(e.to_string()))?
            .map_err(|e| failure(e.to_string()))?;
    }
    Ok(())
}

fn count(value: &Value) -> usize {
    value
        .as_u64()
        .or_else(|| value.as_str()?.parse().ok())
        .unwrap_or(0) as usize
}

fn truthy(value: &Value) -> bool {
    value.as_bool().unwrap_or(false) || value.as_i64().is_some_and(|n| n != 0)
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

/// The address with what people leave out filled in, and without what they copy too much.
fn parse_address(raw: &str, app: App) -> Option<Url> {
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
                url.set_port(Some(app.default_port())).ok()?;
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

/// Where the API may be: below the entered path, below a parent of it when the address was
/// copied from a page, and below the path SABnzbd uses by default.
fn endpoint_candidates(address: &Url, app: App) -> Vec<Url> {
    let mut segments: Vec<&str> = address
        .path()
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    if segments.last() == Some(&app.endpoint()) {
        segments.pop();
    }
    segments.truncate(5);
    let mut bases: Vec<String> = (0..=segments.len())
        .rev()
        .map(|n| segments[..n].iter().map(|s| format!("/{s}")).collect())
        .collect();
    if app == App::Sabnzbd && !bases.iter().any(|base| base == "/sabnzbd") {
        bases.push("/sabnzbd".into());
    }
    bases
        .into_iter()
        .map(|base| {
            let mut url = address.clone();
            url.set_path(&format!("{base}/{}", app.endpoint()));
            url
        })
        .collect()
}

/// The origin a redirect leads to when it is another one.
fn other_origin(from: &Url, location: String) -> Option<String> {
    let target = from.join(&location).ok()?;
    (matches!(target.scheme(), "http" | "https") && target.origin() != from.origin())
        .then(|| target.origin().ascii_serialization())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn address(raw: &str, app: App) -> Option<String> {
        parse_address(raw, app).map(|url| url.to_string())
    }

    #[test]
    fn addresses_get_the_usual_port_and_scheme() {
        let sab = |raw| address(raw, App::Sabnzbd);
        assert_eq!(
            sab("192.168.1.10").as_deref(),
            Some("http://192.168.1.10:8080/")
        );
        assert_eq!(
            address("nas", App::Nzbget).as_deref(),
            Some("http://nas:6789/")
        );
        assert_eq!(sab("nas:80").as_deref(), Some("http://nas/"));
        assert_eq!(sab("http://nas").as_deref(), Some("http://nas/"));
        assert_eq!(sab("[fd00::1]").as_deref(), Some("http://[fd00::1]:8080/"));
        assert_eq!(sab("[fd00::1]:81").as_deref(), Some("http://[fd00::1]:81/"));
        assert_eq!(
            sab("sab.example.com").as_deref(),
            Some("https://sab.example.com/")
        );
        assert_eq!(
            sab("host.docker.internal:8085").as_deref(),
            Some("http://host.docker.internal:8085/")
        );
        assert_eq!(
            sab("https://me:pw@nas:9090/sabnzbd/?a=1#x").as_deref(),
            Some("https://nas:9090/sabnzbd/")
        );
        for bad in ["ftp://nas", "http://", "a b", "file:///etc/passwd"] {
            assert_eq!(sab(bad), None, "{bad}");
        }
    }

    #[test]
    fn the_api_is_looked_for_from_the_entered_path_up() {
        let paths = |raw: &str, app| {
            endpoint_candidates(&Url::parse(raw).unwrap(), app)
                .iter()
                .map(|url| url.path().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(paths("http://nas", App::Sabnzbd), ["/api", "/sabnzbd/api"]);
        assert_eq!(
            paths("http://nas/sabnzbd/config/general/", App::Sabnzbd),
            [
                "/sabnzbd/config/general/api",
                "/sabnzbd/config/api",
                "/sabnzbd/api",
                "/api"
            ]
        );
        assert_eq!(
            paths("http://nas/get/jsonrpc", App::Nzbget),
            ["/get/jsonrpc", "/jsonrpc"]
        );
    }
}
