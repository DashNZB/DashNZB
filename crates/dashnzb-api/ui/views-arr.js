// Connects a running Sonarr or Radarr to DashNZB. The settings page and the last step of
// the setup wizard show the same form.
(function () {
  const APP = window.NZB_APP;
  const I18N = window.NZB_I18N;
  const { esc, uiField, uiCheck, textWithCode } = APP;

  const APPS = {
    sonarr: { name: "Sonarr", address: "http://192.168.1.10:8989" },
    radarr: { name: "Radarr", address: "http://192.168.1.10:7878" },
  };

  // Typed addresses and keys are kept here, never in the markup.
  let app = "sonarr";
  let logins = { sonarr: {}, radarr: {} };
  let ownAddress = null;
  // What the program answered last: a preview of the changes, or the state after them.
  let report = null;
  let turnOff = new Set();
  let error = "";
  // The last check failed only because of a certificate that the user may trust.
  let canTrust = false;
  let busy = "";
  // An answer to an earlier request than this one is dropped.
  let request = 0;
  let place = null;

  const byId = (id) => document.getElementById(id);

  function forget() {
    request += 1;
    busy = "";
    report = null;
    error = "";
    canTrust = false;
  }

  function reset() {
    forget();
    app = "sonarr";
    logins = { sonarr: {}, radarr: {} };
    ownAddress = null;
    if (place) place.innerHTML = "";
    place = null;
  }

  function address() {
    const base = String(APP.state.config?.misc?.url_base || "").replace(/^\/+|\/+$/g, "");
    return `${window.location?.origin || ""}${base ? `/${base}` : ""}`;
  }

  // Shows the form in `host` and takes it away from where it was, so that no id exists twice.
  function mount(host) {
    if (place && place !== host) place.innerHTML = "";
    place = host;
    const { name, address: example } = APPS[app];
    host.innerHTML = `<form id="arr-form" class="stack">
        <div class="segmented" role="group" aria-label="${esc(I18N.configLabel("arr"))}">
          ${Object.entries(APPS).map(([id, item]) => `<button type="button" class="seg-btn plain" id="arr-app-${id}" aria-pressed="${id === app}">${item.name}</button>`).join("")}
        </div>
        <div class="grid-2">
          ${uiField({ id: "arr-url", label: I18N.t("Address of {app}", { app: name }), example, required: true, trim: true, autocomplete: "off" })}
          ${uiField({ id: "arr-key", type: "password", autocomplete: "new-password", label: I18N.t("API Key"), help: I18N.t("Shown in {app} under Settings, General", { app: name }), required: true })}
          ${uiField({ id: "arr-own", label: I18N.t("Address of {app}", { app: "DashNZB" }), help: I18N.t("The address at which {app} reaches DashNZB", { app: name }), required: true, trim: true, autocomplete: "off" })}
        </div>
        <div class="row"><button type="submit" class="secondary" id="arr-check"></button></div>
        <div id="arr-out" class="stack" tabindex="-1" aria-live="polite"></div>
      </form>`;

    byId("arr-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      check();
    });
    for (const id of Object.keys(APPS)) {
      byId(`arr-app-${id}`).addEventListener("click", () => {
        if (busy === "connect" || app === id) return;
        forget();
        app = id;
        mount(host);
        byId(`arr-app-${id}`).focus();
      });
    }
    ownAddress ??= address();
    const login = logins[app];
    keepTyped("arr-url", login.url, (value) => {
      login.url = value;
      // Another address has another certificate and other folders.
      delete login.trust_certificate;
      delete login.local_path;
    });
    keepTyped("arr-key", login.key, (value) => { login.key = value; });
    keepTyped("arr-own", ownAddress, (value) => { ownAddress = value; });
    draw();
  }

  // What was checked no longer matches the fields once one of them changes.
  function keepTyped(id, value, changed) {
    const input = byId(id);
    input.value = value || "";
    input.addEventListener("input", () => {
      changed(input.value);
      if (!report && !error && !busy) return;
      forget();
      draw();
    });
  }

  // Only the part below the fields, so typing is never interrupted.
  function draw() {
    const button = byId("arr-check");
    button.disabled = !!busy;
    button.textContent = I18N.t(busy === "check" ? "Checking…" : "Check Connection");
    byId("arr-form").inert = busy === "connect";
    const out = byId("arr-out");
    out.innerHTML = `${error ? `<div class="banner danger" role="alert"><span>${esc(error)}</span>${canTrust ? `<button type="button" class="secondary sm" id="arr-trust">${esc(I18N.t("Trust Certificate and Check"))}</button>` : ""}</div>` : ""}${renderReport()}`;

    byId("arr-trust")?.addEventListener("click", () => {
      logins[app].trust_certificate = "1";
      // This button goes away with the message.
      button.focus();
      check();
    });
    if (!report) return;
    if (report.folder.state === "missing") {
      const input = byId("arr-local");
      input.value = logins[app].local_path || "";
      input.addEventListener("input", () => { logins[app].local_path = input.value; });
    }
    for (const { id } of report.others) {
      const box = byId(`arr-off-${id}`);
      box.addEventListener("change", () => {
        if (box.checked) turnOff.add(id);
        else turnOff.delete(id);
        byId("arr-connect").disabled = !!busy || !hasChanges();
      });
    }
    byId("arr-connect")?.addEventListener("click", connect);
  }

  function hasChanges() {
    return !report.connected || report.folder.state === "elsewhere" || turnOff.size > 0;
  }

  function renderReport() {
    if (!report) return "";
    const { name } = APPS[report.app];
    const { client, category, folder, others, connected } = report;
    const changes = [];
    if (!connected) {
      changes.push(report.client_exists
        ? I18N.t("Update the download client {name}", { name: client })
        : I18N.t("Add the download client {name} with the category {category}", { name: client, category }));
    }
    if (!report.category_exists) changes.push(I18N.t("Create the category {category} in DashNZB", { category }));
    const items = changes.map(esc);
    if (folder.state === "elsewhere") {
      items.push(textWithCode("Add the path mapping {remote} → {local}", { remote: folder.remote, local: folder.local }));
    }
    const canChange = !connected || folder.state === "elsewhere" || others.length > 0;
    const label = busy === "connect" ? I18N.t("Saving…") : I18N.t(connected ? "Save Changes in {app}" : "Connect {app}", { app: name });
    return `${connected ? `<div class="banner ok"><span>${esc(I18N.t("{app} is connected to DashNZB", { app: name }))}</span></div>` : ""}
      ${items.length ? `<div class="stack">
          <strong>${esc(I18N.t("These changes will be made:"))}</strong>
          <ul class="wiz-mig-list">${items.map((item) => `<li>${item}</li>`).join("")}</ul>
        </div>` : ""}
      ${renderFolder(name, folder)}
      ${renderOthers(name, others)}
      ${canChange ? `<div class="row"><button type="button" class="primary" id="arr-connect" ${busy || !hasChanges() ? "disabled" : ""}>${esc(label)}</button></div>` : ""}`;
  }

  function renderFolder(name, { state, path, local }) {
    const warning = (html) => `<div class="banner warn"><span>${html}</span></div>`;
    switch (state) {
      case "readable":
        return `<p class="muted">${textWithCode("{app} can read the folder {path}", { path }, { app: name })}</p>`;
      case "wrong_mapping":
        return warning(textWithCode("{app} looks for {path} at {local} and does not find it there. Correct the path mapping in {app}.", { path, local }, { app: name }));
      case "closed":
        return warning(textWithCode("{app} is not allowed to read the downloads in {path}. Check the folder permissions.", { path }, { app: name }));
      case "unwritable":
        return warning(textWithCode("DashNZB cannot write to the folder {path}", { path }));
      case "missing":
        return `${warning(textWithCode("{app} cannot find the folder {path}", { path }, { app: name }))}
          <div class="grid-2">${uiField({
            id: "arr-local",
            label: I18N.t("Path of this folder in {app}", { app: name }),
            help: I18N.t("If {app} runs in a container, the container also needs access to this folder.", { app: name }),
            example: "/downloads",
            autocomplete: "off",
          })}</div>
          <div class="row"><button type="submit" class="secondary" id="arr-check-folder" ${busy ? "disabled" : ""}>${esc(I18N.t("Check Folder"))}</button></div>`;
      default:
        return "";
    }
  }

  function renderOthers(name, others) {
    if (!others.length) return "";
    const title = I18N.t("Other download clients");
    const help = I18N.t("{app} uses every download client that is turned on. A client that you turn off stays in {app}, but its remaining downloads are not imported.", { app: name });
    const rows = others.map(({ id, name: client, waiting, indexers }) => {
      const notes = [];
      if (waiting) notes.push(I18N.t("Downloads not imported yet: {count}", { count: waiting }));
      if (indexers.length) {
        const names = new Intl.ListFormat(I18N.locale(), { type: "conjunction" }).format(indexers);
        notes.push(I18N.t("Indexers that use only this client: {names}", { names }));
      }
      return `<div>
          ${uiCheck({ id: `arr-off-${id}`, label: I18N.t("Turn off {name}", { name: client }), checked: turnOff.has(id), disabled: !!busy })}
          ${notes.length ? `<ul class="muted wiz-mig-list">${notes.map((note) => `<li>${esc(note)}</li>`).join("")}</ul>` : ""}
        </div>`;
    });
    return `<div class="stack" role="group" aria-labelledby="arr-others-h">
        <div class="field-heading"><strong id="arr-others-h">${esc(title)}</strong><button type="button" class="plain field-help" aria-label="${esc(`${I18N.t("Help")}: ${title}`)}" title="${esc(help)}"><span aria-hidden="true">i</span></button></div>
        ${rows.join("")}
      </div>`;
  }

  async function check() {
    if (busy) return;
    const focused = document.activeElement?.id;
    const res = await send("check", "arr_check");
    if (!res) return;
    if (res.ok) show(res.data);
    else {
      report = null;
      error = res.error;
      canTrust = !!res.data?.can_trust_certificate;
    }
    draw();
    // Drawing replaced or turned off the field or button that started the check.
    if (focused) (byId(focused) || byId("arr-check")).focus({ preventScroll: true });
  }

  async function connect() {
    if (busy || !report || !hasChanges()) return;
    const res = await send("connect", "arr_connect", {
      turn_off: [...turnOff].join(","),
      // Only the mapping that the user has seen.
      add_mapping: report.folder.state === "elsewhere" ? "1" : "0",
    });
    if (!res) return;
    // The category may be new, even if a later change failed.
    const sent = request;
    await APP.loadSharedMetadata();
    if (sent !== request) return;
    busy = "";
    if (res.ok) show(res.data);
    else error = res.error;
    window.NZB_VIEWS_CONFIG.renderConfig();
    draw();
    byId("arr-out").focus({ preventScroll: true });
  }

  // The answer, or nothing if the user has moved on.
  async function send(kind, mode, more = {}) {
    const sent = ++request;
    busy = kind;
    error = "";
    canTrust = false;
    draw();
    const params = { app, dashnzb_url: ownAddress, ...logins[app], ...more };
    const res = await APP.apiRequest(mode, params, { method: "POST" });
    if (sent !== request || res.stale) return null;
    if (kind === "check") busy = "";
    return res;
  }

  function show(answer) {
    report = answer;
    const { connected, folder, others } = answer;
    const ready = !connected && ["readable", "elsewhere"].includes(folder.state);
    turnOff = new Set(others.filter((c) => ready && !c.waiting && !c.indexers.length).map((c) => c.id));
    if (answer.app === app) return;
    // The address belongs to the other program.
    logins[answer.app] = logins[app];
    logins[app] = {};
    app = answer.app;
    mount(place);
  }

  function renderArr(host, cfg, topBanners) {
    host.innerHTML = `${topBanners}<div class="card stack">
        <h2>${esc(I18N.configLabel("arr"))}</h2>
        <div id="cfg-arr"></div>
      </div>`;
    mount(byId("cfg-arr"));
  }

  window.NZB_VIEWS_CONFIG_SHARED.registerSection("arr", renderArr, { onLeave: reset, onReset: reset });
  window.NZB_VIEWS_SHARED.registerReset(reset);
  window.NZB_VIEWS_ARR = { mount, address };
})();
