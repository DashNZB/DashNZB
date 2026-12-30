//! Reads settings and history from a running SABnzbd or NZBGet.

use super::helpers::parse_bool_param;
use super::own_app::{failure, Answer, Failure, OwnApp};
use axum::http::StatusCode;
use dashnzb_core::config::ProxyConfig;
use dashnzb_core::migrate::{nzbget_history_record, sabnzbd_history_record};
use dashnzb_core::state::HistoryRecord;
use dashnzb_engine::engine::NzbEngine;
use reqwest::Method;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use url::Url;

const MAX_SMALL_BYTES: usize = 1024 * 1024;
const MAX_CONFIG_BYTES: usize = 8 * 1024 * 1024;
const MAX_HISTORY_BYTES: usize = 64 * 1024 * 1024;
const HISTORY_PAGE: usize = 200;
/// For the history and the archive each. It ends the paging when the other side never does.
const MAX_HISTORY_ITEMS: usize = 100_000;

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

    fn usual_base(self) -> Option<&'static str> {
        (self == Self::Sabnzbd).then_some("/sabnzbd")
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
    http: OwnApp,
    endpoint: Url,
    username: String,
    /// The API key of SABnzbd or the password of NZBGet.
    secret: String,
    found: bool,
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
        let http = OwnApp::new(
            proxy,
            app.name(),
            app.default_port(),
            param("source_url"),
            parse_bool_param(params.get("source_trust_certificate"), false),
        )?;
        let secret = match app {
            App::Sabnzbd => param("source_key"),
            // Spaces around the username and password of NZBGet count.
            App::Nzbget => entered("source_password"),
        };
        if app == App::Sabnzbd && secret.is_empty() {
            return Err(failure("Enter the API key of SABnzbd"));
        }
        let candidates = http.endpoints(app.endpoint(), app.usual_base());
        let mut remote = Self {
            app,
            http,
            endpoint: candidates[0].clone(),
            username: entered("source_username").to_owned(),
            secret: secret.to_owned(),
            found: false,
        };
        let mut redirects = Vec::new();
        for endpoint in candidates {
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
            redirects.extend(answer.redirect);
        }
        Err(remote.http.not_found(&redirects))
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
        self.http.request(Method::POST, &self.endpoint)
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
        self.http.send(request, max_bytes).await
    }

    fn json(&self, answer: &Answer) -> Result<Value, Failure> {
        match self.refusal(answer) {
            Some(refusal) => Err(refusal),
            None => self.http.json(answer),
        }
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
        self.http.unreadable()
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
