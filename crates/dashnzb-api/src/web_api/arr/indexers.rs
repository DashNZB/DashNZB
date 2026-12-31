//! The Usenet indexers of Prowlarr, which DashNZB searches through it.

use super::super::own_app::{failure, Failure};
use super::remote::Arr;
use dashnzb_core::config::{redact_urls_in_text, Config, IndexerConfig};
use dashnzb_core::indexer_policy::{IndexerFormInput, IndexerKeyIntent};
use dashnzb_engine::engine::NzbEngine;
use dashnzb_engine::http_redirect::is_local_or_lan_host;
use serde_json::{json, Value};
use std::collections::HashSet;
use url::Url;

pub(super) struct Indexers {
    found: Vec<Found>,
    key: String,
    /// In this network, where a proxy usually does not get to.
    local: bool,
    /// Why DashNZB cannot search through Prowlarr.
    problem: Option<&'static str>,
}

struct Found {
    id: i64,
    name: String,
    url: String,
}

/// What DashNZB has of an indexer.
enum Known<'a> {
    Nothing,
    Current,
    /// With an earlier address or key of Prowlarr.
    Outdated(&'a IndexerConfig),
    /// Another indexer has its name.
    Namesake,
}

impl Found {
    fn known<'a>(&self, cfg: &'a Config, key: &str) -> Known<'a> {
        let has_name = |indexer: &&IndexerConfig| indexer.name.eq_ignore_ascii_case(&self.name);
        let path = format!("/{}/api", self.id);
        let at_path = |indexer: &&IndexerConfig| {
            Url::parse(&indexer.url).is_ok_and(|url| url.path().ends_with(&path))
        };
        let saved = &cfg.indexers;
        let same_url = saved.iter().find(|indexer| indexer.url == self.url);
        match same_url.or_else(|| saved.iter().filter(has_name).find(at_path)) {
            Some(same) if same.url == self.url && same.api_key == key => Known::Current,
            Some(old) => Known::Outdated(old),
            None if saved.iter().any(|indexer| has_name(&indexer)) => Known::Namesake,
            None => Known::Nothing,
        }
    }

    /// Names are unique in DashNZB.
    fn free_name(&self, cfg: &Config) -> String {
        let mut name = format!("{} (Prowlarr)", self.name);
        let mut number = 1;
        while cfg
            .indexers
            .iter()
            .any(|indexer| indexer.name.eq_ignore_ascii_case(&name))
        {
            number += 1;
            name = format!("{} (Prowlarr {number})", self.name);
        }
        name
    }
}

impl Indexers {
    /// Those of `indexers` that DashNZB can search.
    pub(super) fn new(arr: &Arr, indexers: &[Value]) -> Self {
        let base = arr.base();
        let mut found: Vec<Found> = indexers
            .iter()
            .filter(|indexer| {
                indexer["protocol"] == "usenet"
                    && indexer["enable"] == true
                    && indexer["supportsSearch"] != false
            })
            .filter_map(|indexer| {
                let id = indexer["id"].as_i64()?;
                let mut url = base.clone();
                url.set_path(&format!("{}/{id}/api", base.path().trim_end_matches('/')));
                Some(Found {
                    id,
                    name: indexer["name"].as_str()?.trim().to_owned(),
                    url: url.into(),
                })
            })
            .collect();
        found.sort_by_key(|indexer| indexer.name.to_lowercase());
        let problem = arr.trusts_any_certificate().then_some(
            "Adding indexers requires a trusted certificate. Enter the http:// address of Prowlarr",
        );
        Self {
            found,
            key: arr.key().to_owned(),
            local: is_local_or_lan_host(&base),
            problem,
        }
    }

    pub(super) fn report(&self, cfg: &Config) -> Value {
        let found: Vec<Value> = self
            .found
            .iter()
            .map(|indexer| {
                let state = match indexer.known(cfg, &self.key) {
                    Known::Nothing => "new",
                    Known::Current => "added",
                    Known::Outdated(_) => "outdated",
                    Known::Namesake => "name_taken",
                };
                json!({ "id": indexer.id, "name": indexer.name, "state": state })
            })
            .collect();
        json!({ "problem": self.problem, "found": found })
    }

    /// Whether these can be added.
    pub(super) fn check(&self, ids: &HashSet<i64>) -> Result<(), Failure> {
        match self.problem {
            Some(problem) if !ids.is_empty() => Err(failure(problem)),
            _ => Ok(()),
        }
    }

    pub(super) fn add(&self, engine: &NzbEngine, ids: &HashSet<i64>) -> Result<(), Failure> {
        for indexer in self.found.iter().filter(|found| ids.contains(&found.id)) {
            let cfg = engine.config_snapshot();
            let (name, saved) = match indexer.known(&cfg, &self.key) {
                Known::Current => continue,
                Known::Nothing => (indexer.name.clone(), None),
                Known::Namesake => (indexer.free_name(&cfg), None),
                Known::Outdated(saved) => (saved.name.clone(), Some(saved)),
            };
            let input = IndexerFormInput {
                name,
                url: Some(indexer.url.clone()),
                key_intent: IndexerKeyIntent::Replace(self.key.clone()),
                enabled: None,
                categories: None,
                expected_version: None,
                expected_revision: saved.map(|saved| saved.revision),
                submitted_masked_key: false,
                use_proxy: self.local.then_some(false),
                api_limit_count: None,
                api_limit_window_hours: None,
            };
            engine
                .save_indexer_target_atomic(input, saved.map(|saved| saved.id.as_str()))
                .map_err(|e| {
                    let reason = redact_urls_in_text(&e.to_string());
                    failure(format!("Could not save settings: {reason}"))
                })?;
        }
        Ok(())
    }
}
