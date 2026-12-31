// Run with node --test tools/webui/test_webui_i18n.cjs. No browser or npm packages required.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const ui = join(__dirname, "../../crates/dashnzb-api/ui");
const read = (path) => readFileSync(join(ui, path), "utf8");
const html = read("index.html");
// Keep setting-label and navigation checks in the regular WebUI CI suite.
require("./webui_settings_cases.cjs");
const catalogs = {};
const window = { NZB_LOCALES: catalogs };
const document = { documentElement: { lang: "en" } };
vm.runInNewContext(read("i18n.js"), { window, document, Intl });
const i18n = window.NZB_I18N;
for (const [lang] of i18n.languages) {
  if (lang !== "en") catalogs[lang] = JSON.parse(read(`locales/${lang}.json`));
}

// The top level of a call's first argument, with nested calls, arrays and objects left out.
function firstArgument(source, open) {
  let depth = 0, quote = null, flat = "";
  for (let i = open + 1; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (depth === 0) flat += c === "\\" ? c + source[i + 1] : c;
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("([{".includes(c)) { depth++; continue; }
    else if (")]}".includes(c)) { if (depth-- === 0) break; continue; }
    else if (c === "," && depth === 0) break;
    if (depth === 0) flat += c;
  }
  return flat;
}

// Every literal a translation call can receive as its key, including each branch of a
// conditional or fallback. Empty, compared and concatenated literals are not keys.
function translationKeys(source) {
  const keys = [];
  for (const call of source.matchAll(/(?:\btr|I18N\.t|this\.t|\btextWithCode)\(/g)) {
    const arg = firstArgument(source, call.index + call[0].length - 1);
    for (const lit of arg.matchAll(/"(?:\\.|[^"\\])*"/g)) {
      const before = arg.slice(0, lit.index), after = arg.slice(lit.index + lit[0].length);
      if (/(?:[=!]=|\+)\s*$/.test(before) || /^\s*(?:[=!]=|\+)/.test(after)) continue;
      if (lit[0] !== '""') keys.push(JSON.parse(lit[0]));
    }
  }
  return keys;
}

test("every static UI label has a translation in each selectable language", () => {
  const labels = new Set();
  for (const [, key] of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) {
    labels.add(i18n.t(key.replaceAll("&amp;", "&").replaceAll("&quot;", '"')));
  }
  for (const [, desc] of html.matchAll(/desc: "([^"]+)"/g)) labels.add(desc);
  for (const file of [
    "core.js",
    "views-config-fields.js",
    "views-config.js",
    "views-config-providers.js",
    "views-config-automation.js",
    "views-arr.js",
    "views-main.js",
    "views-queue.js",
    "views-history.js",
    "views-search.js",
    "views-wizard.js",
    "views-status.js",
    "i18n.js",
  ]) {
    for (const key of translationKeys(read(file))) labels.add(i18n.t(key));
  }
  for (const [lang, catalog] of Object.entries(catalogs)) {
    const missing = [...labels].filter((key) => !Object.hasOwn(catalog, key));
    assert.deepEqual(missing, [], lang);
  }
});

test("locale aliases, interpolation and user data", () => {
  assert.equal(i18n.normalize("zh_CN"), "zh");
  assert.equal(i18n.normalize("zh-Hant-HK"), "zh-TW");
  assert.equal(i18n.normalize("es-MX"), "es");
  assert.equal(i18n.normalize("de-AT"), "de");
  assert.equal(i18n.normalize("fr-CA"), "fr");
  assert.equal(i18n.normalize("nl-BE"), "nl");
  assert.equal(i18n.normalize("pt-BR"), "pt");
  assert.equal(i18n.normalize("it-CH"), "it");
  assert.equal(i18n.normalize("th-TH"), "th");
  assert.equal(i18n.normalize("unsupported"), "en");
  for (const [lang] of i18n.languages) {
    window.NZB_PREFS = { get: () => ({ lang }) };
    assert.equal(i18n.getLang(), lang);
    assert.ok(i18n.t("identitySession", { user: "Queue {user}" }).includes("Queue {user}"));
    assert.ok(i18n.stageLabel("MyStage").includes("MyStage"));
    assert.equal(i18n.message("unrecognized diagnostic"), "unrecognized diagnostic");
    if (lang !== "en") {
      assert.notEqual(i18n.stageLabel("Verifying"), "Verifying");
      assert.notEqual(i18n.t("navQueue"), "Queue");
    }
  }
});

test("the shell is translated before display and can resume following the server", () => {
  assert.match(html, /<body hidden>/);
  const nav = { dataset: { i18n: "navQueue" }, textContent: "Queue" };
  const paints = [];
  const document = {
    documentElement: { lang: "en", dataset: {} },
    body: { set hidden(value) { if (!value) paints.push(nav.textContent); } },
    querySelectorAll: selector => selector === "[data-i18n]" ? [nav] : [],
    getElementById: () => null,
    addEventListener() {},
  };
  let stored = { lang: "zh", refreshSecs: 0 };
  const window = { NZB_LOCALES: catalogs, addEventListener() {} };
  const context = vm.createContext({
    window, document, Intl,
    localStorage: {
      getItem: key => key === "dashnzb_ui_prefs_v2" ? JSON.stringify(stored) : null,
      setItem: (_, value) => { stored = JSON.parse(value); },
    },
    HTMLSelectElement: class {},
    Element: class {},
    MutationObserver: class { observe() {} },
  });
  vm.runInContext(read("i18n.js"), context);
  vm.runInContext(read("core.js"), context);
  assert.deepEqual(paints, ["队列"]);
  const app = window.NZB_APP;
  app.onPrefsChanged = () => {};
  app.setServerUiDefaults({ language: "ja" });
  assert.equal(nav.textContent, "队列");
  window.NZB_PREFS.set({ lang: "" });
  assert.equal(nav.textContent, "キュー");
  assert.equal(document.documentElement.lang, "ja-JP");
  window.NZB_PREFS.set({ density: "compact" });
  assert.equal(stored.lang, "");
  app.setServerUiDefaults({ language: "zh" });
  assert.equal(nav.textContent, "队列");
});

test("switches validate retention and save all fields in one request", async () => {
  const fields = [];
  const calls = [];
  const input = { value: "all", setCustomValidity(msg) { this.error = msg; }, addEventListener(_, fn) { this.update = fn; } };
  const form = { addEventListener(_, fn) { this.submit = fn; } };
  const preview = {};
  const toggle = () => {
    const listeners = [];
    return { checked: true, addEventListener(_, fn) { listeners.push(fn); }, update() { listeners.forEach(fn => fn()); } };
  };
  const pauseStages = ["sw-pause_on_repair", "sw-pause_on_unpack", "sw-pause_on_script"];
  const elements = { "sw-repsp": toggle(), "sw-replace_underscores": toggle(),
    "sw-pause_on_post_processing": toggle(), ...Object.fromEntries(pauseStages.map(id => [id, toggle()])),
    "panel-config": {}, "config-content": { querySelectorAll: () => [] }, "sw-hret": input,
    "sw-hret-preview": preview, "cfg-switches-form": form };
  const field = ({ param, value, selected, checked }) => {
    fields.push([param, String(value ?? selected ?? Number(!!checked))]);
    return "";
  };
  const app = {
    state: { config: {}, route: { configSection: "switches" } },
    uiField: field, uiSelect: field, uiCheck: field, esc: String, ppOptions: () => "",
    runFormSave: (_, fn) => fn(),
    formSaved() {},
    collectFormEntries: () => fields,
    apiRequest: async (...args) => { calls.push(args); return { ok: true }; },
    showToast() {}, refreshActiveView() {},
  };
  const scope = {
    window: { NZB_APP: app, NZB_I18N: i18n },
    document: { addEventListener() {}, getElementById: (id) => elements[id], querySelectorAll: () => [] },
  };
  vm.runInNewContext(read("views-config-fields.js"), scope);
  vm.runInNewContext(read("views-config.js"), scope);
  vm.runInNewContext(read("views-config-providers.js"), scope);
  vm.runInNewContext(read("views-config-automation.js"), scope);
  scope.window.NZB_VIEWS_CONFIG.renderConfig();
  elements["sw-replace_underscores"].update();
  assert.equal(elements["sw-repsp"].checked, false);
  // The switch for all of post-processing covers its stages, whose own values stay.
  const pauseAll = elements["sw-pause_on_post_processing"];
  for (const on of [true, false, true]) {
    if (pauseAll.checked !== on) {
      pauseAll.checked = on;
      pauseAll.update();
    }
    for (const id of pauseStages) assert.deepEqual([elements[id].disabled, elements[id].checked], [on, true], id);
  }
  for (const key of ["start_paused", "enable_all_par", "new_nzb_on_failure", "replace_underscores", "rss_filenames", "size_limit", "max_url_retries",
    "direct_decode", "backup_for_duplicates", "warn_dupl_jobs", "dupes_propercheck", "queue_complete_pers",
    "auto_sort", "quota_day", "req_completion_rate", "fast_fail", "pause_on_post_processing",
    "pause_on_repair", "pause_on_unpack", "pause_on_script", "preserve_paused_state",
    "extension_allowlist", "rss_odd_titles", "enable_filejoin",
    "enable_tsjoin", "enable_par_cleanup", "process_unpacked_par2", "enable_7zip", "enable_tar", "enable_unrar",
    "max_foldername_length", "ext_rename_ignore", "enable_season_sorting", "ignore_unrar_dates",
    "outgoing_nntp_ip", "ipv6_servers", "no_penalties"]) {
    assert.ok(fields.some(([param]) => param === key), key);
  }
  for (const value of ["keep:0", "days:4294967296", "days:-1", "other"]) {
    input.value = value;
    input.update();
    assert.ok(input.error);
    assert.equal(preview.textContent, input.error);
  }
  for (const value of ["all", "archive", " KEEP:001 ", "days:4294967295"]) {
    input.value = value;
    input.update();
    assert.equal(input.error, "");
    assert.doesNotMatch(preview.textContent, /undefined|\{count\}/);
  }
  await form.submit({ preventDefault() {} });
  assert.equal(calls.length, 1);
  const [mode, params, options] = calls[0];
  assert.equal(mode, "set_config");
  assert.equal(options.method, "POST");
  assert.equal(params.keyword, "batch");
  assert.ok(fields.some(([key]) => key === "history_retention"));
  assert.deepEqual(JSON.parse(params.value), fields);
});

function createWebUiHarness(options = {}) {
  class MockFormData {
    constructor() {
      this.entries = [];
    }
    append(name, value, filename) {
      this.entries.push({ name, value, filename });
    }
    getEntry(name) {
      return this.entries.find((e) => e.name === name);
    }
  }

  function makeElement(id) {
    const el = {
      id,
      hidden: false,
      disabled: false,
      checked: false,
      indeterminate: false,
      open: false,
      value: "",
      files: [],
      textContent: "",
      dataset: {},
      className: "",
      _innerHTML: "",
      _listeners: new Map(),
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(val) {
        // What was drawn here before is gone, together with its listeners.
        for (const [, childId] of this._innerHTML.matchAll(/\bid="([^"]+)"/g)) {
          const child = elements.get(childId);
          if (!child) continue;
          child._listeners.clear();
          child.innerHTML = "";
        }
        this._innerHTML = String(val);
      },
      addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        this._listeners.get(type).push(fn);
      },
      dispatch(type, ev = {}) {
        const fns = this._listeners.get(type) || [];
        let last;
        for (const fn of fns) {
          last = fn({ target: this, currentTarget: this, preventDefault() {}, ...ev });
        }
        return last;
      },
      closest() {
        return null;
      },
      setAttribute() {},
      getAttribute() {
        return null;
      },
      removeAttribute() {},
      querySelector() {
        return makeElement("child");
      },
      querySelectorAll() {
        return [];
      },
      appendChild() {},
      append() {},
      replaceChildren() {},
      scrollIntoView() {},
      focus() {},
      classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    };
    return el;
  }

  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };

  const domReady = [];
  const winListeners = new Map();
  const document = {
    documentElement: { lang: "en", dataset: {} },
    body: { hidden: false, appendChild() {} },
    getElementById: getEl,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => makeElement(tag),
    addEventListener() {},
  };
  const window = {
    NZB_LOCALES: catalogs,
    location: { pathname: "/wizard", protocol: "http:" },
    history: { pushState() {}, replaceState() {} },
    addEventListener(type, fn) {
      if (type === "DOMContentLoaded") domReady.push(fn);
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
  };
  const store = new Map();
  const context = vm.createContext({
    window,
    document,
    Intl,
    FormData: MockFormData,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    ...options,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    HTMLSelectElement: class {},
    Element: class {},
    MutationObserver: class {
      observe() {}
    },
  });
  vm.runInContext(read("i18n.js"), context);
  vm.runInContext(read("core.js"), context);
  vm.runInContext(read("views-main.js"), context);
  vm.runInContext(read("views-queue.js"), context);
  if (options.historyDeleteModal) window.NZB_APP.openDeleteConfirmModal = options.historyDeleteModal;
  vm.runInContext(read("views-history.js"), context);
  vm.runInContext(read("views-search.js"), context);
  vm.runInContext(read("views-wizard.js"), context);
  vm.runInContext(read("views-config-fields.js"), context);
  vm.runInContext(read("views-config.js"), context);
  vm.runInContext(read("views-config-providers.js"), context);
  vm.runInContext(read("views-config-automation.js"), context);
  vm.runInContext(read("views-arr.js"), context);
  return {
    window,
    document,
    getEl,
    MockFormData,
    fireWindow(type, ev) {
      for (const fn of winListeners.get(type) || []) fn(ev);
    },
    fireDomReady() {
      // Skip core.js's initial checkAuthAndBoot DOMContentLoaded (index 0); bind views-main handlers.
      for (const fn of domReady.slice(1)) fn();
    },
  };
}

test("NZBGet migration keeps feed and schedule imports opt-in", async () => {
  const { window, getEl } = createWebUiHarness();
  const app = window.NZB_APP;
  app.loadSharedMetadata = async () => {};
  app.showToast = () => {};
  let form;
  app.apiRequest = async (mode, _, opts) => {
    if (mode === "migrate_preview") return { ok: true, data: { format: "nzbget", rss_feeds: 2, schedules: 4 } };
    form = opts.body;
    return { ok: true, data: { imported: { rss_feeds: 2 } } };
  };
  window.NZB_VIEWS_MAIN.renderWizard();
  const input = getEl("wiz-migrate-file");
  input.files = [{ name: "nzbget.conf", size: 420 }];
  input.dispatch("change");
  getEl("wiz-migrate-preview-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));
  const html = getEl("panel-wizard").innerHTML;
  assert.match(html, /id="wiz-mig-rss"/);
  assert.match(html, /id="wiz-mig-schedules"/);
  assert.doesNotMatch(html, /id="wiz-mig-(rss|schedules)"[^>]*checked|id="wiz-mig-sorting"/);
  getEl("wiz-mig-rss").checked = true;
  getEl("wiz-mig-rss").dispatch("change");
  getEl("wiz-migrate-apply-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));
  assert.equal(form.getEntry("import_rss").value, "1");
  assert.equal(form.getEntry("import_schedules").value, "0");
});

async function finishWizardWithPendingStorage(misc = {}) {
  const harness = createWebUiHarness();
  const { window, getEl } = harness;
  const app = window.NZB_APP;
  app.state.config = { misc };
  app.loadSharedMetadata = async () => {};
  app.showToast = () => {};
  let resolveStorage;
  const storage = new Promise(resolve => { resolveStorage = resolve; });
  app.apiRequest = async mode => {
    if (mode === "queue") return storage;
    if (mode === "migrate_apply") return { ok: true, data: { imported: { servers: 1 } } };
    return { ok: true, data: { servers: [], categories: [], sorting: [], warnings: [] } };
  };
  window.NZB_VIEWS_MAIN.renderWizard();
  const file = getEl("wiz-migrate-file");
  file.files = [{ name: "test.ini", size: 12 }];
  file.dispatch("change");
  getEl("wiz-migrate-preview-btn").dispatch("click");
  await new Promise(resolve => setImmediate(resolve));
  getEl("wiz-migrate-apply-btn").dispatch("click");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(getEl("panel-wizard").innerHTML, /wiz-auto-backup/);
  return { ...harness, resolveStorage };
}

test("wizard shows the configured backup interval and only toggles enablement", async () => {
  for (const interval of ["weekly", "daily", undefined]) {
    const { window, getEl } = await finishWizardWithPendingStorage({ auto_backup_interval: interval });
    const label = interval === "weekly" ? "Weekly" : "Daily";
    assert.ok(getEl("panel-wizard").innerHTML.includes(`Enable automatic backups (${label})`));
    const calls = [];
    window.NZB_APP.apiRequest = async (mode, params) => {
      calls.push([mode, params.keyword, params.value]);
      return { ok: true };
    };
    const box = getEl("wiz-auto-backup");
    box.checked = true;
    await box.dispatch("change");
    assert.deepEqual(calls, [["set_config", "auto_backup_enabled", "1"]]);
  }
});

test("late wizard folder data leaves the live options and pending save intact", async () => {
  const { window, getEl, resolveStorage } = await finishWizardWithPendingStorage();
  const app = window.NZB_APP;
  let finishSave;
  app.apiRequest = () => new Promise(resolve => { finishSave = resolve; });
  const box = getEl("wiz-auto-backup");
  box.isConnected = true;
  box.checked = true;
  const pending = box.dispatch("change");
  const panel = getEl("panel-wizard");
  const before = panel.innerHTML;
  resolveStorage({ ok: true, data: { queue: { download_dir: "/tmp/<test>", complete_dir: "/done" } } });
  await new Promise(resolve => setImmediate(resolve));
  window.NZB_VIEWS_MAIN.renderWizard();
  assert.match(getEl("wiz-storage").innerHTML, /&lt;test&gt;/);
  assert.equal(panel.innerHTML, before);
  assert.ok(box.checked && box.disabled);
  finishSave({ ok: true });
  await pending;
  assert.equal(box.disabled, false);
  assert.equal(app.state.config.misc.auto_backup_enabled, true);
});

test("wizard migration preview and apply append raw File directly without calling file.text()", async () => {
  const { window, getEl, MockFormData } = createWebUiHarness();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;

  const calls = [];
  let metadataReloads = 0;
  app.loadSharedMetadata = async () => {
    metadataReloads += 1;
  };
  app.showToast = () => {};
  app.apiRequest = async (mode, params, opts) => {
    calls.push({ mode, params, opts });
    if (mode === "migrate_preview") {
      return {
        ok: true,
        data: {
          servers: [
            {
              name: "primary",
              host: "news.example.com",
              port: 563,
              connections: 8,
              priority: 0,
              enabled: true,
              ssl: true,
              has_password: true,
              exists: false,
            },
          ],
          categories: [],
          sorting: [],
          warnings: [],
        },
      };
    }
    if (mode === "migrate_apply") {
      return {
        ok: true,
        data: { imported: { servers: 1, categories: 0, sorting: 0, switches: 0 } },
      };
    }
    return { ok: true, data: {} };
  };

  let textCalled = false;
  const rawFile = {
    name: "sabnzbd.ini",
    size: 256,
    text() {
      textCalled = true;
      throw new Error("file.text() must never be called");
    },
  };

  views.renderWizard();
  const fileInput = getEl("wiz-migrate-file");
  fileInput.files = [rawFile];
  fileInput.dispatch("change");

  getEl("wiz-migrate-preview-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));

  assert.equal(textCalled, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, "migrate_preview");
  assert.equal(calls[0].opts.method, "POST");
  assert.ok(calls[0].opts.body instanceof MockFormData);
  const previewFileEntry = calls[0].opts.body.getEntry("ini_file");
  assert.equal(previewFileEntry.value, rawFile);
  assert.equal(previewFileEntry.filename, "sabnzbd.ini");

  const overwriteCb = getEl("wiz-mig-overwrite");
  overwriteCb.checked = true;
  overwriteCb.dispatch("change");

  getEl("wiz-migrate-apply-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));

  assert.equal(textCalled, false);
  // The finished step then reads folder sizes; nothing else is sent.
  assert.deepEqual(calls.slice(2).map(c => c.mode), ["queue"]);
  assert.equal(calls[1].mode, "migrate_apply");
  assert.equal(calls[1].opts.method, "POST");
  assert.ok(calls[1].opts.body instanceof MockFormData);
  const applyFileEntry = calls[1].opts.body.getEntry("ini_file");
  assert.equal(applyFileEntry.value, rawFile);
  assert.equal(applyFileEntry.filename, "sabnzbd.ini");
  assert.equal(calls[1].opts.body.getEntry("overwrite_existing").value, "1");
  assert.equal(metadataReloads, 1);
});

test("clearAllSensitiveState resets wizard migration state, overwrite flag, and discards stale in-flight preview", async () => {
  const { window, getEl } = createWebUiHarness();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;

  const toasts = [];
  app.showToast = (...args) => toasts.push(args);

  let deferredResolve = null;
  const calls = [];
  app.apiRequest = (mode, params, opts) => {
    calls.push({ mode, params, opts });
    if (calls.length === 1) {
      return Promise.resolve({
        ok: true,
        data: {
          servers: [
            {
              name: "old-user-srv",
              host: "old.example.com",
              port: 563,
              connections: 4,
              priority: 0,
              enabled: true,
              ssl: true,
              has_password: false,
              exists: false,
            },
          ],
          categories: [],
          sorting: [],
          warnings: [],
        },
      });
    }
    if (calls.length === 2) {
      return new Promise((resolve) => {
        deferredResolve = resolve;
      });
    }
    return Promise.resolve({
      ok: true,
      data: { servers: [], categories: [], sorting: [], warnings: [] },
    });
  };

  const fileA = { name: "user-a.ini", size: 100 };
  views.renderWizard();
  const fileInput = getEl("wiz-migrate-file");
  fileInput.value = "C:\\fakepath\\user-a.ini";
  fileInput.files = [fileA];
  fileInput.dispatch("change");

  // 1st preview succeeds and shows preview + lets user tick overwrite_existing
  getEl("wiz-migrate-preview-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));
  assert.match(getEl("panel-wizard").innerHTML, /old-user-srv/);

  const overwriteCb = getEl("wiz-mig-overwrite");
  overwriteCb.checked = true;
  overwriteCb.dispatch("change");

  // Start 2nd preview that stays in-flight across identity change
  getEl("wiz-migrate-preview-btn").dispatch("click");
  assert.equal(calls.length, 2);
  assert.ok(deferredResolve);

  const seqBefore = app.getIdentitySeq();
  app.clearAllSensitiveState();
  assert.equal(app.getIdentitySeq(), seqBefore + 1);
  assert.equal(getEl("panel-wizard").innerHTML, "");
  assert.equal(fileInput.value, "");

  // Resolve stale in-flight preview AFTER identity change
  deferredResolve({
    ok: true,
    data: {
      servers: [
        {
          name: "stale-leaked-srv",
          host: "stale.example.com",
          port: 563,
          connections: 4,
          priority: 0,
          enabled: true,
          ssl: true,
          has_password: false,
          exists: false,
        },
      ],
      categories: [],
      sorting: [],
      warnings: [],
    },
  });
  await new Promise((r) => setImmediate(r));

  // Stale response must not mutate state or re-render #panel-wizard
  assert.equal(getEl("panel-wizard").innerHTML, "");

  // Next identity renders wizard cleanly with no pending file, preview, error, or overwrite flag
  views.renderWizard();
  const renderedHtml = getEl("panel-wizard").innerHTML;
  assert.doesNotMatch(renderedHtml, /stale-leaked-srv|old-user-srv|user-a\.ini|wiz-migrate-preview-out/);

  // Clicking preview without selecting a file fails locally with no API call (wizardMigratePendingFile is null)
  fileInput.files = [];
  getEl("wiz-mig-source-file").dispatch("click");
  getEl("wiz-migrate-preview-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 2);
  assert.match(getEl("panel-wizard").innerHTML, /Select a configuration file\./);

  // Subsequent clearAllSensitiveState clears the error too
  app.clearAllSensitiveState();
  views.renderWizard();
  assert.doesNotMatch(getEl("panel-wizard").innerHTML, /Select a configuration file\./);

  // New identity selects a new file and previews: overwrite_existing must be reset to false (unchecked)
  const fileB = { name: "user-b.ini", size: 80 };
  fileInput.files = [fileB];
  fileInput.dispatch("change");
  getEl("wiz-migrate-preview-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 3);
  const htmlB = getEl("panel-wizard").innerHTML;
  assert.match(htmlB, /id="wiz-mig-overwrite"/);
  assert.doesNotMatch(htmlB, /id="wiz-mig-overwrite"[^>]*checked/);

  // Stale in-flight applyWizardMigration is also discarded across identity switch
  let applyResolve = null;
  let metaReloads = 0;
  app.loadSharedMetadata = async () => {
    metaReloads += 1;
  };
  app.apiRequest = () =>
    new Promise((resolve) => {
      applyResolve = resolve;
    });
  getEl("wiz-migrate-apply-btn").dispatch("click");
  assert.ok(applyResolve);
  app.clearAllSensitiveState();
  applyResolve({
    ok: true,
    data: { imported: { servers: 1, categories: 0, sorting: 0, switches: 0 } },
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(metaReloads, 0);
  assert.equal(getEl("panel-wizard").innerHTML, "");
  assert.equal(toasts.length, 0);
});

test("addSelectedSearchItems stops immediately on identity change mid-batch and resets searchBatchAdding", async () => {
  const { window, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;

  const toasts = [];
  const addurlCalls = [];
  let refreshCalls = 0;
  app.showToast = (...args) => toasts.push(args);
  app.refreshActiveView = async () => {
    refreshCalls += 1;
  };
  app.renderPager = () => {};

  const itemsA = [
    { download_token: "tok-1", title: "Release One", indexer: "idx1", size_bytes: 1000, category: "tv", pub_date: 1 },
    { download_token: "tok-2", title: "Release Two", indexer: "idx1", size_bytes: 2000, category: "tv", pub_date: 2 },
    { download_token: "tok-3", title: "Release Three", indexer: "idx1", size_bytes: 3000, category: "tv", pub_date: 3 },
  ];

  app.state.authStatus = "authenticated";
  app.state.searchData = { items: itemsA, errors: [], queried_indexers: 1, enabled_indexers: 1, search_enabled: true };
  views.renderSearch();

  // Select all 3 items
  const selectAll = getEl("search-select-all");
  selectAll.checked = true;
  selectAll.dispatch("change");
  assert.equal(getEl("btn-search-add-selected").disabled, false);

  // Mid-batch on 1st addurl call, trigger identity switch via clearAllSensitiveState()
  app.apiRequest = async (mode, params) => {
    if (mode === "addurl") {
      addurlCalls.push(params.download_token);
      if (params.download_token === "tok-1") {
        app.clearAllSensitiveState();
      }
      return { ok: true, data: { nzo_ids: ["nzo_1"] } };
    }
    return { ok: true, data: {} };
  };

  getEl("btn-search-add-selected").dispatch("click");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  // Only tok-1 should have been sent; tok-2 and tok-3 must make 0 addurl calls
  assert.deepEqual(addurlCalls, ["tok-1"]);
  assert.equal(toasts.length, 0);
  assert.equal(refreshCalls, 0);

  // Verify searchBatchAdding was reset to false and new identity can immediately batch-add
  const itemsB = [
    { download_token: "tok-new", title: "New Release", indexer: "idx2", size_bytes: 5000, category: "movies", pub_date: 4 },
  ];
  app.state.authStatus = "authenticated";
  app.state.searchData = { items: itemsB, errors: [], queried_indexers: 1, enabled_indexers: 1, search_enabled: true };
  views.renderSearch();
  selectAll.checked = true;
  selectAll.dispatch("change");
  assert.equal(getEl("btn-search-add-selected").disabled, false);

  getEl("btn-search-add-selected").dispatch("click");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.deepEqual(addurlCalls, ["tok-1", "tok-new"]);
  assert.equal(toasts.length, 1);

  // Also stops immediately when a batch item returns HTTP 401
  const itemsC = [
    { download_token: "tok-401-a", title: "Alpha", indexer: "idx3", size_bytes: 1000, category: "tv", pub_date: 5 },
    { download_token: "tok-401-b", title: "Beta", indexer: "idx3", size_bytes: 2000, category: "tv", pub_date: 6 },
  ];
  app.state.searchData = { items: itemsC, errors: [], queried_indexers: 1, enabled_indexers: 1, search_enabled: true };
  views.renderSearch();
  selectAll.checked = true;
  selectAll.dispatch("change");
  app.apiRequest = async (mode, params) => {
    if (mode === "addurl") {
      addurlCalls.push(params.download_token);
      return { ok: false, status: 401, httpStatus: 401, error: "Unauthorized" };
    }
    return { ok: true, data: {} };
  };
  getEl("btn-search-add-selected").dispatch("click");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(addurlCalls, ["tok-1", "tok-new", "tok-401-a"]);
  assert.equal(getEl("btn-search-add-selected").disabled, false);
  assert.equal(toasts.length, 1);
});

test("interface preferences live in Config and reflect local edits, shared defaults and reset", async () => {
  const { window, getEl } = createWebUiHarness();
  const app = window.NZB_APP;
  const prefs = window.NZB_PREFS;
  const host = getEl("config-content");
  assert.ok(app.CONFIG_SECTIONS.includes("preferences"));
  assert.match(html, /href="__BASE__\/config\/preferences" data-section="preferences"/);
  assert.doesNotMatch(read("views-status.js"), /pref-refresh|pref-save-global/);
  app.state.route.configSection = "preferences";
  app.state.config = { misc: {} };
  app.showToast = () => {};
  app.onPrefsChanged = window.NZB_VIEWS_CONFIG.renderConfig;
  let actions;
  app.bindActionButtons = (_, bindings) => { actions = Object.fromEntries(bindings.map(b => [b.selector, b])); };
  app.onPrefsChanged();
  assert.equal((host.innerHTML.match(/id="pref-/g) || []).length, 17);
  assert.match(host.innerHTML, /Download ETA display<\/span><select id="pref-eta"><option value="duration" selected/);
  const eta = getEl("pref-eta");
  eta.value = "clock24";
  eta.dispatch("change");
  assert.equal(prefs.get().etaFormat, "clock24");
  const page = getEl("pref-hpage");
  page.value = "50";
  page.dispatch("change");
  assert.equal(prefs.get().historyPageSize, 50);
  const save = actions["#pref-save-global"];
  assert.equal(save.mode, "set_ui_prefs");
  assert.equal(JSON.parse(save.params().prefs).historyPageSize, 50);
  assert.equal(JSON.parse(save.params().prefs).etaFormat, "clock24");
  app.apiRequest = async (mode) => {
    assert.equal(mode, "get_ui_prefs");
    return { ok: true, data: { prefs: { historyPageSize: 100 } } };
  };
  await actions["#pref-load-global"].onClick();
  assert.match(host.innerHTML, /id="pref-hpage">[^]*?value="100" selected/);
  actions["#pref-reset"].onClick();
  assert.equal(prefs.get().historyPageSize, prefs.defaults.historyPageSize);
  assert.equal(prefs.get().etaFormat, "duration");
  app.state.config.misc.config_lock = true;
  app.onPrefsChanged();
  assert.match(host.innerHTML, /id="pref-save-global" disabled/);
  assert.doesNotMatch(host.innerHTML, /id="pref-reset" disabled/);
});

test("a language switch re-renders cached views once the on-demand catalog arrives", async () => {
  const { window, document, getEl } = createWebUiHarness();
  const app = window.NZB_APP;
  const i18n = window.NZB_I18N;
  const host = getEl("config-content");
  const intro = "Changes apply immediately in this browser. You can also save or load shared preferences on the server.";
  // Every catalog but Japanese is present; Japanese loads through a script tag on demand.
  window.NZB_LOCALES = Object.fromEntries(Object.entries(catalogs).filter(([lang]) => lang !== "ja"));
  window.NZB_LOCALE_URLS = { ja: "/ui/locales/ja.js?v=test" };
  const scripts = [];
  document.head = { appendChild: (el) => scripts.push(el) };
  app.state.route.configSection = "preferences";
  app.state.config = { misc: {} };
  app.bindActionButtons = () => {};
  app.onPrefsChanged = window.NZB_VIEWS_CONFIG.renderConfig;

  window.NZB_PREFS.set({ lang: "ja" });
  assert.equal(i18n.getLang(), "ja");
  assert.equal(i18n.renderKey(), "ja~pending");
  assert.equal(scripts.length, 1);
  assert.ok(host.innerHTML.includes(intro), "English fallback while the catalog loads");

  window.NZB_LOCALES.ja = catalogs.ja;
  scripts[0].onload();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(i18n.renderKey(), "ja");
  assert.ok(host.innerHTML.includes(catalogs.ja[intro]), "the cached config view is rebuilt in Japanese");
  assert.ok(!host.innerHTML.includes(intro));
});

test("config general view exposes CLI/env overridden listener fields as disabled and non-submittable", () => {
  const { window, getEl } = createWebUiHarness();
  const app = window.NZB_APP;
  const cfgViews = window.NZB_VIEWS_CONFIG;

  app.state.route.configSection = "general";
  app.state.sessions = [];
  app.state.config = {
    misc: {
      host: "0.0.0.0",
      port: 9090,
      url_base: "",
      inet_exposure: 5,
      language: "en",
      cli_overridden_fields: ["host", "port"],
      pending_restart: false,
      pending_restart_fields: [],
    },
  };

  cfgViews.renderConfig();
  const htmlOverridden = getEl("config-content").innerHTML;
  assert.match(htmlOverridden, /Listen Host \(CLI\/env override\)/);
  assert.match(htmlOverridden, /Listen Port \(CLI\/env override\)/);
  assert.match(htmlOverridden, /id="g-host"[^>]*disabled/);
  assert.match(htmlOverridden, /id="g-port"[^>]*disabled/);
  assert.doesNotMatch(htmlOverridden, /id="g-host"[^>]*data-param="host"/);
  assert.doesNotMatch(htmlOverridden, /id="g-port"[^>]*data-param="port"/);
  assert.match(htmlOverridden, /id="g-cli-override-note"[^>]*>CLI\/environment override active for: host, port\./);

  // When no CLI overrides are active, fields remain editable with Restart required labels.
  app.state.config = {
    misc: {
      host: "127.0.0.1",
      port: 8080,
      url_base: "",
      inet_exposure: 5,
      language: "en",
      cli_overridden_fields: [],
      pending_restart: false,
      pending_restart_fields: [],
    },
  };
  cfgViews.renderConfig();
  const htmlNormal = getEl("config-content").innerHTML;
  assert.match(htmlNormal, /Listen address <span class="pill setting-timing warn">Restart required<\/span>/);
  assert.match(htmlNormal, /Listen port <span class="pill setting-timing warn">Restart required<\/span>/);
  assert.match(htmlNormal, /id="g-host"[^>]*data-param="host"/);
  assert.match(htmlNormal, /id="g-port"[^>]*data-param="port"/);
  assert.doesNotMatch(htmlNormal, /id="g-host"[^>]*disabled/);
  assert.doesNotMatch(htmlNormal, /id="g-cli-override-note"/);
});

test("switching migration INI file resets overwrite_existing and import flags across change and fallback preview paths", async () => {
  const { window, getEl } = createWebUiHarness();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;

  const calls = [];
  app.loadSharedMetadata = async () => {};
  app.showToast = () => {};
  app.apiRequest = async (mode, params, opts) => {
    calls.push({ mode, params, opts });
    if (mode === "migrate_preview") {
      const f = opts.body.getEntry("ini_file").value;
      return {
        ok: true,
        data: {
          servers: [
            {
              name: `srv-${f.name}`,
              host: "news.example.com",
              port: 563,
              connections: 4,
              priority: 0,
              enabled: true,
              ssl: true,
              has_password: false,
              exists: true,
            },
          ],
          categories: [],
          sorting: [],
          warnings: [],
        },
      };
    }
    return { ok: true, data: { imported: { servers: 1, categories: 0, sorting: 0, switches: 0 } } };
  };

  const fileA = { name: "a.ini", size: 100 };
  const fileB = { name: "b.ini", size: 120 };
  const fileC = { name: "c.ini", size: 140 };

  views.renderWizard();
  const fileInput = getEl("wiz-migrate-file");
  fileInput.files = [fileA];
  fileInput.dispatch("change");
  getEl("wiz-migrate-preview-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));

  // Tick overwrite_existing for A.ini
  const overwriteCb = getEl("wiz-mig-overwrite");
  overwriteCb.checked = true;
  overwriteCb.dispatch("change");

  // Switch to B.ini via normal change event without applying A.ini
  fileInput.files = [fileB];
  fileInput.dispatch("change");
  getEl("wiz-migrate-preview-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));

  const htmlB = getEl("panel-wizard").innerHTML;
  assert.match(htmlB, /srv-b\.ini/);
  assert.doesNotMatch(htmlB, /id="wiz-mig-overwrite"[^>]*checked/);

  // Re-tick overwrite_existing on B.ini, then switch to C.ini directly via fallback preview path (without change event)
  const overwriteCbB = getEl("wiz-mig-overwrite");
  overwriteCbB.checked = true;
  overwriteCbB.dispatch("change");
  fileInput.files = [fileC];
  getEl("wiz-migrate-preview-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));

  const htmlC = getEl("panel-wizard").innerHTML;
  assert.match(htmlC, /srv-c\.ini/);
  assert.doesNotMatch(htmlC, /id="wiz-mig-overwrite"[^>]*checked/);

  // Apply C.ini and confirm overwrite_existing is sent as "0"
  getEl("wiz-migrate-apply-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));
  const applyCall = calls.find((c) => c.mode === "migrate_apply");
  assert.ok(applyCall);
  assert.equal(applyCall.opts.body.getEntry("ini_file").value, fileC);
  assert.equal(applyCall.opts.body.getEntry("overwrite_existing").value, "0");
});

test("wizard migration locks file input and options during apply while keeping preview cancellable by file change", async () => {
  const { window, getEl } = createWebUiHarness();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;

  const calls = [];
  const toasts = [];
  let metadataReloads = 0;
  let deferredPreviewResolve = null;
  let deferredApplyResolve = null;

  app.loadSharedMetadata = async () => {
    metadataReloads += 1;
  };
  app.showToast = (...args) => toasts.push(args);
  app.apiRequest = (mode, params, opts) => {
    const file = opts && opts.body ? opts.body.getEntry("ini_file").value : null;
    calls.push({ mode, fileName: file && file.name, opts });
    if (mode === "migrate_preview" && file && file.name === "slow-a.ini") {
      return new Promise((resolve) => {
        deferredPreviewResolve = resolve;
      });
    }
    if (mode === "migrate_preview") {
      return Promise.resolve({
        ok: true,
        data: {
          servers: [
            {
              name: `srv-${file.name}`,
              host: "news.example.com",
              port: 563,
              connections: 4,
              priority: 0,
              enabled: true,
              ssl: true,
              has_password: false,
              exists: false,
            },
          ],
          categories: [],
          sorting: [],
          warnings: [],
        },
      });
    }
    if (mode === "migrate_apply") {
      return new Promise((resolve) => {
        deferredApplyResolve = resolve;
      });
    }
    return Promise.resolve({ ok: true, data: {} });
  };

  const fileSlowA = { name: "slow-a.ini", size: 100 };
  const fileB = { name: "b.ini", size: 120 };
  const fileC = { name: "c.ini", size: 140 };

  views.renderWizard();
  const fileInput = getEl("wiz-migrate-file");

  // 1. During preview, file input remains enabled and switching to B.ini invalidates stale slow-a.ini preview.
  fileInput.files = [fileSlowA];
  fileInput.dispatch("change");
  getEl("wiz-migrate-preview-btn").dispatch("click");
  assert.doesNotMatch(getEl("panel-wizard").innerHTML, /id="wiz-migrate-file"[^>]*disabled/);

  fileInput.files = [fileB];
  fileInput.dispatch("change");
  deferredPreviewResolve({
    ok: true,
    data: { servers: [{ name: "stale-a", host: "a", port: 563, connections: 1, priority: 0, enabled: true, ssl: true, has_password: false, exists: false }], categories: [], sorting: [], warnings: [] },
  });
  await new Promise((r) => setImmediate(r));
  assert.doesNotMatch(getEl("panel-wizard").innerHTML, /stale-a/);

  // 2. Preview B.ini, then start apply (remains in-flight).
  getEl("wiz-migrate-preview-btn").dispatch("click");
  await new Promise((r) => setImmediate(r));
  assert.match(getEl("panel-wizard").innerHTML, /srv-b\.ini/);

  getEl("wiz-migrate-apply-btn").dispatch("click");
  assert.ok(deferredApplyResolve);

  const lockedHtml = getEl("panel-wizard").innerHTML;
  assert.match(lockedHtml, /id="wiz-migrate-file"[^>]*disabled/);
  assert.match(lockedHtml, /id="wiz-mig-overwrite"[^>]*disabled/);
  assert.match(lockedHtml, /id="wiz-migrate-preview-btn"[^>]*disabled/);
  assert.match(lockedHtml, /id="wiz-migrate-apply-btn"[^>]*disabled/);

  // Attempting to switch to C.ini, toggle overwrite, or preview during apply is ignored.
  fileInput.files = [fileC];
  fileInput.dispatch("change");
  const ovCb = getEl("wiz-mig-overwrite");
  ovCb.checked = true;
  ovCb.dispatch("change");
  assert.equal(ovCb.checked, false);
  getEl("wiz-migrate-preview-btn").dispatch("click");
  assert.deepEqual(
    calls.map((c) => `${c.mode}:${c.fileName}`),
    ["migrate_preview:slow-a.ini", "migrate_preview:b.ini", "migrate_apply:b.ini"]
  );

  // 3. When B.ini's apply resolves, completion is NOT discarded: metadata reloads and the wizard advances to step 3.
  deferredApplyResolve({
    ok: true,
    data: { imported: { servers: 1, categories: 0, sorting: 0, switches: 0 } },
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(metadataReloads, 1);
  assert.equal(toasts.length, 0);
  assert.match(getEl("panel-wizard").innerHTML, /Setup wizard \(step 3 of 3\)/);
  assert.match(getEl("panel-wizard").innerHTML, /Setup complete\. Imported: Servers \(1\)/);
});

function migrationWizard(answer) {
  const harness = createWebUiHarness();
  const { window, getEl } = harness;
  const app = window.NZB_APP;
  const calls = [];
  app.loadSharedMetadata = async () => {};
  app.showToast = () => {};
  app.apiRequest = async (mode, params, opts) => {
    if (mode === "queue") return { ok: false };
    calls.push({ mode, params: { ...params }, form: Object.fromEntries(opts.body.entries.map((e) => [e.name, e.value])) });
    return answer(mode, calls.length);
  };
  const type = (id, value) => {
    getEl(id).value = value;
    getEl(id).dispatch("input");
  };
  const click = async (id) => {
    getEl(id).dispatch("click");
    await new Promise((r) => setImmediate(r));
  };
  window.NZB_VIEWS_MAIN.renderWizard();
  return { ...harness, app, calls, type, click, html: () => getEl("panel-wizard").innerHTML };
}

const SAB_PREVIEW = {
  format: "sabnzbd",
  servers: [
    { name: "srv-1", display_name: "Main <server>", host: "news.example.com", port: 563, enabled: true, exists: false, needs_password: true },
    { name: "srv-2", display_name: "Backup", host: "backup.example.com", port: 563, enabled: false, exists: true, needs_password: true },
    { name: "open.example.com", display_name: "open.example.com", host: "open.example.com", port: 119, enabled: true, exists: false, needs_password: false },
  ],
  categories: [], sorting: [], rss_feeds: 0, schedules: 0, history: 252, queued: 3,
  switches: [
    { name: "direct_unpack", current: true, incoming: true, action: "unchanged" },
    { name: "bandwidth_limit_bps", current: 0, incoming: 10485760, action: "update" },
    { name: "enable_unrar", current: true, incoming: false, action: "update" },
  ],
  warnings: ["Invalid quota_day for quota_period; keeping existing quota schedule"],
};

test("the wizard imports from a running SABnzbd with its address and API key", async () => {
  const wizard = migrationWizard((mode) => (mode === "migrate_preview"
    ? { ok: true, data: SAB_PREVIEW }
    : { ok: true, data: { imported: { servers: 2, history: 250 }, warnings: [...SAB_PREVIEW.warnings, "Server 'Backup' is turned off until you enter its password"] } }));
  const { calls, type, click, html, getEl } = wizard;
  assert.match(html(), /id="wiz-mig-source-sabnzbd" aria-pressed="true"/);
  assert.match(html(), /id="wiz-mig-url"/);
  assert.match(html(), /id="wiz-mig-key"[^>]*/);
  assert.doesNotMatch(html(), /id="wiz-mig-(username|password)"|id="wiz-migrate-file"/);

  type("wiz-mig-url", "http://192.168.1.10:8080");
  type("wiz-mig-key", "sab-secret-key");
  await click("wiz-migrate-preview-btn");
  assert.deepEqual(calls[0], {
    mode: "migrate_preview",
    params: {},
    form: { source_app: "sabnzbd", source_url: "http://192.168.1.10:8080", source_key: "sab-secret-key" },
  });
  // The key stays in the field but never enters the markup or the request address.
  assert.doesNotMatch(html(), /sab-secret-key/);
  assert.equal(getEl("wiz-mig-key").value, "sab-secret-key");

  assert.match(html(), /Servers \(3\)/);
  assert.match(html(), /<strong>Main &lt;server&gt;<\/strong> news\.example\.com:563/);
  assert.match(html(), /id="wiz-mig-history"[^>]*checked/);
  assert.match(html(), /History \(252\)/);
  assert.match(html(), /The queue of SABnzbd \(3\) is not imported/);
  assert.match(html(), /id="wiz-mig-pass-row-0"[^>]* aria-label="Main &lt;server&gt;" >/);
  assert.match(html(), /id="wiz-mig-pass-row-1"[^>]* hidden>/);
  assert.doesNotMatch(html(), /id="wiz-mig-pass-2"|id="wiz-mig-(categories|sorting|rss|schedules)"/);
  // Only settings that would change, under the names of their Config pages.
  assert.match(html(), /Switches \(2\)/);
  assert.match(html(), /<strong>Bandwidth limit<\/strong>: 0\u00a0B\/s → 10(\.0+)?\u00a0MiB\/s/);
  assert.match(html(), /<strong>Extract RAR archives<\/strong>: Yes → No/);
  assert.doesNotMatch(html(), /direct_unpack|bandwidth_limit_bps/);

  // The password of an existing server only matters once it is overwritten.
  getEl("wiz-mig-overwrite").checked = true;
  getEl("wiz-mig-overwrite").dispatch("change");
  assert.equal(getEl("wiz-mig-pass-row-1").hidden, false);
  getEl("wiz-mig-overwrite").checked = false;
  getEl("wiz-mig-overwrite").dispatch("change");
  assert.equal(getEl("wiz-mig-pass-row-1").hidden, true);

  type("wiz-mig-pass-0", "news-password");
  await click("wiz-migrate-apply-btn");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].mode, "migrate_apply");
  assert.deepEqual(calls[1].params, {});
  const { form } = calls[1];
  assert.equal(form.source_url, "http://192.168.1.10:8080");
  assert.equal(form.source_key, "sab-secret-key");
  assert.deepEqual(JSON.parse(form.server_passwords), { "srv-1": "news-password" });
  assert.equal(form.import_history, "1");
  assert.equal(form.import_servers, "1");
  assert.equal(form.overwrite_existing, "0");

  assert.match(html(), /Setup complete\. Imported: Servers \(2\) and History \(250\)/);
  assert.match(html(), /Server &#39;Backup&#39; is turned off until you enter its password/);
  // The preview has shown this one already.
  assert.doesNotMatch(html(), /Invalid quota_day/);
});

test("the wizard imports from a running NZBGet with its username and password", async () => {
  const { calls, type, click, html, getEl } = migrationWizard((mode) => (mode === "migrate_preview"
    ? { ok: true, data: { format: "nzbget", servers: [], categories: [], sorting: [], switches: [], rss_feeds: 0, schedules: 0, history: 0, queued: 0, warnings: [] } }
    : { ok: true, data: { imported: {} } }));
  type("wiz-mig-url", "http://192.168.1.10:8080");
  type("wiz-mig-key", "sab-secret-key");
  await click("wiz-mig-source-nzbget");
  assert.match(html(), /id="wiz-mig-source-nzbget" aria-pressed="true"/);
  assert.match(html(), /http:\/\/192\.168\.1\.10:6789/);
  assert.doesNotMatch(html(), /id="wiz-mig-key"/);
  // Nothing typed for SABnzbd is sent to NZBGet.
  assert.equal(getEl("wiz-mig-url").value, "");
  type("wiz-mig-url", "nas.local:6789");
  type("wiz-mig-username", "nzbget");
  type("wiz-mig-password", "tegbzn6789");
  await click("wiz-migrate-preview-btn");
  assert.deepEqual(calls[0].form, {
    source_app: "nzbget", source_url: "nas.local:6789", source_username: "nzbget", source_password: "tegbzn6789",
  });
  assert.doesNotMatch(html(), /tegbzn6789|id="wiz-mig-history"|is not imported/);
  await click("wiz-migrate-apply-btn");
  assert.equal(calls[1].form.source_password, "tegbzn6789");
  assert.match(html(), /Setup complete\. Nothing was imported\./);
});

const ARR_REPORT = {
  status: true, app: "sonarr", connected: false, client: "DashNZB", client_exists: false, category: "tv", category_exists: false,
  folder: { path: "/data/complete/tv", state: "readable" }, others: [],
};
const ARR_CONNECTED = { ...ARR_REPORT, connected: true, client_exists: true, category_exists: true };

function arrPage(answer) {
  const harness = createWebUiHarness();
  const { window, getEl } = harness;
  const app = window.NZB_APP;
  const calls = [];
  window.location.origin = "http://nas.lan:6789";
  app.state.config = { misc: { url_base: "/nzb" } };
  app.state.route = { tab: "config", configSection: "arr" };
  app.loadSharedMetadata = async () => {};
  app.apiRequest = async (mode, params, opts) => {
    assert.equal(opts.method, "POST");
    calls.push({ mode, params: { ...params } });
    return answer(mode, calls.length);
  };
  const settle = () => new Promise((r) => setImmediate(r));
  const type = (id, value) => {
    getEl(id).value = value;
    getEl(id).dispatch("input");
  };
  const tick = (id, checked) => {
    getEl(id).checked = checked;
    getEl(id).dispatch("change");
  };
  const click = async (id) => {
    getEl(id).dispatch("click");
    await settle();
  };
  const check = async () => {
    getEl("arr-form").dispatch("submit");
    await settle();
  };
  window.NZB_VIEWS_CONFIG.renderConfig();
  return {
    ...harness, app, calls, settle, type, tick, click, check,
    form: () => getEl("cfg-arr").innerHTML,
    out: () => getEl("arr-out").innerHTML,
  };
}

test("Sonarr is connected after a preview of the changes", async () => {
  const page = arrPage((mode) => ({ ok: true, data: mode === "arr_connect" ? ARR_CONNECTED : ARR_REPORT }));
  const { calls, type, click, check, form, out, getEl } = page;
  assert.match(getEl("config-content").innerHTML, /<h2>App Connections<\/h2>/);
  assert.match(form(), /id="arr-app-sonarr" aria-pressed="true"/);
  assert.match(form(), /Let Sonarr download TV series with DashNZB/);
  assert.match(form(), /Address of Sonarr/);
  // The address of this page is the best guess for the address of DashNZB.
  assert.equal(getEl("arr-own").value, "http://nas.lan:6789/nzb");
  assert.equal(out(), "");

  type("arr-url", "http://nas.lan:8989");
  type("arr-key", "arr-secret-key");
  await check();
  const login = { app: "sonarr", dashnzb_url: "http://nas.lan:6789/nzb", url: "http://nas.lan:8989", key: "arr-secret-key" };
  assert.deepEqual(calls[0], { mode: "arr_check", params: login });
  assert.match(out(), /These changes will be made:/);
  assert.match(out(), /<li>Add DashNZB to Sonarr as a download client with the category tv<\/li><li>Create the category tv in DashNZB<\/li>/);
  assert.match(out(), /Sonarr can import finished downloads from <code>\/data\/complete\/tv<\/code>/);
  assert.match(out(), /id="arr-connect" >Connect Sonarr</);
  assert.doesNotMatch(out(), /path mapping|Other download clients|id="arr-local"/);

  await click("arr-connect");
  assert.deepEqual(calls[1], { mode: "arr_connect", params: { ...login, turn_off: "", add_mapping: "0" } });
  assert.match(out(), /banner ok"><span>Sonarr is connected to DashNZB/);
  assert.doesNotMatch(out(), /These changes will be made|id="arr-connect"/);
  assert.doesNotMatch(form() + out(), /arr-secret-key/);
});

test("a path mapping is added only when it was shown, and other clients stay on unless ticked", async () => {
  const others = [
    { id: 3, name: "SAB <old>", waiting: 0, indexers: [] },
    { id: 4, name: "NZBGet", waiting: 2, indexers: ["Geek", "Planet"] },
  ];
  const folder = { path: "/data/tv", state: "elsewhere", remote: "/data/", local: "/downloads/" };
  const { calls, type, tick, click, check, out, getEl } = arrPage((mode) => ({
    ok: true,
    data: mode === "arr_check"
      ? { ...ARR_REPORT, client_exists: true, folder, others }
      : { ...ARR_CONNECTED, others: [others[1]] },
  }));
  type("arr-url", "nas.lan:8989");
  type("arr-key", "k");
  await check();
  assert.match(out(), /Update the download client DashNZB/);
  assert.match(out(), /Add the path mapping <code>\/data\/<\/code> → <code>\/downloads\/<\/code>/);
  // Nothing depends on the first client, so it can be turned off at once.
  assert.match(out(), /id="arr-off-3"[^>]* checked/);
  assert.match(out(), /Turn off SAB &lt;old&gt;/);
  assert.doesNotMatch(out(), /id="arr-off-4"[^>]* checked/);
  assert.match(out(), /Downloads that will then not be imported: 2/);
  assert.match(out(), /Indexers that will then not download: Geek and Planet/);

  tick("arr-off-4", true);
  tick("arr-off-3", false);
  await click("arr-connect");
  assert.equal(calls[1].params.turn_off, "4");
  assert.equal(calls[1].params.add_mapping, "1");

  // Once connected, only a ticked client is left to change.
  assert.match(out(), /id="arr-connect" disabled>Save Changes in Sonarr</);
  assert.doesNotMatch(out(), /id="arr-off-4"[^>]* checked/);
  tick("arr-off-4", true);
  assert.equal(getEl("arr-connect").disabled, false);
  tick("arr-off-4", false);
  assert.equal(getEl("arr-connect").disabled, true);
  await click("arr-connect");
  assert.equal(calls.length, 2);
});

test("a folder that Sonarr cannot find is checked again under the path it has there", async () => {
  const { calls, type, check, out, getEl } = arrPage((_, n) => ({
    ok: true,
    data: n === 1
      ? { ...ARR_REPORT, folder: { path: "/data/tv", state: "missing" }, others: [{ id: 3, name: "SAB", waiting: 0, indexers: [] }] }
      : { ...ARR_REPORT, folder: { path: "/data/tv", state: "elsewhere", remote: "/data/tv/", local: "/tv/" } },
  }));
  type("arr-url", "nas.lan:8989");
  type("arr-key", "k");
  await check();
  assert.match(out(), /Sonarr cannot find the folder <code>\/data\/tv<\/code>/);
  assert.match(out(), /Path of this folder in Sonarr/);
  // The old client is still needed while the downloads of DashNZB cannot be read.
  assert.doesNotMatch(out(), /id="arr-off-3"[^>]* checked/);
  type("arr-local", "/tv");
  assert.match(out(), /id="arr-local"/);
  assert.doesNotMatch(out(), /id="arr-local"[^>]* disabled/);
  const checking = check();
  // The mapping shown afterwards belongs to the path that was sent.
  assert.match(out(), /id="arr-local"[^>]* disabled/);
  await checking;
  assert.equal(calls[1].params.local_path, "/tv");
  assert.match(out(), /Add the path mapping/);
  // Another address has other folders.
  type("arr-url", "other.lan:8989");
  assert.equal(out(), "");
  await check();
  assert.equal("local_path" in calls[2].params, false);
  assert.equal(getEl("arr-key").value, "k");
});

test("each folder problem names what has to be corrected", async () => {
  for (const [folder, text] of [
    [{ state: "wrong_mapping", local: "/old/tv" }, /Sonarr looks for <code>\/data\/tv<\/code> at <code>\/old\/tv<\/code> and does not find it there\. Correct the path mapping in Sonarr\./],
    [{ state: "closed" }, /Sonarr is not allowed to read the downloads in <code>\/data\/tv<\/code>\. Check the folder permissions\./],
    [{ state: "unwritable" }, /DashNZB cannot write to the folder <code>\/data\/tv<\/code>/],
    [{ state: "unwritable", path: "/data/$$/$&" }, /DashNZB cannot write to the folder <code>\/data\/\$\$\/\$&amp;<\/code>/],
  ]) {
    const { type, check, out } = arrPage(() => ({ ok: true, data: { ...ARR_REPORT, folder: { path: "/data/tv", ...folder } } }));
    type("arr-url", "nas.lan:8989");
    type("arr-key", "k");
    await check();
    assert.match(out(), text);
    assert.match(out(), /banner warn/);
    assert.match(out(), /id="arr-connect" >Connect Sonarr</);
  }
});

test("Sonarr and Radarr keep their own address and key, and the program that answers is shown", async () => {
  const { calls, type, click, check, form, getEl, app, window } = arrPage(() => ({ ok: true, data: { ...ARR_REPORT, app: "radarr", category: "movies" } }));
  type("arr-url", "nas.lan:7878");
  type("arr-key", "movie-key");
  await click("arr-app-radarr");
  assert.match(form(), /Address of Radarr/);
  assert.equal(getEl("arr-url").value, "");
  assert.equal(getEl("arr-key").value, "");
  await click("arr-app-sonarr");
  assert.equal(getEl("arr-key").value, "movie-key");
  // The address given for Sonarr is the one of Radarr.
  await check();
  assert.equal(calls[0].params.app, "sonarr");
  assert.match(form(), /id="arr-app-radarr" aria-pressed="true"/);
  assert.equal(getEl("arr-url").value, "nas.lan:7878");
  await click("arr-connect");
  assert.equal(calls[1].params.app, "radarr");
  assert.equal(calls[1].params.key, "movie-key");

  // Signing out forgets the credentials.
  app.clearAllSensitiveState();
  app.state.config = { misc: {} };
  app.state.route = { tab: "config", configSection: "arr" };
  window.NZB_VIEWS_CONFIG.renderConfig();
  assert.match(form(), /id="arr-app-sonarr" aria-pressed="true"/);
  assert.equal(getEl("arr-url").value, "");
  assert.equal(getEl("arr-key").value, "");
});

test("a refused check shows the reason, and a late answer for the old address is dropped", async () => {
  let answerLate;
  const { calls, type, click, check, settle, out, getEl } = arrPage((_, n) => {
    if (n === 1) return { ok: false, error: "not trusted", data: { status: false, error: "not trusted", can_trust_certificate: true } };
    if (n === 2) return { ok: true, data: ARR_REPORT };
    if (n === 3) return new Promise((resolve) => { answerLate = resolve; });
    return { ok: false, error: "Sonarr rejected the API key", data: { status: false } };
  });
  type("arr-url", "https://nas.lan:9898");
  type("arr-key", "k");
  await check();
  assert.match(out(), /role="alert"><span>not trusted<\/span><button[^>]* id="arr-trust">Trust Certificate and Check</);
  assert.equal("trust_certificate" in calls[0].params, false);
  await click("arr-trust");
  assert.equal(calls[1].params.trust_certificate, "1");
  assert.match(out(), /id="arr-connect"/);

  await check();
  assert.equal(getEl("arr-check").disabled, true);
  type("arr-url", "https://other.lan:9898");
  assert.equal(getEl("arr-check").disabled, false);
  answerLate({ ok: true, data: ARR_REPORT });
  await settle();
  assert.equal(out(), "");

  await check();
  assert.equal("trust_certificate" in calls[3].params, false);
  assert.match(out(), /role="alert"><span>Sonarr rejected the API key<\/span><\/div>/);
  assert.doesNotMatch(out(), /id="arr-trust"|id="arr-connect"/);
});

test("a change that Sonarr refuses keeps the preview next to the reason", async () => {
  const { type, click, check, out } = arrPage((mode) => (mode === "arr_check"
    ? { ok: true, data: ARR_REPORT }
    : { ok: false, error: "Sonarr cannot reach DashNZB at http://nas.lan:6789/nzb", data: { status: false } }));
  type("arr-url", "nas.lan:8989");
  type("arr-key", "k");
  await check();
  await click("arr-connect");
  assert.match(out(), /role="alert"><span>Sonarr cannot reach DashNZB at http:\/\/nas\.lan:6789\/nzb/);
  assert.match(out(), /id="arr-connect" >Connect Sonarr</);
});

const PROWLARR_REPORT = {
  ...ARR_REPORT, app: "prowlarr", category: "prowlarr", folder: null, client_problem: null,
  indexers: {
    problem: null,
    found: [
      { id: 1, name: "Geek <1>", state: "new" },
      { id: 2, name: "Moved", state: "outdated" },
      { id: 5, name: "Planet", state: "name_taken" },
      { id: 7, name: "Slug", state: "added" },
    ],
  },
};

async function prowlarrPage(answer) {
  const page = arrPage(answer);
  await page.click("arr-app-prowlarr");
  page.type("arr-url", "nas.lan:9696");
  page.type("arr-key", "k");
  await page.check();
  return page;
}

test("the indexers of Prowlarr are added together with the download client", async () => {
  const others = [{ id: 3, name: "SAB", waiting: 0, indexers: [] }];
  const added = PROWLARR_REPORT.indexers.found.map((indexer) => (indexer.id === 5 ? indexer : { ...indexer, state: "added" }));
  const { calls, tick, click, form, out, getEl } = await prowlarrPage((mode) => ({
    ok: true,
    data: mode === "arr_check"
      ? { ...PROWLARR_REPORT, others }
      : { ...PROWLARR_REPORT, connected: true, client_exists: true, category_exists: true, indexers: { problem: null, found: added } },
  }));
  assert.match(form(), /Address of Prowlarr/);
  assert.match(out(), /banner ok"><span>Indexers added to DashNZB: Slug</);
  assert.match(out(), /id="arr-idx-1"[^>]* checked/);
  assert.match(out(), /Geek &lt;1&gt;/);
  assert.match(out(), /Update indexers in DashNZB<\/strong>[\s\S]*id="arr-idx-2"[^>]* checked[\s\S]*Add indexers to DashNZB<\/strong>/);
  // The same indexer may have been added by hand.
  assert.doesNotMatch(out(), /id="arr-idx-5"[^>]* checked/);
  assert.match(out(), /DashNZB already has an indexer with this name/);
  assert.doesNotMatch(out(), /id="arr-idx-7"/);
  assert.match(out(), /id="arr-client"[^>]* checked/);
  assert.match(out(), /Download with DashNZB from the search page of Prowlarr/);
  assert.match(out(), /Add DashNZB to Prowlarr as a download client with the category prowlarr/);
  assert.match(out(), /<li>Create the category prowlarr in DashNZB<\/li>/);
  assert.match(out(), /Prowlarr can send downloads to any client that is turned on/);
  assert.doesNotMatch(out(), /These changes will be made|the folder/);

  tick("arr-idx-2", false);
  await click("arr-connect");
  assert.deepEqual(calls[1].params, {
    app: "prowlarr", dashnzb_url: "http://nas.lan:6789/nzb", url: "nas.lan:9696", key: "k",
    turn_off: "3", indexers: "1", add_client: "1",
  });
  assert.match(out(), /banner ok"><span>Prowlarr is connected to DashNZB/);
  assert.match(out(), /<p class="muted">Indexers added to DashNZB: Geek &lt;1&gt;, Moved, and Slug</);
  assert.doesNotMatch(out(), /id="arr-client"/);

  // What is left can still be added.
  assert.match(out(), /id="arr-connect" disabled>Save Changes</);
  tick("arr-idx-5", true);
  assert.equal(getEl("arr-connect").disabled, false);
  await click("arr-connect");
  assert.equal(calls[2].params.indexers, "5");
});

test("the indexers of Prowlarr do not need the download client", async () => {
  const others = [{ id: 3, name: "SAB", waiting: 0, indexers: [] }];
  const { calls, tick, click, getEl } = await prowlarrPage(() => ({ ok: true, data: { ...PROWLARR_REPORT, others } }));
  tick("arr-client", false);
  assert.equal(getEl("arr-others").hidden, true);
  tick("arr-idx-1", false);
  tick("arr-idx-2", false);
  assert.equal(getEl("arr-connect").disabled, true);
  tick("arr-idx-1", true);
  await click("arr-connect");
  // The client that Prowlarr uses now stays on.
  assert.equal(calls[1].params.turn_off, "");
  assert.equal(calls[1].params.add_client, "0");
  assert.equal(calls[1].params.indexers, "1");
});

test("a problem with the download client or the certificate leaves the rest of Prowlarr usable", async () => {
  const refused = await prowlarrPage(() => ({
    ok: true, data: { ...PROWLARR_REPORT, client_problem: "Prowlarr cannot reach DashNZB at http://nas.lan:6789/nzb" },
  }));
  assert.match(refused.out(), /banner warn"><span>Prowlarr cannot reach DashNZB at/);
  assert.doesNotMatch(refused.out(), /id="arr-client"/);
  await refused.click("arr-connect");
  assert.equal(refused.calls[1].params.add_client, "0");
  assert.equal(refused.calls[1].params.indexers, "1,2");

  const problem = "Adding indexers requires a trusted certificate. Enter the http:// address of Prowlarr";
  const untrusted = await prowlarrPage(() => ({
    ok: true, data: { ...PROWLARR_REPORT, indexers: { ...PROWLARR_REPORT.indexers, problem } },
  }));
  assert.ok(untrusted.out().includes(`banner warn"><span>${problem}<`));
  assert.doesNotMatch(untrusted.out(), /id="arr-idx-/);
  await untrusted.click("arr-connect");
  assert.equal(untrusted.calls[1].params.add_client, "1");
  assert.equal(untrusted.calls[1].params.indexers, "");

  const empty = await prowlarrPage(() => ({ ok: true, data: { ...PROWLARR_REPORT, indexers: { problem: null, found: [] } } }));
  assert.match(empty.out(), /Prowlarr has no Usenet indexers that are turned on/);
  assert.doesNotMatch(empty.out(), /id="arr-add"|id="arr-update"/);
});

test("the indexer settings lead to the form for Prowlarr", async () => {
  const { app, form, getEl, window } = arrPage(() => ({ ok: true, data: {} }));
  const buttons = [];
  app.bindActionButtons = (_, bindings) => buttons.push(...bindings);
  app.state.config = { misc: {}, indexers: [] };
  app.state.route = { tab: "config", configSection: "nzbsearch" };
  window.NZB_VIEWS_CONFIG.renderConfig();
  assert.match(getEl("config-content").innerHTML, /id="btn-idx-prowlarr">Add from Prowlarr</);
  const routes = [];
  app.navigate = async (tab, section, push, onArrive) => {
    routes.push([tab, section, push]);
    app.state.route = { tab, configSection: section };
    window.NZB_VIEWS_CONFIG.renderConfig();
    onArrive();
  };
  await buttons.find((button) => button.selector === "#btn-idx-prowlarr").onClick();
  assert.deepEqual(routes, [["config", "arr", true]]);
  assert.match(form(), /id="arr-app-prowlarr" aria-pressed="true"/);
});

test("the last step of the wizard has the same form", async () => {
  const { getEl, window } = await finishWizardWithPendingStorage({ url_base: "nzb" });
  assert.match(getEl("panel-wizard").innerHTML, /<div id="wiz-arr"><\/div>/);
  assert.match(getEl("wiz-arr").innerHTML, /id="arr-form"/);
  // Only one place shows it at a time.
  window.NZB_APP.state.route = { tab: "config", configSection: "arr" };
  window.NZB_VIEWS_CONFIG.renderConfig();
  assert.match(getEl("cfg-arr").innerHTML, /id="arr-form"/);
  assert.equal(getEl("wiz-arr").innerHTML, "");
  window.NZB_VIEWS_MAIN.renderWizard();
  assert.match(getEl("wiz-arr").innerHTML, /id="arr-form"/);
  assert.equal(getEl("cfg-arr").innerHTML, "");
});

test("changing the address drops the preview and a late answer for the old one", async () => {
  let answerLate;
  const { calls, type, click, html, getEl, app, window } = migrationWizard((mode, n) => (n === 2
    ? new Promise((resolve) => { answerLate = resolve; })
    : { ok: true, data: SAB_PREVIEW }));
  type("wiz-mig-url", "http://old:8080");
  type("wiz-mig-key", "old-key");
  await click("wiz-migrate-preview-btn");
  assert.match(html(), /id="wiz-migrate-preview-out"/);
  type("wiz-mig-pass-0", "typed-for-old");

  type("wiz-mig-url", "http://new:8080");
  assert.equal(getEl("wiz-migrate-preview-out").hidden, true);
  // Importing needs a preview of the new address first.
  await click("wiz-migrate-apply-btn");
  assert.equal(calls.length, 1);

  await click("wiz-migrate-preview-btn");
  assert.equal(calls[1].form.source_url, "http://new:8080");
  type("wiz-mig-key", "new-key");
  assert.equal(getEl("wiz-migrate-preview-btn").disabled, false);
  answerLate({ ok: true, data: SAB_PREVIEW });
  await new Promise((r) => setImmediate(r));
  await click("wiz-migrate-apply-btn");
  assert.equal(calls.length, 2);

  await click("wiz-migrate-preview-btn");
  await click("wiz-migrate-apply-btn");
  assert.equal(calls[3].form.source_key, "new-key");
  assert.deepEqual(JSON.parse(calls[3].form.server_passwords), {});

  // Signing out forgets the credentials.
  app.clearAllSensitiveState();
  window.NZB_VIEWS_MAIN.renderWizard();
  assert.equal(getEl("wiz-mig-url").value, "");
  assert.equal(getEl("wiz-mig-key").value, "");
});

test("a refused connection keeps the fields and shows the reason", async () => {
  const { type, click, html, getEl } = migrationWizard(() => ({ ok: false, error: "SABnzbd rejected the API key" }));
  type("wiz-mig-url", "http://192.168.1.10:8080");
  type("wiz-mig-key", "wrong");
  await click("wiz-migrate-preview-btn");
  assert.match(html(), /role="alert"><span>SABnzbd rejected the API key/);
  assert.equal(getEl("wiz-mig-url").value, "http://192.168.1.10:8080");
  assert.equal(getEl("wiz-mig-key").value, "wrong");
  assert.doesNotMatch(html(), /id="wiz-migrate-apply-btn"|id="wiz-mig-trust"/);
});

test("the wizard trusts a certificate only when asked, and only for that address", async () => {
  const { calls, type, click, html, getEl } = migrationWizard((mode, n) => (calls[n - 1].form.source_trust_certificate
    ? { ok: true, data: mode === "migrate_preview" ? SAB_PREVIEW : { imported: { servers: 2 } } }
    : { ok: false, error: "not trusted", data: { status: false, error: "not trusted", can_trust_certificate: true } }));
  type("wiz-mig-url", "https://nas.lan:9090");
  type("wiz-mig-key", "sab-secret-key");
  await click("wiz-migrate-preview-btn");
  assert.equal("source_trust_certificate" in calls[0].form, false);
  assert.match(html(), /not trusted<\/span><button[^>]* id="wiz-mig-trust">Trust Certificate and Preview</);

  await click("wiz-mig-trust");
  assert.equal(calls[1].form.source_trust_certificate, "1");
  assert.match(html(), /id="wiz-migrate-preview-out"/);
  assert.doesNotMatch(html(), /id="wiz-mig-trust"/);
  // The other fields can change without asking again.
  type("wiz-mig-key", "new-key");
  await click("wiz-migrate-preview-btn");
  assert.equal(calls[2].form.source_trust_certificate, "1");

  type("wiz-mig-url", "https://other.lan:9090");
  await click("wiz-migrate-preview-btn");
  assert.equal("source_trust_certificate" in calls[3].form, false);
  await click("wiz-mig-trust");
  await click("wiz-migrate-apply-btn");
  assert.equal(calls[5].mode, "migrate_apply");
  assert.equal(calls[5].form.source_trust_certificate, "1");
});

test("server configuration loads pipeline rejection state from fullstatus", async () => {
  const { window } = createWebUiHarness({
    performance: { now: () => 0 },
    async fetch(url) {
      const mode = new URL(url, "http://localhost").searchParams.get("mode");
      const pipeline = { pipeline_rejected: true, pipeline_blocked: true };
      const data = mode === "fullstatus" ? { status: { servers: [{ pipeline }] } } : { queue: { slots: [] } };
      return { ok: true, status: 200, text: async () => JSON.stringify(data) };
    },
  });
  window.NZB_VIEWS_CONFIG = null;
  window.NZB_VIEWS_MAIN = null;
  const app = window.NZB_APP;
  app.state.authStatus = "authenticated";
  app.state.route = { tab: "config", configSection: "server" };
  await app.refreshActiveView(true);
  assert.equal(app.state.status.servers[0].pipeline.pipeline_blocked, true);
});

test("SSE bursts refresh only affected views and throttle expensive status requests", async () => {
  let now = 0;
  let stream;
  let poll;
  let held;
  const timers = new Set();
  const modes = [];
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const { window, document } = createWebUiHarness({
    performance: { now: () => now },
    TextDecoder,
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    setInterval(fn, delay) { poll = { fn, delay }; return fn; },
    clearInterval() { poll = null; },
    async fetch(url) {
      if (url.endsWith("/ui/events")) {
        return { ok: true, body: new ReadableStream({ start(controller) { stream = controller; } }) };
      }
      const mode = new URL(url, "http://localhost").searchParams.get("mode");
      modes.push(mode);
      if (held) await held;
      const body = { queue: { slots: [] }, history: { slots: [] }, status: {} };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    },
  });
  const app = window.NZB_APP;
  window.NZB_VIEWS_MAIN = { renderHeaderAndAuth() {}, renderHistory() {}, renderQueue() {} };
  app.state.authStatus = "authenticated";
  app.state.route.tab = "status";
  await app.refreshActiveView(true);
  const all = ["queue", "fullstatus", "server_stats", "telemetry_history", "orphans", "get_logs"];
  assert.deepEqual(modes.splice(0), all);
  app.startPolling();
  await tick();
  const snapshot = { speed_bps: 0, history_seq: 0, state_seq: 0 };
  const send = (patch) => {
    Object.assign(snapshot, patch);
    stream.enqueue(Buffer.from("event: state\ndata: " + JSON.stringify(snapshot) + "\n\n"));
  };
  async function flush() {
    await tick();
    for (const fn of [...timers]) {
      timers.delete(fn);
      fn();
    }
    await tick();
    return modes.splice(0);
  }
  send({});
  send({ speed_bps: 1024 });
  assert.deepEqual(await flush(), []);
  assert.equal(app.state.queue.bytespersec, 1024);
  now = 5000;
  send({ speed_bps: 2048 });
  assert.deepEqual(await flush(), all.filter((m) => m !== "orphans"));
  now = 60000;
  send({ speed_bps: 4096 });
  assert.deepEqual(await flush(), all);
  await app.refreshActiveView(true);
  assert.deepEqual(modes.splice(0), all);
  app.state.route.tab = "history";
  send({ state_seq: 1 });
  assert.deepEqual(await flush(), ["queue"]);
  send({ history_seq: 1 });
  send({ speed_bps: 8192 });
  assert.deepEqual(await flush(), ["queue", "history"]);
  // A revision arriving after a request began must be handled once it completes.
  let release;
  held = new Promise((resolve) => { release = resolve; });
  send({ state_seq: 2 });
  assert.deepEqual(await flush(), ["queue"]);
  send({ history_seq: 2 });
  assert.deepEqual(await flush(), []);
  release();
  held = null;
  assert.deepEqual(await flush(), ["queue", "history"]);
  document.activeElement = { tagName: "INPUT", closest: () => true };
  send({ history_seq: 3 });
  assert.deepEqual(await flush(), []);
  document.activeElement = null;
  app.state.route.tab = "queue";
  send({ speed_bps: 16384 });
  assert.deepEqual(await flush(), ["queue"]);
  stream.close();
  await tick();
  assert.equal(app.state.sseConnected, false);
  assert.equal(poll.delay, window.NZB_PREFS.get().refreshSecs * 1000);
  poll.fn();
  await tick();
  assert.deepEqual(modes, ["queue"]);
  app.stopPolling();
});

/* ==================== WORKSTREAM 2: QUEUE & HISTORY BATCH / REPOSTPROC TESTS ==================== */

test("queue batch category and priority actions send comma-separated IDs and discard stale completions on identity change", async () => {
  const { window, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;

  const calls = [];
  const toasts = [];
  let refreshCalls = 0;
  app.showToast = (...args) => toasts.push(args);
  app.refreshActiveView = async () => {
    refreshCalls += 1;
  };
  app.apiRequest = async (mode, params, opts) => {
    calls.push({ mode, params, opts });
    return { ok: true, data: { status: true, updated: 2, total: 2 } };
  };

  app.state.authStatus = "authenticated";
  app.state.cats = ["*", "tv", "movies"];
  app.state.queue = {
    noofslots: 2,
    noofslots_total: 2,
    bytes_total: 4096,
    slots: [
      { nzo_id: "q-1", filename: "Job One", status: "Queued", cat: "*", priority: "Normal", bytes_total: 2048, bytes_downloaded: 0, bytes_left: 2048 },
      { nzo_id: "q-2", filename: "Job Two", status: "Paused", cat: "tv", priority: "Low", bytes_total: 2048, bytes_downloaded: 0, bytes_left: 2048 },
    ],
  };
  app.state.selectedQueueIds.add("q-1");
  app.state.selectedQueueIds.add("q-2");
  getEl("panel-queue").hidden = false;
  views.renderQueue();

  assert.equal(getEl("queue-selection-bar").hidden, false);
  assert.match(getEl("q-batch-cat").innerHTML, /value="movies"/);
  assert.match(getEl("q-batch-prio").innerHTML, /value="1"/);

  // Batch Set Category
  getEl("q-batch-cat").value = "movies";
  getEl("btn-q-batch-cat").dispatch("click");
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, "queue");
  assert.deepEqual({ ...calls[0].params }, { name: "change_cat", value: "q-1,q-2", value2: "movies" });
  assert.equal(toasts.length, 1);
  assert.equal(refreshCalls, 1);

  // Batch Set Priority
  getEl("q-batch-prio").value = "1";
  getEl("btn-q-batch-prio").dispatch("click");
  await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 2);
  assert.deepEqual({ ...calls[1].params }, { name: "priority", value: "q-1,q-2", value2: "1" });
  assert.equal(toasts.length, 2);
  assert.equal(refreshCalls, 2);

  // Stale mid-flight batch mutation must be discarded on identity change
  let deferredResolve = null;
  app.apiRequest = (mode, params, opts) => {
    calls.push({ mode, params, opts });
    return new Promise((resolve) => {
      deferredResolve = resolve;
    });
  };
  getEl("q-batch-prio").value = "2";
  getEl("btn-q-batch-prio").dispatch("click");
  assert.ok(deferredResolve);
  app.clearAllSensitiveState();
  assert.equal(app.state.selectedQueueIds.size, 0);
  deferredResolve({ ok: true, data: { status: true, updated: 2, total: 2 } });
  await new Promise((r) => setImmediate(r));
  assert.equal(toasts.length, 2);
  assert.equal(refreshCalls, 2);
});

test("history category filter stays visible and batch retry stops on identity change or HTTP 401", async () => {
  const { window, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;

  const toasts = [];
  const retryCalls = [];
  let refreshCalls = 0;
  app.showToast = (...args) => toasts.push(args);
  app.refreshActiveView = async () => {
    refreshCalls += 1;
  };

  getEl("panel-history").hidden = false;
  app.state.authStatus = "authenticated";
  app.state.cats = ["*"];
  app.state.history = {
    noofslots: 3,
    noofslots_total: 3,
    slots: [
      { nzo_id: "h-done", name: "Done Job", status: "Completed", retry: false, can_repostprocess: false, category: "*", bytes: 100, completed: 1 },
      { nzo_id: "h-fail-1", name: "Fail One", status: "Failed", retry: true, can_repostprocess: true, category: "tv", bytes: 200, completed: 2 },
      { nzo_id: "h-fail-2", name: "Fail Two", status: "Failed", retry: true, can_repostprocess: false, category: "tv", bytes: 300, completed: 3 },
    ],
  };

  // Only completed entry selected -> Retry Selected is disabled, and category filter stays visible.
  app.state.selectedHistoryIds.add("h-done");
  views.renderHistory();
  assert.equal(getEl("history-cat-filter").hidden, false);
  assert.equal(getEl("btn-h-batch-retry").disabled, true);

  // Add retryable failed entries -> Retry Selected becomes enabled and retries failed ones while skipping completed.
  app.state.cats = ["*", "tv"];
  app.state.selectedHistoryIds.add("h-fail-1");
  app.state.selectedHistoryIds.add("h-fail-2");
  views.renderHistory();
  assert.equal(getEl("history-cat-filter").hidden, false);
  assert.equal(getEl("btn-h-batch-retry").disabled, false);

  app.apiRequest = async (mode, params) => {
    if (mode === "retry") {
      retryCalls.push(params.value);
      if (params.value === "h-fail-2") return { ok: false, status: 200, error: "Refused" };
      return { ok: true, data: { status: true, nzo_id: `${params.value}-new` } };
    }
    return { ok: true, data: {} };
  };

  getEl("btn-h-batch-retry").dispatch("click");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(retryCalls, ["h-fail-1", "h-fail-2"]);
  assert.equal(app.state.selectedHistoryIds.has("h-fail-1"), false);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0][0], /1.*1.*1/);
  assert.equal(refreshCalls, 1);

  // Mid-batch identity change stops immediately without retrying remaining items or toasting.
  retryCalls.length = 0;
  app.state.selectedHistoryIds.clear();
  app.state.selectedHistoryIds.add("h-fail-1");
  app.state.selectedHistoryIds.add("h-fail-2");
  views.renderHistory();
  app.apiRequest = async (mode, params) => {
    if (mode === "retry") {
      retryCalls.push(params.value);
      if (params.value === "h-fail-1") app.clearAllSensitiveState();
      return { ok: true, data: { status: true, nzo_id: "new" } };
    }
    return { ok: true, data: {} };
  };
  getEl("btn-h-batch-retry").dispatch("click");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(retryCalls, ["h-fail-1"]);
  assert.equal(toasts.length, 1);
  assert.equal(refreshCalls, 1);

  // Mid-batch HTTP 401 also stops immediately without retrying remaining items or toasting.
  retryCalls.length = 0;
  app.state.authStatus = "authenticated";
  app.state.history = {
    noofslots: 2,
    noofslots_total: 2,
    slots: [
      { nzo_id: "h-401-a", name: "Auth A", status: "Failed", retry: true, category: "tv", bytes: 100, completed: 1 },
      { nzo_id: "h-401-b", name: "Auth B", status: "Failed", retry: true, category: "tv", bytes: 100, completed: 2 },
    ],
  };
  app.state.selectedHistoryIds.add("h-401-a");
  app.state.selectedHistoryIds.add("h-401-b");
  views.renderHistory();
  app.apiRequest = async (mode, params) => {
    if (mode === "retry") {
      retryCalls.push(params.value);
      return { ok: false, status: 401, httpStatus: 401, error: "Unauthorized" };
    }
    return { ok: true, data: {} };
  };
  getEl("btn-h-batch-retry").dispatch("click");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(retryCalls, ["h-401-a"]);
  assert.equal(getEl("btn-h-batch-retry").disabled, false);
  assert.equal(toasts.length, 1);
});

test("postproc-only retry menu action and modal checkbox disable NZB upload and send postproc_only=1", async () => {
  const { window, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;

  const apiCalls = [];
  const toasts = [];
  let openedMenuItems = null;
  let openedModalOpts = null;

  app.showToast = (...args) => toasts.push(args);
  app.refreshActiveView = async () => {};
  app.openMenu = (_trigger, items) => {
    openedMenuItems = items.filter(Boolean);
  };
  app.openModal = (opts) => {
    openedModalOpts = opts;
  };
  app.apiRequest = async (mode, params, opts) => {
    apiCalls.push({ mode, params, opts });
    return { ok: true, data: { status: true, nzo_id: "new-pp-id" } };
  };

  getEl("panel-history").hidden = false;
  app.state.authStatus = "authenticated";
  app.state.history = {
    noofslots: 2,
    noofslots_total: 2,
    slots: [
      { nzo_id: "h-repp", name: "Archive Job", status: "Failed", retry: true, can_repostprocess: true, category: "*", bytes: 500, completed: 10 },
      { nzo_id: "h-norepp", name: "Gone Files Job", status: "Failed", retry: true, can_repostprocess: false, category: "*", bytes: 500, completed: 5 },
    ],
  };
  views.renderHistory();

  // Clicking row menu button on can_repostprocess=true exposes "Run post-processing again".
  const triggerRePP = {
    dataset: { hAct: "menu", id: "h-repp" },
    closest(sel) {
      return sel === "button[data-h-act]" ? this : null;
    },
  };
  getEl("history-body").dispatch("click", { target: triggerRePP });
  const reppMenuItem = openedMenuItems.find((m) => m.label === "Run post-processing again");
  assert.ok(reppMenuItem, "expected Re-run Post-Processing menu action");
  await reppMenuItem.onSelect(triggerRePP);
  assert.equal(apiCalls.length, 1);
  assert.equal(apiCalls[0].mode, "retry");
  assert.deepEqual({ ...apiCalls[0].params }, { value: "h-repp", postproc_only: 1 });

  // Open Retry with options modal via menu -> checkbox exists, disables NZB file input, sends postproc_only=1 + password.
  const optsMenuItem = openedMenuItems.find((m) => String(m.label || "").includes("Retry with password"));
  assert.ok(optsMenuItem);
  optsMenuItem.onSelect(triggerRePP);
  assert.ok(openedModalOpts);
  assert.equal(optsMenuItem.label, openedModalOpts.title + "…");
  assert.match(openedModalOpts.bodyEl.innerHTML, /id="retry-postproc-only"/);

  const ppCheck = getEl("retry-postproc-only");
  const nzbFile = getEl("retry-nzb-file");
  const pwInput = getEl("retry-pw-input");
  nzbFile.files = [{ name: "should-be-ignored.nzb", size: 12 }];
  ppCheck.checked = true;
  ppCheck.dispatch("change");
  assert.equal(nzbFile.disabled, true);
  assert.deepEqual([...nzbFile.files], []);

  pwInput.value = "SecretPass";
  const confirmAction = openedModalOpts.actions.find((a) => a.id === "modal-confirm-retry");
  await confirmAction.onClick();
  assert.equal(apiCalls.length, 2);
  assert.equal(apiCalls[1].mode, "retry");
  assert.deepEqual({ ...apiCalls[1].params }, { value: "h-repp", password: "SecretPass", postproc_only: 1 });
  assert.equal(apiCalls[1].opts.body, undefined);

  // Clicking row menu on can_repostprocess=false omits "Run post-processing again" and omits modal checkbox.
  const triggerNoRePP = {
    dataset: { hAct: "menu", id: "h-norepp" },
    closest(sel) {
      return sel === "button[data-h-act]" ? this : null;
    },
  };
  getEl("history-body").dispatch("click", { target: triggerNoRePP });
  assert.equal(
    openedMenuItems.some((m) => m.label === "Run post-processing again"),
    false
  );
  const optsNoRePP = openedMenuItems.find((m) => String(m.label || "").includes("Retry with password"));
  optsNoRePP.onSelect(triggerNoRePP);
  assert.doesNotMatch(openedModalOpts.bodyEl.innerHTML, /id="retry-postproc-only"/);
});

test("search history restores structured criteria, clears empty entries and ignores stale replies", async () => {
  const { window, getEl, fireWindow, fireDomReady } = createWebUiHarness({
    performance: { now: () => 0 },
    async fetch() {
      return { ok: true, status: 200, text: async () => '{"queue":{"slots":[]}}' };
    },
  });
  fireDomReady();
  const app = window.NZB_APP;
  app.state.authStatus = "authenticated";
  app.state.searchCapsLoaded = true;
  app.state.route.tab = "queue";
  window.NZB_VIEWS_MAIN.renderHeaderAndAuth = () => {};
  const requests = [];
  let resolveDelayed;
  app.apiRequest = async (mode, params) => {
    assert.equal(mode, "search_indexers");
    requests.push(params);
    if (params.q === "delayed") return new Promise(resolve => { resolveDelayed = resolve; });
    return { ok: true, data: { search: { items: [], result: params.q } } };
  };
  async function visit(search) {
    window.location.pathname = "/search";
    window.location.search = search;
    fireWindow("popstate");
    await new Promise(resolve => setImmediate(resolve));
  }
  await visit("?q=delayed");
  const query = "?q=show&t=tvsearch&cat=5000&season=2&ep=3";
  await visit(query);
  assert.equal(requests[1].season, "2");
  assert.equal(getEl("search-ep").value, "3");
  assert.equal(getEl("search-cat").value, "5000");
  assert.equal(getEl("search-type").value, "tvsearch");
  resolveDelayed({ ok: true, data: { search: { items: [], result: "stale" } } });
  await visit(query);
  assert.equal(requests.length, 2);
  assert.equal(app.state.searchData.result, "show");
  await visit("?q=movie");
  assert.equal(getEl("search-q").value, "movie");
  assert.equal(getEl("search-ep").value, "");
  assert.equal(getEl("search-cat").value, "");
  assert.equal(getEl("search-type").value, "search");
  assert.equal(app.state.searchData.result, "movie");
  await visit("");
  assert.equal(getEl("search-q").value, "");
  assert.equal(app.state.searchData, null);
  assert.equal(requests.length, 3);
});

test("failed indexer search clears stale results, pager, toolbar, and selections and disables actions while loading", async () => {
  const { window, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;

  const addCalls = [];
  let deferredSearchResolve = null;
  app.showToast = () => {};
  app.apiRequest = (mode, params) => {
    if (mode === "indexer_caps") {
      return Promise.resolve({
        ok: true,
        data: { caps: { enabled: true, enabled_indexers: 1, categories: [], modes: { search: true, tvsearch: true, movie: true } } },
      });
    }
    if (mode === "search_indexers") {
      return new Promise((resolve) => {
        deferredSearchResolve = resolve;
      });
    }
    if (mode === "addurl") {
      addCalls.push(params.download_token);
      return Promise.resolve({ ok: true, data: { nzo_ids: ["nzo_x"] } });
    }
    return Promise.resolve({ ok: true, data: {} });
  };

  getEl("panel-search").hidden = false;
  app.state.authStatus = "authenticated";
  app.state.searchCapsLoaded = true;
  app.state.searchData = {
    enabled: true,
    enabled_indexers: 1,
    cached: false,
    items: [
      { download_token: "tok-movie-a", title: "Movie A", indexer: "idx1", size_bytes: 1024, category: "Movies", pub_date: 100 },
    ],
    errors: [],
    quota_skipped: [],
  };
  views.renderSearch();
  assert.match(getEl("search-body").innerHTML, /Movie A/);
  assert.equal(getEl("search-toolbar").hidden, false);

  // Select Movie A, then submit an invalid structured Movie search.
  getEl("search-select-all").checked = true;
  getEl("search-select-all").dispatch("change");
  assert.equal(getEl("btn-search-add-selected").disabled, false);

  getEl("search-type").value = "movie";
  getEl("search-type").dispatch("change");
  getEl("search-q").value = "";
  getEl("search-imdbid").value = "not-an-imdb-id";
  getEl("search-form").dispatch("submit");

  // While loading, actions are disabled and stale clicks are ignored.
  assert.equal(app.state.searchLoading, true);
  assert.equal(getEl("btn-search-add-selected").disabled, true);
  assert.equal(getEl("search-select-all").disabled, true);
  getEl("btn-search-add-selected").dispatch("click");
  assert.deepEqual(addCalls, []);

  // Resolve with HTTP 400 validation error -> stale Movie A DOM, pager, toolbar, and selections must be cleared.
  deferredSearchResolve({ ok: false, httpStatus: 400, error: "Invalid imdbid" });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.match(getEl("search-status-box").innerHTML, /Invalid imdbid/);
  assert.equal(getEl("search-body").innerHTML, "");
  assert.equal(getEl("search-pager").innerHTML, "");
  assert.equal(getEl("search-toolbar").hidden, true);
  assert.equal(getEl("search-select-all").disabled, true);
  assert.equal(getEl("search-select-all").checked, false);
  assert.equal(getEl("btn-search-add-selected").disabled, true);
});

test("queue batch mutations report partial success counts instead of generic failure", async () => {
  const { window, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;

  const toasts = [];
  let refreshes = 0;
  app.showToast = (...args) => toasts.push(args);
  app.refreshActiveView = async () => {
    refreshes += 1;
  };
  app.state.authStatus = "authenticated";
  app.state.cats = ["*", "tv"];
  app.state.queue = {
    slots: [
      { nzo_id: "q-dl", filename: "Downloading.nzb", status: "Downloading", cat: "*", priority: "Normal", mb: "10", mbleft: "5", percentage: "50" },
      { nzo_id: "q-pp", filename: "Unpacking.nzb", status: "Extracting", cat: "*", priority: "Normal", mb: "10", mbleft: "0", percentage: "100" },
    ],
  };
  app.state.selectedQueueIds.add("q-dl");
  app.state.selectedQueueIds.add("q-pp");
  views.renderQueue();

  // Simulate HTTP 200 partial update (status: false, updated: 1, total: 2, failed_ids: ["q-pp"]).
  app.apiRequest = async () => ({
    ok: false,
    httpStatus: 200,
    error: "Request failed",
    data: { status: false, updated: 1, total: 2, failed_ids: ["q-pp"] },
  });
  getEl("q-batch-prio").value = "-2";
  getEl("btn-q-batch-prio").dispatch("click");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(toasts.length, 1);
  assert.equal(toasts[0][1], "warn");
  assert.match(toasts[0][0], /Updated 1 of 2 job\(s\); 1 could not be updated\./);
  assert.equal(refreshes, 1);

  // Simulate HTTP 200 0/2 updated with realistic apiRequest() fallback error -> localized count toast still wins.
  app.apiRequest = async () => ({
    ok: false,
    httpStatus: 200,
    error: "API error (status=false)",
    data: { status: false, updated: 0, total: 2, failed_ids: ["q-dl", "q-pp"] },
  });
  getEl("btn-q-batch-pause").dispatch("click");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));

  assert.equal(toasts.length, 2);
  assert.equal(toasts[1][1], "danger");
  assert.match(toasts[1][0], /None of the 2 selected job\(s\) could be updated\./);
  assert.equal(refreshes, 2);
});

test("history menu confirms reruns, exports a named NZB and disables missing payloads", async () => {
  let download;
  const { window, document, getEl, fireDomReady } = createWebUiHarness({
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    setTimeout() {},
  });
  fireDomReady();
  const app = window.NZB_APP;
  let menu, modal;
  const calls = [];
  app.openMenu = (_, items) => { menu = items.filter(Boolean); };
  app.openModal = (opts) => { modal = opts; };
  app.showToast = () => {};
  app.refreshActiveView = async () => {};
  document.body.appendChild = (link) => {
    link.click = () => { download = link.download; };
    link.remove = () => {};
  };
  app.apiRequest = async (mode, params, opts) => {
    calls.push([mode, params.value, opts.method]);
    return { ok: true, data: { nzo_id: "new" }, blob: {} };
  };
  const job = { nzo_id: "old", status: "Completed", name: "Test/Name.nzb", has_saved_nzb: true };
  app.state.history = { slots: [job] };
  const target = { dataset: { hAct: "menu", id: "old" }, closest: (sel) => sel === "button[data-h-act]" ? target : null };
  const open = () => getEl("history-body").dispatch("click", { target });
  const find = (label) => menu.find((m) => m.label === label);
  open();
  await find("Download again").onSelect(target);
  assert.equal(calls.length, 0);
  await modal.actions[1].onClick();
  await find("Export NZB").onSelect(target);
  assert.deepEqual(calls, [["history_rerun", "old", "POST"], ["history_export_nzb", "old", "POST"]]);
  assert.equal(download, "Test_Name.nzb");
  const notices = [];
  let refreshes = 0;
  app.showToast = (msg, level) => notices.push([msg, level]);
  app.refreshActiveView = async () => { refreshes++; };
  for (const code of ["pre_queue_rejected", "pre_queue_failed"]) {
    app.apiRequest = async () => ({ ok: false, httpStatus: 422, data: { code } });
    await find("Download again").onSelect(target);
    await modal.actions[1].onClick();
  }
  assert.deepEqual(notices, [
    ["The pre-queue script rejected this job.", "danger"],
    ["The pre-queue script marked this job as failed. See History.", "danger"],
  ]);
  assert.equal(refreshes, 1);
  job.has_saved_nzb = false;
  open();
  assert.ok(find("Download again").disabled && find("Export NZB").disabled);
  job.status = "Verifying";
  open();
  assert.ok(!find("Download again") && !find("Export NZB"));
});

test("history export recognizes NZB media types with mixed case and parameters", async () => {
  const blob = {};
  const { window } = createWebUiHarness({
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "Application/X-NZB  ; charset=utf-8" },
      blob: async () => blob,
    }),
  });
  const response = await window.NZB_APP.apiRequest("history_export_nzb", { value: "old" }, { method: "POST", nzb: true });
  assert.equal(response.blob, blob);
});

test("queue smooths speed and ETA separately and discards obsolete baselines", async () => {
  let now = 0, queue;
  const { window } = createWebUiHarness({
    performance: { now: () => now },
    async fetch() {
      return { ok: true, status: 200, text: async () => JSON.stringify({ queue }) };
    },
  });
  const app = window.NZB_APP;
  window.NZB_VIEWS_MAIN = { renderHeaderAndAuth() {}, renderHistory() {}, renderQueue() {} };
  app.state.authStatus = "authenticated";
  app.state.route.tab = "history";
  async function sample(ms, bytes, key = "a", paused = false) {
    now = ms;
    const activity = "Downloading";
    queue = { activity, paused, bytespersec: 12345, download_counter: bytes, transfer_key: key,
      slots: [{ activity, nzo_id: key, bytes_downloaded: bytes }] };
    await app.refreshActiveView(true, new Set(["speed", "queue"]));
    return app.state.queue;
  }
  await sample(0, 0);
  await sample(2000, 2000);
  const q = await sample(4000, 6000);
  assert.equal(q.rate.bps, 5000 / 3);
  assert.equal(q.rate.etaBps, 1500);
  assert.equal(q.slots[0].rate.bps, q.rate.bps);
  assert.equal(q.bytespersec, 12345);
  assert.equal((await sample(4010, 6200)).rate.bps, q.rate.bps);
  await sample(6000, 6200);
  const slowing = await sample(8000, 6200);
  // The five-second window starts at 3s, interpolated to 4000 bytes.
  assert.equal(slowing.rate.etaBps, 440);
  assert.equal(slowing.slots[0].rate.etaBps, 440);
  assert.equal((await sample(9000, 6200)).rate.bps, 0);
  assert.equal((await sample(11000, 6200)).rate.etaBps, 0);
  assert.equal((await sample(26000, 8200, "b")).rate.bps, undefined);
  assert.equal((await sample(28000, 10200, "b", true)).rate, undefined);
  assert.equal((await sample(30000, 11200, "b")).slots[0].rate.bps, undefined);
  assert.equal((await sample(32000, 500, "b")).rate.bps, undefined);
  for (const ms of [35500, 50500, 65500]) {
    const stalled = await sample(ms, 500, "b");
    assert.equal(stalled.rate.bps, 0);
    assert.equal(stalled.slots[0].rate.etaBps, 0);
  }
  assert.equal((await sample(86000, 500, "b")).rate.bps, undefined);
});

test("queue rates near the limit keep its unit without clamping measured speed", () => {
  const { window } = createWebUiHarness();
  window.NZB_APP.onPrefsChanged = () => {};
  const fmt = (n, limit) => window.NZB_I18N.formatSpeed(n, limit);
  const mib = 1024 * 1024;
  assert.equal(fmt(mib * 0.99, mib), "0.99\u00a0MiB/s");
  assert.equal(fmt(mib * 1.01, mib), "1.01\u00a0MiB/s");
  assert.equal(fmt(mib / 2, mib), "512\u00a0KiB/s");
  assert.equal(fmt(mib - 1024), "1023\u00a0KiB/s");
  assert.equal(fmt(0, mib), "0\u00a0B/s");
  window.NZB_PREFS.set({ sizeUnit: "decimal" });
  assert.equal(fmt(990000, 1000000), "0.99\u00a0MB/s");
  window.NZB_PREFS.set({ speedUnit: "bits" });
  assert.equal(fmt(123750, 125000), "0.99\u00a0Mbit/s");
});

test("queue samples live stream bytes through delayed disk flushes and resets on source changes", async () => {
  const mib = 1024 * 1024;
  let now = 0, queue;
  const { window, getEl } = createWebUiHarness({
    performance: { now: () => now },
    async fetch() {
      return { ok: true, status: 200, text: async () => JSON.stringify({ queue }) };
    },
  });
  const app = window.NZB_APP;
  app.state.authStatus = "authenticated";
  app.state.route.tab = "queue";
  window.NZB_VIEWS_MAIN.renderHeaderAndAuth = () => {};
  async function sample(sec, stream, counter, done = 50) {
    now = sec * 1000;
    const activity = "Downloading";
    queue = { activity, speedlimit_abs: mib, download_counter: sec * mib, transfer_key: "movie",
      slots: [{ activity, nzo_id: "movie", filename: "Movie", bytes_total: 100 * mib,
        bytes_downloaded: done * mib, bytes_left: (100 - done) * mib,
        download_stream_id: stream, download_counter: counter == null ? undefined : counter * mib }] };
    await app.refreshActiveView(true, new Set(["speed"]));
    return app.state.queue.slots[0].rate;
  }
  await sample(0, "first", 0);
  for (let sec = 1; sec <= 12; ++sec) {
    const rate = await sample(sec, "first", sec);
    assert.equal(rate.bps, mib);
    assert.equal(rate.etaBps, mib);
  }
  const html = getEl("queue-body").innerHTML;
  assert.match(html, /style="width:50%"/);
  assert.match(html, /data-label="ETA">50s<\/td>/);
  assert.ok(html.includes(window.NZB_I18N.formatSpeed(mib)));

  // All counters increase, so a reset cannot rely on detecting a byte rollback.
  assert.equal((await sample(13, "second", 20)).bps, undefined);
  assert.equal((await sample(14, "second", 20.5)).bps, mib / 2);
  assert.equal(app.state.queue.rate.bps, mib);
  assert.equal((await sample(15)).bps, undefined);
  assert.equal((await sample(16, undefined, undefined, 50.25)).bps, mib / 4);
  assert.equal((await sample(17, "third", 60)).bps, undefined);
  assert.equal((await sample(18, "third", 61)).bps, mib);
});

test("live tooltips survive refresh and respect dismissal, identity changes and title removal", () => {
  let current, refresh, deadline, bubble;
  const events = {};
  const node = textContent => ({
    textContent, id: "q-title-movie", isConnected: true, dataset: {}, style: {},
    hasAttribute(key) { return key === "data-live-hint" ? !!this.id : Object.hasOwn(this, key); },
    getAttribute(key) { return this[key] ?? null; },
    setAttribute(key, value) { this[key] = value; },
    removeAttribute(key) { delete this[key]; },
    closest() { return this; },
    contains(target) { return target === this; },
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ left: 0, top: 100, width: 80, height: 20 }),
    remove() { bubble = null; },
  });
  const core = read("core.js");
  vm.runInNewContext(core.slice(core.indexOf("function installTooltips()"), core.indexOf("const BASE =")) + "\ninstallTooltips()", {
    document: {
      addEventListener(type, fn) { events[type] = fn; },
      body: { append(el) { bubble = el; } },
      createElement: () => node(""),
      elementFromPoint: () => current,
    },
    window: { addEventListener() {} }, innerWidth: 800, innerHeight: 600,
    MutationObserver: class { constructor(fn) { refresh = fn; } observe() {} disconnect() {} },
    setTimeout(fn) { deadline = fn; },
    clearTimeout() { deadline = null; },
  });
  current = node("Movie");
  events.pointerover({ target: current, pointerType: "mouse", clientX: 40, clientY: 110 });
  current.isConnected = false;
  current = node("Movie");
  refresh();
  deadline();
  const original = bubble;
  assert.equal(original.textContent, "Movie");
  current.isConnected = false;
  current = node("Movie renamed");
  refresh();
  assert.equal(bubble, original);
  assert.equal(bubble.textContent, current.textContent);
  assert.equal(current["aria-describedby"], bubble.id);
  current.isConnected = false;
  current = null;
  refresh();
  assert.equal(bubble, null);

  const button = (id, title) => ({
    ...node(""), id: "", dataset: { qAct: "pause", id }, title, "aria-describedby": "help",
  });
  const hover = () => events.pointerover({ target: current, pointerType: "mouse", clientX: 40, clientY: 110 });
  current = button("movie", "Pause");
  hover();
  deadline();
  const actionHint = bubble;
  current.isConnected = false;
  current = button("movie", "Pause download");
  refresh();
  assert.equal(bubble, actionHint);
  assert.equal(bubble.textContent, "Pause download");
  assert.equal(current["aria-describedby"], "help dashnzb-hint");
  events.keydown({ key: "Escape", stopImmediatePropagation() {} });
  assert.equal(current["aria-describedby"], "help");
  current.isConnected = false;
  current = button("movie", "Pause");
  refresh();
  hover();
  assert.equal(deadline, null);
  assert.equal(bubble, null);
  current.isConnected = false;
  current = button("tv", "Pause");
  refresh();
  hover();
  deadline();
  assert.equal(bubble.textContent, "Pause");
  current.removeAttribute("title");
  refresh([{ type: "attributes" }]);
  assert.equal(bubble, null);
  assert.equal(current.hasAttribute("title"), false);
});

test("queue progress keeps speed inline and groups optional diagnostics in the meter hint", () => {
  const { window, getEl } = createWebUiHarness();
  const { state } = window.NZB_APP;
  state.authStatus = "authenticated";
  getEl("panel-queue").hidden = false;
  const slot = {
    filename: "Movie", nzo_id: "movie", status: "Downloading", rate: { bps: 1024 },
    bytes_total: 100, bytes_left: 50, bytes_downloaded: 50,
    download_health: { health_percent: 100, missing_articles: 0, estimated_critical_percent: 89.97 },
    direct_unpack: "16/51",
  };
  state.queue = { sampledAtMs: 1, slots: [slot] };
  function render() {
    window.NZB_VIEWS_MAIN.renderQueue();
    return getEl("queue-body").innerHTML;
  }
  const html = render();
  assert.match(html, /id="q-title-movie" data-live-hint>Movie<\/div>/);
  assert.match(html, /data-cursor-hint="Health 100\.00% · missing articles: 0\nEstimated critical level: 89\.97%\nDirect Unpack 16\/51"/);
  assert.match(html, /role="progressbar" aria-valuenow="50"/);
  assert.match(html, /<div class="muted queue-speed">Speed [^<]+<\/div>/);
  assert.doesNotMatch(html.replace(/<[^>]*>/g, ""), /Health|missing articles|critical level|Direct Unpack/);
  delete slot.download_health;
  slot.direct_unpack = '17/51"><img>';
  assert.match(render(), /data-cursor-hint="Direct Unpack 17\/51&quot;&gt;&lt;img&gt;"/);
  delete slot.direct_unpack;
  assert.doesNotMatch(render(), /data-cursor-hint/);
});

test("queue ETA distinguishes a baseline from measured zero throughput", () => {
  const { window, getEl } = createWebUiHarness();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;
  app.state.authStatus = "authenticated";
  getEl("panel-queue").hidden = false;
  getEl("topbar-alerts").children = [];
  for (const key of ["disk", "quota", "pp", "eta"]) {
    getEl("stat-" + key).closest = () => getEl("tile-" + key);
  }
  for (const [rate, eta] of [[{}, "—"], [{ bps: 0, etaBps: 0 }, "Unknown"]]) {
    const transfer = { rate, status: "Downloading", bytes_total: 100, bytes_left: 90, bytes_downloaded: 10 };
    app.state.queue = { ...transfer, sampledAtMs: 1, slots: [{ ...transfer, filename: "test", nzo_id: "a" }] };
    views.renderHeaderAndAuth();
    views.renderQueue();
    assert.equal(getEl("tile-eta").hidden, false);
    assert.equal(getEl("stat-eta").textContent, eta);
    assert.ok(getEl("queue-body").innerHTML.includes('data-label="ETA">' + eta + '</td>') ||
      (eta === "—" && getEl("queue-body").innerHTML.includes('class="col-eta cell-empty" data-label="ETA">')));
  }
});

test("queue quick reordering supports menu/keyboard/batch moves, multi-drag, SSE deferral and tier protection", async () => {
  const { window, document, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;
  app.state.authStatus = "authenticated";
  getEl("panel-queue").hidden = false;

  const calls = [];
  const toasts = [];
  let menu = [];
  let refreshes = 0;
  app.openMenu = (_, items) => { menu = items.filter(Boolean); };
  app.showToast = (msg, tone) => toasts.push([msg, tone]);
  app.refreshActiveView = async () => { refreshes++; };
  app.apiRequest = async (mode, params, opts) => {
    calls.push(JSON.parse(JSON.stringify([mode, params, opts && opts.method])));
    const total = (params.value || "").split(",").filter(Boolean).length;
    return { ok: true, httpStatus: 200, data: { status: true, updated: total, moved: total, total, failed_ids: [] } };
  };

  app.state.queue = {
    noofslots: 4,
    noofslots_total: 4,
    bytes_total: 4000,
    slots: [
      { nzo_id: "j-high", index: 0, filename: "HighJob", status: "Queued", priority: "High", can_move_up: false, can_move_down: false, bytes_total: 1000, bytes_downloaded: 0, bytes_left: 1000 },
      { nzo_id: "j-1", index: 1, filename: "NormOne", status: "Queued", priority: "Normal", can_move_up: false, can_move_down: true, bytes_total: 1000, bytes_downloaded: 0, bytes_left: 1000 },
      { nzo_id: "j-2", index: 2, filename: "NormTwo", status: "Paused", priority: "Normal", can_move_up: true, can_move_down: true, bytes_total: 1000, bytes_downloaded: 0, bytes_left: 1000 },
      { nzo_id: "j-fetch", index: 3, filename: "ParFetch", status: "Fetching", priority: "Normal", can_move_up: false, can_move_down: false, bytes_total: 1000, bytes_downloaded: 200, bytes_left: 800 },
    ],
  };
  views.renderQueue();
  const qHtml = getEl("queue-body").innerHTML;
  // Direct child `> input.q-select` and `> .job-title` invariant preserved alongside `.q-drag-handle`.
  assert.match(qHtml, /data-drag-id="j-1" draggable="true"/);
  assert.match(qHtml, /data-drag-id="j-high" draggable="false" disabled/);
  assert.match(qHtml, /data-drag-id="j-fetch" draggable="false" disabled/);

  // Row menu respects server `can_move_up` / `can_move_down` tier bounds (j-1 is at index 1 behind High, so Move Up/Top disabled!).
  const openMenuFor = (id) => {
    const btn = { dataset: { qAct: "menu", id }, closest: (s) => (s === "button[data-q-act]" ? btn : null) };
    return getEl("queue-body").dispatch("click", { target: btn });
  };
  openMenuFor("j-1");
  assert.equal(menu.find((m) => m.label === "Move to top").disabled, true);
  assert.equal(menu.find((m) => m.label === "Move up").disabled, true);
  assert.equal(menu.find((m) => m.label === "Move down").disabled, false);
  await menu.find((m) => m.label === "Move down").onSelect({});
  assert.deepEqual(calls.pop(), ["queue", { name: "move", value: "j-1", value2: "down" }, "POST"]);

  // Keyboard ArrowUp / Home on `.q-drag-handle` dispatches queue move, survives SSE re-renders,
  // and never steals focus if user moved focus to another input while the move request was in flight.
  let focusedHandleOpts = null;
  const qBody = getEl("queue-body");
  const handleJ2 = {
    disabled: false,
    isConnected: true,
    dataset: { dragId: "j-2" },
    focus(opts) { focusedHandleOpts = opts ? JSON.parse(JSON.stringify(opts)) : true; },
    classList: { add() {}, remove() {} },
    closest: (sel) => (sel === ".q-drag-handle" ? handleJ2 : null),
  };
  qBody.querySelector = (sel) => (sel.includes('data-drag-id="j-2"') ? handleJ2 : null);
  window.NZB_APP; // ensure reference
  await qBody.dispatch("keydown", { key: "Home", target: handleJ2 });
  assert.deepEqual(calls.pop(), ["queue", { name: "move", value: "j-2", value2: "top" }, "POST"]);
  assert.deepEqual(focusedHandleOpts, { preventScroll: true });

  // Background SSE tick while `.q-drag-handle` holds focus preserves handle focus across tbody replacement.
  focusedHandleOpts = null;
  qBody.contains = (el) => el === handleJ2;
  document.activeElement = handleJ2;
  app.state.queue.slots[0].bytes_downloaded = 250;
  app.state.queue.slots[0].bytes_left = 750;
  views.renderQueue();
  assert.deepEqual(focusedHandleOpts, { preventScroll: true });

  // If user moves focus to `#queue-search-input` while `runQueueAction` is awaiting network,
  // completion must NOT steal focus back to `.q-drag-handle`.
  focusedHandleOpts = null;
  const searchBox = getEl("queue-search-input");
  searchBox.isConnected = true;
  const origApi = app.apiRequest;
  app.apiRequest = async (mode, params, opts) => {
    document.activeElement = searchBox;
    return origApi(mode, params, opts);
  };
  await qBody.dispatch("keydown", { key: "ArrowUp", target: handleJ2 });
  assert.equal(focusedHandleOpts, null);
  app.apiRequest = origApi;
  document.activeElement = null;

  // Batch selection bar Move to Top / Up / Down / Bottom uses `d.moved` and reports already-in-position when `moved === 0`.
  app.state.selectedQueueIds.add("j-1");
  app.state.selectedQueueIds.add("j-2");
  views.renderQueue();
  for (const [btnId, dir, expectedToast] of [
    ["btn-q-batch-top", "top", "Moved 2 job(s) to top."],
    ["btn-q-batch-up", "up", "Moved 2 job(s) up."],
    ["btn-q-batch-down", "down", "Moved 2 job(s) down."],
    ["btn-q-batch-bottom", "bottom", "Moved 2 job(s) to bottom."],
  ]) {
    getEl(btnId).dispatch("click");
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(calls.pop(), ["queue", { name: "move", value: "j-1,j-2", value2: dir }, "POST"]);
    assert.equal(toasts.pop()[0], expectedToast);
  }
  // P3-01 regression: `updated=2, moved=1` reports 1 moved; `updated=2, moved=0` reports already in position.
  app.apiRequest = async (mode, params, opts) => {
    calls.push(JSON.parse(JSON.stringify([mode, params, opts && opts.method])));
    return { ok: true, httpStatus: 200, data: { status: true, updated: 2, moved: 1, total: 2, failed_ids: [] } };
  };
  getEl("btn-q-batch-top").dispatch("click");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(toasts.pop()[0], "Moved 1 job(s) to top.");
  app.apiRequest = async (mode, params, opts) => {
    calls.push(JSON.parse(JSON.stringify([mode, params, opts && opts.method])));
    return { ok: true, httpStatus: 200, data: { status: true, updated: 2, moved: 0, total: 2, failed_ids: [] } };
  };
  getEl("btn-q-batch-top").dispatch("click");
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(toasts.pop()[0], "Selected job(s) are already in position.");
  app.apiRequest = origApi;

  // Multi-selected drag-and-drop defers live SSE DOM replacement mid-drag and drops relative to target ID.
  const makeRow = (id, prio, movable = "1") => ({
    dataset: { nzoId: id, prio, movable },
    classList: { add() {}, remove() {} },
    getBoundingClientRect: () => ({ top: 100, height: 40 }),
    closest(sel) { return sel === "tr[data-nzo-id]" ? this : null; },
  });
  const rowJ1 = makeRow("j-1", "Normal");
  const rowJ2 = makeRow("j-2", "Normal");
  const rowHigh = makeRow("j-high", "High");
  const dragHandleJ2 = {
    disabled: false,
    dataset: { dragId: "j-2" },
    closest: (sel) => (sel === ".q-drag-handle" ? dragHandleJ2 : sel === "tr[data-nzo-id]" ? rowJ2 : null),
  };
  const dt = { types: [], setData(k) { this.types.push(k); } };
  qBody.dispatch("dragstart", { target: dragHandleJ2, dataTransfer: dt });
  assert.ok(!dt.types.includes("Files"), "row drag must never advertise Files to global NZB dropzone");

  // Mutate queue state while drag is active -> tbody HTML must NOT be replaced until drag finishes!
  const htmlBeforeSse = qBody.innerHTML;
  app.state.queue.slots[1].filename = "MutatedMidDragTitle";
  views.renderQueue();
  assert.equal(qBody.innerHTML, htmlBeforeSse);

  // Cross-priority drop warns localized message without mutating server order, and flushes deferred SSE render.
  await qBody.dispatch("drop", { target: rowHigh, clientY: 105 });
  assert.equal(toasts.pop()[0], "Cannot reorder across different priority tiers; change priority first.");
  assert.ok(qBody.innerHTML.includes("MutatedMidDragTitle"));

  // Same-priority multi-selected drop before `j-1` moves selected Normal jobs in queue order (`j-1,j-2` -> `before:j-1`).
  app.state.selectedQueueIds.clear();
  app.state.selectedQueueIds.add("j-2");
  app.state.queue.slots.push({ nzo_id: "j-3", index: 4, filename: "NormThree", status: "Queued", priority: "Normal", can_move_up: true, can_move_down: false, bytes_total: 1000, bytes_downloaded: 0, bytes_left: 1000 });
  app.state.selectedQueueIds.add("j-3");
  views.renderQueue();
  qBody.dispatch("dragstart", { target: dragHandleJ2, dataTransfer: dt });
  qBody.dispatch("dragover", { target: rowJ1, clientY: 105, dataTransfer: dt });
  await qBody.dispatch("drop", { target: rowJ1, clientY: 105 });
  assert.deepEqual(calls.pop(), ["queue", { name: "move", value: "j-2,j-3", value2: "before:j-1" }, "POST"]);
  assert.ok(refreshes > 0);

  // P2-01 regression: dropping a contiguous (`j-2,j-3`) or non-contiguous (`j-1,j-3`) selection
  // onto ANY member of the selected set itself (before or after) is a pure no-op (0 API calls, 0 drop class).
  const rowJ3 = makeRow("j-3", "Normal");
  const addedDropClasses = [];
  rowJ1.classList.add = (c) => addedDropClasses.push(["j-1", c]);
  rowJ3.classList.add = (c) => addedDropClasses.push(["j-3", c]);
  const callsBeforeSelfDrop = calls.length;
  // Contiguous `[j-2, j-3]`: drag from `j-2`, drop onto `j-3` (top & bottom half).
  qBody.dispatch("dragstart", { target: dragHandleJ2, dataTransfer: dt });
  qBody.dispatch("dragover", { target: rowJ3, clientY: 105, dataTransfer: dt });
  await qBody.dispatch("drop", { target: rowJ3, clientY: 105 });
  // Non-contiguous `[j-1, j-3]`: drag from `j-3`, drop onto `j-1` top half (`before:j-1`).
  app.state.selectedQueueIds.clear();
  app.state.selectedQueueIds.add("j-1");
  app.state.selectedQueueIds.add("j-3");
  views.renderQueue();
  const dragHandleJ3 = {
    disabled: false,
    dataset: { dragId: "j-3" },
    closest: (sel) => (sel === ".q-drag-handle" ? dragHandleJ3 : sel === "tr[data-nzo-id]" ? rowJ3 : null),
  };
  qBody.dispatch("dragstart", { target: dragHandleJ3, dataTransfer: dt });
  qBody.dispatch("dragover", { target: rowJ1, clientY: 105, dataTransfer: dt });
  await qBody.dispatch("drop", { target: rowJ1, clientY: 105 });
  assert.equal(calls.length, callsBeforeSelfDrop);
  assert.deepEqual(addedDropClasses.filter(([, c]) => c.startsWith("q-drop-")), []);
});

test("inline password remediation unlocks paused queue and failed history jobs while preserving space-padded drafts across SSE", async () => {
  const { window, document, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;
  app.state.authStatus = "authenticated";
  getEl("panel-queue").hidden = false;
  getEl("panel-history").hidden = false;

  const calls = [];
  const toasts = [];
  app.showToast = (msg, tone) => toasts.push([msg, tone]);
  app.refreshActiveView = async () => {};
  app.apiRequest = async (mode, params, opts) => {
    calls.push(JSON.parse(JSON.stringify([mode, params, opts && opts.method])));
    return { ok: true, httpStatus: 200, data: { status: true, nzo_id: params.value + "-new" } };
  };

  // 1. Queue password-paused row renders inline trigger, preserves focus/selection & untrimmed spaces on submit.
  app.state.queue = {
    noofslots: 2,
    noofslots_total: 2,
    bytes_total: 2000,
    slots: [
      { nzo_id: "q-pw", index: 0, filename: "Encrypted.Show", status: "Paused", needs_password: true, fail_message: "Unpacking failed, archive requires a password", bytes_total: 1000, bytes_downloaded: 1000, bytes_left: 0 },
      { nzo_id: "q-norm", index: 1, filename: "NormalPaused", status: "Paused", needs_password: false, fail_message: "", bytes_total: 1000, bytes_downloaded: 200, bytes_left: 800 },
    ],
  };
  views.renderQueue();
  const qBody = getEl("queue-body");
  assert.ok(qBody.innerHTML.includes('data-q-act="inline-pw" data-id="q-pw"'));
  assert.ok(!qBody.innerHTML.includes('data-q-act="inline-pw" data-id="q-norm"'));

  const openQBtn = { dataset: { qAct: "inline-pw", id: "q-pw" }, closest: (s) => (s === "button[data-q-act]" ? openQBtn : null) };
  await qBody.dispatch("click", { target: openQBtn });
  assert.ok(qBody.innerHTML.includes('data-pw-input="q:q-pw"'));

  // Empty/whitespace submit shows inline validation error without calling API.
  let activeInput = {
    value: "   ",
    selectionStart: 2,
    selectionEnd: 2,
    dataset: { pwInput: "q:q-pw" },
    closest: (s) => (s === ".inline-pw-input" ? activeInput : null),
    focus() { this.focused = true; },
    setSelectionRange(a, b) { this.restoredRange = [a, b]; },
  };
  qBody.querySelector = (sel) => (sel.includes('data-pw-input="q:q-pw"') ? activeInput : null);
  qBody.dispatch("input", { target: activeInput });
  await qBody.dispatch("keydown", { key: "Enter", target: activeInput });
  assert.equal(calls.length, 0);
  assert.ok(qBody.innerHTML.includes("Please enter an archive password."));

  // Type a space-padded password, simulate another job ticking via SSE -> draft, focus & selection range survive!
  activeInput.value = "  SpaceSecret#1  ";
  activeInput.selectionStart = 4;
  activeInput.selectionEnd = 9;
  document.activeElement = activeInput;
  qBody.dispatch("input", { target: activeInput });
  app.state.queue.slots[1].bytes_downloaded = 500;
  app.state.queue.slots[1].bytes_left = 500;
  views.renderQueue();
  assert.ok(qBody.innerHTML.includes('value="  SpaceSecret#1  "'));
  assert.deepEqual(activeInput.restoredRange, [4, 9]);

  // Submit via Enter -> sends UNTRIMMED password to POST mode=retry.
  await qBody.dispatch("keydown", { key: "Enter", target: activeInput });
  assert.deepEqual(calls.pop(), ["retry", { value: "q-pw", password: "  SpaceSecret#1  " }, "POST"]);
  assert.equal(toasts.pop()[0], "Password saved; resuming “Encrypted.Show”");

  // 2. History password-failed rows distinguish `can_repostprocess` (`postproc_only: 1`) vs full `retry`.
  app.state.history = {
    noofslots: 2,
    noofslots_total: 2,
    slots: [
      { nzo_id: "h-pp", name: "Movie.7z", status: "Failed", retry: true, can_repostprocess: true, needs_password: true, fail_message: "Unpacking failed, archive requires a password", bytes: 1000, completed: 1700000000 },
      { nzo_id: "h-full", name: "Album.rar", status: "Failed", retry: true, can_repostprocess: false, needs_password: true, fail_message: "Unpacking failed: decryption or integrity check failed (tried password sources: manual)", bytes: 500, completed: 1700000000 },
    ],
  };
  views.renderHistory();
  const hBody = getEl("history-body");
  assert.ok(hBody.innerHTML.includes("Enter Password &amp; Unpack"));
  assert.ok(hBody.innerHTML.includes("Enter Password &amp; Retry"));

  app.state.selectedHistoryIds.add("h-pp");
  app.state.selectedHistoryIds.add("h-full");
  views.renderHistory();
  assert.equal(getEl("history-comparison").hidden, false);
  const openH1 = { dataset: { hAct: "inline-pw", id: "h-pp" }, closest: (s) => (s === "button[data-h-act]" ? openH1 : null) };
  await hBody.dispatch("click", { target: openH1 });
  const hInput1 = {
    value: " ArchivePw1 ",
    dataset: { pwInput: "h:h-pp" },
    closest: (s) => (s === ".inline-pw-input" ? hInput1 : null),
    focus() {},
  };
  hBody.querySelector = (sel) => (sel.includes('data-pw-input="h:h-pp"') ? hInput1 : null);
  hBody.dispatch("input", { target: hInput1 });
  const submitH1 = { dataset: { pwAct: "submit", pwScope: "h", id: "h-pp" }, closest: (s) => (s === "button[data-pw-act]" ? submitH1 : null) };
  await hBody.dispatch("click", { target: submitH1 });
  assert.deepEqual(calls.pop(), ["retry", { value: "h-pp", password: " ArchivePw1 ", postproc_only: 1 }, "POST"]);

  assert.deepEqual(Array.from(app.state.selectedHistoryIds), ["h-full"]);
  assert.equal(getEl("history-comparison").hidden, true);

  // Open h-full draft and verify `resetSensitiveViewState()` wipes draft passwords immediately.
  const openH2 = { dataset: { hAct: "inline-pw", id: "h-full" }, closest: (s) => (s === "button[data-h-act]" ? openH2 : null) };
  await hBody.dispatch("click", { target: openH2 });
  const hInput2 = { value: "TopSecretDraft", dataset: { pwInput: "h:h-full" }, closest: (s) => (s === ".inline-pw-input" ? hInput2 : null) };
  hBody.dispatch("input", { target: hInput2 });
  views.resetSensitiveViewState();
  views.renderHistory();
  assert.ok(!hBody.innerHTML.includes("TopSecretDraft"));
  assert.ok(!hBody.innerHTML.includes('data-pw-input="h:h-full"'));
});

test("timeline loads on demand, opens the pressure interval, and supports keyboard selection", async () => {
  const { window, document, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  app.state.authStatus = "authenticated";
  app.state.history = { slots: [{ nzo_id: "a", name: "<img>", has_timeline: true }] };
  let modal;
  app.openModal = m => { modal = m; };
  const el = getEl("trace");
  el.querySelector = tag => getEl("trace-" + tag);
  document.createElement = () => el;
  const btn = getEl("trace-action");
  btn.dataset = { hAct: "timeline", id: "a" };
  btn.closest = sel => sel === "button[data-h-act]" ? btn : null;
  app.apiRequest = async (mode, params) => {
    assert.equal(mode, "history_inspect");
    assert.equal(params.timeline, 1);
    const point = { ms: 2500, connections: 5, inflight: 8, memory: 512, queued: 100 };
    return { ok: true, data: { pressure: { signal: "disk", ms: 2500 }, timeline: [
      { ...point, bytes: 10000, signal: "" }, { ...point, bytes: 0, signal: "disk" }
    ] } };
  };
  await getEl("history-body").dispatch("click", { target: btn });
  assert.equal(modal.bodyEl, el);
  assert.equal(btn.disabled, false);
  assert.match(el.innerHTML, /Likely bottleneck/);
  assert.doesNotMatch(el.innerHTML, /<img>/);
  const slider = getEl("trace-input");
  assert.equal(slider.value, "1");
  assert.match(getEl("trace-dl").innerHTML, /Waiting for disk writes/);
  slider.value = "0";
  slider.dispatch("input");
  assert.doesNotMatch(getEl("trace-dl").innerHTML, /Waiting for disk writes/);
});

test("history shows exact or estimated enqueue times and only compares multiple stages", () => {
  const { window, getEl } = createWebUiHarness();
  window.NZB_PREFS.get = () => ({ lang: "zh" });
  const st = window.NZB_APP.state;
  st.authStatus = "authenticated";
  getEl("panel-history").hidden = false;
  const item = { nzo_id: "a", status: "Completed", completed: 1797503820, time_added: 1797503733,
    time_added_estimated: false, download_time: 39, postproc_time: 0, stage_timings: { download_secs: 39, verify_secs: 0 } };
  st.history = { slots: [item] };
  st.expandedHistoryIds.add("a");
  const render = () => {
    window.NZB_VIEWS_MAIN.renderHistory();
    return getEl("history-body").innerHTML;
  };
  const single = render();
  assert.ok(single.includes('data-label="完成"'));
  assert.ok(single.includes("<dt>平均速度</dt><dd>—</dd>"));
  assert.match(single, /<dt>添加于<\/dt>/);
  assert.match(single, /<dt>完成于<\/dt>/);
  assert.doesNotMatch(single, /history-stages|估算/);
  assert.equal(single.match(/39s/g).length, 1);
  item.bytes = 39 * 1024 * 1024;
  assert.ok(render().includes(window.NZB_I18N.formatSpeed(1024 * 1024)));
  item.perf_telemetry = { tail: { session_bytes: 1024 * 1024, session_ms: 500 } };
  const measured = render().split('class="history-reports"')[0];
  assert.ok(measured.includes(window.NZB_I18N.formatSpeed(2 * 1024 * 1024)));
  item.time_added_estimated = true;
  item.stage_timings.verify_secs = 3;
  const multiple = render();
  assert.match(multiple, /添加于（估算）/);
  assert.match(multiple, /history-stages/);
  assert.equal(multiple.match(/39s/g).length, 1);
});

test("history keeps actions visible outside independent reports and escapes detail text", () => {
  const { window, getEl } = createWebUiHarness();
  const st = window.NZB_APP.state;
  st.authStatus = "authenticated";
  getEl("panel-history").hidden = false;
  st.history = { slots: [{ nzo_id: "a", status: "Completed", has_timeline: true,
    storage: "/tv/<series>", stage_timings: { download_secs: 30, verify_secs: 15, repair_secs: 0 },
    stage_log: [{ name: "Verify", actions: ["<test>"] }], perf_telemetry: { unpack_ms: 250 } }] };
  st.scriptLogCache.set("a", { entries: [{ script_name: "test", exit_code: 0, output: "<output>" }] });
  const toggle = /<button\b[^>]*data-h-act="toggle"[^>]*>/;
  const tbody = getEl("history-body");
  window.NZB_VIEWS_MAIN.renderHistory();
  const collapsedButton = tbody.innerHTML.match(toggle)[0];
  assert.match(collapsedButton, /aria-expanded="false"/);
  assert.doesNotMatch(collapsedButton, /\s(?:title|data-(?:live|cursor)-hint)(?:[\s=>])/);

  st.expandedHistoryIds.add("a");
  window.NZB_VIEWS_MAIN.renderHistory();
  const html = tbody.innerHTML;
  const expandedButton = html.match(toggle)[0];
  assert.match(expandedButton, /aria-expanded="true"/);
  assert.doesNotMatch(expandedButton, /\s(?:title|data-(?:live|cursor)-hint)(?:[\s=>])/);
  const beforeReports = html.split("<details")[0];
  assert.doesNotMatch(beforeReports, /data-h-act="inspect"/);
  assert.match(beforeReports, /history-overview[\s\S]*data-h-act="timeline"[\s\S]*history-reports/);
  assert.equal(html.match(/data-h-act="timeline"/g).length, 1);
  assert.ok(html.includes("<summary>Stage Log</summary>"));
  assert.match(html, /<rect width="50%"/);
  assert.doesNotMatch(html, /<rect width="0%"/);
  for (const key of ["perf", "stages", "script"]) assert.ok(html.includes(`data-history-section="${key}:a"`));
  for (const text of ["series", "test", "output"]) assert.ok(html.includes(`&lt;${text}&gt;`));
});

test("failed history with only a trace has an independent timeline button and cannot be compared", () => {
  const { window, getEl } = createWebUiHarness();
  const st = window.NZB_APP.state;
  st.authStatus = "authenticated";
  getEl("panel-history").hidden = false;
  const render = window.NZB_VIEWS_MAIN.renderHistory;
  const report = getEl("history-comparison");
  const body = getEl("history-body");
  const completed = { nzo_id: "a", name: "A", status: "Completed", perf_telemetry: { unpack_ms: 0 } };
  st.history = { slots: [completed] };
  st.expandedHistoryIds.add("a");
  st.selectedHistoryIds.add("a");
  render();
  assert.match(body.innerHTML, /<dd>0 ms/);
  st.history.slots = [{ nzo_id: "b", name: "B", status: "Failed", has_timeline: true }];
  st.selectedHistoryIds.add("b");
  st.expandedHistoryIds.add("b");
  render();
  assert.match(body.innerHTML, /data-h-act="inspect" data-id="b"/);
  assert.match(body.innerHTML, /data-h-act="timeline" data-id="b"/);
  assert.doesNotMatch(body.innerHTML, /history-perf|<dd>0 ms/);
  assert.equal(report.hidden, true);
  st.history.slots = [completed];
  render();
  assert.equal(report.hidden, true);
  assert.equal(report.innerHTML, "");
});

test("history performance shows optional tail metrics and compares two selections across pages", () => {
  const { window, getEl } = createWebUiHarness();
  const st = window.NZB_APP.state;
  st.authStatus = "authenticated";
  const render = window.NZB_VIEWS_MAIN.renderHistory;
  const report = getEl("history-comparison");
  getEl("panel-history").hidden = false;
  st.history = { slots: [{ nzo_id: "a", name: "A <img>", has_timeline: true, status: "Completed", bytes: 500, completed: 100,
    perf_telemetry: { publish_method: "cross_fs_copy", tail: { session_ms: 500, session_bytes: 1024, last_1pct_ms: 987, article_latency_samples: 0, hedges_sent: 3, hedges_won: 2 } } }] };
  st.expandedHistoryIds.add("a");
  st.selectedHistoryIds.add("a");
  render();
  assert.match(getEl("history-body").innerHTML, /987 ms/);
  assert.match(getEl("history-body").innerHTML, /data-h-act="timeline"/);
  assert.doesNotMatch(getEl("history-body").innerHTML, /Article latency/);
  assert.equal(report.hidden, true);
  st.history.slots = [{ nzo_id: "b", name: "B", status: "Completed", bytes: 600, completed: 200 }];
  const details = { open: false };
  report.querySelector = () => details;
  st.selectedHistoryIds.add("b");
  render();
  assert.equal(details.open, true);
  details.open = false;
  st.history.slots[0].name = "Updated";
  render();
  assert.equal(details.open, false);
  assert.equal(report.hidden, false);
  assert.match(report.innerHTML, /A &lt;img&gt;/);
  assert.match(report.innerHTML, /<dd>987 ms<\/dd><dd>—<\/dd>/);
  assert.match(report.innerHTML, /2 \/ 3/);
  assert.match(report.innerHTML, /Cross-filesystem copy/);
  assert.ok(report.innerHTML.includes(window.NZB_I18N.formatSpeed(2048)));
  assert.match(report.innerHTML, /width="83.33"/);
  st.selectedHistoryIds.delete("a");
  render();
  assert.equal(report.innerHTML, "");
  assert.equal(report.hidden, true);
});

test("split main view modules stay under 1800 lines and expose full NZB_VIEWS_MAIN API", () => {
  const splitModules = [
    "views-main.js",
    "views-queue.js",
    "views-history.js",
    "views-search.js",
    "views-wizard.js",
    "views-status.js",
  ];
  for (const file of splitModules) {
    const lines = read(file).split("\n").length;
    assert.ok(lines < 1800, `${file} has ${lines} lines (must stay < 1800)`);
  }

  const expectedOrder = [
    "i18n", "core", "views-main", "views-queue", "views-history",
    "views-search", "views-wizard", "views-config-fields", "views-config", "views-config-providers",
    "views-config-automation", "views-arr", "views-status",
  ].map((name) => `/ui/js/${name}.js?v=__V:${name}.js__`);
  let prevIdx = -1;
  for (const token of expectedOrder) {
    const idx = html.indexOf(token);
    assert.ok(idx > prevIdx, `index.html missing or misordered script tag: ${token}`);
    prevIdx = idx;
  }
  assert.ok(!html.includes("/*__"), "index.html must not contain inline script placeholders");

  const { window } = createWebUiHarness();
  const views = window.NZB_VIEWS_MAIN;
  assert.ok(views && typeof views === "object");
  for (const method of [
    "renderHeaderAndAuth",
    "renderQueue",
    "renderAdd",
    "renderHistory",
    "renderSearch",
    "renderWizard",
    "resetWizardMigrationState",
    "resetSensitiveViewState",
  ]) {
    assert.equal(typeof views[method], "function", `NZB_VIEWS_MAIN.${method} must be a function`);
  }
});

test("split config view modules stay under 1500 lines and expose full NZB_VIEWS_CONFIG API", () => {
  const splitConfigModules = [
    "views-config.js",
    "views-config-providers.js",
    "views-config-automation.js",
  ];
  for (const file of splitConfigModules) {
    const lines = read(file).split("\n").length;
    assert.ok(lines < 1500, `${file} has ${lines} lines (must stay < 1500)`);
  }

  const configOrder = splitConfigModules.map((name) => `/ui/js/${name}?v=__V:${name}__`);
  let prevIdx = -1;
  for (const token of configOrder) {
    const idx = html.indexOf(token);
    assert.ok(idx > prevIdx, `index.html missing or misordered config script tag: ${token}`);
    prevIdx = idx;
  }

  const { window } = createWebUiHarness();
  const cfgViews = window.NZB_VIEWS_CONFIG;
  const cfgShared = window.NZB_VIEWS_CONFIG_SHARED;
  assert.ok(cfgViews && typeof cfgViews === "object");
  assert.equal(typeof cfgViews.renderConfig, "function");
  assert.equal(typeof cfgViews.resetEditors, "function");
  assert.ok(cfgShared && typeof cfgShared.registerSection === "function");
  const sections = new Set(cfgShared.registeredSections());
  for (const section of [
    "general",
    "preferences",
    "folders",
    "server",
    "categories",
    "switches",
    "sorting",
    "notify",
    "scheduling",
    "rss",
    "nzbsearch",
    "arr",
    "special",
    "proxy",
  ]) {
    assert.ok(sections.has(section), `missing registered config section: ${section}`);
  }
});

test("identity reset discards the Add draft and stops a multi-file drop", async () => {
  const { window, getEl, fireDomReady, fireWindow } = createWebUiHarness();
  const app = window.NZB_APP;
  fireDomReady();
  app.state.authStatus = "authenticated";
  const panel = getEl("panel-add");
  panel.dataset.init = "en";
  panel.innerHTML = "private draft";
  panel.replaceChildren = () => { panel.innerHTML = ""; };
  let calls = 0;
  app.apiRequest = async () => {
    calls++;
    app.state.identitySeq++;
    window.NZB_VIEWS_MAIN.resetSensitiveViewState();
    return { ok: true, data: { nzo_ids: ["first"] } };
  };
  fireWindow("drop", { preventDefault() {}, dataTransfer: {
    types: ["Files"], files: [{ name: "one.nzb" }, { name: "two.nzb" }],
  } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(panel.innerHTML, "");
  assert.equal(panel.dataset.init, undefined);
});

test("queue onboarding is only offered when truly empty", () => {
  const { window, getEl } = createWebUiHarness();
  const state = window.NZB_APP.state;
  state.authStatus = "authenticated";
  const render = () => {
    window.NZB_VIEWS_MAIN.renderQueue();
    return getEl("queue-body").innerHTML;
  };
  state.queue = null;
  assert.doesNotMatch(render(), /queue-empty/);
  state.queue = { slots: [], noofslots: 0 };
  assert.match(render(), /data-q-act="add".*data-q-act="search"/s);
  state.queueSearch = "movies";
  assert.doesNotMatch(render(), /queue-empty/);
  state.queueSearch = "";
  state.queue.pp_running = 1;
  assert.match(render(), /Post-processing 1/);
});

test("list fields share the localized delimiter hint in every language", () => {
  const config = [
    "views-config.js",
    "views-config-providers.js",
    "views-config-automation.js",
  ].map(read).join("\n");
  assert.doesNotMatch(config, /\bCSV\b/);
  for (const field of ["g-xff", "g-host_whitelist", "f-roots", "c-groups", "sw-unwext", "sw-cleanup", "sw-qcignore", "n-smtp-to", "px-noproxy"]) {
    const line = config.split("\n").find(l => l.includes('id: "' + field + '"'));
    assert.match(line, /\.\.\.listField\(/, field);
  }
  assert.equal(config.split("Categories (comma-separated, blank for all)").length - 1, 2);
  for (const [lang, catalog] of Object.entries(catalogs)) {
    const label = catalog["{label} (comma-separated)"];
    assert.ok(label.includes("{label}"), lang);
    assert.doesNotMatch(label, /csv/i, lang);
    const hint = label.replace("{label}", "").replace(/[()（）]/g, "").trim();
    assert.ok(catalog["Categories (comma-separated, blank for all)"].includes(hint), lang);
  }
});

test("equivalent form and action labels agree across catalogs", () => {
  for (const [lang, catalog] of Object.entries(catalogs)) {
    for (const [a, b] of [
      ["Job Name", "Job name"], ["Archive Password", "Archive password"],
      ["Pause Post-Processing", "Pause post-processing"],
      ["Resume Post-Processing", "Resume post-processing"],
      ["Add-only NZB key", "Add-Only NZB Key"],
    ]) {
      assert.equal(catalog[a], catalog[b], lang + " " + a);
    }
    for (const key of ["Admin API Key", "Add-Only NZB Key"]) {
      assert.equal(catalog[key + ":"].replace(/\s*[:：]$/, ""), catalog[key], lang + " " + key);
    }
  }
});

test("catalogs preserve all keys, nonempty labels and interpolation arguments", () => {
  const keys = Object.keys(catalogs.zh).sort();
  const args = (text) => (text.match(/\{\w+\}/g) || []).sort();
  for (const [lang, catalog] of Object.entries(catalogs)) {
    assert.deepEqual(Object.keys(catalog).sort(), keys, lang);
    for (const [key, value] of Object.entries(catalog)) {
      assert.ok(value.trim(), lang + " " + key);
      // A server message may leave out a value that does not help the reader, such as a
      // byte counter, but then every language leaves it out.
      const expected = i18n.serverTemplates.includes(key) ? args(catalogs.zh[key]) : args(key);
      assert.deepEqual(args(value), expected, lang + " " + key);
      for (const arg of expected) assert.ok(key.includes(arg), key + " " + arg);
    }
  }
});

test("translated labels do not accidentally mix unrelated writing systems", () => {
  const rules = [
    [/\p{Script=Han}/u, ["zh", "zh-TW", "ja"]],
    [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, ["ja"]],
    [/\p{Script=Hangul}/u, ["ko"]],
    [/\p{Script=Thai}/u, ["th"]],
    [/\p{Script=Cyrillic}/u, ["ru"]],
  ];
  for (const [lang, catalog] of Object.entries(catalogs)) {
    for (const [pattern, allowed] of rules) {
      if (allowed.includes(lang)) continue;
      for (const [key, value] of Object.entries(catalog)) {
        assert.doesNotMatch(value, pattern, lang + " " + key);
      }
    }
  }
});

test("queue and search share size sort labels and use consistent terminology", () => {
  for (const key of ["sortSizeAsc", "sortSizeDesc"]) {
    assert.ok(html.includes('data-i18n="' + key + '"'));
    assert.ok(read("views-queue.js").includes('I18N.t("' + key + '")'));
  }
  assert.equal(catalogs.zh.Schedules, "定时任务");
  assert.equal(catalogs.ja.Indexer, "インデクサー");
  for (const key of ["Resume", "Resume Category", "Resume Download", "Resume Post-Processing"]) {
    assert.match(catalogs.es[key], /reanudar/i, key);
    assert.match(catalogs.ko[key], /재개/, key);
  }
});

test("view templates localize visible English sentences", () => {
  // Catch literal prose between tags without treating protocol names or units as sentences.
  const prose = /<(?:span|p|button|label|option|strong|div|th|td|li|h[1-6])\b[^<>]*>\s*([A-Za-z][a-z]{2,}\s+[A-Za-z]{2,})/g;
  assert.match("<span>Probe HTTP 200</span>", prose);
  for (const file of require("node:fs").readdirSync(ui).filter(f => /^(core|views-.+)\.js$/.test(f))) {
    const source = read(file).replace(/^\s*\/\/.*$/gm, "");
    assert.deepEqual(source.match(prose) || [], [], file);
  }
});

function trackDraft(harness, id) {
  const app = harness.window.NZB_APP;
  const form = harness.getEl(id);
  const field = harness.getEl(id + "-input");
  form.querySelectorAll = (selector) => selector === "input, select, textarea" ? [field] : [];
  app.trackConfigForms({ querySelectorAll: () => [form] });
  field.value = "draft";
  form.dispatch("input");
  return { app, form, field };
}

test("config edits survive a forced redraw, save independently and clear on identity change", async () => {
  const h = createWebUiHarness();
  const { app, form, field } = trackDraft(h, "cfg-general-form");
  const host = h.getEl("config-content");
  app.state.route = { tab: "config", configSection: "general" };
  app.state.config = { misc: { pending_restart: true, pending_restart_fields: ["ipv6_hosting"] } };
  let removed = false;
  h.getEl("cfg-pending-restart-banner").remove = () => { removed = true; };
  app.state.dirtyForms.clear();
  h.window.NZB_VIEWS_CONFIG.renderConfig();
  form.dispatch("input");
  assert.ok(app.state.dirtyForms.has(form));
  host._innerHTML = "draft"; // Marks the page without replacing the form.
  app.state.config.misc.port = 23123;
  h.window.NZB_VIEWS_CONFIG.renderConfig();
  assert.equal(removed, false);
  app.state.config.misc.pending_restart = false;
  h.window.NZB_VIEWS_CONFIG.renderConfig();
  assert.equal(removed, true);
  assert.equal(host.innerHTML, "draft");
  field.value = "";
  form.dispatch("change");
  assert.equal(app.state.dirtyForms.size, 0);
  field.value = "new value";
  form.dispatch("input");
  const other = trackDraft(h, "cfg-autobackup-form");
  const saving = app.runFormSave(form, async () => app.formSaved(form));
  assert.equal(form.inert, true);
  assert.equal(app.runFormSave(form, () => assert.fail("duplicate write")), saving);
  await saving;
  form.dispatch("change");
  assert.equal(app.state.dirtyForms.size, 1);
  assert.ok(app.state.dirtyForms.has(other.form));
  app.clearAllSensitiveState();
  assert.equal(app.state.dirtyForms.size, 0);
  assert.equal(host.innerHTML, "");
});

test("configuration errors are attached to fields and only the first invalid field gets focus", () => {
  let focused;
  const field = (id, param, value) => ({
    id, dataset: { param, trim: "1" }, value, required: true, willValidate: true,
    isConnected: true, validity: {}, validationMessage: "", attrs: { "aria-describedby": "hint" },
    closest: () => null, scrollIntoView() {}, focus() { focused = id; },
    getAttribute(key) { return this.attrs[key]; }, setAttribute(key, val) { this.attrs[key] = val; },
    removeAttribute(key) { delete this.attrs[key]; }, after(el) { this.message = el; },
    addEventListener(key, fn) { this[key] = fn; }, removeEventListener(key) { delete this[key]; },
  });
  const host = field("srv-host", "host", "   ");
  const port = field("srv-port", "port", "70000");
  port.validity.rangeOverflow = true;
  port.max = "65535";
  const proxy = field("px-global", "global_proxy", "htp://localhost:8080");
  const form = {
    isConnected: true, querySelectorAll: () => [host, port, proxy],
    addEventListener(key, fn, capture) { if (capture) this[key] = fn; },
  };
  const scope = {
    window: { NZB_APP: {}, NZB_I18N: i18n }, URL,
    document: { createElement: () => ({ remove() {} }) },
  };
  vm.runInNewContext(read("views-config-fields.js"), scope);
  scope.window.NZB_CONFIG_FIELDS().bindConfigValidation({ querySelectorAll: () => [form] });
  let blocked = false;
  form.submit({ preventDefault() {}, stopImmediatePropagation() { blocked = true; } });
  assert.equal(blocked, true);
  assert.equal(focused, "srv-host");
  assert.equal(host.attrs["aria-invalid"], "true");
  assert.match(port.message.textContent, /65535/);
  assert.match(proxy.message.textContent, /https:/);
  host.value = "news.example";
  host.input({ currentTarget: host });
  assert.deepEqual(host.attrs, { "aria-describedby": "hint" });
  port.validity.rangeOverflow = false;
  port.value = "563";
  proxy.value = "http://[::1]:8080";
  form.submit({});
  assert.equal(port.attrs["aria-invalid"], undefined);
  form.showSaveError({ data: { keyword: "port" }, error: "<invalid>" });
  assert.equal(focused, "srv-port");
  assert.equal(port.message.textContent, "<invalid>");
  form.showSaveError({ data: { keyword: "host" }, stale: true });
  assert.equal(focused, "srv-port");
});

test("config navigation protects drafts on unload and only leaves after valid, successful saves", async () => {
  const h = createWebUiHarness();
  const { app, form } = trackDraft(h, "cfg-server-form");
  h.window.NZB_VIEWS_MAIN = null;
  app.state.route = { tab: "config", configSection: "server" };
  let prevented = 0;
  const unload = { preventDefault() { prevented++; } };
  h.fireWindow("beforeunload", unload);
  assert.equal(prevented, 1);
  let choice = "stay", arrivals = 0;
  app.openModal = ({ actions, onClose }) => {
    if (choice === "stay") onClose();
    else actions.find(a => a.label === choice).onClick();
  };
  const go = () => app.navigate("config", "general", true, () => arrivals++);
  assert.equal(await go(), false);
  choice = "Save Changes";
  form.requestSubmit = () => {}; // invalid, no submit event
  assert.equal(await go(), false);
  form.requestSubmit = () => app.runFormSave(form, async () => {}); // failed
  assert.equal(await go(), false);
  assert.equal(app.state.route.configSection, "server");
  assert.equal(arrivals, 0);
  form.requestSubmit = () => app.runFormSave(form, async () => {
    await Promise.resolve();
    app.formSaved(form);
  });
  assert.equal(await go(), true);
  assert.equal(arrivals, 1);
  assert.equal(app.state.route.configSection, "general");
  h.fireWindow("beforeunload", unload);
  assert.equal(prevented, 1);
  trackDraft(h, "cfg-general-form");
  choice = "Discard changes";
  assert.equal(await app.navigate("queue"), true);
  assert.equal(app.state.dirtyForms.size, 0);
});

test("Back preserves the current config draft on cancellation and allows discard", async () => {
  const h = createWebUiHarness();
  const { app } = trackDraft(h, "cfg-server-form");
  h.window.NZB_VIEWS_MAIN = null;
  app.state.route = { tab: "config", configSection: "server" };
  h.window.location.pathname = "/queue";
  h.window.history.state = { nzPosition: -1 };
  let rolledBack;
  h.window.history.go = delta => { rolledBack = delta; };
  app.openModal = ({ onClose }) => onClose();
  h.fireWindow("popstate");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rolledBack, 1);
  assert.equal(app.state.route.tab, "config");
  assert.equal(app.state.dirtyForms.size, 1);
  app.openModal = ({ actions }) => actions[1].onClick();
  h.fireWindow("popstate");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.state.route.tab, "queue");
  assert.equal(app.state.dirtyForms.size, 0);
});

test("invalid events suppress browser bubbles and focus only the first field per form", () => {
  const frames = [], focused = [], form = {};
  const scope = {
    window: { NZB_APP: {}, NZB_I18N: { t: k => catalogs.zh[k] || k } },
    document: { createElement: () => ({ remove() {} }) },
    requestAnimationFrame: fn => frames.push(fn),
  };
  vm.runInNewContext(read("views-config-fields.js"), scope);
  const { handleInvalid } = scope.window.NZB_CONFIG_FIELDS();
  function invalid(type, validity) {
    const attrs = { "aria-describedby": "hint" };
    const field = {
      type, form, validity, value: "", dataset: {}, isConnected: true, willValidate: true,
      validationMessage: "Browser language", closest: () => null, scrollIntoView() {},
      focus() { focused.push(type); }, after(el) { this.message = el; },
      getAttribute: k => attrs[k], setAttribute(k, v) { attrs[k] = v; },
      removeAttribute(k) { delete attrs[k]; }, addEventListener(k, f) { this[k] = f; },
      removeEventListener(k) { delete this[k]; },
    };
    let cancelled = false;
    handleInvalid({ target: field, preventDefault() { cancelled = true; } });
    assert.ok(cancelled);
    assert.equal(attrs["aria-invalid"], "true");
    assert.ok(attrs["aria-describedby"].startsWith("hint "));
    return field;
  }
  const domain = invalid("text", { valueMissing: true });
  assert.equal(domain.message.textContent, "必填");
  assert.equal(invalid("email", { typeMismatch: true }).message.textContent, catalogs.zh["Enter a valid email address."]);
  assert.equal(invalid("number", { stepMismatch: true }).message.textContent, catalogs.zh["Enter a whole number."]);
  assert.equal(frames.length, 1);
  frames[0]();
  assert.deepEqual(focused, ["text"]);
  domain.input({ currentTarget: domain });
  assert.equal(domain.getAttribute("aria-describedby"), "hint");
  assert.equal(domain.getAttribute("aria-invalid"), undefined);
  assert.match(read("views-config.js"), /addEventListener\("invalid", handleInvalid, true\)/);
  assert.match(read("views-config-fields.js"), /bindConfigValidation\(panel\)/);
});

test("live indexer search handles split UTF-8, read-only previews, cancellation and late frames", async () => {
  let signal;
  let stream;
  const { window, getEl, fireDomReady } = createWebUiHarness({
    TextDecoder,
    async fetch(url, opts) {
      if (!url.includes("search_indexers")) return new Response("{}");
      assert.match(url, /output=ndjson/);
      signal = opts.signal;
      return new Response(new ReadableStream({ start(c) { stream = c; } }), {
        headers: { "Content-Type": "application/x-ndjson" },
      });
    },
  });
  fireDomReady();
  const app = window.NZB_APP;
  getEl("panel-search").hidden = false;
  app.state.authStatus = "authenticated";
  app.state.searchCapsLoaded = true;
  const body = getEl("search-body");
  body.insertAdjacentHTML = (_, rows) => { body.innerHTML += rows; };
  getEl("search-q").value = "linux";
  getEl("search-form").dispatch("submit");
  const bytes = new TextEncoder().encode('{"sources":["快","B"]}\n{"index":0,"state":"success","elapsed_ms":87,"items":[{"title":"<test>"}]}\n');
  stream.enqueue(bytes.slice(0, 15));
  stream.enqueue(bytes.slice(15));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(getEl("search-progress-label").textContent, /1 \/ 2/);
  assert.match(getEl("search-progress-sources").innerHTML, /快/);
  assert.match(body.innerHTML, /&lt;test&gt;/);
  assert.doesNotMatch(body.innerHTML, /<button|<input/);
  getEl("btn-search-cancel").dispatch("click");
  assert.equal(signal.aborted, true);
  stream.enqueue(new TextEncoder().encode('{"status":true,"search":{"items":[]}}\n'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.state.searchData, null);
  assert.equal(app.state.searchLoading, false);
  assert.equal(getEl("search-progress").hidden, true);
  assert.equal(body.innerHTML, "");
});

test("ETA preferences use the local clock and keep cross-day estimates unambiguous in every locale", () => {
  const { window, document } = createWebUiHarness();
  window.NZB_APP.onPrefsChanged = () => {};
  const i18n = window.NZB_I18N;
  const prefs = window.NZB_PREFS;
  const label = {};
  document.querySelectorAll = selector => selector === '[data-i18n="downloadEta"]' ? [label] : [];
  const start = new Date(2026, 11, 31, 11, 58).getTime();
  assert.equal(i18n.languages.length, 13);
  for (const [lang] of i18n.languages) {
    prefs.set({ lang, etaFormat: "duration" });
    assert.equal(label.textContent, i18n.t("downloadEta"));
    assert.equal(i18n.formatEta(120, start), "2m 00s");
    // Server and browser estimates share one format.
    assert.equal(i18n.formatEta("0:02:00", start), "2m 00s");
    assert.equal(i18n.formatEta("1:00:27", start), "1h 00m 27s");
    assert.equal(i18n.formatEta("?", start), "?");
    for (const [etaFormat, hourCycle] of [["clock12", "h12"], ["clock24", "h23"]]) {
      prefs.set({ etaFormat });
      assert.equal(label.textContent, i18n.t("Estimated finish"));
      const time = { hourCycle, hour: hourCycle === "h12" ? "numeric" : "2-digit", minute: "2-digit" };
      const noon = new Intl.DateTimeFormat(i18n.locale(), time).format(start + 120000);
      assert.equal(i18n.formatEta(120, start), noon, lang);
      assert.equal(i18n.formatEta("0:02:00", start), noon, lang);
      assert.equal(i18n.formatEta("?", start), "?");
      const tomorrow = new Intl.DateTimeFormat(i18n.locale(), {
        ...time, year: "numeric", month: "numeric", day: "numeric",
      }).format(start + 45120000);
      assert.equal(i18n.formatEta("12:32:00", start), tomorrow, lang);
    }
  }
});

test("queue rows and header share the sampled clock estimate across repaints and server fallback", () => {
  const { window, getEl } = createWebUiHarness();
  const app = window.NZB_APP;
  const views = window.NZB_VIEWS_MAIN;
  app.onPrefsChanged = () => {};
  app.state.authStatus = "authenticated";
  window.NZB_PREFS.set({ etaFormat: "clock24" });
  getEl("panel-queue").hidden = false;
  getEl("topbar-alerts").children = [];
  for (const key of ["disk", "quota", "pp", "eta"]) {
    getEl("stat-" + key).closest = () => getEl("tile-" + key);
  }
  for (const rate of [{ bps: 1, etaBps: 1 }, undefined]) {
    const transfer = { rate, status: "Downloading", bytes_total: 130, bytes_left: 120, bytes_downloaded: 10, timeleft: "0:02:00" };
    app.state.queue = { ...transfer, etaSampleMs: new Date(2026, 11, 31, 13, 10).getTime(), eta_known: true, bytespersec: 1,
      sampledAtMs: 1, slots: [{ ...transfer, filename: "test", nzo_id: "a" }] };
    views.renderHeaderAndAuth();
    views.renderQueue();
    assert.equal(getEl("stat-eta").textContent, "13:12");
    assert.ok(getEl("queue-body").innerHTML.includes('class="col-eta" data-label="Estimated finish">13:12</td>'));
  }
});

test("archive-first history cleanup keeps waiting jobs out of archive requests", () => {
  let modal;
  const {window, fireDomReady, getEl} = createWebUiHarness({historyDeleteModal: m => { modal = m; }});
  fireDomReady();
  const state = window.NZB_APP.state;
  state.history = {disable_archive:false, slots:[
    {nzo_id:"pending", status:"Queued"}, {nzo_id:"done", status:"Completed"}
  ]};
  state.selectedHistoryIds.add("pending");
  getEl("btn-h-batch-delete").dispatch("click");
  assert.doesNotMatch(modal.optionsHtml, /h-del-soft/);
  state.selectedHistoryIds.add("done");
  getEl("btn-h-batch-delete").dispatch("click");
  assert.match(modal.optionsHtml, /h-del-soft/);
  getEl("h-del-soft").checked = true;
  const params = modal.buildParams();
  assert.equal(params.value, "done");
  assert.equal(params.permanent, "0");
  modal.onSuccess(params);
  assert.deepEqual([...state.selectedHistoryIds], ["pending"]);
  getEl("h-del-soft").checked = false;
  state.historyView = "archived";
  state.selectedHistoryIds.clear();
  state.selectedHistoryIds.add("old");
  getEl("btn-h-batch-delete").dispatch("click");
  assert.match(modal.optionsHtml, /permanently deleted/);
  assert.doesNotMatch(modal.optionsHtml, /h-del-soft/);
  assert.equal(modal.buildParams().archived_only, "1");
});

test("release metadata loads on demand without consuming the result or rendering HTML", async () => {
  const { window, document, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  app.state.searchData = { items: [{ title: "demo", download_token: "st_test", size_bytes: 8192, metadata_key:"result", metadata:{fields:[["language","English"]],nfo:true,mediainfo:true} }] };
  const sections = [], values = [], calls = [];
  const create = document.createElement;
  document.createElement = tag => {
    const el = create(tag);
    if (tag === "details") sections.push(el);
    if (tag === "dd") values.push(el);
    return el;
  };
  let viewer;
  app.openModal = opts => { viewer = opts.bodyEl; };
  app.apiRequest = async (mode, params, opts) => {
    calls.push([mode, params.kind, params.download_token, opts.method]);
    if (params.kind === "nfo") return { ok:true, data:{ nfo:"  <b>title</b>" } };
    return { ok: true, data: { fields: [["format", "<b>HEVC</b>"]] } };
  };
  await getEl("search-body").dispatch("click", { target: { closest: q => q.includes("data-search-details") && ({ dataset: { searchDetails: "st_test" } }) } });
  assert.equal(calls.length, 0);
  assert.equal(sections.length, 1);
  assert.equal(values[0].textContent, "English");
  for (const el of sections) {
    el.open = true;
    await Promise.all([el.dispatch("toggle"), el.dispatch("toggle")]);
  }
  assert.deepEqual(calls, [["release_metadata", "mediainfo", "st_test", "POST"]]);
  assert.equal(values[1].textContent, "<b>HEVC</b>");
  assert.equal(values[1].innerHTML, "");
  await getEl("search-body").dispatch("click",{ target:{closest: q => q.includes("data-search-nfo") && ({ dataset:{searchNfo:"st_test"} })} });
  assert.deepEqual(calls[1], ["release_metadata","nfo","st_test","POST"]);
  assert.equal(viewer.textContent, "  <b>title</b>");
  assert.equal(viewer.innerHTML, "");
  const item = app.state.searchData.items[0];
  const click = () => getEl("search-body").dispatch("click",{ target:{closest: q => q.includes("data-search-nfo") && ({ dataset:{searchNfo:item.download_token} })} });
  item.download_token = "reminted";
  await click();
  assert.equal(calls.length, 2);
  item.metadata_key = "fresh";
  item.metadata.nfo = false;
  await click();
  delete item.metadata.nfo;
  await click();
  assert.equal(calls.length, 2);
  item.metadata.nfo = true;
  let attempts = 0;
  app.apiRequest = async () => (++attempts === 1 ? {ok:false,httpStatus:502} : {ok:false,data:{error:"metadata_missing"}});
  await click();
  const failure = viewer.textContent;
  await click();
  assert.notEqual(failure, viewer.textContent);
  await click();
  assert.equal(attempts, 2);
});

test("queue file controls show verified parts and discard stale selections", () => {
  const { window, getEl } = createWebUiHarness();
  const st = window.NZB_APP.state;
  st.authStatus = "authenticated";
  getEl("panel-queue").hidden = false;
  st.queue = { slots: [] };
  const file = { editable: true, nzf_id: "j_1", filename: "<one>", segments_total: 7, segments_verified: 2, segments_missing: 1, segments_failed: 0, paused: true };
  st.openFilesJobId = "j";
  st.openFilesData = [file];
  st.selectedFileIds.add("j_1");
  st.selectedFileIds.add("old_2");
  const body = getEl("files-body");
  window.NZB_VIEWS_MAIN.renderQueue();
  assert.deepEqual([...st.selectedFileIds], ["j_1"]);
  assert.match(body.innerHTML, /Verified parts: 2\/7/);
  assert.match(body.innerHTML, /Missing: 1/);
  assert.match(body.innerHTML, /&lt;one&gt;/);
  assert.match(body.innerHTML, /data-f-act="resume"/);
  assert.match(body.innerHTML, /data-f-act="retry"/);
  assert.equal(getEl("btn-files-resume").disabled, false);
  assert.equal(getEl("btn-files-pause").disabled, true);
  assert.equal(getEl("btn-files-delete-sel").disabled, true);
  const cells = [{ firstElementChild: { checked: true } }, {}, {}, {}, { firstElementChild: {} }];
  body.rows = [{ cells }];
  const markup = body.innerHTML;
  file.segments_verified++;
  file.bytes_left = 123;
  window.NZB_VIEWS_MAIN.renderQueue();
  assert.equal(body.innerHTML, markup);
  assert.match(cells[4].firstElementChild.innerHTML, /Verified parts: 3\/7/);
  assert.match(cells[3].textContent, /123/);
  file.editable = false;
  window.NZB_VIEWS_MAIN.renderQueue();
  assert.doesNotMatch(body.innerHTML, /data-f-act=/);
  assert.equal(getEl("btn-files-resume").disabled, true);
});

test("post-processing reports measured work only and clears finished claims", () => {
  const { window, getEl } = createWebUiHarness();
  const st = window.NZB_APP.state;
  st.authStatus = "authenticated";
  getEl("panel-queue").hidden = false;
  const p = { stage: "Repairing", operation: "repair", done_bytes: 1024, total_bytes: 4096, percentage: 25, bytes_per_sec: 512, eta_secs: 6, elapsed_ms: 2000 };
  st.queue = { slots: [], pp_running: 1, postproc_progress: [{ filename: "test<one>", progress: p }] };
  const live = getEl("queue-postproc");
  window.NZB_VIEWS_MAIN.renderQueue();
  assert.match(live.innerHTML, /test&lt;one&gt;/);
  assert.match(live.innerHTML, /Repairing/);
  assert.match(live.innerHTML, /25%/);
  assert.match(live.innerHTML, /512\u00a0B\/s/);
  assert.match(live.innerHTML, /ETA 6s/);
  Object.assign(p, { bytes_per_sec: 0, eta_secs: null });
  window.NZB_VIEWS_MAIN.renderQueue();
  assert.doesNotMatch(live.innerHTML, /ETA/);
  Object.assign(p, { stage: "RunningScript", operation: null });
  window.NZB_VIEWS_MAIN.renderQueue();
  assert.doesNotMatch(live.innerHTML, /%|B\/s|ETA/);
  assert.match(live.innerHTML, /Stage elapsed: 2s/);
  st.queue = { slots: [] };
  window.NZB_VIEWS_MAIN.renderQueue();
  assert.equal(live.hidden, true);
  assert.equal(live.innerHTML, "");
});

test("queue explains when progress sorting can override manual moves", () => {
  const { window, getEl } = createWebUiHarness();
  const st = window.NZB_APP.state;
  st.authStatus = "authenticated";
  getEl("panel-queue").hidden = false;
  const hint = getEl("queue-auto-sort");
  st.queue = { slots: [], noofslots_total: 3 };
  for (const [mode, text] of [["remaining asc", "Most progress"], ["remaining_bytes asc", "Least remaining data"]]) {
    st.queue.auto_sort = mode;
    window.NZB_VIEWS_MAIN.renderQueue();
    assert.equal(hint.hidden, false);
    assert.ok(hint.textContent.startsWith(text));
    assert.match(hint.textContent, /30 s.*manual moves/);
  }
  for (const [mode, count] of [["name asc", 3], ["", 3], ["remaining asc", 1]]) {
    Object.assign(st.queue, { auto_sort: mode, noofslots_total: count });
    window.NZB_VIEWS_MAIN.renderQueue();
    assert.ok(hint.hidden);
    assert.equal(hint.textContent, "");
  }
});

test("queue recovery warning follows live state and clears on sign-out", () => {
  const { window, getEl } = createWebUiHarness();
  const app = window.NZB_APP;
  getEl("topbar-alerts").children = [];
  for (const key of ["disk", "quota", "pp", "eta"]) {
    getEl("stat-" + key).closest = () => getEl("tile-" + key);
  }
  for (const [auth, pending, hidden] of [["authenticated", true, false], ["authenticated", false, true], ["anonymous", true, true]]) {
    app.state.authStatus = auth;
    app.state.queue = { startup_repair_pending: pending, slots: [] };
    window.NZB_VIEWS_MAIN.renderHeaderAndAuth();
    assert.equal(getEl("queue-recovery-banner").hidden, hidden);
  }
});

test("paused priority uses the action label and retains its API name", () => {
  const { window } = createWebUiHarness();
  window.NZB_PREFS.get = () => ({ lang: "zh" });
  const options = window.NZB_APP.priorityOptions({ selected: "Paused", matchLabel: true });
  assert.ok(options.includes('<option value="-2" selected>暂停 (-2)</option>'));
  assert.equal(window.NZB_I18N.t("Paused"), "已暂停");
});

test("split pause keeps manual and timed requests separate in every language", async () => {
  const { window, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  let menu, modal;
  const calls = [];
  app.apiRequest = async (mode, params) => {
    calls.push([mode, params.value]);
    return { ok: true };
  };
  app.refreshActiveView = async () => {};
  app.showToast = () => {};
  app.openMenu = (_, items) => { menu = items.filter(Boolean); };
  app.openModal = opts => { modal = opts; };
  await getEl("btn-global-pause").dispatch("click");
  assert.deepEqual(calls, [["pause", undefined]]);
  const trigger = getEl("btn-pause-duration");
  for (const [lang] of window.NZB_I18N.languages) {
    window.NZB_PREFS.get = () => ({ lang });
    trigger.dispatch("click");
    assert.equal(menu.length, 6);
    assert.equal(menu[4].sep, true);
    menu[5].onSelect(trigger);
    assert.equal(menu[5].label, modal.title + "…", lang);
    assert.doesNotMatch(modal.bodyEl.innerHTML, /type="radio"/);
    if (lang === "zh") assert.equal(modal.title, "自定义时长");
  }
  assert.equal(calls.length, 1);
  for (const item of menu.slice(0, 4)) await item.onSelect();
  assert.deepEqual(calls.slice(1), ["5", "15", "30", "60"].map(m => ["pause", m]));
  getEl("btn-more-actions").dispatch("click");
  assert.equal(menu[0].label, window.NZB_I18N.t("pausePp"));
});

test("pausing hides both halves and preserves cancellation of automatic resume", () => {
  const { window, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  app.state.authStatus = "authenticated";
  getEl("topbar-alerts").children = [];
  for (const key of ["disk", "quota", "pp", "eta"]) {
    getEl("stat-" + key).closest = () => getEl("tile-" + key);
  }
  let menu;
  app.openMenu = (_, items) => { menu = items.filter(Boolean); };
  for (const paused of [false, true, false]) {
    app.state.queue = { paused, pp_paused: paused, pause_int: paused ? "0:15:00" : "0", slots: [] };
    window.NZB_VIEWS_MAIN.renderHeaderAndAuth();
    assert.equal(getEl("pause-split").hidden, paused);
    assert.equal(getEl("stat-state").textContent.includes("Resumes in 0:15:00"), paused);
    assert.equal(getEl("btn-global-resume").hidden, !paused);
    getEl("btn-more-actions").dispatch("click");
    assert.equal(menu.some(item => item.label === window.NZB_I18N.t("cancelTimer")), paused);
    assert.equal(getEl("btn-pp-resume").hidden, !paused);
    assert.equal(menu.some(item => item.label === window.NZB_I18N.t("resumePp")), false);
  }
});

test("job feedback omits internal identifiers while retaining release names in every language", () => {
  const { window } = createWebUiHarness();
  const t = window.NZB_I18N;
  const id = "DashNZB_nzo_" + "abcdef01".repeat(4);
  for (const [lang] of t.languages) {
    window.NZB_PREFS.get = () => ({ lang });
    assert.equal(t.jobText("nzo_id=" + id + "_12"), t.t("Job"));
    assert.equal(t.jobText("/tmp/" + id + "/part.rar", "…"), "/tmp/…/part.rar");
    assert.equal(t.jobText("Movie.2026.tt0944947"), "Movie.2026.tt0944947");
    for (const key of ["Added “{name}” to the queue", "Retrying “{name}”", "Re-running post-processing for “{name}”"]) {
      const msg = t.t(key, { name: "Movie.2026" });
      assert.match(msg, /Movie\.2026/);
      assert.doesNotMatch(msg, /\{id\}|\bID\b|DashNZB_nzo_/);
    }
  }
});

test("deletion previews preserve every literal directory name and escape markup", () => {
  const { window, document } = createWebUiHarness();
  const app = window.NZB_APP;
  const preview = vm.runInNewContext("(" + app.openDeleteConfirmModal.toString() + ")", {
    window, document, esc: app.esc, tr: key => key,
    openModal: ({ bodyEl }) => { html = bodyEl.innerHTML; },
  });
  let html;
  const id = "DashNZB_nzo_" + "abcdef01".repeat(4);
  const paths = Array.from({ length: 6 }, (_, i) => "/incomplete/" + id + "_" + i);
  preview({ paths: [...paths, "/movies/<img>&"], names: [id] });
  for (const path of paths) assert.ok(html.includes(path));
  assert.ok(html.includes("/movies/&lt;img&gt;&amp;"));
  assert.doesNotMatch(html, /<img>|<li>DashNZB_nzo_/);
});

test("queue removal limits file deletion to jobs that needed a choice at preview", async () => {
  const js = read("views-queue.js");
  let modal;
  let preview = { ok: true, data: { pristine_ids: ["a"] } };
  const confirm = vm.runInNewContext(
    js.slice(js.indexOf("async function confirmQueueDelete"), js.indexOf("/* ==================== QUEUE ROW ACTIONS")) + "\nconfirmQueueDelete",
    {
      APP: { apiRequest: async () => preview }, I18N: i18n, document: { getElementById: () => null },
      esc: String, uiCheck: ({ name }) => name, openDeleteConfirmModal: opts => { modal = opts; },
    }
  );
  await confirm(["a"], ["movie"], null, ["/first"]);
  assert.equal(modal.optionsHtml, "");
  assert.equal(modal.paths.length, 0);
  assert.equal(modal.buildParams().del_files, "0");
  await confirm(["a", "b"], ["movie", "tv"], null, ["/first", "/second"]);
  assert.deepEqual([...modal.paths], ["/second"]);
  assert.equal(modal.buildParams({ querySelector: () => ({ value: "1" }) }).delete_file_ids, "b");
  preview = { ok: false };
  await confirm(["a"], ["movie"]);
  assert.match(modal.optionsHtml, /q-del-mode/);
  preview = { stale: true };
  modal = null;
  await confirm(["a"], ["movie"]);
  assert.equal(modal, null);
});

test("credential controls mask on leaving the page and clear even when revealed on save", () => {
  const h = createWebUiHarness();
  const app = h.window.NZB_APP;
  const html = app.uiField({ id: "key", type: "password", label: "API Key" });
  assert.match(html, /<label for="key">API Key<\/label>/);
  assert.match(html, /<button type="button" class="plain secret-toggle".*aria-pressed="false"/);
  assert.doesNotMatch(app.uiField({ id: "username" }), /secret-toggle/);
  const { form, field } = trackDraft(h, "secret-form");
  const attrs = {};
  field.type = "password";
  field.value = " a b ";
  field.nextElementSibling = {
    setAttribute(k, v) { attrs[k] = v; },
    querySelector() { return this; },
  };
  h.document.querySelectorAll = form.querySelectorAll = selector =>
    selector === "input, select, textarea" || selector.includes('type="' + field.type + '"') ? [field] : [];
  app.setSecretVisible(field, true);
  assert.equal(field.type, "text");
  assert.equal(attrs["aria-pressed"], "true");
  assert.equal(attrs.href, "#i-eye-off");
  h.fireWindow("pagehide");
  assert.equal(field.type, "password");
  assert.equal(field.value, " a b ");
  assert.equal(attrs["aria-pressed"], "false");
  app.setSecretVisible(field, true);
  app.formSaved(form);
  assert.equal(field.type, "password");
  assert.equal(field.value, "");
});

test("server messages translate through their templates and keep sent values", () => {
  const source = read("i18n.js").replace(/const SERVER_TEMPLATES = \[[\s\S]*?\];\n/, `const SERVER_TEMPLATES = ${JSON.stringify([
    "Download failed - {reason}",
    "Download failed - Not on your server(s): {files}",
    "Provider '{server}': {reason} (manual resume required)",
  ])};\n`);
  const sandbox = { NZB_LOCALES: { fr: {
    "Authentication failed": "AUTH",
    "Download failed - {reason}": "DL<{reason}>",
    "Download failed - Not on your server(s): {files}": "MISSING<{files}>",
    "Provider '{server}': {reason} (manual resume required)": "[{server}] {reason} / RESUME",
  } } };
  vm.runInNewContext(source, { window: sandbox, document: { documentElement: { lang: "en" } }, Intl });
  const { message } = sandbox.NZB_I18N;
  const msg = (text) => message.call(sandbox.NZB_I18N, text);
  sandbox.NZB_PREFS = { get: () => ({ lang: "en" }) };
  assert.equal(msg("Download failed - Authentication failed"), "Download failed - Authentication failed");
  sandbox.NZB_PREFS = { get: () => ({ lang: "fr" }) };
  assert.equal(msg(" Authentication failed\n"), "AUTH");
  assert.equal(msg("Download failed - Authentication failed"), "DL<AUTH>");
  assert.equal(msg("Download failed - Not on your server(s): a.rar, b.rar"), "MISSING<a.rar, b.rar>");
  assert.equal(
    msg("Provider 'Authentication failed': Authentication failed (manual resume required)"),
    "[Authentication failed] AUTH / RESUME",
  );
  assert.equal(msg("Download failed - $& $1"), "DL<$& $1>");
  assert.equal(msg("Provider 'a': b (manual resume required) extra"), "Provider 'a': b (manual resume required) extra");
  assert.equal(msg(undefined), "");
});

test("API errors reach the user translated and keep the server's error code for callers", async () => {
  let reply;
  const { window } = createWebUiHarness({ async fetch() { return reply(); } });
  const app = window.NZB_APP;
  window.NZB_PREFS.get = () => ({ lang: "zh" });
  const answer = (status, text) => () => ({ ok: status < 400, status, text: async () => text });
  reply = answer(200, JSON.stringify({ status: false, error: "Authentication required (HTTP 401)" }));
  let res = await app.apiRequest("queue");
  assert.equal(res.error, catalogs.zh["Authentication required (HTTP 401)"]);
  assert.equal(res.data.error, "Authentication required (HTTP 401)");
  reply = answer(502, "<html><body><h1>502 Bad Gateway</h1></body></html>");
  res = await app.apiRequest("queue");
  assert.equal(res.error, "DashNZB 返回了意外的响应（HTTP 502）");
  reply = answer(400, "Missing value\n");
  assert.equal((await app.apiRequest("queue")).error, "Missing value");
  reply = answer(500, "");
  assert.equal((await app.apiRequest("queue")).error, "请求失败（HTTP 500）");
  reply = () => { throw new TypeError("Failed to fetch"); };
  res = await app.apiRequest("queue");
  assert.ok(res.networkError);
  assert.equal(res.error, catalogs.zh["Cannot reach DashNZB. Check that it is running and try again."]);
  // The connection can also break, or a newer request take over, after the status has arrived.
  const broken = (error) => () => ({ ok: true, status: 200, text: async () => { throw error; } });
  reply = broken(new TypeError("terminated"));
  res = await app.apiRequest("queue");
  assert.ok(res.networkError && !res.ok);
  assert.equal(res.error, catalogs.zh["Cannot reach DashNZB. Check that it is running and try again."]);
  reply = broken(Object.assign(new Error("aborted"), { name: "AbortError" }));
  res = await app.apiRequest("queue");
  assert.ok(res.aborted && res.stale && !res.ok);
});

test("task failure summaries localize PAR2 counts and escape unrecognized diagnostics", () => {
  const { window } = createWebUiHarness();
  const render = window.NZB_VIEWS_SHARED.jobFailure;
  window.NZB_PREFS.get = () => ({ lang: "zh" });
  const msg = "PAR2 repair failed for set 299375ef: need 4 blocks, only 0 available";
  const html = render(msg);
  assert.match(html, /恢复块不足（0\/4）/);
  assert.doesNotMatch(html, /299375ef/);
  assert.match(render(msg + " <extra>"), /299375ef.*&lt;extra&gt;/);
  assert.doesNotMatch(render("DashNZB_nzo_" + "a".repeat(32)), /DashNZB_nzo_/);
  assert.equal(render(""), "");
});

// Server messages the WebUI translates word for word.
const SERVER_MESSAGES = [
  "Queue API pause",
  "Queue API pause_all",
  "Insufficient free space in the download folder",
  "Global download quota reached",
  "Download failed - Not on your server(s)",
  "No enabled/available NNTP servers",
  "Job contains no downloadable files (missing or empty NZB)",
  "Paused: missing articles with no usable recovery data",
  "Post-processing was aborted by the user",
  "Duplicate ignored: identical release or group already completed",
  "Exact title or NZB content match",
  "Exact NZB backup filename match",
  "Placeholder job was removed before fetch finished",
  "Indexer configuration changed; please re-run search and re-submit",
  "Saved download credentials are no longer available; please re-submit the URL",
  "Unwanted extension in NZB",
  "Queue recovery failed. Background workers are stopped until automatic retry succeeds.",
  "Article not found (430)",
  "Connection timeout",
  "Connection closed or truncated multiline response",
  "Server rejected pipelining",
  "Server rejected pipelining. Switch to Automatic in the server settings and save.",
  "SOCKS5 proxy authentication required or rejected offered methods",
  "HTTP CONNECT proxy authentication required (407)",
  "Missing server host",
  "Cannot reuse stored server password when testing a different host, port, or weakened TLS verification; provide explicit credentials",  "Invalid username or password",
  "Web username/password login is not configured on this instance. Use an API key instead.",
  "Could not update web sessions",
  "Session operation failed",
  "Auto-backup status check failed",
  "Auto-backup execution failed",
  "Auto-backup download failed",
  "Auto-backup restore preview failed",
  "Auto-backup restore failed",
  "Uploaded backup restore preview failed",
  "Uploaded backup restore failed",
  "No SQLite backup file was uploaded",
  "Pause or wait for active downloads and post-processing to finish before compacting the database",
  "Pause or wait for active downloads and post-processing to finish before restoring a backup",
  "SQLite storage maintenance failed",
  "SQLite storage maintenance failed due to a storage error",
  "At least one automatic backup target (config TOML or state DB) must be enabled",
  "Redacted config TOML snapshots are download-only and cannot be restored directly",
  "Automatic backup directory failed security validation",
  "Invalid or unsupported automatic backup filename",
  "Backup file is not a valid DashNZB state database snapshot",
  "Requested automatic backup file was not found",
  "Uploaded backup exceeds maximum restore size",
  "Automatic backup exceeds maximum download size",
  "Automatic backup operation failed due to a storage error",
  "Auto-backup API request failed",
  "External configuration modification denied",
  "Failed to persist configuration",
  "Local access required",
  "Listen host cannot be empty",
  "The computer running DashNZB does not have this address",
  "HTTP and HTTPS require distinct ports",
  "Invalid IANA time zone",
  "Expected an absolute backup directory",
  "Invalid speed limit: use bytes per second or a size such as 5M",
  "Choose an executable file in the scripts directory",
  "Sorting template cannot be empty",
  "Could not save proxy",
  "The uploaded configuration file is empty",
  "The uploaded configuration file is too large",
  "Uploaded INI file must be valid UTF-8 text",
  "INI content is empty",
  "Failed to update history",
  "History unavailable",
  "Retry plan changed",
  "No saved NZB",
  "Cannot export NZB",
  "NZB already queued or history entry unavailable",
  "Cannot rerun history entry",
  "File selection is unavailable or the job is busy",
  "Cannot read file progress",
  "Queue selection changed or incompatible",
  "Invalid queue selection",
  "Pause exceeds 365 days",
  "Upload timed out",
  "Too many concurrent uploads",
  "Enable bandwidth diagnostics and configure a valid public test path first",
  "Save a public test hostname first",
  "Network diagnostics already running",
  "DNS lookup failed",
  "No reachable public HTTPS address",
  "No enabled sorting rules configured",
  "Could not extract movie/TV/date metadata from sample name",
  "No enabled sorting rule matched the category and media type",
  "Choose SABnzbd or NZBGet",
  "Choose Sonarr, Radarr or Prowlarr",
  "Adding indexers requires a trusted certificate. Enter the http:// address of Prowlarr",
  "Create the Admin API key of DashNZB first",
  "This is the NZB key of SABnzbd. Enter the API key instead",
  "SABnzbd refuses this host name. Enter its IP address instead",
  "SABnzbd refuses access from this computer. Set External internet access to Full API in its settings",
  "NZBGet rejected the username or password",
  "This NZBGet user cannot read all settings. Enter the main username and password of NZBGet",
  "NZBGet scripts, extension settings and control credentials were not imported",
  "Post-repair MD5 verification failed",
  "Incomplete/corrupt volume requires PAR2 repair",
  "Direct Unpack: aborted (incomplete archive volumes), falling back to post-processing",
  "Unpack staging directory disappeared before publish",
  "Incomplete publish plan",
  "Incomplete publication",
  "Output overlaps working directory",
  "Published destination directory missing after publish",
  "Refusing a symbolic link in the publish path",
  "Conflicting names inside publish plan",
  "Publish directory conflicts with a file",
  "Publish file conflicts with a directory or special file",
  "File already exists at publish destination",
  "Cannot overwrite a file used by an active job",
  "Invalid destination subdirectory",
  "Destination parent is not a directory",
  "Script result unknown: interrupted before it exited; published files kept",
  "Files published; script result unknown",
  "Pre-check determined job is unrepairable / missing too many articles",
  "Paused after repeated provider limits",
  "Post-processing was aborted",
  "Download paused: disk full",
  "Download paused on recoverable error",
  "Post-processing paused: destination disk full",
  "Post-processing paused on recoverable error",
  "The password file exceeds 1 MiB. Large password lists can slow archive processing.",
  "The configured password file is empty.",
  "The configured password file is missing, inaccessible or not a regular file.",
  "Could not scan orphaned downloads. Check the download directory permissions and mount, then run queue repair.",
  "Missing first volume of multi-volume RAR set",
  "Incomplete multi-volume RAR set: missing trailing volume",
  "Incomplete multi-volume RAR stream: missing continuation chunk",
  "First volume arrived out of order or obfuscated",
  "Encrypted RAR archive requires password resolution",
  "Encrypted RAR4 archive requires password resolution",
  "Encrypted RAR header could not be decrypted with candidate passwords",
  "Encrypted RAR5 entry could not be unlocked with candidate passwords",
  "Encrypted RAR volume header failed with cached password",
  "Solid RAR archive deferred to post-processing unpack",
  "Interleaved or mismatched RAR set volume requires post-processing unpack",
  "Legacy RAR member requires standard extraction",
  "Direct Unpack CRC/hash/size mismatch",
  "Direct Unpack RAR5 final CRC/hash/size mismatch",
  "Direct Unpack write failed",
  "Missing preceding volume in Direct Unpack stream",
  "Unexpected trailing volume after completed RAR set",
  "Truncated stored RAR payload",
  "RAR5 BLAKE2sp file hash mismatch",
  "RAR5 compressed block header checksum mismatch",
  "Unrecognized RAR signature",
  "7z archive has invalid signature",
  "7z data truncated before declared size",
  "7z checksum verification failed (corrupted data)",
  "7z next header CRC mismatch (corrupted header)",
  "7z decryption or integrity check failed",
  "Split ZIP archive is missing End of Central Directory record",
  "Refusing to extract symlink/hardlink from TAR archive",
  "A retry of this job is already starting",
  "No such failed job",
  "History entry not found",
  "Only failed jobs can be retried",
  "Nothing left to retry from: the job data and source request are gone",
  "The failed attempt is still shutting down",
  "Files were already published; retry with a replacement NZB",
  "Job is currently active and cannot be retried in place",
  "The replacement NZB was not accepted",
  "Downloaded files are no longer present; use full Retry instead",
  "Post-processing is running; cancel it before deleting",
  "Job not found in queue",
  "Target queue job is unavailable or in post-processing",
  "Cannot reorder across different priority tiers; change priority first",
  "Queue selection changed or not safe to split or merge",
  "Queue selection cannot be split or merged",
  "Refused to delete protected root or admin directory",
  "Supplemental NZB container contained no NZB files",
  "NZB already queued or history entry no longer available",
  "Invalid orphan folder name",
  "Orphan folder does not exist",
  "Folder belongs to an existing job",
  "No .nzb file found inside orphan folder",
  "Rejected while re-adding orphan NZB",
  "Empty NZB input",
  "NZB contains no valid files or segments",
  "Input does not contain an <nzb> root element",
  "Truncated NZB: unclosed <file> tag",
  "Truncated NZB: missing closing </nzb>",
  "Truncated NZB: salvaged open <file> at EOF",
  "Unclosed <file> tag salvaged",
  "Missing 'subject' attribute on <file>; synthesized fallback",
  "Ignored trailing text after </nzb>",
  "Ignored trailing XML element after </nzb>",
  "Encrypted RAR container not supported for NZB auto-import",
  "Split multi-volume RAR container not supported for single-file NZB import",
  "Global indexer search is disabled",
  "Indexer API returned <error> response",
  "URL fetch source credentials were removed in backup; please re-submit the NZB source.",
  "Test notification completed",
  "Test cancelled",
  "Servers at this address have different proxy settings",
  "Indexers at this address have different proxy settings",
  "Proxy disabled for this server",
  "Scheduled program failed to run or timed out",
  "Expected an IP address or CIDR in local_ranges",
  "Invalid prefix length in local_ranges",
  "Expected an exact hostname or IP without a port in host_whitelist",
  "Expected up to 16 exact HTTPS origins without credentials or paths",
  "Expected only public HTTPS CA certificates in PEM format",
  "Invalid HTTPS CA configuration; provide public CA certificates only",
  "HTTPS CA bundle exceeds 32 KiB",
  "HTTPS CA certificate has expired or is not yet valid",
  "Expected a public DNS name without protocol, port or path",
  "Expected RSS hostnames only",
  "Unknown extension or invalid option",
  "Invalid extension options",
  "Invalid quota_day",
  "Invalid quota_day for quota_period; keeping existing quota schedule",
  "Invalid or oversized extension pattern",
  "Could not save server. Check the selected proxy and configuration permissions.",
  "Invalid proxy URL",
  "Invalid SOCKS5 proxy URL",
  "Invalid SOCKS5 proxy URL: missing scheme",
  "Invalid SOCKS5 proxy URL: missing host",
  "Invalid SOCKS5 proxy URL: invalid port",
  "Invalid SOCKS5 proxy URL: unexpected path component",
  "Invalid SOCKS5 proxy URL: unexpected query or fragment",
  "Invalid SOCKS5 proxy URL: unencoded '@' in credentials (percent-encode as %40)",
  "missing scheme",
  "missing host",
  "port cannot be 0",
  "Missing or invalid named NNTP proxy",
  "HTTPS requires a separate nonzero port",
  "HTTPS port unavailable",
  "Invalid HTTPS domain",
  "Certificate and key paths required",
  "ACME requires a DNS name and acceptance of the subscriber agreement",
  "Invalid ACME contact",
  "DNS credentials required",
  "Invalid DNS credentials",
  "Use your DuckDNS subdomain",
  "Invalid DNS provider or zone",
  "Invalid certificate, key, domain or validity period",
  "Invalid HTTPS settings",
  "HTTPS disabled",
  "Manual HTTPS not active",
  "HTTP-01 DNS lookup failed",
  "HTTPS settings changed",
  "Could not persist HTTPS settings. Check credentials and reload.",
  "HTTPS certificate reload failed",
  "ACME issuance failed",
  "ACME order request failed",
  "ACME certificate verification failed",
  "ACME order timed out",
  "DNS-01 challenge failed",
  "ACME domain validation failed",
  "Cloudflare ACME TXT cleanup pending",
  "Indexer no longer exists",
  "Missing indexer 'name'",
  "Indexer URL is required",
  "Indexer URL cannot be empty",
  "Indexer URL cannot contain a masked secret placeholder; enter the full URL",
  "Indexer URL cannot be an internal secret reference; enter the full URL",
  "Masked secret placeholder cannot be used without an existing stored URL; enter the full URL",
  "Invalid URL containing masked secret placeholder; enter the full URL",
  "Stored URL cannot be parsed to restore masked secret; enter the full URL",
  "Cannot reuse stored URL credentials when testing a different host, port, or path; provide the full URL",
  "Unable to resolve masked secret placeholder in URL; enter the full URL without masks",
  "RSS URL cannot contain an internal secret reference; please enter the full URL",
  "Masked RSS URL does not match any saved feed URL; please enter the full URL",
  "Ambiguous masked RSS URL matches multiple saved URLs; please re-enter the full URL",
  "Indexer URL must use http:// or https://",
  "Indexer URL must include a valid host",
  "Indexer URL must not use port 0",
  "Indexer URL must not contain a fragment ('#')",
  "Indexer URL must not contain whitespace or control characters",
  "Indexer URL must not contain embedded username or password credentials",
  "API key must not contain the masked secret placeholder; enter the real key or leave blank",
  "API key must not be an internal secret reference; enter the real key or leave blank",
  "Masked API key placeholder cannot be used when creating a new indexer",
  "Masked API key placeholder cannot be used without an existing saved indexer",
  "Cannot reuse stored indexer API key when testing a different URL; provide explicit api_key or leave it blank to test public access",
  "API call limit must be at least 1",
  "API call limit ('api_limit_count') is required when API limit is enabled",
  "Indexer URL changed; previously stored API key was cleared. Re-enter an API key if required.",
  "Stored indexer API key was cleared.",
  "At least one RSS feed URL is required",
  "SMTP host is required",
  "SMTP recipient ('to') is required",
  "Cannot reuse stored SMTP password when testing a different host, port, or TLS mode",
  "At least one Apprise URL is required",
  "Notification script name is required",
  "Webhook URL is required",
  "No existing allowed root directories available to browse",
  "Cross-origin or cross-port session request rejected",
  "Origin does not match Host for session request",
  "Missing or invalid X-CSRF-Token header",
  "API Key Incorrect",
  "API Key Required",
  "Access denied from external address",
  "External access restricted to adding NZBs",
  "Client key does not allow this action",
  "item does not exist",
  "Expired, used, or unknown search download_token; run search again",
  "The uploaded file is too large",
  "Failed reading uploaded SQLite backup file",
  "Failed staging uploaded SQLite backup file",
  "Missing multipart NZB file (name or nzbfile)",
  "Source",
  "Fetch",
  "Join",
  "Cleanup",
  "Move",
  "Cancelled",
  "interrupted by restart",
  "Refusing HTTPS-to-HTTP redirect downgrade",
  "Refusing cross-origin redirect for credentialed request",
  "Refusing cross-origin redirect with embedded userinfo credentials",
  "Refusing cross-origin redirect that leaks request credentials",
  "Redirect loop detected",
  "Redirect response contained empty Location header",
  "Redirect response contained invalid Location URL",
  "Redirect response contained non-UTF8 Location header",
  "Invalid outgoing NNTP IP address",
  "Invalid SOCKS5 version from proxy",
  "HTTP proxy closed connection during CONNECT",
  "TLS handshake timeout",
  "Invalid proxy CA",
  "Invalid HTTPS proxy host",
  "Authentication failed",
  "Local server quota exceeded",
  "Remote server quota exceeded",
  "Waiting for provider retry window",
  "Backup file is empty",
  "Expected a dedicated backup directory",
  "Custom backup directory must be private (0700)",
  "Auto-backup path exists and is not a directory",
  "Auto-backup directory cannot be a symlink",
  "Refusing to overwrite an existing file outside admin_dir; choose a new backup filename",
  "API key was cleared or stripped from backup; configure a new API key",
  "NZB key was cleared or stripped from backup; configure a new NZB key",
  "Web login password was cleared or stripped from backup; re-enter password",
  "Re-enter named NNTP proxy URL",
  "Proxy URL contained a masked or secret-ref placeholder; re-enter full URL",
  "Server password placeholder stripped; re-enter password",
  "Server password is empty in backup; re-enter password if required",
  "Indexer API key placeholder stripped; re-enter API key",
  "Indexer API key is empty in backup; re-enter API key if required",
  "RSS feed URL contained redacted credentials or secret reference; feed disabled until full URL is re-entered",
  "One or more redacted RSS feed URLs were stripped; re-enter full URLs",
  "SMTP password placeholder stripped; re-enter password",
  "SMTP password is empty in backup; re-enter password if required",
  "SMTP custom CA PEM placeholder stripped; re-enter certificate",
  "Webhook URL was redacted or stripped; channel disabled until full URL is re-entered",
  "Sensitive webhook header was redacted or stripped; re-enter value",
  "Apprise URLs contained redacted credentials; re-enter full URLs",
  "NNTP requires TLS 1.2 or newer",
  "HTTPS verification stays enabled. Add a trusted CA certificate instead",
  "Embedding stays restricted. Configure trusted origins or explicitly disable x_frame_options locally",
  "Review forwarded client IP handling and trusted proxies locally",
  "To allow file replacement, explicitly select Overwrite in the publish settings",
  "Missing 'ini_text' or uploaded INI file",
  "Invalid NZBGet configuration",
  "KeepHistory=0 has no equivalent; history retained",
  "Both quotas configured; imported only MonthlyQuota",
  "Invalid Telegram bot token format in tgram:// URL (expected <digits>:<token>)",
  "tgram URL must start with tgram://",
  "tgram URL missing bot token (expected tgram://<bot_token>/<chat_id>)",
  "tgram URL missing chat_id (expected tgram://<bot_token>/<chat_id>)",
  "tgram URL must be tgram://<bot_token>/<chat_id>",
  "pover URL missing app token",
  "pbul URL missing access token",
  "discord URL missing webhook_id",
  "slack URL missing tokenA",
  "mailto URL missing host",
  "No active desktop display session (DISPLAY/WAYLAND_DISPLAY unset)",
  "Desktop notifications are not supported on this platform",
  "Invalid Apprise API encoding",
  "Unsupported Apprise API option",
  "Missing Apprise configuration ID",
  "Invalid Apprise configuration ID",
  "Cannot initialize Apprise API client",
  "Mattermost client setup failed",
  "Cannot initialize ntfy client",
  "Missing Mattermost webhook token",
  "Invalid Mattermost webhook token",
  "Only Mattermost incoming webhooks are supported",
  "Invalid Mattermost channel",
  "Invalid Mattermost bot name",
  "Invalid ntfy URL encoding",
  "Duplicate ntfy mode",
  "Missing ntfy host",
  "Missing ntfy topic: use host/topic or topic?mode=cloud",
  "Invalid ntfy topic",
  "Ambiguous ntfy credentials",
  "Invalid ntfy authentication",
  "Invalid ntfy access token",
  "SMTP connect timeout",
  "SMTP read timeout",
  "SMTP connection closed unexpectedly",
  "No script specified",
  "script_dir is not configured",
  "Invalid extension manifest or entry point",
  "Expected a regular program in script_dir",
  "Program is not executable",
  "Scheduled program timed out",
  "Expected an IANA quota time zone",
  "ssdp_broadcast_interval must be 1..=600 seconds",
  "Invalid post-processing nice or ionice setting",
  "Missing proxy URL",
  "No proxy for target",
  "Client ID conflict",
  "The NZB backup directory is inside the watch directory. Backups may be queued again.",
  "No such job",
  "Caps probe cancelled",
  "Download cancelled",
  "Search worker stopped",
  "Truncated Newznab caps XML",
  "Expected a search feed, received capabilities",
  "Invalid imdbid: control characters are not allowed",
  "Invalid imdbid: expected 1-16 ASCII digits (optional 'tt' prefix)",
  "Invalid cat: contains control characters or exceeds maximum length",
  "Search query 'q' is required (or provide a supported TV or movie ID)",
  "No URLs configured for feed",
  "Empty RSS response",
  "Truncated or unclosed RSS XML document",
  "Malformed RSS feed missing <channel>",
  "RSS indexer API returned <error> response",
  "RSS feed script failed",
  "Invalid feed script",
  "RSS feed script timed out",
  "RSS expression exceeds 2048 bytes",
  "Invalid NZBGet filter length",
  "RSS expression exceeds 32 terms",
  "Too many RSS tokens",
  "Unexpected RSS closing parenthesis",
  "Unclosed RSS group",
  "Unclosed NZBGet options",
  "RSS nesting exceeds eight groups",
  "Unexpected RSS operator",
  "Missing RSS term",
  "Empty RSS term",
  "Empty RSS regex",
  "Empty RSS word",
  "RSS comparison operator required",
  "Invalid RSS number or unit",
  "Invalid RSS size",
  "Invalid RSS age",
  "Expected field:value in RSS expression",
  "Expected title, category, min_size, max_size or max_age",
  "Unknown NZBGet RSS field",
  "Invalid or oversized RSS regex",
  "NZBGet options do not match RSS rule action",
  "Invalid NZBGet rule options",
  "Missing NZBGet rule separator",
  "Invalid or unavailable RSS key substitution",
  "Invalid RSS key suffix",
  "RSS key too long",
  "Invalid RSS category substitution",
  "Invalid rule dupe_score",
  "Unexpected XML element after closing </nzb>",
  "Trailing non-whitespace text after closing </nzb>",
  "Missing required 'subject' attribute on <file>",
  "Missing or invalid 'bytes' attribute on <segment>",
  "Missing 'bytes' on <segment>; defaulting to 0",
  "Dropped <segment> with missing or invalid 'number' attribute",
  "Compressed NZB contains invalid binary/NUL data",
  "Compressed NZB does not appear to contain XML",
  "Invalid HTTPS CA certificate",
  "No stored password available to restore masked URL password",
  "Failure replacement URL credentials are no longer available; skipping automatic replacement",
  "Failure replacement URL is redacted; skipping automatic replacement",
  "7z header offset overflow (corrupted start header)",
  "7z header size overflow (corrupted start header)",
  "Split ZIP archive is smaller than 22-byte EOCD record",
  "Split ZIP64 EOCD offset overflow",
  "Split ZIP64 EOCD record is truncated",
  "Split ZIP64 EOCD signature mismatch",
  "Split ZIP Central Directory offset overflow",
  "Split ZIP Central Directory end overflow",
  "Split ZIP Central Directory overlaps End of Central Directory",
  "Split ZIP Central Directory entry header is corrupt or truncated",
  "Split ZIP CD entry overflow",
  "Split ZIP Central Directory entry extends past CD boundary",
  "Split ZIP local header offset overflow",
  "Encrypted RAR entry",
  "Split part is not a regular file",
  "No delivery record produced",
  "Path traversal ('..') is not allowed",
  "No valid allowed root directories configured",
  "Target path must include a valid file name",
  "Target path must include a parent directory",
  "Refusing to write through a symbolic link",
  "Refusing to read or overwrite protected local secret store",
  "Refusing to overwrite protected local secret store",
  "Refusing to overwrite live daemon state database, configuration, secret store, or log file",
  "Invalid SSDP interval",
  "Expected 1 to 600 seconds",
  "Expected nice 0..19",
  "Invalid auto_backup_retention; expected integer between 1 and 365",
  "Expected a public file path without query or credentials",
  "Expected all, archive, keep:N or days:N with positive N",
];

// Messages the server assembles from separate literals, listed with each literal as written.
const ASSEMBLED_MESSAGES = {
  "Unpacking failed, archive requires a password": ['"Unpacking failed"', '"{prefix}, archive requires a password"'],
  "Download disk full: {error}": ['"Download disk full: "'],
  "Destination disk full: {error}": ['"Destination disk full: "'],
  "Recursive unpack depth {depth} failed, archive requires a password": [
    '"Recursive unpack depth {d} failed"',
    '"{prefix}, archive requires a password"',
  ],
  "Unpacking failed: decryption or integrity check failed (tried password sources: {sources})": [
    '"Unpacking failed"',
    '"{prefix}: decryption or integrity check failed (tried password sources: {})"',
  ],
  "Recursive unpack depth {depth} failed: decryption or integrity check failed (tried password sources: {sources})": [
    '"Recursive unpack depth {d} failed"',
    '"{prefix}: decryption or integrity check failed (tried password sources: {})"',
  ],
  "Duplicate NZB paused: {name}": ['"Duplicate NZB {action}: {safe_job_name}"', '"paused"'],
  "Duplicate NZB rejected: {name}": ['"Duplicate NZB {action}: {safe_job_name}"', '"rejected"'],
  "Connected to {host}:{port} (TLS) in {ms} ms": ['"Connected to {}:{} ({}) in {} ms"', '"TLS"'],
  "Connected to {host}:{port} (Plain) in {ms} ms": ['"Connected to {}:{} ({}) in {} ms"', '"Plain"'],
  "Nested {step}": ['"Nested PAR2"'],
  "PAR2 reconstructed/realigned {files} (0 recovery slices needed, repair_read={read}B, total_reread={total}B)": [
    '"Nested PAR2 reconstructed/realigned"',
    '"{reconstruct_prefix} {:?} (0 recovery slices needed, repair_read={}B, total_reread={}B)"',
  ],
  "Reconstructed/realigned {files} (0 recovery slices needed, repair_read={read}B, total_reread={total}B)": [
    '"Reconstructed/realigned"',
    '"{reconstruct_prefix} {:?} (0 recovery slices needed, repair_read={}B, total_reread={}B)"',
  ],
  "PAR2 repaired {count} slice(s) in-place={inplace} across {files} (repair_read={read}B, total_reread={total}B)": [
    '"Nested PAR2 repaired"',
    '"{repair_prefix} {} slice(s) in-place={} across {:?} (repair_read={}B, total_reread={}B)"',
  ],
  "Repaired {count} slice(s) in-place={inplace} across {files} (repair_read={read}B, total_reread={total}B)": [
    '"Repaired"',
    '"{repair_prefix} {} slice(s) in-place={} across {:?} (repair_read={}B, total_reread={}B)"',
  ],
  "PAR2 set {set}: skipped {count} missing/damaged ignored file(s) ({files}) via quick_check_ext_ignore; renaming/realigning intact non-ignored files": [
    '"PAR2 set"',
    '"{set_label} {}: skipped {} missing/damaged ignored file(s) ({}) via quick_check_ext_ignore; {suffix}"',
    '"renaming/realigning intact non-ignored files"',
  ],
  "PAR2 set {set}: skipped {count} missing/damaged ignored file(s) ({files}) via quick_check_ext_ignore; all non-ignored files intact, skipping repair": [
    '"PAR2 set"',
    '"all non-ignored files intact, skipping repair"',
  ],
  "PAR2 repair failed for set {set}: need {needed} blocks, only {available} available": [
    '"PAR2"',
    '"{set_label} repair failed for set {}: need {} blocks, only {} available"',
  ],
  "PAR2 repair exceeded time limit ({seconds} s) for set {set}": [
    '"PAR2"',
    '"{set_label} repair exceeded time limit ({} s) for set {}"',
  ],
  "PAR2 verification failed for set {set}: unrepresentable filename(s): {files}": [
    '"PAR2"',
    '"{set_label} verification failed for set {}: unrepresentable filename(s): {:?}"',
  ],
  "PAR2 load failed: {error}": ['"Nested PAR2 load failed: {e}"'],
  "{task} worker panicked: {detail}": [
    '"PAR2 verify worker panicked: {je}"',
    '"Unpack worker panicked: {je}"',
    '"Publish worker panicked: {je}"',
  ],
  "Unpack partial (keep_broken): {reason}; retained {count} file(s) ({broken} marked broken)": [
    '"Unpack partial (keep_broken)"',
    '"{prefix}: {clean_reason}; retained {} file(s) ({} marked broken)"',
  ],
  "Recursive unpack depth {depth} partial (keep_broken): {reason}; retained {count} file(s) ({broken} marked broken)": [
    '"Recursive unpack depth {d} partial (keep_broken)"',
    '"{prefix}: {clean_reason}; retained {} file(s) ({} marked broken)"',
  ],
  "Split ZIP archive '{file}' is missing volume .z{number}": [
    '"Split ZIP archive \'{chosen_stem}.zip\' is missing volume .z{expected:02}"',
  ],
  "Split ZIP archive '{file}' has duplicate volume .z{number}": [
    '"Split ZIP archive \'{chosen_stem}.zip\' has duplicate volume .z{vol_num:02}"',
  ],
  "Invalid {setting} value": ['"Invalid quota_size value"', '"Invalid quota_period value"'],
  "Invalid {setting} value; keeping existing setting": [
    '"Invalid quota_size value; keeping existing setting"',
    '"Invalid bandwidth_max value; keeping existing setting"',
  ],
  "Cannot connect to {kind} proxy {host}:{port}: {error}": [
    '"Cannot connect to {kind} proxy {display_host}:{proxy_port}: {e}"',
  ],
  "Skipped extensions for {item}": ['"Skipped extensions for {kind}{id}"'],
  "SMTP TLS handshake timeout": ['"SMTP TLS"', '"{phase_label} handshake timeout"'],
  "SMTP STARTTLS handshake timeout": ['"SMTP STARTTLS"', '"{phase_label} handshake timeout"'],
  "SMTP TLS handshake failed: {error}": ['"SMTP TLS"', '"{phase_label} handshake failed: {e}"'],
  "SMTP STARTTLS handshake failed: {error}": ['"SMTP STARTTLS"', '"{phase_label} handshake failed: {e}"'],
  "SMTP EHLO failed: {reply}": ['"SMTP EHLO failed"', '"{err_prefix}: {}"'],
  "SMTP post-STARTTLS EHLO failed: {reply}": ['"SMTP post-STARTTLS EHLO failed"', '"{err_prefix}: {}"'],
  "SMTP STARTTLS rejected: {reply}": ['"SMTP STARTTLS rejected"', '"{err_prefix}: {msg}"'],
  "SMTP AUTH failed: {reply}": ['"SMTP AUTH failed"', '"{err_prefix}: {msg}"'],
  "SMTP MAIL FROM failed: {reply}": ['"SMTP MAIL FROM failed"', '"{err_prefix}: {msg}"'],
  "SMTP RCPT TO failed: {reply}": ['"SMTP RCPT TO failed"', '"{err_prefix}: {msg}"'],
  "SMTP DATA rejected: {reply}": ['"SMTP DATA rejected"', '"{err_prefix}: {msg}"'],
  "SMTP DATA delivery failed: {reply}": ['"SMTP DATA delivery failed"', '"{err_prefix}: {msg}"'],
  "Backup path rejected: {error}": ['"{reject_label}: {e}"', '"Backup path rejected"'],
  "Config backup path rejected: {error}": ['"{reject_label}: {e}"', '"Config backup path rejected"'],
  "Restore path rejected: {error}": ['"{reject_label}: {e}"', '"Restore path rejected"'],
  "Config restore path rejected: {error}": ['"{reject_label}: {e}"', '"Config restore path rejected"'],
};

function rustSources() {
  const { readdirSync } = require("node:fs");
  const out = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "target" || entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!/^tests?(_|$)/.test(entry.name)) walk(path);
      } else if (entry.name.endsWith(".rs") && !/^tests?(_|\.rs$)|_tests\.rs$/.test(entry.name)) {
        out.push(readFileSync(path, "utf8"));
      }
    }
  })(join(__dirname, "../../crates"));
  return out.join("\n");
}

test("translated server messages still match what the server sends", () => {
  const rust = rustSources();
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const text of SERVER_MESSAGES) assert.ok(rust.includes(JSON.stringify(text)), text);
  for (const template of i18n.serverTemplates) {
    if (ASSEMBLED_MESSAGES[template]) continue;
    // A Rust format string with any argument where the template has a name.
    const pattern = new RegExp('"' + template.split(/\{[a-z]+\}/).map(escape).join('\\{[^{}"]*\\}') + '"');
    assert.match(rust, pattern, template);
  }
  for (const [text, pieces] of Object.entries(ASSEMBLED_MESSAGES)) {
    for (const piece of pieces) assert.ok(rust.includes(piece), `${text}: ${piece}`);
  }
  for (const [lang, catalog] of Object.entries(catalogs)) {
    for (const text of [...SERVER_MESSAGES, ...Object.keys(ASSEMBLED_MESSAGES), ...i18n.serverTemplates]) {
      assert.ok(Object.hasOwn(catalog, text), `${lang}: ${text}`);
    }
  }
});

test("failure and pause reasons translate in place with nested reasons and sent values", () => {
  const { window, getEl, fireDomReady } = createWebUiHarness();
  fireDomReady();
  const app = window.NZB_APP;
  const zh = catalogs.zh;
  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]);
  window.NZB_PREFS.get = () => ({ lang: "zh" });
  const message = (text) => window.NZB_I18N.message(text);
  assert.equal(message("Download failed - Not on your server(s)"), zh["Download failed - Not on your server(s)"]);
  assert.equal(
    message("Provider 'news.invalid': No enabled/available NNTP servers (manual resume required)"),
    fill(zh["Provider '{server}': {reason} (manual resume required)"], {
      server: "news.invalid",
      reason: zh["No enabled/available NNTP servers"],
    }),
  );
  assert.equal(
    message("Duplicate ignored: Smart duplicate match (show.s01e01) in history"),
    fill(zh["Duplicate ignored: {reason}"], {
      reason: fill(zh["Smart duplicate match ({key}) in history"], { key: "show.s01e01" }),
    }),
  );
  assert.match(window.NZB_VIEWS_SHARED.jobFailure("Unpack failed: <bad>"), /&lt;bad&gt;/);

  app.state.authStatus = "authenticated";
  getEl("topbar-alerts").children = [];
  for (const key of ["disk", "quota", "pp", "eta"]) getEl("stat-" + key).closest = () => getEl("tile-" + key);
  const banner = (queue) => {
    app.state.queue = { paused: true, slots: [], ...queue };
    window.NZB_VIEWS_MAIN.renderHeaderAndAuth();
    const el = getEl("stat-pause-reason");
    return el.hidden ? null : el.textContent;
  };
  const paused = (reason) => fill(zh["Paused: {reason}"], { reason });
  for (const reason of ["Manual pause", "Manual pause all", "Manual pause (timer cancelled)", "Timed pause (15m)", "Desktop"]) {
    assert.equal(banner({ pause_reason: reason }), null, reason);
  }
  assert.equal(banner({ pause_reason: "Schedule nightly" }), paused(fill(zh["Schedule {name}"], { name: "nightly" })));
  assert.equal(banner({ pause_reason: "Queue API pause" }), paused(zh["Queue API pause"]));
  assert.equal(banner({ pause_reason: "", quota_paused: true }), paused(zh["Quota reached"]));
  assert.equal(banner({ pause_reason: "Some new reason" }), paused("Some new reason"));
});

test("server tests and connection errors read in the chosen language", () => {
  const { window } = createWebUiHarness();
  const zh = catalogs.zh;
  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]);
  window.NZB_PREFS.get = () => ({ lang: "zh" });
  const message = (text) => window.NZB_I18N.message(text);
  assert.equal(
    message("Connected to news.invalid:563 (Plain) in 42 ms"),
    fill(zh["Connected to {host}:{port} (Plain) in {ms} ms"], { host: "news.invalid", port: "563", ms: "42" }),
  );
  assert.equal(message("Authentication failed: 481 Bad login"), fill(zh["Authentication failed: {detail}"], { detail: "481 Bad login" }));
  assert.equal(
    message("Connection refused or unreachable: Failed connecting to news.invalid:563: Connection refused (os error 61)"),
    fill(zh["Connection refused or unreachable: {error}"], {
      error: fill(zh["Failed connecting to {host}:{port}: {error}"], {
        host: "news.invalid",
        port: "563",
        error: "Connection refused (os error 61)",
      }),
    }),
  );
  assert.equal(
    message("Provider 'news.invalid': Server rejected pipelining. Switch to Automatic in the server settings and save. (manual resume required)"),
    fill(zh["Provider '{server}': {reason} (manual resume required)"], {
      server: "news.invalid",
      reason: zh["Server rejected pipelining. Switch to Automatic in the server settings and save."],
    }),
  );
  // The result category is an internal code; the message already says what happened.
  for (const file of ["views-config-providers.js", "views-wizard.js"]) {
    assert.doesNotMatch(read(file), /\b(?:tr|result)\.category\b/, file);
  }
});

test("errors from settings, backups, sign-in and uploads read in the chosen language", () => {
  const { window } = createWebUiHarness();
  const zh = catalogs.zh;
  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]);
  window.NZB_PREFS.get = () => ({ lang: "zh" });
  const message = (text) => window.NZB_I18N.message(text);
  assert.equal(message("Invalid username or password"), zh["Invalid username or password"]);
  assert.equal(
    message("Too many failed login attempts; retry after 240s"),
    fill(zh["Too many failed login attempts; retry after {seconds}s"], { seconds: "240" }),
  );
  assert.equal(
    message("Invalid NZB file 'a.nzb': Parse error: missing <segments>"),
    fill(zh["Invalid NZB file '{file}': {error}"], {
      file: "a.nzb",
      error: fill(zh["Parse error: {error}"], { error: "missing <segments>" }),
    }),
  );
  assert.equal(message("Invalid NZB file 'a.nzb'"), fill(zh["Invalid NZB file '{file}'"], { file: "a.nzb" }));
  assert.doesNotMatch(read("views-config-automation.js"), /\(fallback:/);
});

test("post-processing, feed and search errors translate down to the innermost reason", () => {
  const { window } = createWebUiHarness();
  const zh = catalogs.zh;
  const fill = (key, values) => {
    assert.ok(Object.hasOwn(zh, key), key);
    return zh[key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
  };
  window.NZB_PREFS.get = () => ({ lang: "zh" });
  const cases = [
    [
      "SFV verification failed: Integrity error: SFV target missing: movie.r01",
      fill("SFV verification failed: {error}", {
        error: fill("Integrity error: {error}", { error: fill("SFV target missing: {file}", { file: "movie.r01" }) }),
      }),
    ],
    [
      "Nested PAR2 repair failed for set 1234: need 5 blocks, only 2 available",
      fill("Nested {step}", {
        step: fill("PAR2 repair failed for set {set}: need {needed} blocks, only {available} available", {
          set: "1234",
          needed: "5",
          available: "2",
        }),
      }),
    ],
    [
      "Incomplete files: a.rar, b.rar, (+2 more)",
      fill("Incomplete files: {files}", { files: `a.rar, b.rar, ${fill("(+{count} more)", { count: "2" })}` }),
    ],
    [
      "RSS feed 'Linux': RSS indexer API error (code 100): Bad key",
      fill("RSS feed '{name}': {error}", {
        name: "Linux",
        error: fill("RSS indexer API error (code {code}): {detail}", { code: "100", detail: "Bad key" }),
      }),
    ],
    [
      "RSS feed 'Linux' rate limited; retry after 60s (HTTP 429)",
      fill("RSS feed '{name}' rate limited; retry after {seconds}s ({reason})", {
        name: "Linux",
        seconds: "60",
        reason: "HTTP 429",
      }),
    ],
    [
      "Config restore path rejected: Path traversal ('..') is not allowed",
      fill("Config restore path rejected: {error}", { error: fill("Path traversal ('..') is not allowed", {}) }),
    ],
  ];
  for (const [text, expected] of cases) assert.equal(window.NZB_I18N.message(text), expected, text);
});

test("no server template claims a message that belongs to another one", () => {
  const { window } = createWebUiHarness();
  window.NZB_PREFS.get = () => ({ lang: "zh" });
  for (const template of window.NZB_I18N.serverTemplates) {
    const values = {};
    const value = (name) => {
      if (name === "step") return "PAR2 zq";
      if (name === "setting") return "zq";
      return (values[name] ??= `zq${Object.keys(values).length}`);
    };
    const text = template.replace(/\{(\w+)\}/g, (_, name) => value(name));
    const expected = catalogs.zh[template].replace(/\{(\w+)\}/g, (_, name) => value(name));
    assert.equal(window.NZB_I18N.message(text), expected, template);
  }
});

test("history shows stage names, stage actions and the running script in the chosen language", () => {
  const { window, getEl } = createWebUiHarness();
  const zh = catalogs.zh;
  window.NZB_PREFS.get = () => ({ lang: "zh" });
  const st = window.NZB_APP.state;
  st.authStatus = "authenticated";
  getEl("panel-history").hidden = false;
  st.history = {
    slots: [
      {
        nzo_id: "a",
        status: "Failed",
        completed: 1797503820,
        fail_message: "SFV verification failed: Integrity error: SFV target missing: movie.r01",
        stage_log: [{ name: "Verify", actions: ["SFV target missing: <b>.r01"] }],
      },
      { nzo_id: "b", status: "Running", action_line: "Running script: notify.sh" },
    ],
  };
  st.expandedHistoryIds.add("a");
  window.NZB_VIEWS_MAIN.renderHistory();
  const html = getEl("history-body").innerHTML;
  assert.doesNotMatch(html, /SFV target missing|SFV verification failed|Integrity error|Running script/);
  assert.ok(html.includes(`<strong>${zh.Verify}</strong>`));
  assert.ok(html.includes(zh["SFV target missing: {file}"].replace("{file}", "&lt;b&gt;.r01")));
  assert.ok(html.includes(zh["Running script: {script}"].replace("{script}", "notify.sh")));
});

test("errors inside a result are translated before they are shown", () => {
  // Request errors are translated when the reply arrives. These come as data.
  const raw = {
    "views-search.js": [/esc\(e\)/],
    "views-history.js": [/esc\(sl\.name\)/, /jobText\(action\)/, /esc\(item\.action_line\)/],
    "views-config-automation.js": [/esc\(r\.error \|\|/, /rec\.error\) \|\|/, /record\.error\) \|\|/, /esc\(e\)/],
    "views-status.js": [/=> r\.data\.result\.message\b/, /result\.message\) \|\|/],
    "core.js": [/\$\{r\.file_error/],
  };
  for (const [file, patterns] of Object.entries(raw)) {
    for (const pattern of patterns) assert.doesNotMatch(read(file), pattern, file);
  }
});
