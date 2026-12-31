const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const ui = join(__dirname, "../../crates/dashnzb-api/ui");
const read = file => readFileSync(join(ui, file), "utf8");
const catalogs = {};
for (const name of readdirSync(join(ui, "locales")).filter(n => n.endsWith(".json"))) {
  catalogs[name.slice(0, -5)] = JSON.parse(read("locales/" + name));
}
const script = read("views-config-fields.js");
const sections = [...read("index.html").matchAll(/src="[^"]*\/(views-config-[\w-]+\.js)/g)].map(([, name]) => read(name));
function setup(lang = "en") {
  const elements = { "settings-query": {}, "settings-search": { dataset: {} }, "settings-results": { replaceChildren() { this.innerHTML = ""; } } };
  const document = { documentElement: { lang }, getElementById: id => elements[id] };
  const app = {
    esc: String,
    state: { route: { tab: "config", configSection: "general" }, config: { misc: { api_key: "NEVER_INDEX_THIS" } } },
  };
  const window = { NZB_APP: app, NZB_LOCALES: catalogs };
  const ctx = vm.createContext({ document, window, Event, URL, setTimeout() {} });
  vm.runInContext(read("i18n.js"), ctx);
  vm.runInContext(script.replace("return { bindConfigValidation,", "return { SEARCH_FIELDS, findSettings, revealSetting, bindConfigValidation,"), ctx);
  return { app, document, window, elements, i18n: window.NZB_I18N, ...window.NZB_CONFIG_FIELDS() };
}

test("settings are searchable by section, localized label, English and raw key without reading values", () => {
  const { findSettings, SEARCH_FIELDS, i18n, queueChecks, ppChecks, duplicateChecks } = setup("ja");
  const meta = [{ key: "special_test", description: "Special description", current: "NEVER_INDEX_THIS" }];
  const find = query => findSettings(query, meta);
  assert.equal(find("direct_write")[0].id, "sw-directwrite");
  assert.equal(find("switches Direct Write")[0].id, "sw-directwrite");
  assert.equal(find("服务器 TLS")[0].section, "server");
  assert.equal(find("servers optional")[0].id, "srv-optional");
  assert.equal(find("indexers enabled")[0].id, "idx-en");
  assert.equal(find("sonarr")[0].section, "arr");
  assert.equal(find("special_test")[0].section, "special");
  assert.equal(find("NEVER_INDEX_THIS").length, 0);
  assert.equal(Object.keys(SEARCH_FIELDS).length, 13);
  const template = [read("views-config.js"), read("views-arr.js"), ...sections.filter(source => source !== script)].join("\n");
  const sharedChecks = new Set([...queueChecks, ...ppChecks, ...duplicateChecks].map(([id]) => id));
  for (const fields of Object.values(SEARCH_FIELDS)) {
    for (const [id, , label] of fields) {
      assert.ok(template.includes('"' + id + '"') || sharedChecks.has(id), id);
      const source = i18n.settingLabel(label, "en");
      for (const [lang, catalog] of Object.entries(catalogs)) {
        if (!label.includes("{column}")) assert.ok(catalog[source], lang + " " + source);
      }
      assert.ok(find(i18n.settingLabel(label, "ja")).some(item => item.id === id), id);
    }
  }
});

function listenPage(hostname, loopback, misc, origin = `http://${hostname}:8080`) {
  const page = setup();
  let field;
  page.app.uiSelect = opts => (field = opts);
  page.app.uiField = opts => (field = opts);
  page.app.state.authInfo = { client_loopback: loopback };
  page.app.state.config = { misc };
  page.window.location = { hostname, href: origin + "/config/general?x=1#y" };
  return { ...page, options: overridden => {
    page.listenField("g-host", misc, overridden);
    return { ...field, options: field.options && Array.from(field.options, ([value, label]) => `${value} = ${label}`) };
  } };
}

test("the listen address offers the addresses of the computer and keeps the saved one", () => {
  const own = ["10.0.0.20", "fd39::1"];
  const { options, selected } = listenPage("nas.lan", true, { host: "127.0.0.1", listen_addresses: own }).options(false);
  assert.equal(selected, "127.0.0.1");
  assert.deepEqual(options, [
    "127.0.0.1 = This computer only (127.0.0.1)", "localhost = This computer only (localhost)",
    ":: = All addresses", "0.0.0.0 = All IPv4 addresses", "10.0.0.20 = 10.0.0.20", "fd39::1 = fd39::1",
  ]);
  const ipv4 = listenPage("nas.lan", true, { host: "10.0.0.99", listen_addresses: ["10.0.0.20"] }).options(false);
  assert.ok(!ipv4.options.some(option => option.startsWith("::")), "no IPv6 choice without an IPv6 address");
  assert.equal(ipv4.options.at(-1), "10.0.0.99 = 10.0.0.99");
  assert.equal(ipv4.selected, "10.0.0.99");
  assert.equal(listenPage("nas.lan", true, { host: "[::]", listen_addresses: own }).options(false).selected, "::");
  const locked = listenPage("nas.lan", true, { host: "0.0.0.0" }).options(true);
  assert.equal(locked.disabled, true);
  assert.equal(locked.param, undefined);
});

test("limiting access to the computer itself asks first when the page came over the network", async () => {
  const asked = [];
  const ask = answer => async (_, message) => { asked.push(message); return answer; };
  const save = (page, host, answer) => page.confirmListen([["port", "8080"], ["host", host]], ask(answer));
  const remote = listenPage("192.168.1.5", false, { host: "0.0.0.0" });
  for (const host of ["127.0.0.1", "localhost", "::1"]) {
    assert.equal(await save(remote, host, false), false, host);
    assert.equal(await save(remote, host, true), true, host);
  }
  assert.equal(asked.length, 6);
  assert.match(asked[0], /you may lose access/);
  assert.equal(await save(remote, "::", false), true);
  assert.equal(await remote.confirmListen([["nice", "1"]], ask(false)), true);
  // Already saved, or opened on the computer itself: also through a proxy or an SSH tunnel.
  assert.equal(await save(listenPage("192.168.1.5", false, { host: "127.0.0.1" }), "127.0.0.1", false), true);
  assert.equal(await save(listenPage("nas.example.org", true, { host: "0.0.0.0" }), "127.0.0.1", false), true);
  assert.equal(asked.length, 6);
});

test("a changed listen address leads to the new page address", () => {
  const at = (hostname, host, more) => {
    const misc = { host, port: 9090, url_base: "/nzb/", ...more };
    const page = listenPage(hostname, true, misc);
    return [page.reconnectHost(misc), page.movedAddress(misc)];
  };
  assert.deepEqual(at("127.0.0.1", "0.0.0.0"), ["127.0.0.1", ""]);
  assert.deepEqual(at("[fd39::1]", "::"), ["[fd39::1]", ""]);
  assert.deepEqual(at("127.0.0.1", "10.0.0.20"), ["10.0.0.20", "http://10.0.0.20:9090/nzb"]);
  assert.deepEqual(at("localhost", "fd39::1", { url_base: "" }), ["[fd39::1]", "http://[fd39::1]:9090/"]);
  assert.deepEqual(at("localhost", "127.0.0.1"), ["127.0.0.1", ""]);
  assert.deepEqual(at("nas.example.org", "10.0.0.20"), ["10.0.0.20", ""]);
  // Through a proxy on the same computer: another device cannot open the loopback address.
  for (const host of ["127.0.0.1", "localhost", "::1"]) assert.equal(at("192.168.1.5", host)[1], "", host);
  // The configured port speaks HTTP only.
  const misc = { host: "10.0.0.20", port: 9090 };
  assert.equal(listenPage("127.0.0.1", true, misc, "https://127.0.0.1:8443").movedAddress(misc), "https://10.0.0.20:8443/");
});

test("legacy sequential mode resolves to the visible strategy only once", () => {
  const { findSettings } = setup();
  const legacy = { key: "sequential_postproc" };
  const strategy = { key: "postproc_strategy" };
  assert.equal(findSettings(legacy.key, [legacy])[0].key, legacy.key);
  assert.equal(findSettings(legacy.key, [legacy, strategy])[0].key, strategy.key);
  assert.equal(findSettings("postproc", [legacy, strategy]).filter(x => x.section === "special").length, 1);
});

test("a setting that another page edits is found there and not in Special", () => {
  const { findSettings } = setup();
  const pauseStages = ["pause_on_repair", "pause_on_unpack", "pause_on_script"];
  const meta = [...pauseStages, "quick_check_ext_ignore", "watch_dir_scan_secs", "allowed_root_dirs", "direct_unpack_threads", "par2_file_threads", "adaptive_pipeline"].map(key => ({ key }));
  const sections = key => Array.from(findSettings(key, meta), item => item.section);
  for (const key of [...pauseStages, "quick_check_ext_ignore"]) assert.deepEqual(sections(key), ["switches"], key);
  assert.deepEqual(sections("watch_dir_scan_secs"), ["folders"]);
  assert.deepEqual(sections("allowed_root_dirs"), ["folders"]);
  for (const key of ["direct_unpack_threads", "par2_file_threads"]) assert.deepEqual(sections(key), ["special"], key);
  // A server overrides the general value, so both places stay.
  assert.deepEqual(sections("adaptive_pipeline").sort(), ["server", "special"]);
});

test("CA search only links to the local advanced editor and never indexes PEM contents", () => {
  const { app, findSettings } = setup();
  assert.equal(findSettings("https_ca_pem", []).length, 0);
  app.state.config.misc.https_ca_pem = "SECRET_FIXTURE";
  const [match] = findSettings("https_ca_pem", []);
  assert.equal(match.section, "special");
  assert.equal(match.id, "spec-ca-pem");
  assert.equal(findSettings("SECRET_FIXTURE", []).length, 0);
});

test("keyboard selection waits for navigation, highlights a target and clears the query", () => {
  const { elements, app, bindSettingsSearch, resetSettingsSearch } = setup();
  const input = elements["settings-query"], list = elements["settings-results"];
  let arrive, highlighted;
  app.state.specialMeta = [];
  app.navigate = (tab, configSection, push, done) => {
    assert.equal(configSection, "proxy");
    app.state.route = { tab, configSection };
    arrive = done;
  };
  elements["px-global"] = {
    closest: () => null, tabIndex: 0, focus() {}, scrollIntoView() {},
    classList: { add(name) { highlighted = name; } },
  };
  bindSettingsSearch();
  input.value = "socks5";
  input.oninput();
  assert.match(list.innerHTML, /Proxy URL/);
  assert.doesNotMatch(list.innerHTML, /socks5_url/);
  const button = { dataset: { result: 0 }, closest: () => button, click: () => list.onclick({ target: button }) };
  list.querySelectorAll = () => [button];
  elements["settings-search"].onkeydown({ key: "Enter", target: input, preventDefault() {}, stopPropagation() {} });
  assert.equal(highlighted, undefined);
  arrive();
  assert.equal(highlighted, "setting-highlight");
  assert.equal(input.value, "");
  input.value = "test";
  resetSettingsSearch();
  assert.equal(input.value, "");
  assert.equal(list.hidden, true);
});

test("notification search only switches an untouched channel template", () => {
  const { elements, app, revealSetting } = setup();
  app.state.route.configSection = "notify";
  const form = elements["cfg-notify-form"] = {};
  app.state.dirtyForms = new Set([form]);
  let focused;
  const target = id => ({
    closest: () => null, tabIndex: 0, focus() { focused = id; }, scrollIntoView() {},
    classList: { add() {} },
  });
  const kind = elements["n-kind"] = target("n-kind");
  kind.value = "webhook";
  kind.dispatchEvent = () => { elements["n-smtp-host"] = target("n-smtp-host"); };
  const match = { section: "notify", id: "n-smtp-host" };
  revealSetting(match);
  assert.equal(kind.value, "webhook");
  assert.equal(focused, "n-kind");
  app.state.dirtyForms.clear();
  app.formSaved = editor => assert.equal(editor, form);
  revealSetting(match);
  assert.equal(kind.value, "smtp");
  assert.equal(focused, match.id);
});
