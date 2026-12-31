//! Adds DashNZB to a running Sonarr, Radarr or Prowlarr as its download client, and the
//! indexers of Prowlarr to DashNZB.

mod folder;
mod indexers;
mod remote;

use super::helpers::parse_bool_param;
use super::own_app::{check_scheme, failure, failure_message, parse_address, Failure};
use axum::http::StatusCode;
use dashnzb_core::config::{scrub_secrets_in_text, CategoryConfig, Config};
use dashnzb_core::error::NzbError;
use dashnzb_core::nzb::sanitize_dir_name;
use dashnzb_core::policy::category::resolve_category_dir;
use dashnzb_engine::engine::NzbEngine;
use folder::Folder;
use indexers::Indexers;
use remote::{Arr, Refusal};
use reqwest::Method;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use url::Url;

/// What connecting changes.
struct Plan {
    arr: Arr,
    /// DashNZB as a download client of the program.
    client: Value,
    /// The program has this client already, and it works.
    connected: bool,
    /// Why Prowlarr does not accept this client. DashNZB can still search its indexers.
    problem: Option<Failure>,
    category: String,
    category_exists: bool,
    /// The other download clients for Usenet that are turned on.
    others: Vec<Value>,
    queue: Vec<Value>,
    indexers: Vec<Value>,
}

impl Plan {
    async fn make(cfg: &Config, params: &HashMap<String, String>) -> Result<Self, Failure> {
        let arr = Arr::connect(cfg, params).await?;
        let own = own_address(cfg, param(params, "dashnzb_url"))?;
        if cfg.api_key.is_empty() {
            return Err(failure("Create the Admin API key of DashNZB first"));
        }
        let queue = async {
            if arr.imports() {
                arr.list("queue/details").await
            } else {
                Ok(Vec::new())
            }
        };
        let (clients, queue, indexers) =
            tokio::try_join!(arr.list("downloadclient"), queue, arr.list("indexer"),)?;

        let saved = clients
            .iter()
            .find(|client| is_sabnzbd(client) && has_address(client, &own))
            .or_else(|| {
                clients
                    .iter()
                    .find(|client| is_sabnzbd(client) && is_named(client, "DashNZB"))
            });
        let mut others: Vec<Value> = clients
            .iter()
            .filter(|client| {
                client["enable"] == true
                    && client["protocol"] == "usenet"
                    && saved.is_none_or(|saved| saved["id"] != client["id"])
            })
            .cloned()
            .collect();
        others.sort_by_key(|client| client["priority"].as_i64());

        let mut client = match saved {
            Some(saved) => saved.clone(),
            None => new_client(&arr, &clients, &others).await?,
        };
        let field = arr.category_field();
        let wanted = match field_value(&client, field).as_str().map(str::trim) {
            Some(category) if !category.is_empty() => category.to_owned(),
            _ => arr.usual_category().to_owned(),
        };
        // The program compares names exactly.
        let existing = cfg
            .categories
            .iter()
            .find(|category| category.name.eq_ignore_ascii_case(&wanted));
        let category_exists = existing.is_some();
        let category = existing.map_or(wanted, |category| category.name.clone());

        let mut plan = Self {
            arr,
            client: Value::Null,
            connected: false,
            problem: None,
            category,
            category_exists,
            others,
            queue,
            indexers,
        };
        let https = own.scheme() == "https";
        let same_settings = saved.is_some_and(|saved| {
            saved["enable"] == true
                && has_address(saved, &own)
                && field_value(saved, "useSsl") == &Value::Bool(https)
                && field_value(saved, field) == plan.category.as_str()
        });
        client["enable"] = true.into();
        set_field(&mut client, "host", own.host_str().into());
        set_field(&mut client, "port", own.port_or_known_default().into());
        set_field(&mut client, "useSsl", https.into());
        set_field(&mut client, "urlBase", own.path().trim_matches('/').into());
        set_field(&mut client, field, plan.category.as_str().into());
        // The program does not tell its key, only whether it works.
        if category_exists && same_settings {
            let test = plan
                .arr
                .change(Method::POST, "downloadclient/test", &client);
            plan.connected = test.await.is_ok();
        }
        set_field(&mut client, "apiKey", cfg.api_key.as_str().into());
        plan.client = client;
        if !plan.connected {
            let mut trial = plan.client.clone();
            if !category_exists {
                set_field(&mut trial, field, "*".into());
            }
            let test = plan.arr.change(Method::POST, "downloadclient/test", &trial);
            match test.await.map_err(|refusal| plan.refused(cfg, refusal)) {
                Err(problem) if plan.arr.imports() => return Err(problem),
                tested => plan.problem = tested.err(),
            }
        }
        Ok(plan)
    }

    /// Why the program did not accept DashNZB.
    fn refused(&self, cfg: &Config, refusal: Refusal) -> Failure {
        let app = self.arr.name();
        if !matches!(refusal.property.as_deref(), None | Some("Host")) {
            let reason = self.scrub(cfg, &refusal.reason);
            return failure(format!("{app} did not accept DashNZB: {reason}"));
        }
        let host = field_value(&self.client, "host")
            .as_str()
            .unwrap_or_default();
        let allowed = &cfg.host_whitelist;
        if !allowed.is_empty() && !allowed.iter().any(|h| crate::auth::same_host(host, h)) {
            return failure(format!("Add {host} to Allowed hosts, then check again"));
        }
        let address = client_address(&self.client);
        failure(format!("{app} cannot reach DashNZB at {address}"))
    }

    fn scrub(&self, cfg: &Config, text: &str) -> String {
        scrub_secrets_in_text(text, &[cfg.api_key.clone(), self.arr.key().to_owned()])
    }

    /// Downloads of a client that the program has not imported yet.
    fn waiting(&self, client: &Value) -> usize {
        self.queue
            .iter()
            .filter(|item| {
                item["downloadClient"] == client["name"]
                    && !matches!(
                        item["trackedDownloadState"].as_str(),
                        Some("imported" | "failed" | "ignored")
                    )
            })
            .map(|item| item["downloadId"].as_str().unwrap_or_default())
            .collect::<HashSet<_>>()
            .len()
    }

    /// Indexers whose downloads go to this client only.
    fn indexers(&self, client: &Value) -> Vec<&str> {
        self.indexers
            .iter()
            .filter(|indexer| indexer["downloadClientId"] == client["id"])
            .filter_map(|indexer| indexer["name"].as_str())
            .collect()
    }

    /// Whether the program can read the downloads of the category, if it imports them.
    async fn folder(&self, cfg: &Config, local: &str) -> Result<Option<Folder>, Failure> {
        if !self.arr.imports() {
            return Ok(None);
        }
        let saved = cfg.categories.iter().find(|c| c.name == self.category);
        let dir = saved.map_or_else(|| sanitize_dir_name(&self.category), |c| c.dir.clone());
        let (path, _) = resolve_category_dir(&cfg.complete_dir, &dir);
        let host = field_value(&self.client, "host");
        let mut hints: Vec<String> = self
            .queue
            .iter()
            .filter_map(|item| item["outputPath"].as_str())
            .map(str::to_owned)
            .collect();
        for library in self.arr.list("rootfolder").await? {
            hints.extend(library["path"].as_str().map(str::to_owned));
        }
        Folder::check(
            &self.arr,
            cfg,
            (path, &cfg.complete_dir),
            host,
            local,
            hints,
        )
        .await
        .map(Some)
    }

    /// What DashNZB can search through the program, if that is Prowlarr.
    fn searchable(&self) -> Option<Indexers> {
        (!self.arr.imports()).then(|| Indexers::new(&self.arr, &self.indexers))
    }

    fn report(&self, cfg: &Config, folder: Option<&Folder>) -> Value {
        let others: Vec<Value> = self
            .others
            .iter()
            .map(|client| {
                json!({
                    "id": client["id"],
                    "name": client["name"],
                    "waiting": self.waiting(client),
                    "indexers": self.indexers(client),
                })
            })
            .collect();
        json!({
            "status": true,
            "app": self.arr.id(),
            "connected": self.connected,
            "client": self.client["name"],
            "client_problem": self.problem.as_ref().map(failure_message),
            "client_exists": self.client["id"].as_i64().is_some_and(|id| id > 0),
            "category": self.category,
            "category_exists": self.category_exists,
            "folder": folder.map(Folder::report),
            "others": others,
            "indexers": self.searchable().map(|indexers| indexers.report(cfg)),
        })
    }

    async fn apply(
        &self,
        engine: &NzbEngine,
        cfg: &Config,
        folder: Option<&Folder>,
        params: &HashMap<String, String>,
    ) -> Result<(), Failure> {
        let add_client = self.arr.imports() || parse_bool_param(params.get("add_client"), true);
        if let Some(problem) = self.problem.as_ref().filter(|_| add_client) {
            return Err(problem.clone());
        }
        if let Some(indexers) = self.searchable() {
            let ids = ids(params, "indexers");
            indexers.check(&ids)?;
            indexers.add(engine, &ids)?;
        }
        if !add_client {
            return Ok(());
        }
        if !self.category_exists {
            create_category(engine, &self.category)?;
        }
        if let Some(folder) = folder {
            folder.create().await;
            if parse_bool_param(params.get("add_mapping"), false) {
                folder.add_mapping(&self.arr).await.map_err(|refusal| {
                    failure(format!(
                        "{} did not accept the path mapping: {}",
                        self.arr.name(),
                        self.scrub(cfg, &refusal.reason)
                    ))
                })?;
            }
        }
        if !self.connected {
            let saved = match self.client["id"].as_i64().filter(|id| *id > 0) {
                Some(id) => self.save(id, &self.client).await,
                None => {
                    self.arr
                        .change(Method::POST, "downloadclient", &self.client)
                        .await
                }
            };
            saved.map_err(|refusal| self.refused(cfg, refusal))?;
        }
        let turn_off = ids(params, "turn_off");
        for client in &self.others {
            let Some(id) = client["id"].as_i64().filter(|id| turn_off.contains(id)) else {
                continue;
            };
            let mut client = client.clone();
            client["enable"] = false.into();
            self.save(id, &client).await.map_err(|refusal| {
                failure(format!(
                    "{} did not turn off {}: {}",
                    self.arr.name(),
                    client["name"].as_str().unwrap_or_default(),
                    self.scrub(cfg, &refusal.reason)
                ))
            })?;
        }
        Ok(())
    }

    async fn save(&self, id: i64, client: &Value) -> Result<(), Refusal> {
        self.arr
            .change(Method::PUT, &format!("downloadclient/{id}"), client)
            .await
    }
}

/// Shows what connecting changes. Nothing is changed.
pub(super) async fn handle_arr_check(
    engine: &NzbEngine,
    params: &HashMap<String, String>,
) -> (StatusCode, Value) {
    let cfg = engine.config_snapshot();
    match check(&cfg, params).await {
        Ok((plan, folder)) => (StatusCode::OK, plan.report(&cfg, folder.as_ref())),
        Err(failure) => failure,
    }
}

/// Makes the changes and checks the result. Trying again after a failure continues from there.
pub(super) async fn handle_arr_connect(
    engine: &NzbEngine,
    params: &HashMap<String, String>,
) -> (StatusCode, Value) {
    let cfg = engine.config_snapshot();
    let applied = match check(&cfg, params).await {
        Ok((plan, folder)) => plan.apply(engine, &cfg, folder.as_ref(), params).await,
        Err(failure) => Err(failure),
    };
    match applied {
        Ok(()) => handle_arr_check(engine, params).await,
        Err(failure) => failure,
    }
}

async fn check(
    cfg: &Config,
    params: &HashMap<String, String>,
) -> Result<(Plan, Option<Folder>), Failure> {
    let plan = Plan::make(cfg, params).await?;
    let folder = plan.folder(cfg, param(params, "local_path")).await?;
    Ok((plan, folder))
}

fn param<'a>(params: &'a HashMap<String, String>, name: &str) -> &'a str {
    params.get(name).map_or("", |value| value.trim())
}

fn ids(params: &HashMap<String, String>, name: &str) -> HashSet<i64> {
    param(params, name)
        .split(',')
        .filter_map(|id| id.trim().parse().ok())
        .collect()
}

/// The address at which the program finds DashNZB. It sends the Admin API key there.
fn own_address(cfg: &Config, raw: &str) -> Result<Url, Failure> {
    if raw.is_empty() {
        return Err(failure("Enter the address of DashNZB"));
    }
    let address = parse_address(raw, cfg.port).ok_or_else(|| {
        failure(format!(
            "Invalid address. Example: http://192.168.1.10:{}",
            cfg.port
        ))
    })?;
    check_scheme(&address)?;
    Ok(address)
}

/// The settings for a new client, with those of the client it takes over from.
async fn new_client(arr: &Arr, clients: &[Value], others: &[Value]) -> Result<Value, Failure> {
    let mut client = arr
        .list("downloadclient/schema")
        .await?
        .into_iter()
        .find(is_sabnzbd)
        .ok_or_else(|| arr.unreadable())?;
    if let Some(client) = client.as_object_mut() {
        client.remove("presets");
    }
    // Names are unique in the program.
    let mut name = "DashNZB".to_owned();
    let mut number = 1;
    while clients.iter().any(|client| is_named(client, &name)) {
        number += 1;
        name = format!("DashNZB {number}");
    }
    client["name"] = name.into();

    let Some(old) = others
        .iter()
        .find(|old| is_sabnzbd(old) || old["implementation"] == "Nzbget")
    else {
        return Ok(client);
    };
    for setting in [
        "priority",
        "tags",
        "removeCompletedDownloads",
        "removeFailedDownloads",
    ] {
        if !old[setting].is_null() {
            client[setting] = old[setting].clone();
        }
    }
    let mut fields = vec![arr.category_field()];
    // The priorities of NZBGet are other numbers.
    if is_sabnzbd(old) {
        fields.extend(arr.priority_fields());
    }
    for field in fields {
        let value = field_value(old, field);
        if !value.is_null() {
            set_field(&mut client, field, value.clone());
        }
    }
    Ok(client)
}

fn create_category(engine: &NzbEngine, name: &str) -> Result<(), Failure> {
    engine
        .try_update_config_with::<_, NzbError, _>(|cfg| {
            if !cfg
                .categories
                .iter()
                .any(|c| c.name.eq_ignore_ascii_case(name))
            {
                cfg.categories.push(CategoryConfig {
                    name: name.to_owned(),
                    order: 10,
                    dir: sanitize_dir_name(name),
                    ..Default::default()
                });
            }
            Ok(())
        })
        .map_err(|e| failure(format!("Could not save settings: {e}")))
}

fn is_sabnzbd(client: &Value) -> bool {
    client["implementation"] == "Sabnzbd"
}

fn is_named(client: &Value, name: &str) -> bool {
    client["name"]
        .as_str()
        .is_some_and(|n| n.trim().eq_ignore_ascii_case(name))
}

fn has_address(client: &Value, address: &Url) -> bool {
    let text = |name| field_value(client, name).as_str().unwrap_or_default();
    address
        .host_str()
        .is_some_and(|host| host.eq_ignore_ascii_case(text("host").trim()))
        && field_value(client, "port").as_u64() == address.port_or_known_default().map(u64::from)
        && text("urlBase").trim_matches('/') == address.path().trim_matches('/')
}

fn client_address(client: &Value) -> String {
    let text = |name| field_value(client, name).as_str().unwrap_or_default();
    let scheme = if field_value(client, "useSsl") == &Value::Bool(true) {
        "https"
    } else {
        "http"
    };
    let address = format!(
        "{scheme}://{}:{}/{}",
        text("host"),
        field_value(client, "port"),
        text("urlBase").trim_matches('/')
    );
    address.trim_end_matches('/').to_owned()
}

fn field_value<'a>(client: &'a Value, name: &str) -> &'a Value {
    client["fields"]
        .as_array()
        .and_then(|fields| fields.iter().find(|field| field["name"] == name))
        .map_or(&Value::Null, |field| &field["value"])
}

fn set_field(client: &mut Value, name: &str, value: Value) {
    let Some(fields) = client["fields"].as_array_mut() else {
        return;
    };
    match fields.iter_mut().find(|field| field["name"] == name) {
        Some(field) => field["value"] = value,
        None => fields.push(json!({ "name": name, "value": value })),
    }
}
