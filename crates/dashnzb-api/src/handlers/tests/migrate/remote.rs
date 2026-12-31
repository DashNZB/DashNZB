//! Import from a running SABnzbd or NZBGet, played by loopback servers.

use super::*;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::Router;
use dashnzb_core::config::TlsVerifyLevel;
use parking_lot::Mutex;
use serde_json::json;
use std::collections::HashMap;

const API_KEY: &str = "SENTINEL_FULL_KEY_0011223344";
const NZB_KEY: &str = "SENTINEL_NZB_KEY_5566778899";
/// NZBGet accepts spaces around both.
const LOGIN: (&str, &str) = ("control ", " SENTINEL_CONTROL_PASS ");

type Form = HashMap<String, String>;
type Handler = dyn Fn(&Form) -> Response + Send + Sync;

#[derive(Clone)]
struct Mock {
    path: &'static str,
    answer: Arc<Handler>,
    /// Path and query, then form fields or the JSON-RPC body.
    seen: Arc<Mutex<Vec<(String, Form)>>>,
}

impl Mock {
    async fn start(
        path: &'static str,
        answer: impl Fn(&Form) -> Response + Send + Sync + 'static,
    ) -> (Self, String) {
        let mock = Self {
            path,
            answer: Arc::new(answer),
            seen: Arc::default(),
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let app = Router::new().fallback(serve).with_state(mock.clone());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (mock, address)
    }

    fn modes(&self) -> Vec<String> {
        let seen = self.seen.lock();
        seen.iter()
            .filter_map(|(_, f)| f.get("mode").cloned())
            .collect()
    }
}

/// Puts HTTPS in front of `address`, with a certificate of a new authority. Returns the
/// new address and the certificate of the authority.
pub(in super::super) async fn with_https(address: String) -> (String, String) {
    use rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair, KeyUsagePurpose};
    dashnzb_engine::http_client::ensure_rustls_crypto_provider();
    let mut authority = CertificateParams::default();
    authority.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    authority.key_usages = vec![KeyUsagePurpose::KeyCertSign];
    let authority_key = KeyPair::generate().unwrap();
    let authority = authority.self_signed(&authority_key).unwrap();
    let key = KeyPair::generate().unwrap();
    let certificate = CertificateParams::new(vec!["127.0.0.1".into()])
        .unwrap()
        .signed_by(&key, &authority, &authority_key)
        .unwrap();
    let key = rustls::pki_types::PrivatePkcs8KeyDer::from(key.serialize_der());
    let tls = rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(vec![certificate.der().clone()], key.into())
        .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(tls));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let https = format!("https://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let (acceptor, address) = (acceptor.clone(), address.clone());
            tokio::spawn(async move {
                let Ok(mut stream) = acceptor.accept(stream).await else {
                    return;
                };
                let mut plain = tokio::net::TcpStream::connect(address).await.unwrap();
                let _ = tokio::io::copy_bidirectional(&mut stream, &mut plain).await;
            });
        }
    });
    (https, authority.pem())
}

async fn serve(State(mock): State<Mock>, uri: Uri, headers: HeaderMap, body: Bytes) -> Response {
    let mut fields: Form = match serde_json::from_slice::<Value>(&body) {
        Ok(rpc) => [
            (
                "mode".to_owned(),
                rpc["method"].as_str().unwrap().to_owned(),
            ),
            ("params".to_owned(), rpc["params"].to_string()),
        ]
        .into(),
        Err(_) => url::form_urlencoded::parse(&body).into_owned().collect(),
    };
    if let Some(login) = headers.get(header::AUTHORIZATION) {
        fields.insert("login".into(), login.to_str().unwrap().to_owned());
    }
    mock.seen.lock().push((uri.to_string(), fields.clone()));
    if uri.path() != mock.path {
        return (StatusCode::NOT_FOUND, "<html>Not found</html>").into_response();
    }
    (mock.answer)(&fields)
}

fn ok(value: Value) -> Response {
    axum::Json(value).into_response()
}

fn refuse(message: &'static str) -> Response {
    (StatusCode::FORBIDDEN, message).into_response()
}

fn slot(id: usize, status: &str, archive: bool) -> Value {
    json!({
        "nzo_id": format!("SABnzbd_nzo_{id}"),
        "name": format!("Job {id}"),
        "nzb_name": format!("Job {id}.nzb"),
        "category": "tv",
        "status": status,
        "fail_message": "",
        "bytes": 1000 + id,
        "completed": 1_700_000_000 + id,
        "download_time": 5,
        "postproc_time": 6,
        "storage": format!("/downloads/Job {id}"),
        "path": format!("/incomplete/Job {id}"),
        "archive": archive,
        "stage_log": [{
            "name": "Source",
            "actions": ["https://indexer.invalid/get?apikey=SENTINEL_INDEXER_KEY&id=1"],
        }],
    })
}

/// SABnzbd with one job in post-processing, 250 finished ones and an archive.
fn sabnzbd(archived: usize) -> impl Fn(&Form) -> Response {
    let mut main = vec![slot(9999, "Extracting", false)];
    main.extend((0..250).map(|n| slot(n, if n == 3 { "Failed" } else { "Completed" }, false)));
    let archive: Vec<Value> = (1000..1000 + archived)
        .map(|n| slot(n, "Completed", true))
        .collect();
    move |form| {
        let field = |name: &str| form.get(name).map(String::as_str).unwrap_or_default();
        match field("mode") {
            "version" => return ok(json!({ "version": "4.5.5" })),
            "auth" => {
                return ok(json!({ "auth": match field("key") {
                    API_KEY => "apikey",
                    NZB_KEY => "nzbkey",
                    _ => "badkey",
                }}))
            }
            _ => {}
        }
        match field("apikey") {
            API_KEY => {}
            "" => return refuse("API Key Required"),
            _ => return refuse("API Key Incorrect"),
        }
        match field("mode") {
            "get_config" => ok(json!({ "config": {
                "misc": {
                    "api_key": API_KEY,
                    "nzb_key": NZB_KEY,
                    "direct_unpack": 1,
                    "schedlines": ["1 0 3 1234567 pause", "1 0 4 1234567 bad_action SENTINEL_FULL_KEY_0011223344"],
                },
                "servers": [
                    { "name": "news.main.invalid", "displayname": "Main", "host": "news.main.invalid", "port": 563,
                      "username": "me", "password": "**********", "connections": 20, "ssl": 1, "enable": 1 },
                    { "name": "news.block.invalid", "displayname": "Block", "host": "news.block.invalid", "port": 119,
                      "username": "me2", "password": "**********", "connections": 4, "ssl": 0, "enable": 1 },
                    { "name": "news.open.invalid", "displayname": "Open", "host": "news.open.invalid", "port": 119,
                      "username": "", "password": "", "connections": 2, "ssl": 0, "enable": 1 },
                ],
                "categories": [
                    { "name": "*", "order": 0, "pp": "3", "script": "None", "dir": "", "newzbin": "", "priority": 0 },
                    { "name": "tv", "order": 1, "pp": "", "script": "Default", "dir": "TV", "newzbin": "", "priority": -100 },
                ],
                "rss": [{ "name": "feed", "uri": ["https://indexer.invalid/rss?apikey=SENTINEL_INDEXER_KEY"],
                          "cat": "", "pp": "", "script": "", "enable": 1, "priority": -100 }],
            }})),
            "queue" => ok(json!({ "queue": { "noofslots": 2, "slots": [] } })),
            "history" => {
                let list = if field("archive") == "1" && archived > 0 {
                    &archive
                } else {
                    &main
                };
                let start: usize = field("start").parse().unwrap();
                let limit: usize = field("limit").parse().unwrap();
                let slots: Vec<_> = list.iter().skip(start).take(limit).collect();
                let processing = usize::from(std::ptr::eq(list, &main));
                ok(
                    json!({ "history": { "slots": slots, "noofslots": list.len(), "ppslots": processing } }),
                )
            }
            mode => panic!("unexpected mode {mode}"),
        }
    }
}

fn option(name: &str, value: &str) -> Value {
    json!({ "Name": name, "Value": value })
}

fn nzbget(restricted: bool) -> impl Fn(&Form) -> Response {
    use base64::Engine;
    let login = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(format!("{}:{}", LOGIN.0, LOGIN.1))
    );
    move |rpc| {
        if rpc.get("login") != Some(&login) {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        let private = |value: &'static str| if restricted { "***" } else { value };
        let result = match rpc["mode"].as_str() {
            "version" => json!("24.5"),
            "config" => json!([
                option("MainDir", "/downloads"),
                option("ControlUsername", private(LOGIN.0)),
                option("ControlPassword", private(LOGIN.1)),
                option("Server1.Active", "yes"),
                option("Server1.Name", "Main"),
                option("Server1.Host", "news.main.invalid"),
                option("Server1.Port", "563"),
                option("Server1.Username", private("me")),
                option("Server1.Password", private("SENTINEL_NEWS_PASS")),
                option("Server1.Encryption", "yes"),
                option("Server1.Connections", "8"),
                option("Category1.Name", "Movies"),
                option("Category1.DestDir", "/downloads/Movies"),
            ]),
            "listgroups" => json!([{ "NZBID": 9 }]),
            "history" => json!([
                { "NZBID": 1, "Kind": "NZB", "Name": "One", "NZBFilename": "One.nzb", "Status": "SUCCESS/ALL",
                  "HistoryTime": 1_700_000_000, "FileSizeLo": 1000, "FileSizeHi": 0, "Category": "Movies",
                  "DestDir": "/downloads/One", "FinalDir": "" },
                { "NZBID": 2, "Kind": "NZB", "Name": "Two", "NZBFilename": "Two.nzb", "Status": "FAILURE/UNPACK",
                  "HistoryTime": 1_700_000_100, "FileSizeLo": 1000, "FileSizeHi": 0, "Category": "",
                  "DestDir": "/downloads/Two", "FinalDir": "" },
                { "NZBID": 3, "Kind": "NZB", "Name": "Three", "Status": "DELETED/MANUAL", "HistoryTime": 1 },
            ]),
            method => panic!("unexpected method {method}"),
        };
        ok(json!({ "version": "1.1", "result": result }))
    }
}

async fn error(api: &TestApiHarness, form: &[(&str, &str)]) -> String {
    let resp = api.post_form_resp("mode=migrate_preview", form).await;
    assert_eq!(resp.status(), 400);
    let body: Value = resp.json().await.unwrap();
    assert_eq!(body["status"], false);
    body["error"].as_str().unwrap().to_owned()
}

fn history(api: &TestApiHarness) -> Vec<HistoryRecord> {
    let page = api
        .engine
        .recent_history_page(true, 0, 1000, jiff::Timestamp::now().as_second())
        .unwrap();
    page.0
}

#[tokio::test]
async fn sabnzbd_is_imported_from_its_address_and_api_key() {
    let (mock, address) = Mock::start("/sabnzbd/api", sabnzbd(2)).await;
    let api = TestApiHarness::new(false).await;
    let source = [
        ("source_app", "sabnzbd"),
        // Without a scheme and without the path that SABnzbd has by default.
        ("source_url", address.as_str()),
        ("source_key", API_KEY),
    ];

    let before = api.engine.config_snapshot();
    let resp = api.post_form_resp("mode=migrate_preview", &source).await;
    assert_eq!(resp.status(), 200);
    let text = resp.text().await.unwrap();
    assert!(!text.contains("SENTINEL"), "{text}");
    let preview: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(preview["format"], "sabnzbd");
    assert_eq!(preview["history"], 252);
    assert_eq!(preview["queued"], 2);
    assert_eq!(preview["rss_feeds"], 1);
    let needs: Vec<_> = preview["servers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["display_name"].as_str().unwrap(),
                s["needs_password"].as_bool().unwrap(),
            )
        })
        .collect();
    assert_eq!(needs, [("Block", true), ("Main", true), ("Open", false)]);
    assert_eq!(
        api.engine.config_snapshot().servers.len(),
        before.servers.len()
    );
    assert!(history(&api).is_empty());

    let mut apply = source.to_vec();
    apply.extend([
        ("import_history", "1"),
        ("server_passwords", r#"{"news.main.invalid":"typed-pass"}"#),
    ]);
    let result = api.post_form_json("mode=migrate_apply", &apply).await;
    assert_eq!(result["imported"]["servers"], 3);
    assert_eq!(result["imported"]["history"], 252);
    let warnings = result["warnings"].to_string();
    assert!(
        !warnings.contains("SENTINEL") && !warnings.contains("typed-pass"),
        "{warnings}"
    );
    assert!(warnings.contains("Server 'Block' is turned off until you enter its password"));
    let cfg = api.engine.config_snapshot();
    let server = |name: &str| cfg.servers.iter().find(|s| s.name == name).unwrap();
    assert_eq!(server("news.main.invalid").password, "typed-pass");
    assert!(server("news.main.invalid").enabled);
    assert_eq!(server("news.block.invalid").password, "");
    assert!(!server("news.block.invalid").enabled);
    assert!(server("news.open.invalid").enabled);
    // DashNZB keeps its own access keys.
    assert_eq!(
        (&cfg.api_key, &cfg.nzb_key),
        (&before.api_key, &before.nzb_key)
    );

    let records = history(&api);
    assert_eq!(records.len(), 252);
    let find = |id: &str| records.iter().find(|r| r.nzo_id == id);
    assert_eq!(find("SABnzbd_nzo_3").unwrap().status, "Failed");
    assert!(find("SABnzbd_nzo_1001").unwrap().archived);
    assert!(find("SABnzbd_nzo_9999").is_none());
    assert!(!format!("{records:?}").contains("SENTINEL"));

    let again = api.post_form_json("mode=migrate_apply", &apply).await;
    assert_eq!(again["imported"]["history"], 0);
    assert_eq!(again["skipped"]["servers"], 3);

    for (uri, form) in mock.seen.lock().iter() {
        assert!(!uri.contains("SENTINEL") && !uri.contains('?'), "{uri}");
        if form["mode"] == "version" {
            assert!(!form.contains_key("apikey"), "the key goes only to SABnzbd");
        }
    }
}

#[tokio::test]
async fn sabnzbd_without_an_archive_is_counted_once() {
    let (_mock, address) = Mock::start("/api", sabnzbd(0)).await;
    let api = TestApiHarness::new(false).await;
    let url = format!("http://{address}/config/general/");
    let source = [
        ("source_app", "sabnzbd"),
        ("source_url", url.as_str()),
        ("source_key", API_KEY),
        ("import_history", "1"),
        ("import_servers", "0"),
    ];
    let preview = api.post_form_json("mode=migrate_preview", &source).await;
    assert_eq!(preview["history"], 250);
    let result = api.post_form_json("mode=migrate_apply", &source).await;
    assert_eq!(result["imported"]["history"], 250);
    assert_eq!(result["imported"]["servers"], 0);
    assert_eq!(
        result["warnings"].to_string().matches("turned off").count(),
        0
    );
}

#[tokio::test]
async fn an_overwritten_server_keeps_its_known_password() {
    let (_mock, address) = Mock::start("/api", sabnzbd(0)).await;
    let api = TestApiHarness::new(false).await;
    let source = [
        ("source_app", "sabnzbd"),
        ("source_url", address.as_str()),
        ("source_key", API_KEY),
        ("import_categories", "0"),
        ("overwrite_existing", "1"),
    ];
    let import_over = |change: fn(&mut ServerConfig)| {
        let (api, source) = (&api, &source);
        async move {
            let mut stored = ServerConfig {
                name: "news.main.invalid".into(),
                host: "News.Main.invalid".into(),
                port: 563,
                ssl: true,
                username: "me".into(),
                password: "known-pass".into(),
                ..Default::default()
            };
            change(&mut stored);
            api.engine.update_config(|cfg| cfg.servers = vec![stored]);

            let preview = api.post_form_json("mode=migrate_preview", source).await;
            assert!(!preview.to_string().contains("known-pass"));
            let servers = preview["servers"].as_array().unwrap();
            let main = servers.iter().find(|s| s["display_name"] == "Main");
            let asked = main.unwrap()["needs_password"].as_bool().unwrap();

            api.post_form_json("mode=migrate_apply", source).await;
            let cfg = api.engine.config_snapshot();
            let main = cfg.servers.iter().find(|s| s.display_name == "Main");
            let main = main.unwrap();
            assert_eq!(asked, main.password.is_empty());
            assert_eq!(asked, !main.enabled);
            main.password.clone()
        }
    };

    assert_eq!(import_over(|_| {}).await, "known-pass");
    // The password belongs to another account, or would travel another way.
    let changes: [fn(&mut ServerConfig); 7] = [
        |s| s.username = "other".into(),
        |s| s.host = "news.other.invalid".into(),
        |s| s.port = 443,
        |s| s.ssl = false,
        |s| s.ssl_verify = TlsVerifyLevel::Strict,
        |s| s.use_proxy = false,
        |s| s.proxy_name = "tunnel".into(),
    ];
    for (n, change) in changes.into_iter().enumerate() {
        assert_eq!(import_over(change).await, "", "change {n}");
    }
}

#[tokio::test]
async fn a_password_changed_during_the_import_is_kept() {
    let api = TestApiHarness::new(false).await;
    let store = |engine: &NzbEngine, password: &str| {
        engine.update_config(|cfg| {
            cfg.servers = vec![ServerConfig {
                name: "news.main.invalid".into(),
                host: "news.main.invalid".into(),
                port: 563,
                ssl: true,
                username: "me".into(),
                password: password.into(),
                ..Default::default()
            }];
        });
    };
    store(&api.engine, "old-pass");
    let (answer, engine) = (sabnzbd(0), api.engine.clone());
    let (_mock, address) = Mock::start("/api", move |form| {
        if form["mode"] == "get_config" {
            store(&engine, "new-pass");
        }
        answer(form)
    })
    .await;
    let source = [
        ("source_app", "sabnzbd"),
        ("source_url", address.as_str()),
        ("source_key", API_KEY),
        ("overwrite_existing", "1"),
    ];
    api.post_form_json("mode=migrate_apply", &source).await;
    let cfg = api.engine.config_snapshot();
    let main = cfg.servers.iter().find(|s| s.display_name == "Main");
    assert_eq!(main.unwrap().password, "new-pass");
}

#[tokio::test]
async fn nzbget_is_imported_with_its_passwords() {
    let (mock, address) = Mock::start("/jsonrpc", nzbget(false)).await;
    let api = TestApiHarness::new(false).await;
    let source = [
        ("source_app", "nzbget"),
        ("source_url", address.as_str()),
        ("source_username", LOGIN.0),
        ("source_password", LOGIN.1),
        ("import_history", "1"),
    ];
    let resp = api.post_form_resp("mode=migrate_preview", &source).await;
    assert_eq!(resp.status(), 200);
    let text = resp.text().await.unwrap();
    assert!(!text.contains("SENTINEL"), "{text}");
    let preview: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(preview["format"], "nzbget");
    assert_eq!(preview["servers"][0]["needs_password"], false);
    assert_eq!(preview["history"], 2);
    assert_eq!(preview["queued"], 1);

    let result = api.post_form_json("mode=migrate_apply", &source).await;
    assert_eq!(result["imported"]["servers"], 1);
    assert_eq!(result["imported"]["history"], 2);
    let cfg = api.engine.config_snapshot();
    let server = cfg
        .servers
        .iter()
        .find(|s| s.host == "news.main.invalid")
        .unwrap();
    assert_eq!(
        (server.password.as_str(), server.enabled),
        ("SENTINEL_NEWS_PASS", true)
    );
    assert!(cfg.categories.iter().any(|c| c.name == "Movies"));
    let failed = history(&api).into_iter().find(|r| r.name == "Two").unwrap();
    assert_eq!(failed.fail_message, "NZBGet reported FAILURE/UNPACK");
    assert!(mock.modes().iter().all(|mode| mode != "editqueue"));
}

#[tokio::test]
async fn refused_connections_say_what_to_change() {
    let api = TestApiHarness::new(false).await;
    let sab = |url: &str, key: &str| {
        let form = [
            ("source_app", "sabnzbd".to_owned()),
            ("source_url", url.to_owned()),
            ("source_key", key.to_owned()),
        ];
        let api = &api;
        async move {
            let form: Vec<_> = form.iter().map(|(k, v)| (*k, v.as_str())).collect();
            let message = error(api, &form).await;
            assert!(!message.contains("SENTINEL"), "{message}");
            message
        }
    };

    let (_a, good) = Mock::start("/api", sabnzbd(0)).await;
    assert_eq!(sab("", API_KEY).await, "Enter the address of SABnzbd");
    assert_eq!(sab(&good, "").await, "Enter the API key of SABnzbd");
    assert_eq!(
        sab(&good, "SENTINEL_WRONG").await,
        "SABnzbd rejected the API key"
    );
    assert_eq!(
        sab(&good, NZB_KEY).await,
        "This is the NZB key of SABnzbd. Enter the API key instead"
    );
    assert_eq!(
        sab("ftp://nas", API_KEY).await,
        "Invalid address. Example: http://192.168.1.10:8080"
    );
    assert_eq!(
        sab("http://sab.example.com:8080", API_KEY).await,
        "Refusing to send API credentials over insecure HTTP to remote host 'sab.example.com'; use HTTPS"
    );

    // An unused port of this computer.
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = closed.local_addr().unwrap().port();
    drop(closed);
    assert_eq!(
        sab(&format!("127.0.0.1:{port}"), API_KEY).await,
        format!(
            "No answer from http://127.0.0.1:{port}. Check the address and that SABnzbd is running"
        )
    );

    let (_b, other) = Mock::start("/nothing", |_| ok(json!({}))).await;
    assert_eq!(
        sab(&other, API_KEY).await,
        format!("SABnzbd was not found at http://{other}")
    );
    let (moved, address) = Mock::start("/api", |_| {
        (
            StatusCode::MOVED_PERMANENTLY,
            [(header::LOCATION, "https://nas.lan:9090/api?x=1")],
        )
            .into_response()
    })
    .await;
    assert_eq!(
        sab(&address, API_KEY).await,
        format!("http://{address} redirects to https://nas.lan:9090. Enter that address instead")
    );
    assert!(moved
        .seen
        .lock()
        .iter()
        .all(|(_, form)| !form.contains_key("apikey")));

    let host_name = "SABnzbd refuses this host name. Enter its IP address instead";
    let exposure = "SABnzbd refuses access from this computer. Set External internet access to Full API in its settings";
    let (_c, by_name) = Mock::start("/api", |_| {
        refuse("Access denied - Hostname verification failed: https://sabnzbd.org/hostname-check")
    })
    .await;
    assert_eq!(sab(&by_name, API_KEY).await, host_name);
    let (_d, silent) = Mock::start("/api", |_| refuse("")).await;
    assert_eq!(sab(&silent, API_KEY).await, exposure);
    assert_eq!(
        sab(&silent.replace("127.0.0.1", "localhost"), API_KEY).await,
        host_name
    );
    let (_e, exposed) = Mock::start("/api", |_| {
        refuse("External internet access denied - https://sabnzbd.org/access-denied")
    })
    .await;
    assert_eq!(sab(&exposed, API_KEY).await, exposure);

    let nzb = |url: String, password: &'static str| {
        let api = &api;
        async move {
            let form = [
                ("source_app", "nzbget"),
                ("source_url", url.as_str()),
                ("source_username", LOGIN.0),
                ("source_password", password),
            ];
            error(api, &form).await
        }
    };
    let (_f, full) = Mock::start("/jsonrpc", nzbget(false)).await;
    assert_eq!(
        nzb(full, "wrong").await,
        "NZBGet rejected the username or password"
    );
    let (_g, limited) = Mock::start("/jsonrpc", nzbget(true)).await;
    assert_eq!(
        nzb(limited, LOGIN.1).await,
        "This NZBGet user cannot read all settings. Enter the main username and password of NZBGet"
    );
    assert_eq!(api.engine.config_snapshot().servers.len(), 1);
}

#[tokio::test]
async fn an_unknown_certificate_is_trusted_only_on_request() {
    let (mock, address) = Mock::start("/api", sabnzbd(0)).await;
    let (address, authority) = with_https(address).await;
    let api = TestApiHarness::new(false).await;
    let source = [
        ("source_app", "sabnzbd"),
        ("source_url", address.as_str()),
        ("source_key", API_KEY),
    ];

    for mode in ["mode=migrate_preview", "mode=migrate_apply"] {
        let refused = api.post_form_resp(mode, &source).await;
        assert_eq!(refused.status(), 400);
        let refused: Value = refused.json().await.unwrap();
        let message = format!("The certificate of {address} is not trusted");
        assert_eq!(refused["error"], message);
        assert_eq!(refused["can_trust_certificate"], true);
    }
    assert!(mock.seen.lock().is_empty());

    let mut trusted = source.to_vec();
    trusted.push(("source_trust_certificate", "1"));
    let preview = api.post_form_json("mode=migrate_preview", &trusted).await;
    assert_eq!(preview["history"], 250);

    // A known authority needs no exception.
    api.engine
        .update_config(|cfg| cfg.proxy.https_ca_pem = authority);
    let preview = api.post_form_json("mode=migrate_preview", &source).await;
    assert_eq!(preview["history"], 250);
}

#[tokio::test]
async fn certificates_outside_the_local_network_are_always_verified() {
    let (_mock, address) = Mock::start("/api", sabnzbd(0)).await;
    let (address, _authority) = with_https(address).await;
    for (target, trusted) in [
        ("https://nas.lan", true),
        ("https://sab.example.com", false),
    ] {
        let client = dashnzb_engine::http_client::build_http_client_for_own_app(
            &Default::default(),
            &target.parse().unwrap(),
            10,
            true,
        )
        .unwrap();
        let answer = client.get(&address).send().await;
        assert_eq!(answer.is_ok(), trusted, "{target}");
    }
}

#[tokio::test]
async fn a_history_over_the_limit_is_reported() {
    let listed = Arc::new(Mutex::new(0));
    let (good, total) = (sabnzbd(1), listed.clone());
    let (_mock, address) = Mock::start("/api", move |form| {
        if form["mode"] != "history" || form.contains_key("archive") {
            return good(form);
        }
        let slots = if form["start"] == "0" {
            vec![slot(1, "Completed", false)]
        } else {
            Vec::new()
        };
        ok(json!({ "history": { "slots": slots, "noofslots": *total.lock(), "ppslots": 0 } }))
    })
    .await;
    let source = [
        ("source_app", "sabnzbd"),
        ("source_url", address.as_str()),
        ("source_key", API_KEY),
        ("import_history", "1"),
    ];
    for (count, reported) in [(100_000, false), (100_001, true)] {
        *listed.lock() = count;
        let api = TestApiHarness::new(false).await;
        let result = api.post_form_json("mode=migrate_apply", &source).await;
        // The archive is a list of its own and is still read.
        assert_eq!(result["imported"]["history"], 2);
        let warnings = result["warnings"].to_string();
        assert_eq!(
            warnings.contains("stopped early: Only the newest 100000 jobs were imported"),
            reported,
            "{warnings}"
        );
    }
}

#[tokio::test]
async fn history_that_breaks_off_keeps_what_was_read() {
    let good = sabnzbd(0);
    let (_mock, address) = Mock::start("/api", move |form| {
        if form.get("start").is_some_and(|start| start == "200") {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        good(form)
    })
    .await;
    let api = TestApiHarness::new(false).await;
    let source = [
        ("source_app", "sabnzbd"),
        ("source_url", address.as_str()),
        ("source_key", API_KEY),
        ("import_history", "1"),
    ];
    let result = api.post_form_json("mode=migrate_apply", &source).await;
    assert_eq!(result["status"], true);
    assert_eq!(result["imported"]["servers"], 3);
    // The first page starts with the job that is still being processed.
    assert_eq!(result["imported"]["history"], 199);
    assert!(result["warnings"]
        .to_string()
        .contains("History import stopped early: SABnzbd answered with HTTP status 500"));
}
