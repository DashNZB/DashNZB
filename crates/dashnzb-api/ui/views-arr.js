// Connects a running Sonarr, Radarr or Prowlarr to DashNZB. The settings page and the last step of
// the setup wizard show the same form.
(function () {
  const APP = window.NZB_APP;
  const I18N = window.NZB_I18N;
  const { esc, uiField, uiCheck, textWithCode } = APP;

  const APPS = {
    sonarr: {
      name: "Sonarr",
      address: "http://192.168.1.10:8989",
      purpose: () => I18N.t("Let Sonarr download TV series with DashNZB and import them when they finish"),
    },
    radarr: {
      name: "Radarr",
      address: "http://192.168.1.10:7878",
      purpose: () => I18N.t("Let Radarr download movies with DashNZB and import them when they finish"),
    },
    prowlarr: {
      name: "Prowlarr",
      address: "http://192.168.1.10:9696",
      purpose: () => I18N.t("Search the Usenet indexers of Prowlarr in DashNZB"),
    },
  };
  const noLogins = () => Object.fromEntries(Object.keys(APPS).map((id) => [id, {}]));

  // Typed addresses and keys are kept here, never in the markup.
  let app = "sonarr";
  let logins = noLogins();
  let ownAddress = null;
  // What the program answered last: a preview of the changes, or the state after them.
  let report = null;
  let turnOff = new Set();
  // Only Prowlarr is also useful without DashNZB as its download client.
  let addClient = true;
  let addIndexers = new Set();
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
    logins = noLogins();
    ownAddress = null;
    addClient = true;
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
    const { name, address: example, purpose } = APPS[app];
    host.innerHTML = `<form id="arr-form" class="stack">
        <div class="segmented" role="group" aria-label="${esc(I18N.configLabel("arr"))}">
          ${Object.entries(APPS).map(([id, item]) => `<button type="button" class="seg-btn plain" id="arr-app-${id}" aria-pressed="${id === app}">${item.name}</button>`).join("")}
        </div>
        <p class="muted">${esc(purpose())}</p>
        <div class="grid-2">
          ${uiField({ id: "arr-url", label: I18N.t("Address of {app}", { app: name }), example, required: true, trim: true, autocomplete: "off" })}
          ${uiField({ id: "arr-key", type: "password", autocomplete: "new-password", label: I18N.t("API key of {app}", { app: name }), help: I18N.t("Shown in {app} under Settings, General", { app: name }), required: true })}
          ${uiField({ id: "arr-own", label: I18N.t("Address of {app}", { app: "DashNZB" }), help: I18N.t("The address at which {app} reaches DashNZB", { app: name }), required: true, trim: true, autocomplete: "off" })}
        </div>
        <div class="row"><button type="submit" class="secondary" id="arr-check" title="${esc(I18N.t("Lists the changes without saving anything"))}"></button></div>
        <div id="arr-out" class="stack" tabindex="-1" aria-live="polite"></div>
      </form>`;

    byId("arr-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      check();
    });
    for (const id of Object.keys(APPS)) {
      byId(`arr-app-${id}`).addEventListener("click", () => {
        if (busy === "connect" || app === id) return;
        choose(id);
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

  function choose(id) {
    forget();
    app = id;
    mount(place);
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
    if (report.folder?.state === "missing") {
      const input = byId("arr-local");
      input.value = logins[app].local_path || "";
      input.addEventListener("input", () => { logins[app].local_path = input.value; });
    }
    const onTick = (id, changed) => {
      const box = byId(id);
      box.addEventListener("change", () => {
        changed(box.checked);
        byId("arr-connect").disabled = !!busy || !hasChanges();
      });
    };
    const keepIn = (set, id) => (ticked) => (ticked ? set.add(id) : set.delete(id));
    for (const { id } of report.others) onTick(`arr-off-${id}`, keepIn(turnOff, id));
    for (const { id } of newIndexers()) onTick(`arr-idx-${id}`, keepIn(addIndexers, id));
    if (choosesClient()) {
      onTick("arr-client", (ticked) => {
        addClient = ticked;
        if (report.others.length) byId("arr-others").hidden = !ticked;
      });
    }
    byId("arr-connect")?.addEventListener("click", connect);
  }

  const newIndexers = () => (report.indexers?.problem ? [] : report.indexers?.found || []).filter((indexer) => indexer.state !== "added");
  const choosesClient = () => !!report.indexers && !report.connected && !report.client_problem;
  // Whether DashNZB is a download client of the program afterwards.
  const usesClient = () => report.connected || (!report.client_problem && (!report.indexers || addClient));

  function hasChanges() {
    const mapped = report.folder?.state === "elsewhere";
    return mapped || addIndexers.size > 0 || (usesClient() && (!report.connected || turnOff.size > 0));
  }

  function renderReport() {
    if (!report) return "";
    const { name } = APPS[report.app];
    const { folder, others, connected, indexers } = report;
    const canChange = connected
      ? folder?.state === "elsewhere" || others.length > 0 || newIndexers().length > 0
      : !report.client_problem || newIndexers().length > 0;
    let label = I18N.t("Connect {app}", { app: name });
    if (busy === "connect") label = I18N.t("Saving…");
    else if (connected) label = indexers ? I18N.t("Save Changes") : I18N.t("Save Changes in {app}", { app: name });
    return `${connected ? `<div class="banner ok"><span>${esc(I18N.t("{app} is connected to DashNZB", { app: name }))}</span></div>` : ""}
      ${indexers ? renderIndexers(name, indexers) + renderClient() : renderChanges()}
      ${folder ? renderFolder(name, folder) : ""}
      ${renderOthers(name, others)}
      ${canChange ? `<div class="row"><button type="button" class="primary" id="arr-connect" ${busy || !hasChanges() ? "disabled" : ""}>${esc(label)}</button></div>` : ""}`;
  }

  function clientChange() {
    const { client: name, category, client_exists } = report;
    const { name: program } = APPS[report.app];
    return client_exists
      ? I18N.t("Update the download client {name} in {app}", { name, app: program })
      : I18N.t("Add {name} to {app} as a download client with the category {category}", { name, app: program, category });
  }

  function categoryChange() {
    const { category, category_exists } = report;
    return category_exists ? [] : [I18N.t("Create the category {category} in DashNZB", { category })];
  }

  function renderChanges() {
    const { connected, folder } = report;
    const items = [...(connected ? [] : [clientChange()]), ...categoryChange()].map(esc);
    if (folder.state === "elsewhere") {
      items.push(textWithCode("Add the path mapping {remote} → {local} to {app}, so that it finds the downloads", { remote: folder.remote, local: folder.local }, { app: APPS[report.app].name }));
    }
    return items.length ? `<div class="stack">
          <strong>${esc(I18N.t("These changes will be made:"))}</strong>
          <ul class="wiz-mig-list">${items.map((item) => `<li>${item}</li>`).join("")}</ul>
        </div>` : "";
  }

  function renderGroup({ id, title, help = "", content, hidden = false }) {
    if (!content) return "";
    return `<div class="arr-group" id="${id}" role="group" aria-labelledby="${id}-h" ${hidden ? "hidden" : ""}>
        <div class="field-heading"><strong id="${id}-h">${esc(title)}</strong>${help ? `<button type="button" class="plain field-help" aria-label="${esc(`${I18N.t("Help")}: ${title}`)}" title="${esc(help)}"><span aria-hidden="true">i</span></button>` : ""}</div>
        ${content}
      </div>`;
  }

  function renderChoice(id, label, checked, notes = []) {
    return `<div>
          ${uiCheck({ id, label, checked, disabled: !!busy })}
          ${notes.length ? `<ul class="muted wiz-mig-list">${notes.map((note) => `<li>${esc(note)}</li>`).join("")}</ul>` : ""}
        </div>`;
  }

  const listNames = (names) => new Intl.ListFormat(I18N.locale(), { type: "conjunction" }).format(names);

  function renderIndexers(name, { problem, found }) {
    const added = found.filter((indexer) => indexer.state === "added").map((indexer) => indexer.name);
    const parts = [];
    if (added.length) {
      const text = esc(I18N.t("Indexers added to DashNZB: {names}", { names: listNames(added) }));
      parts.push(report.connected ? `<p class="muted">${text}</p>` : `<div class="banner ok"><span>${text}</span></div>`);
    }
    if (!found.length) parts.push(`<p class="muted">${esc(I18N.t("{app} has no Usenet indexers that are turned on", { app: name }))}</p>`);
    else if (problem) parts.push(`<div class="banner warn"><span>${esc(I18N.message(problem))}</span></div>`);
    const rows = (update) => newIndexers().filter(({ state }) => (state === "outdated") === update).map(({ id, name: indexer, state }) =>
      renderChoice(`arr-idx-${id}`, indexer, addIndexers.has(id), state === "name_taken" ? [I18N.t("DashNZB already has an indexer with this name")] : [])).join("");
    parts.push(renderGroup({
      id: "arr-update",
      title: I18N.t("Update indexers in DashNZB"),
      help: I18N.t("DashNZB has an old address or API key for these indexers"),
      content: rows(true),
    }), renderGroup({
      id: "arr-add",
      title: I18N.t("Add indexers to DashNZB"),
      help: I18N.t("These indexers work only while {app} is running", { app: name }),
      content: rows(false),
    }));
    return parts.join("");
  }

  function renderClient() {
    if (report.connected) return "";
    return renderGroup({
      id: "arr-own-client",
      title: I18N.t("Download client"),
      content: choosesClient()
        ? renderChoice("arr-client", I18N.t("Download with DashNZB from the search page of {app}", { app: APPS[report.app].name }), addClient, [clientChange(), ...categoryChange()])
        : `<div class="banner warn"><span>${esc(I18N.message(report.client_problem))}</span></div>`,
    });
  }

  function renderFolder(name, { state, path, local }) {
    const warning = (html) => `<div class="banner warn"><span>${html}</span></div>`;
    switch (state) {
      case "readable":
        return `<p class="muted">${textWithCode("{app} can import finished downloads from {path}", { path }, { app: name })}</p>`;
      case "wrong_mapping":
        return warning(textWithCode("{app} looks for {path} at {local} and does not find it there. Correct the path mapping in {app}.", { path, local }, { app: name }));
      case "closed":
        return warning(textWithCode("{app} is not allowed to read the downloads in {path}. Check the folder permissions.", { path }, { app: name }));
      case "unwritable":
        return warning(textWithCode("DashNZB cannot write to the folder {path}. Check the folder permissions.", { path }));
      case "missing":
        return `${warning(textWithCode("{app} cannot find the folder {path}, so it cannot import downloads", { path }, { app: name }))}
          <div class="grid-2">${uiField({
            id: "arr-local",
            label: I18N.t("Path of this folder in {app}", { app: name }),
            help: I18N.t("If {app} runs in a container, the container also needs access to this folder.", { app: name }),
            example: "/downloads",
            autocomplete: "off",
            disabled: !!busy,
          })}</div>
          <div class="row"><button type="submit" class="secondary" id="arr-check-folder" ${busy ? "disabled" : ""}>${esc(I18N.t("Check Folder"))}</button></div>`;
      default:
        return "";
    }
  }

  function renderOthers(name, others) {
    const rows = others.map(({ id, name: client, waiting, indexers }) => {
      const notes = [];
      if (waiting) notes.push(I18N.t("Downloads that will then not be imported: {count}", { count: waiting }));
      if (indexers.length) notes.push(I18N.t("Indexers that will then not download: {names}", { names: listNames(indexers) }));
      return renderChoice(`arr-off-${id}`, I18N.t("Turn off {name}", { name: client }), turnOff.has(id), notes);
    });
    return renderGroup({
      id: "arr-others",
      title: I18N.t("Other download clients in {app}", { app: name }),
      help: I18N.t("{app} can send downloads to any client that is turned on", { app: name }),
      content: rows.join(""),
      hidden: !usesClient(),
    });
  }

  async function check() {
    if (busy) return;
    const focused = document.activeElement?.id;
    const res = await send("check", "arr_check");
    if (!res) return;
    if (res.ok) {
      show(res.data);
      addIndexers = new Set(newIndexers().filter(({ state }) => state !== "name_taken").map(({ id }) => id));
    } else {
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
    const changes = { turn_off: usesClient() ? [...turnOff].join(",") : "" };
    if (report.indexers) {
      changes.indexers = [...addIndexers].join(",");
      changes.add_client = usesClient() ? "1" : "0";
    } else {
      // Only the mapping that the user has seen.
      changes.add_mapping = report.folder.state === "elsewhere" ? "1" : "0";
    }
    const res = await send("connect", "arr_connect", changes);
    if (!res) return;
    // The category or indexers may be new, even if a later change failed.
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
    const ready = !connected && (!folder || ["readable", "elsewhere"].includes(folder.state));
    turnOff = new Set(others.filter((c) => ready && !c.waiting && !c.indexers.length).map((c) => c.id));
    addIndexers = new Set();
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

  // Opens the settings page for this program.
  function open(id) {
    return APP.navigate("config", "arr", true, () => {
      if (!place) return;
      choose(id);
      byId("arr-url").focus();
    });
  }

  window.NZB_VIEWS_CONFIG_SHARED.registerSection("arr", renderArr, { onLeave: reset, onReset: reset });
  window.NZB_VIEWS_SHARED.registerReset(reset);
  window.NZB_VIEWS_ARR = { mount, open };
})();
