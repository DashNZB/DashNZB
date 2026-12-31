//! Connecting Sonarr, Radarr and Prowlarr, played by a loopback server that calls DashNZB as they do.

use super::super::migrate::remote::with_https;
use super::super::secrets_and_backups::wait_for_job_status;
use super::super::*;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::Router;
use dashnzb_core::config::CategoryConfig;
use dashnzb_core::state::JobStatus;
use parking_lot::Mutex;
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

const KEY: &str = "SENTINEL_ARR_KEY_0011223344";
const OLD_KEY: &str = "SENTINEL_OLD_CLIENT_KEY";
const MASK: &str = "********";

#[derive(Clone)]
struct Fake(Arc<Mutex<Arr>>);

struct Arr {
    app: &'static str,
    /// The path that everything is below, as set in the program.
    base: &'static str,
    clients: Vec<Value>,
    queue: Vec<Value>,
    indexers: Vec<Value>,
    mappings: Vec<Value>,
    /// Where it has which of our folders. Without any it has the same ones.
    mounts: Vec<(&'static str, PathBuf)>,
    /// Folders that DashNZB creates cannot be opened.
    closed: bool,
    /// Changes that were made.
    changes: Vec<String>,
}

impl Fake {
    async fn start(app: &'static str, clients: Vec<Value>) -> (Self, String) {
        let fake = Self(Arc::new(Mutex::new(Arr {
            app,
            base: "",
            clients,
            queue: Vec::new(),
            indexers: Vec::new(),
            mappings: Vec::new(),
            mounts: Vec::new(),
            closed: false,
            changes: Vec::new(),
        })));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let router = Router::new().fallback(serve).with_state(fake.clone());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        (fake, address)
    }

    fn client(&self, name: &str) -> Value {
        let arr = self.0.lock();
        let found = arr.clients.iter().find(|c| c["name"] == name);
        found.unwrap_or_else(|| panic!("no client {name}")).clone()
    }

    fn changes(&self) -> Vec<String> {
        std::mem::take(&mut self.0.lock().changes)
    }

    fn category_field(&self) -> &'static str {
        match self.0.lock().app {
            "Radarr" => "movieCategory",
            "Prowlarr" => "category",
            _ => "tvCategory",
        }
    }

    /// The client with the secrets that were sent back masked.
    fn unmasked(&self, mut client: Value) -> Value {
        let arr = self.0.lock();
        if let Some(saved) = arr.clients.iter().find(|c| c["id"] == client["id"]) {
            for field in client["fields"].as_array_mut().unwrap() {
                if field["value"] == MASK {
                    field["value"] = value(saved, field["name"].as_str().unwrap());
                }
            }
        }
        client
    }

    /// The names of the folders in this one.
    fn folders(&self, path: &str) -> Vec<String> {
        let arr = self.0.lock();
        if arr.closed && path.contains("dashnzb-check-") {
            return Vec::new();
        }
        let mut names = Vec::new();
        let mut real = arr.mounts.is_empty().then(|| PathBuf::from(path));
        for (mount, dir) in &arr.mounts {
            let mount = format!("{mount}/");
            if let Some(rest) = path.strip_prefix(&mount) {
                real = Some(dir.join(rest));
            } else if let Some(rest) = mount.strip_prefix(path) {
                names.extend(rest.split('/').next().map(str::to_owned));
            }
        }
        for entry in real
            .and_then(|dir| dir.read_dir().ok())
            .into_iter()
            .flatten()
        {
            let entry = entry.unwrap();
            if entry.path().is_dir() {
                names.push(entry.file_name().into_string().unwrap());
            }
        }
        names
    }

    async fn test(&self, client: &Value) -> Option<Response> {
        let text = |name| value(client, name).as_str().unwrap_or_default().to_owned();
        let scheme = if value(client, "useSsl") == true {
            "https"
        } else {
            "http"
        };
        let base = match text("urlBase") {
            base if base.is_empty() => base,
            base => format!("/{base}"),
        };
        let api = format!(
            "{scheme}://{}:{}{base}/api?output=json",
            text("host"),
            value(client, "port")
        );
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let get = async |query: String| -> Option<Value> {
            let answer = http.get(format!("{api}&{query}")).send().await.ok()?;
            answer.json().await.ok()
        };
        let version = get("mode=version".into()).await;
        if !version.is_some_and(|v| v["version"].is_string()) {
            return Some(refuse("Host", "Unable to connect to SABnzbd"));
        }
        let config = get(format!("mode=get_config&apikey={}", text("apiKey"))).await;
        let config = config.unwrap_or_default();
        let Some(categories) = config["config"]["categories"].as_array() else {
            return Some(refuse("APIKey", "API Key Incorrect"));
        };
        let category = text(self.category_field());
        if category.is_empty() {
            return Some(refuse("", "A category is recommended"));
        }
        if !categories.iter().any(|c| c["name"] == category) {
            return Some(refuse("TvCategory", "Category does not exist"));
        }
        None
    }
}

async fn serve(
    State(fake): State<Fake>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let (app, base) = {
        let arr = fake.0.lock();
        (arr.app, arr.base)
    };
    let Some(path) = uri.path().strip_prefix(base) else {
        let target = [(axum::http::header::LOCATION, format!("{base}{uri}"))];
        return (StatusCode::TEMPORARY_REDIRECT, target).into_response();
    };
    let api = match app {
        "Prowlarr" => "/api/v1/",
        _ => "/api/v3/",
    };
    if app == "Prowlarr" && !path.starts_with(api) {
        if let Some(answer) = search(&headers, path, &uri) {
            return answer;
        }
    }
    let Some(path) = path.strip_prefix(api) else {
        return "<!doctype html><title>Page of the program</title>".into_response();
    };
    if headers.get("x-api-key").is_none_or(|key| key != KEY) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if path == "filesystem" {
        let query = uri.query().unwrap_or_default().as_bytes();
        let (name, path) = url::form_urlencoded::parse(query).next().unwrap();
        assert_eq!(name, "path");
        let path = if path.is_empty() { "/" } else { &path };
        assert!(path.starts_with('/') && path.ends_with('/'), "{path}");
        let folder = |name: String| json!({"type": "folder", "path": format!("{path}{name}/"), "name": name});
        let folders: Vec<Value> = fake.folders(path).into_iter().map(folder).collect();
        return axum::Json(json!({"parent": "/", "directories": folders, "files": []}))
            .into_response();
    }
    let change = format!("{method} {path}");
    if method == Method::GET {
        let arr = fake.0.lock();
        return axum::Json(match path {
            "system/status" => json!({"appName": app, "version": "4.0.0"}),
            "downloadclient" => arr.clients.iter().cloned().map(masked).collect(),
            "downloadclient/schema" => json!([
                client(0, "Nzbget", "", "", 1),
                client(0, "Sabnzbd", "", template_category(app), 1),
            ]),
            "indexer" => arr.indexers.clone().into(),
            _ if app == "Prowlarr" => return StatusCode::NOT_FOUND.into_response(),
            "queue/details" => arr.queue.clone().into(),
            "remotepathmapping" => arr.mappings.clone().into(),
            "rootfolder" => json!([{"id": 1, "path": "/library/tv", "accessible": true}]),
            _ => return StatusCode::NOT_FOUND.into_response(),
        })
        .into_response();
    }

    let mut sent: Value = serde_json::from_slice(&body).unwrap();
    if path == "remotepathmapping" {
        let local = sent["localPath"].as_str().unwrap();
        if fake.folders(local).is_empty() {
            return refuse("LocalPath", "Path does not exist");
        }
        let mut arr = fake.0.lock();
        arr.changes.push(format!("{change} {sent}"));
        arr.mappings.push(sent);
        return StatusCode::CREATED.into_response();
    }
    sent = fake.unmasked(sent);
    assert!(sent["presets"].is_null());
    if path == "downloadclient/test" {
        return match fake.test(&sent).await {
            Some(refusal) => refusal,
            None => axum::Json(json!({})).into_response(),
        };
    }
    let same_name = |c: &Value| c["name"] == sent["name"] && c["id"] != sent["id"];
    if fake.0.lock().clients.iter().any(same_name) {
        return refuse("Name", "Should be unique");
    }
    if sent["enable"] == true {
        if let Some(refusal) = fake.test(&sent).await {
            return refusal;
        }
    }
    let mut arr = fake.0.lock();
    arr.changes.push(change);
    let status = match path.strip_prefix("downloadclient/") {
        Some(id) => {
            assert_eq!(id, sent["id"].to_string());
            let saved = arr.clients.iter_mut().find(|c| c["id"] == sent["id"]);
            *saved.unwrap() = sent.clone();
            StatusCode::ACCEPTED
        }
        None => {
            sent["id"] = json!(100 + arr.clients.len());
            arr.clients.push(sent.clone());
            StatusCode::CREATED
        }
    };
    (status, axum::Json(sent)).into_response()
}

/// An indexer behind Prowlarr, and the site that has its NZB files.
fn search(headers: &HeaderMap, path: &str, uri: &Uri) -> Option<Response> {
    let query: HashMap<String, String> =
        url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes())
            .into_owned()
            .collect();
    if path == "/site.nzb" {
        return Some(sample_nzb().into_response());
    }
    let (id, action) = path.strip_prefix('/')?.split_once('/')?;
    id.parse::<u32>().ok()?;
    if query.get("apikey").is_none_or(|key| key != KEY) {
        return Some(StatusCode::UNAUTHORIZED.into_response());
    }
    let own = uri.path().strip_suffix(path)?;
    let host = headers["host"].to_str().unwrap();
    Some(match action {
        "api" => {
            let link =
                format!("http://{host}{own}/{id}/download?apikey={KEY}&amp;link=x&amp;file=a");
            format!(
                r#"<rss version="2.0"><channel><item><title>Release {id}</title><guid>{id}</guid>
                <enclosure url="{link}" length="61440" type="application/x-nzb" /></item></channel></rss>"#
            )
            .into_response()
        }
        "download" => {
            let target = [(axum::http::header::LOCATION, format!("{own}/site.nzb"))];
            (StatusCode::MOVED_PERMANENTLY, target).into_response()
        }
        _ => return None,
    })
}

fn refuse(property: &str, message: &str) -> Response {
    let problems = json!([{"isWarning": false, "propertyName": property, "errorMessage": message}]);
    (StatusCode::BAD_REQUEST, axum::Json(problems)).into_response()
}

fn template_category(app: &str) -> &'static str {
    match app {
        "Radarr" => "movies",
        "Prowlarr" => "prowlarr",
        _ => "tv",
    }
}

fn client(id: u32, implementation: &str, name: &str, category: &str, priority: u32) -> Value {
    json!({
        "id": id,
        "enable": id != 0,
        "protocol": "usenet",
        "priority": priority,
        "removeCompletedDownloads": true,
        "removeFailedDownloads": true,
        "name": name,
        "fields": [
            {"name": "host", "value": "old.invalid"},
            {"name": "port", "value": 8080},
            {"name": "useSsl", "value": false},
            {"name": "urlBase"},
            {"name": "apiKey", "value": if id == 0 { "" } else { OLD_KEY }},
            {"name": "username"},
            {"name": "password"},
            {"name": "tvCategory", "value": category},
            {"name": "movieCategory", "value": category},
            {"name": "category", "value": category},
            {"name": "recentTvPriority", "value": -100},
            {"name": "olderTvPriority", "value": -100},
            {"name": "priority", "value": -100},
        ],
        "implementation": implementation,
        "configContract": format!("{implementation}Settings"),
        "tags": [],
        "presets": if id == 0 { json!([]) } else { Value::Null },
    })
}

fn masked(mut client: Value) -> Value {
    for field in client["fields"].as_array_mut().unwrap() {
        let secret = field["name"] == "apiKey" || field["name"] == "password";
        if secret && field["value"].as_str().is_some_and(|v| !v.is_empty()) {
            field["value"] = MASK.into();
        }
    }
    client
}

fn value(client: &Value, name: &str) -> Value {
    let fields = client["fields"].as_array().unwrap();
    let field = fields.iter().find(|field| field["name"] == name);
    field.map_or(Value::Null, |field| field["value"].clone())
}

fn set(client: &mut Value, name: &str, value: Value) {
    let fields = client["fields"].as_array_mut().unwrap();
    let field = fields.iter_mut().find(|field| field["name"] == name);
    field.unwrap()["value"] = value;
}

async fn post(
    api: &TestApiHarness,
    mode: &str,
    form: &[(&str, &str)],
) -> (reqwest::StatusCode, Value) {
    let resp = api.post_form_resp(&format!("mode={mode}"), form).await;
    let status = resp.status();
    let text = resp.text().await.unwrap();
    assert!(!text.contains("SENTINEL"), "{text}");
    assert!(!text.contains("test-api-key"), "{text}");
    (status, serde_json::from_str(&text).unwrap())
}

async fn done(api: &TestApiHarness, mode: &str, form: &[(&str, &str)]) -> Value {
    let (status, body) = post(api, mode, form).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["status"], true);
    body
}

async fn error(api: &TestApiHarness, mode: &str, form: &[(&str, &str)]) -> String {
    let (status, body) = post(api, mode, form).await;
    assert_eq!(status, 400, "{body}");
    assert_eq!(body["status"], false);
    body["error"].as_str().unwrap().to_owned()
}

fn categories(api: &TestApiHarness) -> Vec<(String, String)> {
    let cfg = api.engine.config_snapshot();
    cfg.categories
        .into_iter()
        .map(|c| (c.name, c.dir))
        .collect()
}

#[tokio::test]
async fn sonarr_takes_over_the_settings_of_the_old_client() {
    let api = TestApiHarness::new(false).await;
    let mut old = client(7, "Sabnzbd", "SABnzbd", "tv-sonarr", 3);
    old["tags"] = json!([4]);
    old["removeCompletedDownloads"] = false.into();
    set(&mut old, "recentTvPriority", json!(1));
    let mut torrent = client(8, "Transmission", "Torrents", "tv", 1);
    torrent["protocol"] = "torrent".into();
    let mut unused = client(9, "Nzbget", "Unused", "other", 1);
    unused["enable"] = false.into();
    let second = client(10, "Nzbget", "NZBGet", "tv", 5);
    let (fake, address) =
        Fake::start("Sonarr", vec![second.clone(), torrent.clone(), unused, old]).await;
    {
        let mut arr = fake.0.lock();
        let item = |id: &str, state: &str| json!({"downloadClient": "SABnzbd", "downloadId": id, "trackedDownloadState": state});
        arr.queue = vec![
            item("a", "downloading"),
            item("a", "downloading"),
            item("b", "importBlocked"),
            item("c", "imported"),
        ];
        arr.indexers = vec![
            json!({"name": "Everywhere", "downloadClientId": 0}),
            json!({"name": "Pinned", "downloadClientId": 10}),
        ];
    }
    let own = api.host_port();
    let downloads = api.engine.config_snapshot().complete_dir;
    let form = [
        ("app", "sonarr"),
        ("url", address.as_str()),
        ("key", KEY),
        ("dashnzb_url", own.as_str()),
    ];

    let preview = done(&api, "arr_check", &form).await;
    assert_eq!(
        preview,
        json!({
            "status": true,
            "app": "sonarr",
            "connected": false,
            "client": "DashNZB",
            "client_problem": null,
            "client_exists": false,
            "category": "tv-sonarr",
            "category_exists": false,
            "folder": {"path": downloads.join("tv-sonarr"), "state": "readable"},
            "others": [
                {"id": 7, "name": "SABnzbd", "waiting": 2, "indexers": []},
                {"id": 10, "name": "NZBGet", "waiting": 0, "indexers": ["Pinned"]},
            ],
            "indexers": null,
        })
    );
    assert_eq!(fake.changes(), [""; 0]);
    assert_eq!(categories(&api), [("*".to_owned(), String::new())]);
    assert_eq!(names(&downloads), [""; 0]);

    // Clients that are not listed stay as they are.
    let mut connect = form.to_vec();
    connect.push(("turn_off", "7,8"));
    let result = done(&api, "arr_connect", &connect).await;
    assert_eq!(result["connected"], true);
    assert_eq!(result["client_exists"], true);
    assert_eq!(result["others"].as_array().unwrap().len(), 1);
    assert_eq!(
        fake.changes(),
        ["POST downloadclient", "PUT downloadclient/7"]
    );
    assert_eq!(
        categories(&api)[1],
        ("tv-sonarr".to_owned(), "tv-sonarr".to_owned())
    );
    assert_eq!(names(&downloads), ["tv-sonarr"]);

    let added = fake.client("DashNZB");
    assert_eq!(added["enable"], true);
    assert_eq!(added["priority"], 3);
    assert_eq!(added["tags"], json!([4]));
    assert_eq!(added["removeCompletedDownloads"], false);
    assert_eq!(value(&added, "host"), "127.0.0.1");
    assert_eq!(value(&added, "port"), json!(api.addr.port()));
    assert_eq!(value(&added, "apiKey"), "test-api-key");
    assert_eq!(value(&added, "tvCategory"), "tv-sonarr");
    assert_eq!(value(&added, "recentTvPriority"), 1);
    let old = fake.client("SABnzbd");
    assert_eq!(old["enable"], false);
    assert_eq!(value(&old, "apiKey"), OLD_KEY);
    assert_eq!(fake.client("Torrents"), torrent);
    assert_eq!(fake.client("NZBGet"), second);

    // Nothing is left to change.
    done(&api, "arr_connect", &form).await;
    assert_eq!(fake.changes(), [""; 0]);
}

#[tokio::test]
async fn an_existing_entry_is_updated() {
    let api = TestApiHarness::new(false).await;
    api.engine.update_config(|cfg| {
        cfg.categories.push(CategoryConfig {
            name: "Movies".into(),
            dir: "films".into(),
            ..Default::default()
        });
    });
    // Its address and key are from before, and DashNZB writes the category differently.
    let stale = client(3, "Sabnzbd", "dashnzb", "movies", 2);
    let (fake, address) = Fake::start("Radarr", vec![stale]).await;
    fake.0.lock().base = "/radarr";
    let own = format!("http://{}/", api.host_port());
    // The program that answers counts, not the one that was chosen.
    let form = [
        ("app", "sonarr"),
        ("url", address.as_str()),
        ("key", KEY),
        ("dashnzb_url", own.as_str()),
    ];
    let preview = done(&api, "arr_check", &form).await;
    assert_eq!(preview["app"], "radarr");
    assert_eq!(preview["client"], "dashnzb");
    assert_eq!(preview["client_exists"], true);
    assert_eq!(preview["connected"], false);
    assert_eq!(preview["category"], "Movies");
    assert_eq!(preview["category_exists"], true);
    assert_eq!(preview["others"], json!([]));

    let result = done(&api, "arr_connect", &form).await;
    assert_eq!(result["connected"], true);
    assert_eq!(fake.changes(), ["PUT downloadclient/3"]);
    let saved = fake.client("dashnzb");
    assert_eq!(saved["priority"], 2);
    assert_eq!(value(&saved, "movieCategory"), "Movies");
    assert_eq!(value(&saved, "apiKey"), "test-api-key");
    assert_eq!(categories(&api).len(), 2);

    // A new Admin API key makes the entry stale again.
    api.engine
        .update_config(|cfg| cfg.api_key = "other-api-key".into());
    let resp = api
        .raw_post("mode=arr_connect&apikey=other-api-key")
        .form(&form)
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    assert_eq!(fake.changes(), ["PUT downloadclient/3"]);
    assert_eq!(value(&fake.client("dashnzb"), "apiKey"), "other-api-key");
}

#[tokio::test]
async fn prowlarr_only_starts_downloads() {
    let api = TestApiHarness::new(false).await;
    let mut old = client(7, "Sabnzbd", "SABnzbd", "manual", 3);
    set(&mut old, "priority", json!(1));
    let (fake, address) = Fake::start("Prowlarr", vec![old]).await;
    fake.0.lock().base = "/prowlarr";
    let downloads = api.engine.config_snapshot().complete_dir;
    let own = api.host_port();
    let form = [
        ("app", "prowlarr"),
        ("url", address.as_str()),
        ("key", KEY),
        ("dashnzb_url", own.as_str()),
        ("turn_off", "7"),
    ];
    let preview = done(&api, "arr_check", &form).await;
    assert_eq!(
        preview,
        json!({
            "status": true,
            "app": "prowlarr",
            "connected": false,
            "client": "DashNZB",
            "client_problem": null,
            "client_exists": false,
            "category": "manual",
            "category_exists": false,
            "folder": null,
            "others": [{"id": 7, "name": "SABnzbd", "waiting": 0, "indexers": []}],
            "indexers": {"problem": null, "found": []},
        })
    );
    assert_eq!(fake.changes(), [""; 0]);

    let result = done(&api, "arr_connect", &form).await;
    assert_eq!(result["connected"], true);
    assert_eq!(result["others"], json!([]));
    assert_eq!(
        fake.changes(),
        ["POST downloadclient", "PUT downloadclient/7"]
    );
    let added = fake.client("DashNZB");
    assert_eq!(added["priority"], 3);
    assert_eq!(value(&added, "category"), "manual");
    assert_eq!(value(&added, "priority"), 1);
    assert_eq!(
        categories(&api)[1],
        ("manual".to_owned(), "manual".to_owned())
    );
    // Its folder appears with the first download.
    assert_eq!(names(&downloads), [""; 0]);
}

/// Four indexers that DashNZB cannot search and three that it can.
fn some_indexers() -> Vec<Value> {
    let indexer = |id: u32, name: &str| {
        json!({
            "id": id,
            "name": name,
            "enable": true,
            "protocol": "usenet",
            "supportsSearch": true,
            "downloadClientId": 0,
        })
    };
    let but = |id: u32, setting: &str, value: Value| {
        let mut indexer = indexer(id, "Not searched");
        indexer[setting] = value;
        indexer
    };
    vec![
        indexer(12, "planet"),
        but(1, "protocol", json!("torrent")),
        but(2, "enable", json!(false)),
        but(3, "supportsSearch", json!(false)),
        but(4, "id", Value::Null),
        indexer(5, "Geek"),
        indexer(6, "Slug"),
    ]
}

fn saved_indexers(api: &TestApiHarness) -> Vec<(String, String, String)> {
    let cfg = api.engine.config_snapshot();
    cfg.indexers
        .into_iter()
        .map(|indexer| (indexer.name, indexer.url, indexer.api_key))
        .collect()
}

#[tokio::test]
async fn the_indexers_of_prowlarr_can_be_searched() {
    let api = TestApiHarness::new(false).await;
    let (fake, address) = Fake::start("Prowlarr", Vec::new()).await;
    {
        let mut arr = fake.0.lock();
        arr.base = "/prowlarr";
        arr.indexers = some_indexers();
    }
    let direct = [
        ("name", "geek"),
        ("url", "https://geek.invalid/api"),
        ("apikey", "SENTINEL_DIRECT"),
    ];
    done(&api, "set_indexer", &direct).await;
    let own = api.host_port();
    let form = |indexers, key| {
        [
            ("app", "prowlarr"),
            ("url", address.as_str()),
            ("key", key),
            ("dashnzb_url", own.as_str()),
            ("add_client", "0"),
            ("indexers", indexers),
        ]
    };
    let found = |geek: &str, planet: &str, slug: &str| {
        json!([
            {"id": 5, "name": "Geek", "state": geek},
            {"id": 12, "name": "planet", "state": planet},
            {"id": 6, "name": "Slug", "state": slug},
        ])
    };
    let preview = done(&api, "arr_check", &form("5,12", KEY)).await;
    assert_eq!(preview["indexers"]["problem"], Value::Null);
    assert_eq!(
        preview["indexers"]["found"],
        found("name_taken", "new", "new")
    );
    assert_eq!(saved_indexers(&api).len(), 1);

    let result = done(&api, "arr_connect", &form("5,12,99", KEY)).await;
    assert_eq!(result["indexers"]["found"], found("added", "added", "new"));
    let url = |id: u32| format!("http://{address}/prowlarr/{id}/api");
    let added = |name: &str, id: u32| (name.to_owned(), url(id), KEY.to_owned());
    assert_eq!(
        saved_indexers(&api)[1..],
        [added("Geek (Prowlarr)", 5), added("planet", 12)]
    );
    // Prowlarr itself, its download clients and our categories stay as they are.
    assert_eq!(result["connected"], false);
    assert_eq!(fake.changes(), [""; 0]);
    assert_eq!(categories(&api).len(), 1);
    done(&api, "arr_connect", &form("5,12", KEY)).await;
    assert_eq!(saved_indexers(&api).len(), 3);

    done(&api, "del_indexer", &[("name", "geek")]).await;
    let results = api.get_json("mode=search_indexers&q=release").await;
    let items = results["search"]["items"].as_array().unwrap();
    let mut titles: Vec<&str> = items.iter().filter_map(|i| i["title"].as_str()).collect();
    titles.sort_unstable();
    assert_eq!(titles, ["Release 12", "Release 5"]);
    let token = items[0]["download_token"].as_str().unwrap();
    let job = api
        .post_form_json("mode=addurl", &[("download_token", token)])
        .await;
    let job = job["nzo_ids"][0].as_str().unwrap();
    assert!(wait_for_job_status(&api.engine, job, JobStatus::Queued).await);
}

#[tokio::test]
async fn indexers_follow_prowlarr_to_a_new_address_and_key() {
    let api = TestApiHarness::new(false).await;
    let (fake, address) = Fake::start("Prowlarr", Vec::new()).await;
    fake.0.lock().indexers = some_indexers();
    for (name, url, key) in [
        // Renamed in DashNZB.
        (
            "My planet",
            format!("http://{address}/12/api"),
            "SENTINEL_OLD",
        ),
        ("Slug", "http://127.0.0.1:9/prowlarr/6/api".into(), KEY),
        ("Geek", "https://geek.invalid/api".into(), "SENTINEL_DIRECT"),
    ] {
        let form = [
            ("name", name),
            ("url", url.as_str()),
            ("apikey", key),
            ("api_limit_count", "50"),
        ];
        done(&api, "set_indexer", &form).await;
    }
    let before = api.engine.config_snapshot().indexers;
    let own = api.host_port();
    let form = [
        ("app", "prowlarr"),
        ("url", address.as_str()),
        ("key", KEY),
        ("dashnzb_url", own.as_str()),
        ("add_client", "0"),
        ("indexers", "6,12"),
    ];
    let preview = done(&api, "arr_check", &form).await;
    let states: Vec<&Value> = preview["indexers"]["found"]
        .as_array()
        .unwrap()
        .iter()
        .map(|indexer| &indexer["state"])
        .collect();
    assert_eq!(states, ["name_taken", "outdated", "outdated"]);

    done(&api, "arr_connect", &form).await;
    let after = api.engine.config_snapshot().indexers;
    assert_eq!(after.len(), 3);
    for (before, after) in before.iter().zip(&after) {
        assert_eq!(after.id, before.id);
        assert_eq!(after.name, before.name);
        assert_eq!(after.api_limit_count, Some(50));
    }
    let at = |id: u32| (format!("http://{address}/{id}/api"), KEY.to_owned());
    let place = |i: usize| (after[i].url.clone(), after[i].api_key.clone());
    assert_eq!(place(0), at(12));
    assert_eq!(place(1), at(6));
    assert_eq!(after[2].url, before[2].url);
}

#[tokio::test]
async fn indexers_do_not_depend_on_the_download_client() {
    let api = TestApiHarness::new(false).await;
    let (fake, address) = Fake::start("Prowlarr", Vec::new()).await;
    fake.0.lock().indexers = some_indexers();
    let form = |add_client| {
        [
            ("app", "prowlarr"),
            ("url", address.as_str()),
            ("key", KEY),
            ("dashnzb_url", "http://127.0.0.1:9"),
            ("add_client", add_client),
            ("indexers", "5"),
        ]
    };
    let problem = "Prowlarr cannot reach DashNZB at http://127.0.0.1:9";
    let preview = done(&api, "arr_check", &form("1")).await;
    assert_eq!(preview["client_problem"], problem);
    assert_eq!(error(&api, "arr_connect", &form("1")).await, problem);
    assert_eq!(saved_indexers(&api), []);
    done(&api, "arr_connect", &form("0")).await;
    assert_eq!(saved_indexers(&api).len(), 1);
    assert_eq!(fake.changes(), [""; 0]);
}

#[tokio::test]
async fn indexers_need_a_certificate_that_searches_accept() {
    let api = TestApiHarness::new(false).await;
    let (fake, address) = Fake::start("Prowlarr", Vec::new()).await;
    fake.0.lock().indexers = some_indexers();
    let (address, authority) = with_https(address).await;
    let own = api.host_port();
    let form = |trust, indexers| {
        [
            ("app", "prowlarr"),
            ("url", address.as_str()),
            ("key", KEY),
            ("dashnzb_url", own.as_str()),
            ("trust_certificate", trust),
            ("indexers", indexers),
        ]
    };
    let problem =
        "Adding indexers requires a trusted certificate. Enter the http:// address of Prowlarr";
    let preview = done(&api, "arr_check", &form("1", "")).await;
    assert_eq!(preview["indexers"]["problem"], problem);
    assert_eq!(error(&api, "arr_connect", &form("1", "5")).await, problem);
    assert_eq!(fake.changes(), [""; 0]);
    // Prowlarr can still send downloads.
    let result = done(&api, "arr_connect", &form("1", "")).await;
    assert_eq!(result["connected"], true);
    assert_eq!(saved_indexers(&api), []);

    api.engine
        .update_config(|cfg| cfg.proxy.https_ca_pem = authority);
    let result = done(&api, "arr_connect", &form("0", "5")).await;
    assert_eq!(result["indexers"]["problem"], Value::Null);
    let results = api.get_json("mode=search_indexers&q=release").await;
    assert_eq!(results["search"]["items"][0]["title"], "Release 5");
}

/// What is in a folder.
fn names(dir: &Path) -> Vec<String> {
    let entries = dir.read_dir().unwrap();
    entries
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect()
}

#[tokio::test]
async fn a_folder_at_another_path_gets_a_path_mapping() {
    let api = TestApiHarness::new(false).await;
    let (fake, address) = Fake::start("Sonarr", Vec::new()).await;
    let downloads = api.engine.config_snapshot().complete_dir;
    let data = downloads.parent().unwrap().to_owned();
    let last = downloads.file_name().unwrap().to_str().unwrap();
    // As with two containers that have the same folder at different paths.
    fake.0.lock().mounts = vec![("/library/tv", data.join("none")), ("/usenet", data)];
    let own = api.host_port();
    let form = [
        ("app", "sonarr"),
        ("url", address.as_str()),
        ("key", KEY),
        ("dashnzb_url", own.as_str()),
    ];
    let remote = format!("{}/", downloads.display());
    let local = format!("/usenet/{last}/");
    let expected = json!({
        "path": downloads.join("tv"),
        "state": "elsewhere",
        "remote": remote,
        "local": local,
    });
    assert_eq!(done(&api, "arr_check", &form).await["folder"], expected);

    // The mapping is only added when the user agreed to it, also when the rest is done already.
    let result = done(&api, "arr_connect", &form).await;
    assert_eq!(result["connected"], true);
    assert_eq!(result["folder"], expected);
    assert_eq!(fake.changes(), ["POST downloadclient"]);
    let mut connect = form.to_vec();
    connect.push(("add_mapping", "1"));
    let result = done(&api, "arr_connect", &connect).await;
    let path = downloads.join("tv");
    assert_eq!(result["folder"], json!({"path": path, "state": "readable"}));
    let mapping = json!({"host": "127.0.0.1", "remotePath": remote, "localPath": local});
    assert_eq!(
        fake.changes(),
        [format!("POST remotepathmapping {mapping}")]
    );
    done(&api, "arr_connect", &connect).await;
    assert_eq!(fake.changes(), [""; 0]);
    assert_eq!(names(&downloads), ["tv"]);

    // A mapping that leads nowhere is not changed, because other clients may need it.
    fake.0.lock().mappings[0]["localPath"] = "/old/".into();
    assert_eq!(
        done(&api, "arr_connect", &connect).await["folder"],
        json!({"path": path, "state": "wrong_mapping", "local": "/old/tv/"})
    );
    assert_eq!(fake.changes(), [""; 0]);
}

#[tokio::test]
async fn the_user_can_tell_where_the_folder_is() {
    let api = TestApiHarness::new(false).await;
    let (fake, address) = Fake::start("Radarr", Vec::new()).await;
    let downloads = api.engine.config_snapshot().complete_dir;
    fake.0.lock().mounts = vec![("/srv/nas/finished", downloads.clone())];
    let own = api.host_port();
    let folder = async |local: &str| {
        let form = [
            ("app", "radarr"),
            ("url", address.as_str()),
            ("key", KEY),
            ("dashnzb_url", own.as_str()),
            ("local_path", local),
        ];
        done(&api, "arr_check", &form).await["folder"].take()
    };
    let path = downloads.join("movies");
    // The folder of the category, which does not exist yet, or the one that it will be in.
    let (nowhere, relative, other, parent, category) = tokio::join!(
        folder(""),
        folder("finished"),
        folder("/srv/other"),
        folder("/srv/nas/finished"),
        folder("/srv/nas/finished/movies/"),
    );
    for missing in [nowhere, relative, other] {
        assert_eq!(missing, json!({"path": path, "state": "missing"}));
    }
    for found in [parent, category] {
        assert_eq!(found["state"], "elsewhere");
        assert_eq!(found["local"], "/srv/nas/finished/");
    }

    // The program has it at the same path, but may not open what DashNZB creates.
    {
        let mut arr = fake.0.lock();
        arr.mounts.clear();
        arr.closed = true;
    }
    assert_eq!(folder("").await, json!({"path": path, "state": "closed"}));
    assert_eq!(names(&downloads), [""; 0]);

    std::fs::remove_dir(&downloads).unwrap();
    assert_eq!(
        folder("").await,
        json!({"path": path, "state": "unwritable"})
    );
}

#[tokio::test]
async fn problems_are_reported_before_anything_changes() {
    let api = TestApiHarness::new(false).await;
    let (fake, address) = Fake::start("Sonarr", Vec::new()).await;
    let (_other, prowlarr) = Fake::start("Prowlarr", Vec::new()).await;
    let origin = format!("http://{address}");
    let own = api.host_port();
    let form = |app, url, key, own| {
        [
            ("app", app),
            ("url", url),
            ("key", key),
            ("dashnzb_url", own),
        ]
    };
    let closed = "http://127.0.0.1:9";
    let not_found = format!("Sonarr was not found at http://{prowlarr}");
    let no_answer =
        format!("No answer from {closed}. Check the address and that Sonarr is running");
    let refused = format!("Sonarr cannot reach DashNZB at {closed}");
    let no_dashnzb = format!("Sonarr cannot reach DashNZB at {origin}");
    let page = format!("{origin}/settings/general");
    for (form, expected) in [
        (
            form("", &address, KEY, &own),
            "Choose Sonarr, Radarr or Prowlarr",
        ),
        (form("sonarr", "", KEY, &own), "Enter the address of Sonarr"),
        (
            form("radarr", "ftp://nas", KEY, &own),
            "Invalid address. Example: http://192.168.1.10:7878",
        ),
        (
            form("sonarr", &address, " ", &own),
            "Enter the API key of Sonarr",
        ),
        (
            form("sonarr", &page, "SENTINEL_WRONG", &own),
            "Sonarr rejected the API key",
        ),
        (form("sonarr", &prowlarr, KEY, &own), &not_found),
        (form("sonarr", closed, KEY, &own), &no_answer),
        (
            form("sonarr", &address, KEY, ""),
            "Enter the address of DashNZB",
        ),
        (
            form("sonarr", &address, KEY, "http://nzb.example.com"),
            "Refusing to send API credentials over insecure HTTP to remote host 'nzb.example.com'; use HTTPS",
        ),
        (form("sonarr", &address, KEY, closed), &refused),
        (form("sonarr", &address, KEY, &origin), &no_dashnzb),
    ] {
        for mode in ["arr_check", "arr_connect"] {
            assert_eq!(error(&api, mode, &form).await, expected);
        }
    }
    assert_eq!(fake.changes(), [""; 0]);
    assert_eq!(categories(&api).len(), 1);

    // DashNZB itself turns the program away.
    api.engine
        .update_config(|cfg| cfg.host_whitelist = vec!["127.0.0.1".into()]);
    let by_name = format!("http://localhost:{}", api.addr.port());
    assert_eq!(
        error(&api, "arr_check", &form("sonarr", &page, KEY, &by_name)).await,
        "Add localhost to Allowed hosts, then check again"
    );
    done(&api, "arr_check", &form("sonarr", &page, KEY, &own)).await;
}

#[tokio::test]
async fn a_failure_part_way_can_be_continued() {
    let api = TestApiHarness::new(false).await;
    let old = client(7, "Nzbget", "NZBGet", "Series", 1);
    let (fake, address) = Fake::start("Sonarr", vec![old]).await;
    let own = api.host_port();
    let form = [
        ("app", "sonarr"),
        ("url", address.as_str()),
        ("key", KEY),
        ("dashnzb_url", own.as_str()),
        ("turn_off", "7"),
    ];
    // Another client of the same name appears, which the program refuses.
    let twin = client(8, "Nzbget", "NZBGet", "Series", 1);
    fake.0.lock().clients.push(twin);
    assert_eq!(
        error(&api, "arr_connect", &form).await,
        "Sonarr did not turn off NZBGet: Should be unique"
    );
    assert_eq!(fake.changes(), ["POST downloadclient"]);
    fake.0.lock().clients.retain(|c| c["id"] != 8);

    let result = done(&api, "arr_connect", &form).await;
    assert_eq!(result["connected"], true);
    assert_eq!(result["others"], json!([]));
    assert_eq!(fake.changes(), ["PUT downloadclient/7"]);
}

#[tokio::test]
async fn only_the_admin_can_connect_by_post() {
    let api = TestApiHarness::with_custom_state(|_| {}).await;
    let locked = TestApiHarness::with_url_base("", true).await;
    for mode in ["arr_check", "arr_connect"] {
        let form = [("app", "sonarr")];
        let resp = locked.post_form_resp(&format!("mode={mode}"), &form).await;
        assert_eq!(resp.status(), 403, "{mode}");
        let query = format!("mode={mode}&apikey=test-nzb-key");
        let resp = api.raw_post(&query).form(&form).send().await.unwrap();
        assert_eq!(resp.status(), 403, "{mode}");
        assert_eq!(api.get_status(&format!("mode={mode}")).await, 405, "{mode}");
    }
}
