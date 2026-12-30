//! Settings and history as the SABnzbd and NZBGet APIs report them.

use super::queue::legacy_history_record;
use super::LegacySections;
use crate::config::redact_urls_in_text;
use crate::state::HistoryRecord;
use serde_json::Value;
use std::collections::HashMap;

/// Sections of the `config` object in SABnzbd's `mode=get_config` answer. It has the
/// keywords of `sabnzbd.ini`, with typed values and lists of named entries.
pub(super) fn sabnzbd_sections(config: &Value) -> LegacySections {
    let plain = |name: &str| {
        config
            .get(name)
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter_map(|(key, value)| Some((key.to_ascii_lowercase(), ini_value(value)?)))
            .collect::<HashMap<_, _>>()
    };
    let named = |section: &str| {
        config
            .get(section)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_object)
            .filter_map(|entry| {
                let name = entry.get("name")?.as_str()?.trim();
                (!name.is_empty()).then(|| (name.to_owned(), entry))
            })
            .collect::<Vec<_>>()
    };
    let entries = |section: &str| {
        named(section)
            .into_iter()
            .map(|(name, entry)| {
                let values = entry
                    .iter()
                    .filter_map(|(key, value)| Some((key.to_ascii_lowercase(), ini_value(value)?)))
                    .collect::<HashMap<_, _>>();
                (name, values)
            })
            .collect::<HashMap<_, _>>()
    };

    let mut rss_filters = HashMap::new();
    for (name, entry) in named("rss") {
        let mut filters: Vec<(u32, Vec<String>)> = entry
            .iter()
            .filter_map(|(key, value)| {
                let index = key.strip_prefix("filter")?.parse().ok()?;
                let fields = value.as_array()?.iter();
                Some((
                    index,
                    fields.map(|v| scalar(v).unwrap_or_default()).collect(),
                ))
            })
            .collect();
        filters.sort_by_key(|(index, _)| *index);
        rss_filters.insert(name, filters.into_iter().map(|(_, f)| f).collect());
    }
    let schedule_lines = config
        .pointer("/misc/schedlines")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect();

    LegacySections {
        misc: plain("misc"),
        servers: entries("servers"),
        categories: entries("categories"),
        sorters: entries("sorters"),
        rss_feeds: entries("rss"),
        rss_filters,
        apprise: plain("apprise"),
        nscript: plain("nscript"),
        ncenter: plain("ncenter"),
        schedule_lines,
    }
}

fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.trim().to_owned()),
        Value::Bool(b) => Some(if *b { "1" } else { "0" }.to_owned()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// One API value in the syntax `sabnzbd.ini` uses for it.
fn ini_value(value: &Value) -> Option<String> {
    let Value::Array(items) = value else {
        return scalar(value);
    };
    let items: Vec<String> = items
        .iter()
        .filter_map(scalar)
        .filter(|item| !item.is_empty())
        .map(|item| {
            if !item.contains([',', '"', '\'']) {
                item
            } else if item.contains('"') {
                format!("'{item}'")
            } else {
                format!("\"{item}\"")
            }
        })
        .collect();
    Some(items.join(", "))
}

/// The `nzbget.conf` lines for the options that NZBGet's `config` method returns.
pub fn nzbget_conf_from_api(options: &Value) -> String {
    let mut out = String::new();
    for option in options.as_array().into_iter().flatten() {
        let (Some(name), Some(value)) = (
            option.get("Name").and_then(Value::as_str),
            option.get("Value").and_then(Value::as_str),
        ) else {
            continue;
        };
        if name.is_empty() || name.contains(['=', '[', '#', ';', '\r', '\n']) {
            continue;
        }
        out.push_str(name);
        out.push('=');
        out.push_str(&value.replace(['\r', '\n'], " "));
        out.push('\n');
    }
    out
}

/// A finished job from SABnzbd's `mode=history` answer. `None` for a job that is still
/// being processed there.
pub fn sabnzbd_history_record(slot: &Value) -> Option<HistoryRecord> {
    let status = slot.get("status")?.as_str()?;
    if !matches!(status, "Completed" | "Failed") {
        return None;
    }
    slot.get("nzo_id")?.as_str().filter(|id| !id.is_empty())?;
    let mut rec = legacy_history_record(slot, String::new);
    // `retry` tells that SABnzbd can retry the job, not how often it did.
    rec.retry_count = 0;
    // Only a retry needs it, and the NZB for one stays in SABnzbd.
    rec.password = None;
    rec.fail_message = redact_urls_in_text(&rec.fail_message);
    // The source stage holds the download URL with the API key of the indexer.
    for action in rec.stage_log.iter_mut().flat_map(|s| &mut s.actions) {
        *action = redact_urls_in_text(action);
    }
    Some(rec)
}

/// A finished download from NZBGet's `history` method. `None` for deleted items and for
/// URLs that never became a download.
pub fn nzbget_history_record(item: &Value) -> Option<HistoryRecord> {
    let text = |key: &str| item.get(key).and_then(Value::as_str).unwrap_or("").trim();
    let int = |key: &str| item.get(key).and_then(Value::as_i64).unwrap_or(0);
    if !matches!(text("Kind"), "NZB" | "") {
        return None;
    }
    let source_status = text("Status");
    let completed = match source_status.split_once('/')? {
        ("SUCCESS", _) | ("WARNING", "SCRIPT" | "HEALTH") => true,
        ("WARNING" | "FAILURE", _) => false,
        _ => return None,
    };
    let id = int("NZBID");
    let time = int("HistoryTime");
    let name = [text("Name"), text("NZBName"), text("NZBFilename")]
        .into_iter()
        .find(|name| !name.is_empty())?
        .to_owned();
    let nzb_name = match text("NZBFilename") {
        "" => format!("{name}.nzb"),
        file => file.to_owned(),
    };
    let path = text("DestDir").to_owned();
    let storage = match text("FinalDir") {
        "" => path.clone(),
        dir => dir.to_owned(),
    };
    // Two 32-bit halves. Some versions print the lower one as a signed number.
    let half = |key: &str| (int(key) & 0xffff_ffff) as u64;
    Some(HistoryRecord {
        nzo_id: format!("nzbget_{id}_{time}"),
        name,
        nzb_name,
        category: match text("Category") {
            "" => "*".to_owned(),
            category => category.to_owned(),
        },
        pp: "D".into(),
        script: "None".into(),
        status: if completed { "Completed" } else { "Failed" }.into(),
        fail_message: if completed {
            String::new()
        } else {
            format!("NZBGet reported {source_status}")
        },
        bytes: half("FileSizeHi") << 32 | half("FileSizeLo"),
        storage,
        path,
        completed: time,
        download_time: int("DownloadTimeSec").max(0) as u64,
        postproc_time: int("PostTotalTimeSec").max(0) as u64,
        archived: false,
        stage_log: Vec::new(),
        retry_count: 0,
        password: None,
        failure_url: None,
        content_hash: String::new(),
        perf_telemetry: None,
        stage_timings: None,
    })
}
