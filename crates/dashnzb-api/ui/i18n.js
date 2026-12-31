(function () {
  const EN = {
    perfTitle: "Performance",
    perfCompare: "Compare performance",
    perfWall: "From last valid article to completion",
    perfPercent: "Last 1%",
    perfLast16: "Last 16 articles",
    perfLatency: "Article latency",
    perfSlowest: "Slowest article",
    perfHedges: "Hedged requests won / sent",
    perfWire: "Data received by hedged requests",
    perfFirstWin: "First winning copy latency",
    perfDisk: "Disk write P95",
    perfDrain: "Waiting for Direct Unpack to finish",
    perfReread: "PAR2 reread",
    perfDbCommit: "Database commit",
    perfDirectUnpack: "Direct Unpack",
    perfPar2Download: "PAR2 download",
    perfPar2Verify: "PAR2 verification",
    perfPar2Repair: "PAR2 repair",
    perfNote: "Stages may overlap. Tail and latency metrics cover the final download session.",
    appTitle: "DashNZB",
    skipToContent: "Skip to main content",
    appearance: "Appearance",
    appearanceTitle: "Appearance — this browser",
    appearanceScopeBrowser: "Pick a design for this browser only. Each design has its own light and dark palette.",
    appearanceScopeServer: "Default design and colour mode for every browser that has not picked its own.",
    appearanceBrowserOverride: "This browser uses {name}; the server default is {server}.",
    appearanceBrowserPinned: "This browser is pinned to {name} and will not follow later changes to the server default.",
    useServerDefault: "Use server default",
    followServerTheme: "Server default ({name})",
    designTheme: "Design theme",
    colorMode: "Colour mode",
    modeAuto: "Auto",
    modeLight: "Light",
    modeDark: "Dark",
    toggleMode: "Switch to {mode} mode",
    themeServerDefault: "Server default",
    themeThisBrowser: "This browser",
    themeSaved: "Default design set to {name}.",
    modeSaved: "Default colour mode set to {mode}.",
    layoutSidebar: "Sidebar",
    layoutRail: "Nav rail",
    layoutTopnav: "Top bar",
    done: "Done",
    navQueue: "Queue",
    navAdd: "Add NZB",
    navHistory: "History",
    navSearch: "Search",
    navConfig: "Config",
    navStatus: "Status",
    navWizard: "Setup Wizard",
    authRequiredTitle: "Authentication Required",
    authInvalidTitle: "Invalid Credentials",
    authNetworkTitle: "Connection Error",
    authForbiddenTitle: "Restricted Key Scope",
    authHint: "Enter an Admin API key (full queue, history, config), an Add-Only NZB key (can only submit NZBs), or sign in with web username/password if configured.",
    authSaveKey: "Sign In with Key",
    authSwitchId: "Switch Identity",
    authLogout: "Sign Out",
    statusPaused: "Paused",
    statusIdle: "Idle",
    statusDownloading: "Downloading",
    statusPostProcessing: "Post-Processing",
    ppIdle: "PP enabled · idle",
    ppBusy: "{running} running · {waiting} waiting",
    ppPaused: "Paused · {waiting} waiting",
    ppPausedReason: "Post-processing is paused",
    etaUnknown: "Unknown",
    transferRemaining: "Remaining",
    downloadEta: "ETA",
    networkSpeed: "Speed",
    downloadSpeed: "Speed {speed}",
    directUnpackProgress: "Direct Unpack {progress}",
    abortPostProc: "Abort",
    abortPostProcTitle: "Stop post-processing and mark this job Failed. Files already published are kept.",
    abortPostProcSent: "Abort requested",
    downloadedSize: "Downloaded {size}",
    downloadProgress: "{pct}% · {done} / {total}",
    unknownSize: "Unknown size",
    queueCount: "Showing {shown} of {total} jobs",
    filteredQueueCount: "{matched} of {total} jobs match",
    nzbSize: "NZB size {size}",
    jobCount: "{n} jobs",
    historyCount: "{n} entries",
    historyPageCount: "{shown} of {total} entries",
    filteredHistoryCount: "{matched} of {total} entries match",
    metricStatus: "Status",
    freeSpace: "Free space",
    quota: "Quota",
    quotaLeft: "{left} left",
    quotaExhausted: "Used up",
    postProcessing: "Post-processing",
    limitShort: "limit {limit}",
    pausedBecause: "Paused: {reason}",
    syncFailed: "Sync failed",
    account: "Account",
    identityAdminKey: "Signed in with the admin API key",
    identityNzbKey: "Add-only NZB key",
    identitySession: "Signed in as {user}",
    configLocked: "config locked",
    pauseDownloads: "Pause",
    resumeDownloads: "Resume",
    cancelTimer: "Cancel automatic resume",
    pausePp: "Pause post-processing",
    resumePp: "Resume post-processing",
    scanWatch: "Scan watch folder now",
    pollRss: "Poll RSS feeds now",
    more: "More",
    setLimit: "Set",
    reorderQueue: "Reorder queue",
    filterByCategory: "Filter by category",
    allCategories: "All categories",
    categoryFilterOn: "Showing category: {cat}",
    reorderHeading: "Reorder the queue by",
    sortNameAsc: "Name, A → Z",
    sortNameDesc: "Name, Z → A",
    sortSizeAsc: "Size, smallest first",
    sortSizeDesc: "Size, largest first",
    sortAgeAsc: "Post age, oldest first",
    sortAgeDesc: "Post age, newest first",
    sortPriority: "Priority, highest first",
    sortCategory: "Category, A → Z",
    editJob: "Edit",
    showFiles: "Files",
    moveTop: "Move to top",
    moveUp: "Move up",
    moveDown: "Move down",
    moveBottom: "Move to bottom",
    showDetails: "Show details",
    hideDetails: "Hide details",
    retryWithOptions: "Retry with password or NZB",
    archive: "Archive",
    unarchive: "Unarchive",
    cleanUp: "Clean up",
    searchNoIndexerTitle: "No indexer yet",
    searchNoIndexerBody: "Search asks your Newznab indexers for NZBs. Add one under Config → Indexers and the search box appears here.",
    searchNoIndexerCta: "Add an indexer",
    dropNzbTitle: "Drop NZB files to add them to the queue",
    dropNzbHint: "Other files are ignored.",
    dropAdded: "Added {n} NZB file(s) to the queue.",
    dropPartial: "Added {ok} of {n} NZB file(s); {failed} rejected.",
    dropFailed: "No NZB was added: {error}",
    fileSkip: "Skip",
    queueMerge: "Merge jobs",
    queueSplit: "Split out selected files",
    reshapeConfirm: "Replace the selection with new paused jobs? Only unstarted, paused jobs with matching settings and independent media or documents are supported.",
    reshapeConflict: "Check your selection. Pause jobs before they start, match settings and select independent media or documents only. Passwords, archives and PAR2 are not supported.",
    fileSkipSelected: "Skip selected",
    fileSkipHint: "Remove this file from the job: it will not be downloaded, and any part already fetched is discarded.",
    fileSkipConfirmTitle: "Skip {n} file(s)?",
    fileSkipConfirmBody: "They are removed from this job and will not be downloaded. Parts already fetched are discarded. The rest of the job keeps downloading.",
    retryAllFailed: "Retry all failed",
    deletePageEntries: "Delete the {n} entries on this page",
    deleteAllFailed: "Delete all failed",
    deleteAllCompleted: "Delete all completed",
    notMeasured: "Not measured yet",
    refreshNow: "Refresh",
    lastUpdated: "Updated",
    loading: "Loading...",
    retry: "Retry",
    cancel: "Cancel",
    confirm: "Confirm",
    save: "Save",
    delete: "Delete",
    close: "Close",
    stageLabels: {
      Grabbing: "Grabbing NZB",
      Fetching: "Fetching PAR2",
      Queued: "Queued",
      Paused: "Paused",
      Downloading: "Downloading",
      UnpackingLocal: "Unpacking local volumes",
      Idle: "Idle",
      PostProcessing: "Post-processing",
      WaitingPP: "Waiting for post-processing",
      Verifying: "Verifying",
      Repairing: "Repairing",
      Extracting: "Extracting",
      Unpacking: "Extracting",
      Moving: "Publishing files",
      Running: "Running Script",
      RunningScript: "Running Script",
      Completed: "Completed",
      Failed: "Failed",
    },
    configNav: {
      general: "General",
      preferences: "Interface Preferences",
      folders: "Folders",
      server: "Servers",
      categories: "Categories",
      switches: "Switches",
      sorting: "Sorting",
      notify: "Notifications",
      scheduling: "Schedules",
      rss: "RSS",
      nzbsearch: "Indexers",
      arr: "App Connections",
      proxy: "Proxy",
      special: "Special",
    },
  };

  const languages = [
    ["en", "English"],
    ["zh", "简体中文"],
    ["zh-TW", "繁體中文"],
    ["ja", "日本語"],
    ["ko", "한국어"],
    ["ru", "Русский"],
    ["es", "Español"],
    ["de", "Deutsch"],
    ["fr", "Français"],
    ["nl", "Nederlands"],
    ["pt", "Português"],
    ["it", "Italiano"],
    ["th", "ไทย"],
  ];
  const locales = { en: "en-US", zh: "zh-CN", "zh-TW": "zh-TW", ja: "ja-JP", ko: "ko-KR", ru: "ru-RU", es: "es-ES", de: "de-DE", fr: "fr-FR", nl: "nl-NL", pt: "pt-BR", it: "it-IT", th: "th-TH" };

  function normalize(value) {
    const tag = String(value || "").trim().replaceAll("_", "-").toLowerCase();
    if (/^zh-(hant|tw|hk|mo)(-|$)/.test(tag)) return "zh-TW";
    const code = tag.split("-")[0];
    return Object.hasOwn(locales, code) ? code : "en";
  }

  // Catalogs are served per language (window.NZB_LOCALE_URLS maps code -> versioned URL) and
  // register themselves on window.NZB_LOCALES. English is the source language: no catalog.
  window.NZB_LOCALES = window.NZB_LOCALES || {};
  const loaderScript = document.currentScript;
  const nonce = (loaderScript && loaderScript.nonce) || "";
  const pending = {};
  const etaFormats = new Map();

  function etaCycle() {
    const format = window.NZB_PREFS?.get().etaFormat;
    return format === "clock12" ? "h12" : format === "clock24" ? "h23" : null;
  }
  const isLoaded = (lang) => lang === "en" || Boolean(window.NZB_LOCALES[lang]);

  // Resolves true once the catalog for `lang` is available (loads it on demand).
  function load(lang) {
    lang = normalize(lang);
    if (isLoaded(lang)) return Promise.resolve(true);
    const url = window.NZB_LOCALE_URLS && window.NZB_LOCALE_URLS[lang];
    if (!url || typeof document.createElement !== "function") return Promise.resolve(false);
    if (!pending[lang]) {
      pending[lang] = new Promise((resolve) => {
        const el = document.createElement("script");
        el.nonce = nonce;
        el.src = url;
        el.onload = () => resolve(isLoaded(lang));
        el.onerror = () => {
          delete pending[lang];
          el.remove();
          resolve(false);
        };
        document.head.appendChild(el);
      });
    }
    return pending[lang];
  }

  // The server renders its own language's catalog in <head>. When this browser prefers another
  // language, pull that catalog in synchronously so the first render is already translated.
  (function preloadPreferredLanguage() {
    if (!nonce || document.readyState !== "loading" || typeof document.write !== "function") return;
    let stored = "";
    try {
      stored = (JSON.parse(localStorage.getItem("dashnzb_ui_prefs_v2") || "null") || {}).lang || "";
    } catch (_) {}
    const lang = normalize(stored || document.documentElement.lang);
    const url = window.NZB_LOCALE_URLS && window.NZB_LOCALE_URLS[lang];
    if (!isLoaded(lang) && url) document.write(`<script nonce="${nonce}" src="${url}"><\/script>`);
  })();

  // Only translate UI strings. Keep server values, user data and API tokens intact.
  function translate(source, lang) {
    const catalog = window.NZB_LOCALES?.[lang];
    return catalog && Object.hasOwn(catalog, source) ? catalog[source] : source;
  }

  // Server messages that carry values, written as the server writes them. Each one is a
  // catalog key. The values in NESTED_MESSAGES hold a server message that is translated in
  // turn. Every other value, such as a server or file name, is shown as sent.
  const SERVER_TEMPLATES = [
    // Why downloads are paused
    "Provider '{server}': {reason} (manual resume required)",
    "Temporarily paused (auto-retry once) - provider '{server}': {reason}",
    "Temporarily paused (auto-retry) - provider '{server}': {reason}",
    "Waiting for provider '{server}' (auto-retry): {reason}",
    "Provider '{server}' authentication failed: {reason}",
    "Required server '{server}' failed: {reason}",
    "Schedule {name}",
    "Global download quota ({bytes} bytes) reached",
    // Why a job failed or stopped
    "Download failed - {reason}",
    "Download failed - Not on your server(s): incomplete file(s) not covered by PAR2: {files}",
    "Download failed - Provider '{server}' temporarily unavailable after repeated retries: {reason}",
    "Download disk full: {error}",
    "Destination disk full: {error}",
    "Recursive unpack depth {depth} failed, archive requires a password",
    "Unpacking failed: decryption or integrity check failed (tried password sources: {sources})",
    "Recursive unpack depth {depth} failed: decryption or integrity check failed (tried password sources: {sources})",
    "Unpack failed: {error}",
    "Recursive unpack depth {depth} failed: {error}",
    "Post-processing script '{script}' failed with exit code {code}",
    "Duplicate ignored: {reason}",
    "Duplicate rejected: {reason}",
    "Smart duplicate match ({key}) in queue",
    "Smart duplicate match ({key}) in history",
    "Rejected by pre-queue script '{script}'",
    "Marked failed by pre-queue script '{script}'",
    "Empty NZB file {file}",
    "URL Fetching failed; {reason}",
    // Warnings
    "Download paused for '{job}': {reason}",
    "Duplicate NZB ignored: {name}",
    "Duplicate NZB paused: {name}",
    "Duplicate NZB rejected: {name}",
    "Incomplete NZB file '{file}' salvaged: {detail}",
    "API access denied for {ip} (HTTP {code})",
    "DashNZB {version} is available",
    "Scheduled automatic backup failed (retrying in {seconds}s): {error}",
    "Optional provider '{server}' authentication service temporarily unavailable: {reason}",
    "Optional provider '{server}' temporarily skipped: {reason}",
    "Provider '{server}' rejected pipelining; suspended until reconfigured",
    // Server connection tests and errors
    "Connected to {host}:{port} (TLS) in {ms} ms",
    "Connected to {host}:{port} (Plain) in {ms} ms",
    "Connection to {host}:{port} timed out after {seconds}s",
    "Corrupt article payload: {detail}",
    "Authentication failed: {detail}",
    "Connection/IP limit reached: {detail}",
    "Authentication service temporarily unavailable: {detail}",
    "Server quota or limit exceeded: {detail}",
    "Service temporarily unavailable: {detail}",
    "TLS/Certificate error: {error}",
    "Proxy error: {error}",
    "Connection refused or unreachable: {error}",
    "NNTP protocol error: {error}",
    "Failed connecting to {host}:{port}: {error}",
    "DNS resolve failed for {host}:{port}: {error}",
    "TLS handshake failed: {error}",
    // Errors from settings, backups, sign-in and uploads
    "Too many failed login attempts; retry after {seconds}s",
    "Could not stage the uploaded configuration: {error}",
    "INI payload exceeds maximum size of {bytes} bytes",
    "File upload exceeds maximum size of {bytes} bytes",
    "Invalid NZB file '{file}': {error}",
    "Invalid NZB file '{file}'",
    "Parse error: {error}",
    "I/O error: {error}",
    "Disk full: {error}",
    "Storage error: {error}",
    "Database error: {error}",
    "Saved notification channel '{name}' not found",
    "RSS feed '{name}' not found",
    // Importing from a running SABnzbd or NZBGet
    "Enter the address of {app}",
    "Invalid address. Example: http://192.168.1.10:{port}",
    "Refusing to send API credentials over insecure HTTP to remote host '{host}'; use HTTPS",
    "{origin} redirects to {target}. Enter that address instead",
    "{app} was not found at {origin}",
    "The certificate of {origin} is not trusted",
    "No answer from {origin}. Check the address and that {app} is running",
    "{app} answered with HTTP status {status}",
    "Cannot read the answer of {app}",
    "Server '{name}' is turned off until you enter its password",
    "History import stopped early: {reason}",
    "Only the newest {count} jobs were imported",
    // Connecting Sonarr, Radarr or Prowlarr
    "Enter the API key of {app}",
    "{app} rejected the API key",
    "{app} cannot reach DashNZB at {address}",
    "{app} did not accept DashNZB: {reason}",
    "{app} did not accept the path mapping: {reason}",
    "{app} did not turn off {name}: {reason}",
    "Add {host} to Allowed hosts, then check again",
    "Could not save settings: {error}",
    // Post-processing steps: checking and repairing
    "Integrity error: {error}",
    "Archive error: {error}",
    "PAR2 error: {error}",
    "Security boundary violation: {error}",
    "SFV verification failed: {error}",
    "SFV target missing: {file}",
    "SFV CRC mismatch for '{file}': expected {expected}, got {actual}",
    "Invalid SFV target path: {path}",
    "Invalid SFV CRC line: {line}",
    "SFV verified {count} file(s)",
    "Skipped {count} incomplete SFV file(s)",
    "Nested {step}",
    "PAR2 set {set}: {valid}/{total} slices valid (reread={bytes}B)",
    "PAR2 re-verify after RAR recovery ({set}): {valid}/{total} slices valid",
    "PAR2 reconstructed/realigned {files} (0 recovery slices needed, repair_read={read}B, total_reread={total}B)",
    "Reconstructed/realigned {files} (0 recovery slices needed, repair_read={read}B, total_reread={total}B)",
    "PAR2 repaired {count} slice(s) in-place={inplace} across {files} (repair_read={read}B, total_reread={total}B)",
    "Repaired {count} slice(s) in-place={inplace} across {files} (repair_read={read}B, total_reread={total}B)",
    "PAR2 set {set}: skipped {count} missing/damaged ignored file(s) ({files}) via quick_check_ext_ignore; renaming/realigning intact non-ignored files",
    "PAR2 set {set}: skipped {count} missing/damaged ignored file(s) ({files}) via quick_check_ext_ignore; all non-ignored files intact, skipping repair",
    "PAR2 set {set}: disambiguated colliding target(s): {files}",
    "PAR2 repair failed for set {set}: need {needed} blocks, only {available} available",
    "PAR2 repair exceeded time limit ({seconds} s) for set {set}",
    "PAR2 verification failed for set {set}: unrepresentable filename(s): {files}",
    "{reason}; continuing due to keep_broken_archives",
    "Recovered {count} damaged slices from original article ({bytes} bytes), file MD5 verified",
    "PAR2 recovery fetch: {parts} ({count} usable recovery block(s) added)",
    "PAR2 missing-index bootstrap: {parts}",
    "{count} complete volume(s)",
    "{count} partial volume(s) on disk",
    "{count} failed volume(s)",
    "PAR2 load failed: {error}",
    "PAR2 detection task failed: {error}",
    "Not enough recovery slices: need {needed}, have {available}",
    "Insufficient recovery blocks ({available} < {needed})",
    "{task} worker panicked: {detail}",
    "{file} ({missing}/{total} segments missing)",
    "{file} (incomplete assembly / missing NZB segment)",
    "{file} (missing from work directory)",
    "(+{count} more)",
    "Removed damaged duplicate '{file}' (verified copy of PAR2-covered '{original}')",
    "Removed damaged duplicate '{file}' (verified copy of intact '{original}')",
    "Removed damaged duplicate '{file}' (incomplete assembly / missing NZB segment; verified base '{original}')",
    "Replaced damaged '{file}' with verified intact duplicate '{copy}'",
    "Replaced damaged '{file}' (incomplete assembly / missing NZB segment) with verified intact duplicate '{copy}'",
    // Post-processing steps: unpacking and moving files
    "Unpacked {archive}: {count} file(s) (pw_source={source})",
    "Recursive unpack depth {depth}: {count} file(s)",
    "Renamed {count} colliding archive member(s)",
    "Unpack partial (keep_broken): {reason}; retained {count} file(s) ({broken} marked broken)",
    "Recursive unpack depth {depth} partial (keep_broken): {reason}; retained {count} file(s) ({broken} marked broken)",
    "Recursive unpack depth {depth} corrupt (keep_broken): {error}",
    "Extracted file disappeared during unpack: {file}",
    "Direct Unpack completed ({count} file(s) extracted)",
    "Direct Unpack completed ({count} file(s) extracted; reused after {renamed} zero-copy PAR2 rename(s))",
    "Direct Unpack reused for {archive}: {count} file(s)",
    "Direct Unpack reused for {archive}: {count} file(s) (after {renamed} zero-copy PAR2 rename(s))",
    "Fell back from Direct Unpack to full extraction ({reason})",
    "Direct Unpack: completed ({count} {noun})",
    "Direct Unpack: aborted on {file} ({reason}), falling back to post-processing",
    "Direct Unpack: aborted ({reason}), falling back to post-processing",
    "Joined {parts} parts into {count} files",
    "Removed {removed} file(s), retained {retained}, errors {errors}",
    "Unwanted extension detected in final files: {files}",
    "Partial/broken output retained (keep_broken_archives): {reasons}",
    "{reason} (published to {folder})",
    "Published {count} file(s) to {folder}",
    "Published to {folder}",
    "Skipped {count} existing file(s)",
    "Skipped symlink escaping root boundary: {file}",
    "Script '{script}' exited with code {code}",
    "Running script: {script}",
    "Failed to run script: {error}",
    "Extracted file disappeared from unpack staging before publish: {file}",
    "Staged candidate file disappeared before publish: {file}",
    "Publish staging lost file(s) before cleanup ({kept} retained vs {expected} expected)",
    "Published file count ({count}) fell short of staged files ({expected}); aborting before source cleanup",
    "Refusing to stage output path escaping publish staging: {file}",
    "Refusing to stage invalid output path: {file}",
    // Post-processing steps: downloading
    "Downloaded {size} in {seconds}s ({speed} MB/s) — {detail}",
    "{ok}/{total} segments ok",
    "{ok}/{total} segments ok, {missing} missing across {count} file(s)",
    "Servers: {servers}",
    "{server} ({ok} ok, {missing} missing, {failed} err)",
    "Incomplete files: {files}",
    "{file} ({missing}/{total} missing)",
    // Download and storage problems
    "Segment {number} of '{file}' failed integrity check: {error}",
    "Segment {number} of '{file}' download error: {error}",
    "File '{file}' failed assembly verification: {error}",
    "File '{file}' verification failed without matching PAR2: {reason}",
    "Storage I/O error writing '{file}': {error}",
    "Download stream left {count} segment(s) unfinished; retrying",
    "Pre-check advisory: availability below threshold ({missing}/{checked} missing); continuing because automatic abort is disabled",
    "PAR2 recovery fetch error on '{server}': {error}",
    "Deferred provider wait expired for {server}; retrying queued job(s)",
    "Provider '{server}' skipped during authentication cooldown: {reason}",
    "Server '{server}' expired on {date}",
    "Server '{server}' expires in {days} day(s) ({date})",
    "{folder}: {bytes} bytes available, minimum {minimum}",
    "{folder}: unable to check available disk space",
    // Problems with archives
    "Incomplete multi-volume {format} set: missing volume(s) between {first} and {last} (expected {expected})",
    "Incomplete multi-volume {format} stream: missing volume(s) between {first} and {last} (expected {expected})",
    "Incomplete multi-volume {format} stream: missing volume(s) between order {first} and {last} (expected {expected})",
    "Incomplete multi-volume {format} set: missing volume(s) between '{first}' and '{last}'",
    "Out-of-order multi-volume {format} set: got volume {number} after {previous} (expected {expected})",
    "Out-of-order multi-volume {format} stream: got volume {number} after {previous} (expected {expected})",
    "Out-of-order multi-volume {format} stream: got volume order {number} after {previous} (expected {expected})",
    "Out-of-order multi-volume {format} set: '{file}' arrived after '{previous}'",
    "Missing first volume for '{file}'",
    "Incomplete multi-volume RAR set: missing continuation for '{file}'",
    "Incomplete multi-volume RAR file '{file}': missing trailing volume",
    "Truncated RAR volume chunk on '{file}'",
    "Truncated RAR5 compressed volume chunk on '{file}'",
    "Truncated RAR4 compressed volume chunk on '{file}'",
    "Truncated RAR volume chunk on disk: '{file}'",
    "Direct Unpack failed to create output file: {error}",
    "Corrupt volume header: {error}",
    "RAR unpacked length mismatch: expected {expected}, got {actual}",
    "RAR5 decompressed length mismatch: expected {expected}, got {actual}",
    "RAR CRC32 mismatch: expected {expected}, got {actual}",
    "Failed opening RAR volume '{file}': {error}",
    "Read error on RAR volume '{file}': {error}",
    "Unrecognized archive: {file}",
    "TAR read error: {error}",
    "TAR extract error: {error}",
    "ZIP open error: {error}",
    "ZIP entry error: {error}",
    "ZIP extract IO error: {error}",
    "Truncated ZIP entry header/body: {error}",
    "Truncated encrypted ZIP archive body: {error}",
    "Truncated split ZIP volume: {error}",
    "ZIP unsupported compression method: {method}",
    "ZIP unsupported archive feature: {detail}",
    "7z unsupported compression method: {method}",
    "7z unsupported feature: {detail}",
    "7z archive is truncated: {error}",
    "7z archive tail is incomplete/truncated: header ends at byte {end}, but only {bytes} bytes are available across {count} volume(s)",
    "7z entry '{file}' truncated/size mismatch: extracted {bytes} bytes, expected {expected}",
    "Archive volume '{file}' ended early at offset {offset} (expected {expected} bytes)",
    "ZIP archive '{file}' is missing volume {number}",
    "ZIP archive '{file}' has duplicate volume {number}",
    "Split ZIP archive '{file}' is missing volume .z{number}",
    "Split ZIP archive '{file}' has duplicate volume .z{number}",
    "Archive member '{file}' attempts path traversal outside extraction root",
    "Skipped invalid recovery volume {file}: {error}",
    "Skipped inconsistent recovery volume {file} (metadata mismatch)",
    "Cannot reconstruct {missing} missing/damaged volume(s) for {archive}: only {count} valid .rev volume(s) available",
    "Repaired damaged volume {file} via {format} .rev",
    "Repaired {count} sector(s) in {file} via {format}",
    "Reconstructed missing volume {file} via {format} .rev",
    // Queue, history and retry
    "Post-processing retry task failed: {error}",
    "Refused to delete protected root/category/admin directory '{folder}'",
    "Refused to recursively delete shared or non-job-specific directory '{folder}'",
    "Refused to delete working directory '{folder}' because another job or history record still references it",
    "Failed to delete '{folder}': {error}",
    "Failed to remove working directory '{folder}': {error}",
    // Folders without a job
    "Deleted orphan folder '{folder}'",
    "Re-queued orphan folder '{folder}'",
    // Problems with NZB files
    "NZB exceeds maximum allowed size ({bytes} bytes)",
    "Decompressed NZB exceeds maximum allowed size ({bytes} bytes)",
    "XML parse error: {error}",
    "XML parse error salvaged: {error}",
    "Invalid UTF-8 byte sequence in NZB: {error}",
    "Skipping empty file entry with no valid segments: {file}",
    "Duplicate segment number {number} in '{file}'; keeping first",
    "Corrupt gzip container '{file}': {error}",
    "Corrupt bzip2 container '{file}': {error}",
    "Corrupt ZIP container '{file}': {error}",
    "Corrupt 7z container '{file}': {error}",
    "ZIP container '{file}' contains no .nzb files",
    "7z container '{file}' contains no .nzb files",
    "RAR container '{file}' contains no .nzb files",
    // RSS feeds and indexers
    "Skipped RSS fetch: indexer '{indexer}' API limit reached ({used}/{limit} in {hours}h; retry after {seconds}s)",
    "RSS feed '{name}' URL '{url}' failed: {error}",
    "RSS item '{name}' fetch failed: {error}",
    "API call limit reached ({used}/{limit} in {hours}h); retry after {seconds}s",
    "Indexer API error (code {code}): {detail}",
    "Indexer API error (code {code})",
    "Indexer API error: {detail}",
    // Tests
    "Scheduled program exited with code {code}",
    // Settings values
    "Config error: {error}",
    "Invalid {setting}",
    "Invalid {setting} value",
    "Invalid {setting}; keeping existing value",
    "Invalid {setting} value; keeping existing setting",
    "RSS check interval ({minutes} min) is below the recommended minimum of {minimum} minutes; existing setting preserved.",
    // Proxy addresses
    "Invalid proxy URL for '{setting}': {error}",
    "Unsupported SOCKS proxy scheme '{scheme}' for NNTP (expected socks5:// or socks5h://)",
    "Unsupported proxy scheme '{scheme}' (expected http:// or https://)",
    // Indexer settings
    "Indexer '{name}' was modified concurrently (expected revision {expected}, current {current})",
    "Indexer '{name}' was modified concurrently (expected credential_version {expected}, current {current})",
    "Indexer '{name}' no longer exists (expected revision {expected})",
    "Indexer '{name}' no longer exists (expected credential_version {expected})",
    "No stored secret found for query parameter '{name}'; enter the full URL",
    "Unable to restore masked secret for URL on line {number}; enter the full URL",
    "Invalid indexer URL: {error}",
    "Indexer base URL must not contain embedded credential query parameter '{name}'; use the API key field instead",
    "API limit window must be between 1 and {hours} hours",
    // Folder browser
    "Directory '{folder}' does not exist",
    "Path '{folder}' does not exist",
    "Parent directory '{folder}' does not exist",
    "Cannot read '{folder}': {error}",
    "Path '{folder}' is outside allowed root directories",
    // Sign-in, access and uploads
    "Internal server error during {operation}",
    "Invalid pause duration '{value}' (use positive minutes or suffix s/m/h, e.g. 15, 30s, 2h)",
    "Invalid speedlimit value '{value}'",
    "Failed creating upload temp directory: {error}",
    "Failed creating upload temp file: {error}",
    "Failed writing upload temp file: {error}",
    "Failed flushing upload temp file: {error}",
    "Failed rewinding upload temp file: {error}",
    "Failed reading upload temp file: {error}",
    "Multipart upload error: {error}",
    "Invalid NZB file {file}",
    "Invalid NZB file {file}, skipping ({reason})",
    // Fetching from a link
    "Failed creating HTTP client: {error}",
    "Unsupported URL scheme for {url}; expected http:// or https://",
    "Unsupported URL scheme '{scheme}'; expected http or https",
    "Invalid HTTP URL {url}: {error}",
    "Failed reading NZB body from {url}: {error}",
    "HTTP request failed for {url}: {error}",
    "URL fetch rejected ({reason}) from {url}",
    "URL fetch rejected with HTTP {status} from {url}",
    "HTTP {status} from {url}",
    "Rate limited; retry after {seconds}s ({reason})",
    "Rate limited; retry after {seconds}s (HTTP 429) from {url}",
    "URL fetch failed after {count} attempts: {error}",
    "URL response from {url} exceeds maximum allowed size ({bytes} bytes)",
    "Redirect limit exceeded (max {count} hops)",
    // Connecting through a proxy or TLS
    "Cannot connect to {kind} proxy {host}:{port}: {error}",
    "No matching IP addresses for {host}:{port} ({version})",
    "Cannot bind outgoing NNTP IP: {error}",
    "SOCKS5 authentication rejected (status {status})",
    "SOCKS5 CONNECT failed with reply code 0x{code}",
    "HTTP CONNECT temporarily unavailable: {error}",
    "HTTP CONNECT rejected: {error}",
    "HTTPS proxy TLS handshake failed: {error}",
    "Invalid TLS server name: {name}",
    "No supported TLS cipher suites matched ssl_ciphers='{value}'",
    "Invalid custom CA PEM: {error}",
    "Failed adding custom CA: {error}",
    "Server '{name}' suspended after rejecting pipelining",
    // Backups and restored settings
    "Backup is missing required DashNZB table(s): {tables}",
    "Backup table `{table}` is missing required column(s): {columns}",
    "{context} failed SQLite integrity check: {detail}",
    "Backup contains corrupt NZB payload for job {job}: {error}",
    "Backup file not found: {file}",
    "Automatic backup file '{file}' not found",
    "Unsupported state schema version {version} (maximum {maximum}); use a compatible DashNZB version",
    "Config backup failed: {error}",
    "Indexer '{name}' {reason} since its API key was saved; bound API key cleared — please re-enter it",
    "Missing local secret reference for indexer '{name}'; API key cleared — please re-enter it",
    "Missing local secret reference for RSS feed '{name}'; affected URL cleared — please re-enter it",
    // Settings that cannot be imported
    "{setting} not imported. {reason}.",
    "Failed to parse INI: {error}",
    "NZBGet reported {status}",
    "Server '{name}' missing host; disabled",
    "Sorter '{name}' missing sort_string; skipped",
    "Sorter '{name}' has invalid min_size '{value}'; defaulting to 0",
    "RSS feed '{name}' missing URI; skipped",
    "Unrecognized schedule entry: '{value}'",
    "Skipped invalid Feed{id}",
    "Skipped duplicate Feed{id}",
    "Feed{id} disabled: unsupported filter",
    "Feed{id} does not verify TLS certificates",
    "Feed{id} disabled: review skipped extensions",
    "Skipped unsafe or unsupported Task{id}",
    "Skipped invalid Server{id}",
    "Skipped extensions for {item}",
    "Server{id} uses reduced TLS verification",
    "Skipped invalid Category{id}",
    "Skipped unresolved Category{id} directory",
    "Unresolved or non-absolute {setting} skipped",
    "Skipped queue item '{name}' ({id}): no valid .nzb or .nzb.gz found in legacy incomplete directory",
    // Sending notifications
    "Notification script '{script}' exited with code {code}",
    "{service} returned HTTP {status}",
    "chat_id {id}: {error}",
    "{service} URL missing host",
    "Invalid Apprise URL: {error}",
    "Unsupported Apprise URL scheme '{scheme}'",
    "Desktop notifier unavailable: {error}",
    "Desktop notifier (notify-send) unavailable: {error}",
    "Windows desktop notifier unavailable: {error}",
    "Desktop notification failed (exit {code}): {error}",
    "notify-send failed: {error}",
    "Windows toast notification failed: {error}",
    // Sending mail
    "Invalid SMTP CA PEM: {error}",
    "Failed adding SMTP CA: {error}",
    "Invalid SMTP TLS hostname '{host}'",
    "SMTP TLS handshake failed: {error}",
    "SMTP STARTTLS handshake failed: {error}",
    "SMTP connect failed: {error}",
    "Unexpected SMTP greeting: {reply}",
    "SMTP EHLO failed: {reply}",
    "SMTP post-STARTTLS EHLO failed: {reply}",
    "SMTP STARTTLS rejected: {reply}",
    "SMTP AUTH failed: {reply}",
    "SMTP MAIL FROM failed: {reply}",
    "SMTP RCPT TO failed: {reply}",
    "SMTP DATA rejected: {reply}",
    "SMTP DATA delivery failed: {reply}",
    "SMTP read error: {error}",
    // Starting scripts
    "Invalid script name '{script}': must reside directly inside script_dir",
    "Script '{script}' not found in {folder}",
    "Failed launching script '{script}': {error}",
    // Values in Settings
    "Invalid boolean value for '{setting}'",
    "Invalid size for '{setting}'",
    "Invalid integer value for '{setting}'",
    "Invalid log_level '{value}' (expected 0..=3 or warn/info/debug/trace)",
    "Invalid max_log_size '{value}'",
    "Invalid log_backups '{value}'",
    "Invalid CIDR entry '{entry}' in xff_trusted_hosts",
    "Invalid IP or CIDR entry '{entry}' in xff_trusted_hosts",
    "Unknown schedule action '{action}'",
    // Jobs and their folders
    "Job is {status}, not a failed attempt",
    "Path safety check failed: {error}",
    "Path '{path}' escapes configured allowed root directories",
    "Skipped '{name}': {error}",
    // Searching indexers
    "Rate limited; retry after {seconds}s",
    "Access denied (HTTP {status})",
    "Authentication failed (HTTP {status})",
    "Search timed out after {seconds}s; partial results returned from faster indexers",
    "Invalid Newznab caps XML: {error}",
    "Invalid {field}: control characters are not allowed",
    "Invalid {field}: expected 1-16 ASCII digits",
    "Invalid {field}: expected 1-16 ASCII alphanumeric or '-' characters",
    // Checking RSS feeds
    "RSS feed '{name}' has invalid URL: {error}",
    "RSS fetch '{name}' failed: {error}",
    "RSS read '{name}' failed: {error}",
    "RSS feed '{name}': {error}",
    "RSS feed '{name}' rate limited; retry after {seconds}s",
    "RSS feed '{name}' rate limited; retry after {seconds}s ({reason})",
    "RSS feed '{name}' authentication failed (HTTP {status})",
    "RSS feed '{name}' authentication failed: {error}",
    "RSS feed '{name}' returned HTTP {status}",
    "Unexpected closing RSS XML tag </{tag}>",
    "Unexpected trailing root element <{tag}> in RSS XML",
    "RSS XML error: {error}",
    "Response is not a valid RSS/Atom feed (root <{tag}>)",
    "RSS indexer API error (code {code}): {detail}",
    "RSS indexer API error (code {code})",
    "RSS indexer API error: {detail}",
    "RSS feed #{number} disabled: invalid or unsupported NZBGet expression, rules cleared",
    // Writing RSS rules
    "Invalid RSS regex '{pattern}': {error}",
    "Invalid RSS wildcard '{pattern}': {error}",
    // Reading NZB files
    "Empty message-id for segment {number}",
    "ZIP read error on '{file}': {error}",
    // Links and proxies
    "Refusing {context} with unsupported scheme '{scheme}'",
    "Refusing {context} targeting port 0",
    "Refusing {context} with invalid host or origin",
    "Invalid {label} URL {url}: {error}",
    "Invalid {label} URL {url}",
    // Damaged and incomplete archives
    "7z archive is truncated ({bytes} bytes < {header}-byte start header)",
    "7z archive tail is truncated while reading header ({bytes} byte(s) short)",
    "7z archive has unsupported version {major}.{minor}",
    "7z start header CRC mismatch (expected {expected}, computed {actual})",
    "7z next header CRC mismatch (expected {expected}, computed {actual})",
    "Split ZIP64 archive expects {expected} disk(s), found {count}",
    "Split ZIP archive expects {expected} disk(s) (EOCD disk {disk}), found {count} volume(s)",
    "Split ZIP64 EOCD disk index {disk} exceeds volume count {count}",
    "Split ZIP Central Directory disk {disk} exceeds volume count {count}",
    "Split ZIP Central Directory ({bytes} bytes) exceeds safety limit",
    "Split ZIP entry references disk {disk}, but only {count} volume(s) exist",
    "Split ZIP Central Directory entry count mismatch (expected {expected}, parsed {count})",
    "Invalid ZIP member name: {error}",
    "TAR entry error: {error}",
    "Truncated TAR entry '{file}': expected {expected} bytes, got {bytes}",
    "Whole-file CRC32 mismatch on '{file}': expected {expected}, got {actual}",
    "Unsafe PAR2 filename rejected: {file}",
    "Archive volume is not a regular file: {file}",
    // Downloading and temporary files
    "PAR2 recovery fetch error: {error}",
    "Segment {number} of '{file}' exceeded authoritative PAR2 file size ({bytes}) and was invalidated",
    "Failed to clear stale Direct Unpack staging directory: {error}",
    "Failed to clean pre-repair unpack staging directory: {error}",
    "Failed to clear stale unpack staging directory: {error}",
    // Backup paths and typed settings
    "Backup path rejected: {error}",
    "Config backup path rejected: {error}",
    "Restore path rejected: {error}",
    "Config restore path rejected: {error}",
  ];
  const NESTED_MESSAGES = new Set(["reason", "error", "detail", "step"]);
  // Values the server joins from several entries. Each entry is translated on its own.
  const LIST_VALUES = { files: /(^\[|, |\]$)/, parts: /(, )/, servers: /(; )/, reasons: /(; )/, detail: /(; (?=[A-Z]))/, error: /(; (?=chat_id ))/ };
  // Values that match only this, so that a short template does not claim other messages.
  const VALUE_PATTERNS = { setting: "([a-z0-9_]+)", service: "([^:]+)", step: "(PAR2 [\\s\\S]+)" };
  let serverPatterns = null;

  // The template with the most fixed text wins, so a specific message is not read as a
  // general one that happens to match it.
  function compiledServerTemplates() {
    serverPatterns ||= SERVER_TEMPLATES.map((source) => {
      const parts = source.split(/\{(\w+)\}/);
      const pattern = parts.map((part, i) => (i % 2 ? VALUE_PATTERNS[part] || "([\\s\\S]+?)" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("");
      return {
        source,
        names: parts.filter((_, i) => i % 2),
        re: new RegExp(`^${pattern}$`),
        fixed: parts.filter((_, i) => i % 2 === 0).join("").length,
      };
    }).sort((a, b) => b.fixed - a.fixed);
    return serverPatterns;
  }

  function translateServerValue(name, value, catalog) {
    const separator = LIST_VALUES[name];
    if (!separator) return NESTED_MESSAGES.has(name) ? translateServerMessage(value, catalog) : value;
    // split() keeps the separators at the odd positions.
    return value.split(separator).map((part, i) => (i % 2 ? part : translateServerMessage(part, catalog))).join("");
  }

  function translateServerMessage(source, catalog) {
    const text = String(source ?? "").trim();
    if (!catalog || !text) return text;
    if (Object.hasOwn(catalog, text)) return catalog[text];
    for (const tpl of compiledServerTemplates()) {
      const match = Object.hasOwn(catalog, tpl.source) && tpl.re.exec(text);
      if (!match) continue;
      const values = {};
      tpl.names.forEach((name, i) => {
        values[name] = translateServerValue(name, match[i + 1], catalog);
      });
      return catalog[tpl.source].replace(/\{(\w+)\}/g, (_, name) => values[name]);
    }
    return text;
  }

  // Keep a measurement together when a queue cell or a metric wraps.
  function formatScaled(value, base, units, reference = 0) {
    if (!Number.isFinite(value) || value <= 0) return `0\u00a0${units[0]}`;
    // Near a limit like 1 MiB/s keep its unit on both sides of the boundary.
    // Only the unit follows the limit. The displayed number is always measured.
    let scale = reference > 0 && Math.abs(value - reference) <= reference * 0.1 ? reference : value;
    let idx = 0;
    while (scale >= base && idx < units.length - 1) {
      scale /= base;
      value /= base;
      idx++;
    }
    return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(2)}\u00a0${units[idx]}`;
  }

  window.NZB_I18N = {
    languages,
    normalize,
    load,
    isLoaded,
    // Only filter display text. Keep identifiers intact in requests and DOM bindings.
    jobText(value, replacement) {
      return String(value ?? "").replace(/(?:nzo_id=)?DashNZB_nzo_[a-f0-9]{32}(?:_\d+)?/gi, () => replacement ?? this.t("Job"));
    },
    getLang() {
      return normalize(window.NZB_PREFS?.get().lang || document.documentElement.lang);
    },
    // Render caches key on this instead of getLang(): it changes when a pending catalog
    // arrives, so markup rendered with the English fallback is rebuilt in that language.
    renderKey() {
      const lang = this.getLang();
      return isLoaded(lang) ? lang : `${lang}~pending`;
    },
    locale(lang = this.getLang()) {
      return locales[normalize(lang)];
    },
    t(key, values) {
      const source = Object.hasOwn(EN, key) && typeof EN[key] === "string" ? EN[key] : key;
      const label = translate(source, this.getLang());
      return values ? label.replace(/\{(\w+)\}/g, (_, name) => values[name]) : label;
    },
    // Only known server messages have translations. Preserve arbitrary server output.
    message(source) {
      return translateServerMessage(source, window.NZB_LOCALES?.[this.getLang()]);
    },
    serverTemplates: Object.freeze(SERVER_TEMPLATES),
    settingLabel(key, lang, section = false) {
      const source = section ? EN.configNav[key] : (typeof EN[key] === "string" ? EN[key] : key);
      return translate(source, lang).replace("{column}", translate("Age / Script", lang));
    },
    configLabel(section) {
      return Object.hasOwn(EN.configNav, section) ? this.t(EN.configNav[section]) : section;
    },
    priority(name) {
      return ["Force", "High", "Normal", "Low", "Paused"].includes(name) ? this.t(name) : name;
    },
    stageLabel(raw) {
      const s = String(raw || "");
      return Object.hasOwn(EN.stageLabels, s)
        ? this.t(EN.stageLabels[s])
        : this.t("Unknown stage ({stage})", { stage: s });
    },
    formatBytes(bytes, forceUnit, reference = 0) {
      const n = Number(bytes || 0);
      const prefs = window.NZB_PREFS ? window.NZB_PREFS.get() : {};
      const binary = (forceUnit || prefs.sizeUnit || "binary") === "binary";
      const base = binary ? 1024 : 1000;
      const units = binary ? ["B", "KiB", "MiB", "GiB", "TiB"] : ["B", "KB", "MB", "GB", "TB"];
      return formatScaled(n, base, units, reference);
    },
    formatSpeed(bps, limitBps = 0) {
      const n = Number(bps || 0);
      const prefs = window.NZB_PREFS ? window.NZB_PREFS.get() : {};
      if (prefs.speedUnit === "bits") {
        const units = ["bit/s", "Kbit/s", "Mbit/s", "Gbit/s"];
        return formatScaled(n * 8, 1000, units, limitBps * 8);
      }
      return `${this.formatBytes(n, undefined, limitBps)}/s`;
    },
    scriptOptions(scripts) {
      return (scripts || ["None"]).map((name) => [name, name === "None" ? this.t("None (Disabled)") : name]);
    },
    formatQuotaWait(secs) {
      const seconds = Math.max(0, Math.ceil(Number(secs) || 0));
      const unit = (n, unit) => new Intl.NumberFormat(this.locale(), { style: "unit", unit, unitDisplay: "short" }).format(n);
      if (seconds < 60) return unit(seconds, "second");
      // Round up so the displayed wait never suggests retrying before a slot is available.
      const minutes = Math.ceil(seconds / 60);
      if (minutes < 60) return unit(minutes, "minute");
      const hours = unit(Math.floor(minutes / 60), "hour");
      return minutes % 60 ? `${hours} ${unit(minutes % 60, "minute")}` : hours;
    },
    formatDuration(secs) {
      const s = Math.max(0, Math.floor(Number(secs || 0)));
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const rem = s % 60;
      if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m ${String(rem).padStart(2, "0")}s`;
      if (m > 0) return `${m}m ${String(rem).padStart(2, "0")}s`;
      return `${rem}s`;
    },
    etaLabel() {
      return etaCycle() ? this.t("Estimated finish") : this.t("downloadEta");
    },
    formatEta(value, sampledMs = Date.now()) {
      // Server estimates use H:MM:SS. Browser samples are already in seconds.
      // Both render the same way, so one row never mixes "27s" and "0:00:27".
      let seconds = value;
      if (typeof value === "string") {
        const match = /^(\d+):([0-5]\d):([0-5]\d)$/.exec(value);
        if (!match) return value;
        seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
      }
      const cycle = etaCycle();
      if (!cycle) return this.formatDuration(seconds);
      const start = new Date(sampledMs);
      const finish = new Date(sampledMs + seconds * 1000);
      if (!Number.isFinite(finish.getTime())) return this.formatDuration(seconds);
      const includeYear = finish.getFullYear() !== start.getFullYear();
      const includeDate = includeYear || finish.getMonth() !== start.getMonth() || finish.getDate() !== start.getDate();
      const locale = this.locale();
      const key = [locale, cycle, includeDate, includeYear].join("/");
      if (!etaFormats.has(key)) {
        etaFormats.set(key, new Intl.DateTimeFormat(locale, {
          hourCycle: cycle, hour: cycle === "h12" ? "numeric" : "2-digit", minute: "2-digit",
          ...(includeDate ? { month: "numeric", day: "numeric" } : {}),
          ...(includeYear ? { year: "numeric" } : {}),
        }));
      }
      return etaFormats.get(key).format(finish);
    },
    formatTimestamp(ts) {
      const n = Number(ts || 0);
      if (!n) return "—";
      const d = new Date(n * 1000);
      const prefs = window.NZB_PREFS ? window.NZB_PREFS.get() : {};
      const fmt = prefs.dateFormat || "locale";
      if (fmt === "iso") return d.toISOString().replace("T", " ").slice(0, 19) + "Z";
      if (fmt === "relative") {
        const diff = Math.trunc((d.getTime() - Date.now()) / 1000);
        const format = new Intl.RelativeTimeFormat(this.locale(), { style: "short" });
        for (const [unit, seconds] of [["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]]) {
          if (Math.abs(diff) >= seconds || seconds === 1) return format.format(Math.trunc(diff / seconds), unit);
        }
      }
      return d.toLocaleString(this.locale());
    },
  };
})();
