//! The API of Sonarr, Radarr and Prowlarr, which is the same but for a few names.

use super::super::helpers::parse_bool_param;
use super::super::own_app::{failure, failure_message, Failure, OwnApp};
use super::param;
use axum::http::StatusCode;
use dashnzb_core::config::Config;
use reqwest::Method;
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use url::Url;

const MAX_SMALL_BYTES: usize = 1024 * 1024;
/// The queue has an entry for every episode of a season pack.
const MAX_LIST_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy)]
enum App {
    Sonarr,
    Radarr,
    Prowlarr,
}

impl App {
    fn name(self) -> &'static str {
        match self {
            Self::Sonarr => "Sonarr",
            Self::Radarr => "Radarr",
            Self::Prowlarr => "Prowlarr",
        }
    }

    fn default_port(self) -> u16 {
        match self {
            Self::Sonarr => 8989,
            Self::Radarr => 7878,
            Self::Prowlarr => 9696,
        }
    }

    fn endpoint(self) -> &'static str {
        match self {
            Self::Sonarr | Self::Radarr => "api/v3",
            Self::Prowlarr => "api/v1",
        }
    }

    /// Where a reverse proxy usually has it.
    fn usual_base(self) -> &'static str {
        match self {
            Self::Sonarr => "/sonarr",
            Self::Radarr => "/radarr",
            Self::Prowlarr => "/prowlarr",
        }
    }
}

/// Why the program did not do what it was asked.
pub(super) struct Refusal {
    /// The field that it objects to. `None` when it gave no answer.
    pub(super) property: Option<String>,
    pub(super) reason: String,
}

pub(super) struct Arr {
    app: App,
    http: OwnApp,
    api: Url,
    key: String,
    trust_certificate: bool,
}

impl Arr {
    /// Find the API at the address the user entered and check the key.
    pub(super) async fn connect(
        cfg: &Config,
        params: &HashMap<String, String>,
    ) -> Result<Self, Failure> {
        let app = match param(params, "app") {
            "sonarr" => App::Sonarr,
            "radarr" => App::Radarr,
            "prowlarr" => App::Prowlarr,
            _ => return Err(failure("Choose Sonarr, Radarr or Prowlarr")),
        };
        let trust = parse_bool_param(params.get("trust_certificate"), false);
        let at = |app: App, address: &str| {
            OwnApp::new(&cfg.proxy, app.name(), app.default_port(), address, trust)
        };
        let http = at(app, param(params, "url"))?;
        let key = param(params, "key");
        if key.is_empty() {
            return Err(failure(format!("Enter the API key of {}", app.name())));
        }
        let mut candidates = VecDeque::from(http.endpoints(app.endpoint(), Some(app.usual_base())));
        let mut arr = Self {
            app,
            http,
            api: candidates[0].clone(),
            key: key.to_owned(),
            trust_certificate: trust,
        };
        let mut rejected = false;
        let mut redirects = Vec::new();
        while let Some(api) = candidates.pop_front() {
            arr.api = api;
            let request = arr.request(Method::GET, "system/status");
            let answer = arr.http.send(request, MAX_SMALL_BYTES).await?;
            // The pages of the program answer with 401 too, so another path may still work.
            rejected |= answer.status == StatusCode::UNAUTHORIZED;
            let status = serde_json::from_slice::<Value>(&answer.body).unwrap_or_default();
            let found = match status["appName"].as_str() {
                Some("Sonarr") => Some(App::Sonarr),
                Some("Radarr") => Some(App::Radarr),
                Some("Prowlarr") => Some(App::Prowlarr),
                _ => None,
            };
            if let Some(found) = found.filter(|_| answer.status.is_success()) {
                arr.app = found;
                arr.http = at(found, arr.api.as_str())?;
                return Ok(arr);
            }
            let Some(target) = answer.redirect else {
                continue;
            };
            // With a URL base the program redirects everything outside of it into it.
            if redirects.is_empty() && target.origin() == arr.api.origin() {
                if let Some(path) = target.path().strip_suffix("/system/status") {
                    let mut api = target.clone();
                    api.set_path(path);
                    api.set_query(None);
                    candidates.push_front(api);
                }
            }
            redirects.push(target);
        }
        Err(if rejected {
            failure(format!("{} rejected the API key", app.name()))
        } else {
            arr.http.not_found(&redirects)
        })
    }

    pub(super) fn id(&self) -> &'static str {
        match self.app {
            App::Sonarr => "sonarr",
            App::Radarr => "radarr",
            App::Prowlarr => "prowlarr",
        }
    }

    pub(super) fn name(&self) -> &'static str {
        self.app.name()
    }

    pub(super) fn key(&self) -> &str {
        &self.key
    }

    /// The address of the program without its API.
    pub(super) fn base(&self) -> Url {
        let mut base = self.api.clone();
        let path = self.api.path();
        base.set_path(path.strip_suffix(self.app.endpoint()).unwrap_or(path));
        base
    }

    /// The user accepted a certificate that nothing else in DashNZB accepts.
    pub(super) fn trusts_any_certificate(&self) -> bool {
        self.trust_certificate && self.api.scheme() == "https"
    }

    /// Whether it imports finished downloads. Prowlarr only starts them.
    pub(super) fn imports(&self) -> bool {
        !matches!(self.app, App::Prowlarr)
    }

    /// The field of a download client with the category.
    pub(super) fn category_field(&self) -> &'static str {
        match self.app {
            App::Sonarr => "tvCategory",
            App::Radarr => "movieCategory",
            App::Prowlarr => "category",
        }
    }

    pub(super) fn usual_category(&self) -> &'static str {
        match self.app {
            App::Sonarr => "tv",
            App::Radarr => "movies",
            App::Prowlarr => "prowlarr",
        }
    }

    /// The fields of a download client with the priorities of its downloads.
    pub(super) fn priority_fields(&self) -> &'static [&'static str] {
        match self.app {
            App::Sonarr => &["recentTvPriority", "olderTvPriority"],
            App::Radarr => &["recentMoviePriority", "olderMoviePriority"],
            App::Prowlarr => &["priority"],
        }
    }

    pub(super) fn unreadable(&self) -> Failure {
        self.http.unreadable()
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        let mut url = self.api.clone();
        url.set_path(&format!("{}/{path}", self.api.path()));
        self.http
            .request(method, &url)
            .header("X-Api-Key", &self.key)
    }

    pub(super) async fn list(&self, path: &str) -> Result<Vec<Value>, Failure> {
        let request = self.request(Method::GET, path);
        let answer = self.http.send(request, MAX_LIST_BYTES).await?;
        match self.http.json(&answer)? {
            Value::Array(items) => Ok(items),
            _ => Err(self.unreadable()),
        }
    }

    /// Name and path of what is in a folder of its system, or at the top of it for an empty path.
    /// Nothing for a folder that does not exist or that it cannot read.
    pub(super) async fn folders(&self, path: &str) -> Vec<(String, String)> {
        let request = self
            .request(Method::GET, "filesystem")
            .query(&[("path", path)]);
        let answer = self.http.send(request, MAX_LIST_BYTES).await;
        let listing = answer.and_then(|answer| self.http.json(&answer));
        let listing = listing.unwrap_or_default();
        let folders = listing["directories"].as_array();
        folders
            .into_iter()
            .flatten()
            .filter_map(|folder| {
                let text = |name: &str| folder[name].as_str().map(str::to_owned);
                Some((text("name")?, text("path")?))
            })
            .collect()
    }

    pub(super) async fn change(
        &self,
        method: Method,
        path: &str,
        body: &Value,
    ) -> Result<(), Refusal> {
        let request = self.request(method, path).json(body);
        let answer = match self.http.send(request, MAX_SMALL_BYTES).await {
            Ok(answer) => answer,
            Err(e) => {
                return Err(Refusal {
                    property: None,
                    reason: failure_message(&e).to_owned(),
                })
            }
        };
        if answer.status.is_success() {
            return Ok(());
        }
        let answered = serde_json::from_slice::<Value>(&answer.body).unwrap_or_default();
        // A list of what is wrong with the fields, or one message about anything else.
        let problem = match answered.as_array() {
            Some(problems) => problems
                .iter()
                .find(|problem| problem["isWarning"] != true)
                .or(problems.first())
                .unwrap_or(&Value::Null),
            None => &answered,
        };
        let text = |name: &str| problem[name].as_str().filter(|text| !text.is_empty());
        let reason = match text("errorMessage").or(text("message")) {
            Some(reason) => reason.to_owned(),
            None => format!(
                "{} answered with HTTP status {}",
                self.name(),
                answer.status.as_u16()
            ),
        };
        Err(Refusal {
            property: Some(text("propertyName").unwrap_or_default().to_owned()),
            reason,
        })
    }
}
