// Quantum configurator. Builds the base64url config document (schema v:1) entirely in the
// browser and keeps the install link in sync with the form. Nothing is sent anywhere until
// the user installs or opens the generated link.
(() => {
  const dataEl = document.getElementById("qdata");
  const form = document.getElementById("form");
  if (!dataEl || !form) return;

  const DATA = JSON.parse(dataEl.textContent || "{}");
  const BASE = String(DATA.baseUrl || window.location.origin).replace(/\/+$/, "");
  const SERVER = DATA.server || { debrid: [] };
  const DEF = DATA.defaults;
  const STORE_KEY = "quantum:config";
  const storage = (() => {
    try {
      const probe = "__q";
      window.localStorage.setItem(probe, "1");
      window.localStorage.removeItem(probe);
      return window.localStorage;
    } catch {
      return null; // private mode or storage disabled: remembering is simply unavailable
    }
  })();
  let saved = null;
  try {
    saved = storage?.getItem(STORE_KEY) || null;
  } catch {
    saved = null;
  }
  // A link opened from Stremio wins; otherwise fall back to settings remembered on this device.
  let USER = DATA.user || null;
  // Editing an encrypted link: its keys arrive masked and are restored by the server on save.
  const SEALED_BASE = typeof DATA.sealed === "string" ? DATA.sealed : null;
  let restored = false;
  const PROFILE_PATTERN = /^p_[A-Za-z0-9_-]{16,64}$/;
  // Saved profile this page edits (updates apply in place; no reinstall in Stremio).
  let PROFILE = typeof DATA.profile === "string" && PROFILE_PATTERN.test(DATA.profile) ? DATA.profile : null;
  if (!USER && saved && (saved.includes(".") || PROFILE_PATTERN.test(saved))) {
    // An encrypted link or saved profile remembered on this device can only be opened by the
    // server. If the server could not open it either (its secret changed, profile deleted),
    // forget it instead of redirecting again.
    if (!window.location.pathname.includes(saved)) {
      window.location.replace(
        `${String(DATA.baseUrl || window.location.origin).replace(/\/+$/, "")}/${saved}/configure`,
      );
    } else {
      try {
        storage?.removeItem(STORE_KEY);
      } catch {}
      saved = null;
    }
  } else if (!USER && saved) {
    try {
      const value = decode(saved); // function declarations below are hoisted
      if (value && typeof value === "object" && !Array.isArray(value)) {
        USER = value;
        restored = true;
      }
    } catch {
      saved = null;
    }
  }
  const MAX_ENCODED = 64000; // the server rejects configs over 65 536 characters
  const WARN_URL = 3000;

  const $ = (id) => document.getElementById(id);
  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const isObj = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  const prune = (obj) => {
    for (const key of Object.keys(obj)) {
      const v = obj[key];
      if (
        v === undefined ||
        v === "" ||
        (Array.isArray(v) && !v.length) ||
        (isObj(v) && !Object.keys(prune(v)).length)
      ) {
        delete obj[key];
      }
    }
    return obj;
  };
  const toast = (msg) => window.Quantum?.toast(msg);

  const PROVIDER_IDS = ["realdebrid", "torbox", "alldebrid", "debridlink", "premiumize", "offcloud"];
  const SOURCES = {
    apibay: "srcApibay",
    knaben: "srcKnaben",
    bitsearch: "srcBitsearch",
    yts: "srcYts",
    eztv: "srcEztv",
    torrentscsv: "srcCsv",
    nyaa: "srcNyaa",
    archive: "srcArchive",
  };
  const PRESETS = {
    best: { qualities: "2160p,1080p,720p,480p", maxSizeGB: 200 },
    1080: { qualities: "1080p,720p,480p", maxSizeGB: 30 },
    saver: { qualities: "720p,480p", maxSizeGB: 4 },
  };

  // ---------------------------------------------------------------- helpers
  function encode(json) {
    const bytes = new TextEncoder().encode(json);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decode(text) {
    const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  // Mirrors parseListRef in src/meta/lists.ts.
  function listRef(source, input) {
    const text = String(input || "").trim();
    if (!text) return undefined;
    let path = text;
    try {
      path = new URL(text.includes("://") ? text : `https://${text}`).pathname;
    } catch {}
    const parts = path.split("/").filter(Boolean);
    const word = /^[\w.-]{1,120}$/;
    if (source === "mdblist") {
      const at = parts.indexOf("lists");
      const rest = at >= 0 ? parts.slice(at + 1) : parts;
      if (rest.length === 1 && /^\d{1,12}$/.test(rest[0])) return rest[0];
      return rest[0] && rest[1] && word.test(rest[0]) && word.test(rest[1]) ? `${rest[0]}/${rest[1]}` : undefined;
    }
    const at = parts.indexOf("users");
    const rest = at >= 0 ? parts.slice(at + 1) : parts;
    const slug = rest[1] === "lists" ? rest[2] : rest[1];
    return rest[0] && slug && word.test(rest[0]) && word.test(slug) ? `${rest[0]}/${slug}` : undefined;
  }

  function validUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }

  function hostOf(value) {
    try {
      return new URL(value).hostname;
    } catch {
      return "";
    }
  }

  const val = (id) => ($(id)?.value ?? "").trim();
  const checked = (id) => Boolean($(id)?.checked);
  const setVal = (id, value) => {
    const el = $(id);
    if (el && value !== undefined && value !== null) el.value = String(value);
  };
  const setChecked = (id, value) => {
    const el = $(id);
    if (el) el.checked = Boolean(value);
  };
  const num = (id) => {
    const raw = val(id);
    if (raw === "") return undefined;
    const n = Math.round(Number(raw));
    return Number.isFinite(n) ? n : undefined;
  };

  // "Second choice" is only meaningful after a preferred language: an empty first select must
  // never promote the second choice into the first slot when the profile is saved.
  function syncLanguageFields() {
    const first = $("lang1");
    const second = $("lang2");
    if (!first || !second) return;
    const hasFirst = Boolean(first.value.trim());
    if (!hasFirst) second.value = "";
    second.disabled = !hasFirst;
    second.closest(".field")?.classList.toggle("is-disabled", !hasFirst);
  }

  // ------------------------------------------------------------ row editors
  function addRow(listId, values = {}) {
    const list = $(listId);
    if (!list) return undefined;
    const tpl = $(`tpl-${list.dataset.kind}`);
    const row = tpl.content.firstElementChild.cloneNode(true);
    row._orig = clone(values) || {};
    for (const input of row.querySelectorAll("[data-k]")) {
      const key = input.dataset.k;
      let v = values[key];
      if (key === "categories" && Array.isArray(v)) v = v.join(",");
      if (key === "adult") v = v ? "1" : "";
      if (v !== undefined && v !== null) input.value = String(v);
    }
    list.appendChild(row);
    return row;
  }

  function readRows(listId) {
    const list = $(listId);
    if (!list) return [];
    return [...list.children].map((row) => {
      const out = { _row: row, _orig: row._orig || {} };
      for (const input of row.querySelectorAll("[data-k]")) out[input.dataset.k] = input.value.trim();
      return out;
    });
  }

  function markInvalid(el, invalid) {
    if (!el) return;
    if (invalid) el.setAttribute("aria-invalid", "true");
    else el.removeAttribute("aria-invalid");
  }

  // ---------------------------------------------------------------- hydrate
  function providerOrder(config) {
    const order = Array.isArray(config?.debridOrder) ? config.debridOrder : [];
    return [...new Set([...order, ...(DEF.debridOrder || []), ...PROVIDER_IDS])].filter((id) =>
      PROVIDER_IDS.includes(id),
    );
  }

  function applyOrder(order) {
    const list = $("debridOrder");
    for (const id of order) {
      const li = list.querySelector(`[data-provider="${id}"]`);
      if (li) list.appendChild(li);
    }
  }

  function hydrate(c) {
    const cfg = c || {};
    const filters = { ...DEF.filters, ...(cfg.filters || {}) };
    const playback = { ...DEF.playback, ...(cfg.playback || {}) };
    const torrent = { ...DEF.torrent, ...(cfg.torrent || {}) };

    setVal("name", cfg.name || "");
    setChecked("useServerKeys", cfg.useServerKeys !== false);
    for (const id of PROVIDER_IDS) setVal(`key-${id}`, cfg.debrid?.[id] || "");
    applyOrder(providerOrder(cfg));

    for (const [key, id] of Object.entries(SOURCES)) setChecked(id, torrent[key] !== false);
    setChecked("animeEnabled", cfg.anime?.enabled !== false);
    setChecked("subtitlesEnabled", cfg.subtitles !== false);
    setChecked("indexStreams", cfg.files?.streams !== false);

    for (const entry of cfg.newznab || []) addRow("newznab", entry);
    for (const entry of cfg.torznab || []) addRow("torznab", entry);
    setVal("prowlarrUrl", cfg.prowlarr?.url || "");
    setVal("prowlarrKey", cfg.prowlarr?.key || "");
    for (const list of cfg.lists || []) addRow("lists", list);
    setVal("traktKey", cfg.listKeys?.trakt || "");
    setVal("mdblistKey", cfg.listKeys?.mdblist || "");
    setVal("easynewsUser", cfg.easynews?.username || "");
    setVal("easynewsPass", cfg.easynews?.password || "");
    setVal("arabp2pUser", cfg.arabp2p?.username || "");
    setVal("arabp2pPass", cfg.arabp2p?.password || "");
    setVal("tmdbKey", cfg.tmdb?.apiKey || "");
    setVal("tvdbKey", cfg.tvdb?.apiKey || "");
    setVal("tvdbPin", cfg.tvdb?.pin || "");
    setVal("streamNameTemplate", cfg.streamNameTemplate || "");
    setVal("streamDescriptionTemplate", cfg.streamDescriptionTemplate || "");

    setVal("qualities", (filters.qualities || []).join(","));
    setVal("maxResults", filters.maxResults);
    setVal("minSeeders", filters.minSeeders);
    setVal("minSizeMB", filters.minSizeMB);
    setVal("maxSizeGB", filters.maxSizeGB);
    setVal("maxPerSource", filters.maxPerSource);
    setVal("maxPerResolution", filters.maxPerResolution);
    setVal("cacheTimeout", filters.cacheCheckTimeoutMs);
    setChecked("excludeCam", filters.excludeCam !== false);
    setChecked("exclude3d", filters.exclude3d !== false);
    setChecked("excludeHdr", filters.excludeHdr === true);
    const langs = filters.languages || [];
    setVal("lang1", langs[0] || "");
    setVal("lang2", langs[1] || "");
    syncLanguageFields();
    setChecked("languagesOnly", filters.languagesOnly === true);
    setChecked("requireCached", filters.requireCached === true);
    setChecked("downloads", playback.downloads !== false);
    setChecked("prefetchNext", playback.prefetchNext === true);
    setChecked("autoCache", playback.autoCache === true);
    setVal("autoCacheLimit", playback.autoCacheLimit ?? "");
    setVal("proxy", playback.proxy || "auto");

    const adult = cfg.adult || {};
    const files = cfg.files || {};
    const adultOn =
      adult.enabled !== false &&
      (adult.enabled === true ||
        adult.showInMain === true ||
        adult.web?.enabled === true ||
        Boolean(adult.tpdb) ||
        Boolean(adult.fansdb) ||
        Boolean(adult.stashdb?.key));
    setChecked("adultCatalogs", adultOn);
    // An existing link with adult content on was already confirmed when it was made.
    setChecked("adultAge", adultOn);
    setChecked(
      "fileCatalogs",
      files.enabled !== false && (files.catalogs !== undefined ? files.catalogs : files.enabled === true),
    );
    setChecked("libraryCatalog", cfg.library === true);
    setVal("tpdb", adult.tpdb || "");
    setVal("fansdb", adult.fansdb || "");
    setVal("stashKey", adult.stashdb?.key || "");
    setVal("stashUrl", adult.stashdb?.url || "");
    setChecked("webAdult", adult.web ? adult.web.enabled !== false : true);
    const selectedSites = Array.isArray(adult.web?.sites) ? adult.web.sites : null;
    for (const el of document.querySelectorAll('input[id^="tubeSite_"]')) {
      el.checked = !selectedSites || selectedSites.includes(el.id.slice("tubeSite_".length));
    }
    setChecked("showInMain", adult.showInMain === true);
    setChecked("discreet", adult.discreet === true);

    setVal("smgCookie", files.smgCookie || "");
    setChecked("pornddEnabled", files.porndd !== false);
    setChecked("smgEnabled", files.smg !== false);
    for (const feed of files.feeds || []) addRow("rss", feed);
    for (const page of files.index?.pages || []) addRow("indexPages", page);
    if (files.index?.refreshHours !== undefined) setVal("indexRefresh", files.index.refreshHours);
    setVal("indexSearch", files.index?.search || "");
    if (files.index?.maxResultsPerDork !== undefined) setVal("indexDorkResults", files.index.maxResultsPerDork);
    setVal("dorks", (files.index?.dorks || []).join("\n"));
    const h = files.hosters || {};
    setVal("filejokerUser", h.filejoker?.user || "");
    setVal("filejokerPass", h.filejoker?.password || "");
    setVal("filejokerKey", h.filejoker?.apiKey || "");
    setVal("filejokerCookie", h.filejoker?.cookie || "");
    setVal("gofileToken", h.gofile?.token || "");
    setVal("k2sUser", h.keep2share?.user || "");
    setVal("k2sPass", h.keep2share?.password || "");
    setVal("tezUser", h.tezfiles?.user || "");
    setVal("tezPass", h.tezfiles?.password || "");
    setVal("webdavUrl", files.webdav?.url || "");
    setVal("webdavUser", files.webdav?.user || "");
    setVal("webdavPass", files.webdav?.password || "");
    if (files.webdav) {
      const cloud = $("files")?.querySelector("details.more:has(#webdavUrl)");
      if (cloud) cloud.open = true;
    }
    if (h.filejoker?.apiKey) {
      const reseller = $("files")?.querySelector("details.more.reseller");
      if (reseller) reseller.open = true;
    }

    // Open the opt-in sections the user actually uses.
    if (
      files.index?.pages?.length ||
      files.index?.dorks?.length ||
      files.smgCookie ||
      files.porndd === false ||
      files.smg === false
    ) {
      const more = $("files")?.querySelector("details.more:not(.reseller)");
      if (more) more.open = true;
    }
  }

  // ------------------------------------------------------------------ build
  function build() {
    const errors = [];
    // Start from the loaded config so fields this form does not expose survive a round trip.
    const cfg = clone(USER) || {};
    cfg.v = 1;

    const name = val("name");
    if (name) cfg.name = name;
    else delete cfg.name;
    // Without a shared-keys toggle (the default), leave the field as loaded.
    if ($("useServerKeys")) {
      if (checked("useServerKeys")) delete cfg.useServerKeys;
      else cfg.useServerKeys = false;
    }

    cfg.debrid = {};
    for (const id of PROVIDER_IDS) {
      const key = val(`key-${id}`).replace(/\s+/g, "");
      if (key) cfg.debrid[id] = key;
    }
    const order = [...$("debridOrder").children].map((li) => li.dataset.provider);
    const defaultOrder = DEF.debridOrder || PROVIDER_IDS;
    if (order.join() !== defaultOrder.join()) cfg.debridOrder = order;
    else delete cfg.debridOrder;

    cfg.torrent = {};
    for (const [key, id] of Object.entries(SOURCES)) if (!checked(id)) cfg.torrent[key] = false;

    const anime = { ...(cfg.anime || {}) };
    if (checked("animeEnabled")) delete anime.enabled;
    else anime.enabled = false;
    cfg.anime = anime;
    if (checked("subtitlesEnabled")) delete cfg.subtitles;
    else cfg.subtitles = false;

    for (const [listId, label] of [
      ["newznab", "Newznab"],
      ["torznab", "Torznab"],
    ]) {
      const out = [];
      readRows(listId).forEach((row, i) => {
        const urlInput = row._row.querySelector('[data-k="url"]');
        const keyInput = row._row.querySelector('[data-k="key"]');
        const empty = !row.name && !row.url && !row.key && !row.categories;
        const badUrl = !empty && !validUrl(row.url);
        const noKey = !empty && !badUrl && !row.key;
        markInvalid(urlInput, badUrl);
        markInvalid(keyInput, noKey);
        if (badUrl) errors.push(`${label} #${i + 1}: enter a valid http(s) URL.`);
        if (noKey) errors.push(`${label} #${i + 1}: an API key is required.`);
        if (empty || badUrl || noKey) return;
        const categories = row.categories
          .split(/[,\s]+/)
          .map(Number)
          .filter((n) => Number.isFinite(n) && n > 0);
        out.push({
          name: row.name || hostOf(row.url),
          url: row.url,
          key: row.key,
          ...(categories.length ? { categories } : {}),
        });
      });
      cfg[listId] = out;
    }

    const pUrl = val("prowlarrUrl");
    const pKey = val("prowlarrKey");
    markInvalid($("prowlarrUrl"), Boolean(pUrl) && !validUrl(pUrl));
    if (pUrl && !validUrl(pUrl)) errors.push("Prowlarr: enter a valid http(s) URL.");
    if (pUrl && validUrl(pUrl) && pKey) cfg.prowlarr = { ...(cfg.prowlarr || {}), url: pUrl, key: pKey };
    else {
      if (pUrl && !pKey) errors.push("Prowlarr: an API key is required.");
      delete cfg.prowlarr;
    }

    const lists = [];
    readRows("lists").forEach((row, i) => {
      if (!row.id) return;
      const ref = listRef(row.source, row.id);
      markInvalid(row._row.querySelector('[data-k="id"]'), !ref);
      if (!ref) {
        errors.push(`List #${i + 1}: paste a Trakt or MDBList list address.`);
        return;
      }
      const list = { source: row.source === "mdblist" ? "mdblist" : "trakt", id: ref };
      if (row.name) list.name = row.name;
      lists.push(list);
    });
    if (lists.length) cfg.lists = lists;
    else delete cfg.lists;
    if (checked("libraryCatalog")) cfg.library = true;
    else delete cfg.library;
    const listKeys = {};
    if (val("traktKey")) listKeys.trakt = val("traktKey");
    if (val("mdblistKey")) listKeys.mdblist = val("mdblistKey");
    if (Object.keys(listKeys).length) cfg.listKeys = listKeys;
    else delete cfg.listKeys;
    for (const list of lists) {
      if (!listKeys[list.source])
        errors.push(
          `${list.source === "trakt" ? "Trakt lists need a Trakt client ID" : "MDBList lists need an MDBList API key"}.`,
        );
    }

    const enUser = val("easynewsUser");
    const enPass = val("easynewsPass");
    if (enUser && enPass) cfg.easynews = { username: enUser, password: enPass };
    else {
      if (enUser || enPass) errors.push("Easynews: enter both the username and the password.");
      delete cfg.easynews;
    }
    const apUser = val("arabp2pUser");
    const apPass = val("arabp2pPass");
    if (apUser && apPass) cfg.arabp2p = { username: apUser, password: apPass };
    else {
      if (apUser || apPass) errors.push("ArabP2P: enter both the username and the password.");
      delete cfg.arabp2p;
    }
    const tmdbKey = val("tmdbKey");
    if (tmdbKey) cfg.tmdb = { apiKey: tmdbKey };
    else delete cfg.tmdb;
    const tvdbKey = val("tvdbKey");
    const tvdbPin = val("tvdbPin");
    if (tvdbKey) cfg.tvdb = { apiKey: tvdbKey, ...(tvdbPin ? { pin: tvdbPin } : {}) };
    else {
      if (tvdbPin) errors.push("TheTVDB: enter the API key together with the PIN.");
      delete cfg.tvdb;
    }
    const streamNameTemplate = val("streamNameTemplate");
    if (streamNameTemplate) cfg.streamNameTemplate = streamNameTemplate;
    else delete cfg.streamNameTemplate;
    const streamDescriptionTemplate = val("streamDescriptionTemplate");
    if (streamDescriptionTemplate) cfg.streamDescriptionTemplate = streamDescriptionTemplate;
    else delete cfg.streamDescriptionTemplate;

    // Filters: only values that differ from the defaults, so defaults can evolve.
    const f = {};
    const qualities = val("qualities")
      .split(/[,\s]+/)
      .map((q) => q.trim().toLowerCase())
      .filter(Boolean);
    if (qualities.length && qualities.join() !== DEF.filters.qualities.join()) f.qualities = qualities;
    const numbers = {
      maxResults: "maxResults",
      minSeeders: "minSeeders",
      minSizeMB: "minSizeMB",
      maxSizeGB: "maxSizeGB",
      maxPerSource: "maxPerSource",
      maxPerResolution: "maxPerResolution",
      cacheCheckTimeoutMs: "cacheTimeout",
    };
    for (const [key, id] of Object.entries(numbers)) {
      const n = num(id);
      if (n !== undefined && n !== DEF.filters[key]) f[key] = n;
    }
    if (checked("excludeCam") !== DEF.filters.excludeCam) f.excludeCam = checked("excludeCam");
    if (checked("exclude3d") !== DEF.filters.exclude3d) f.exclude3d = checked("exclude3d");
    if (checked("excludeHdr") !== DEF.filters.excludeHdr) f.excludeHdr = checked("excludeHdr");
    const firstLanguage = val("lang1");
    const secondLanguage = firstLanguage ? val("lang2") : "";
    const languages = [firstLanguage, secondLanguage].filter((code, i, all) => code && all.indexOf(code) === i);
    if (languages.length) f.languages = languages;
    if (languages.length && checked("languagesOnly")) f.languagesOnly = true;
    if (checked("requireCached") !== DEF.filters.requireCached) f.requireCached = checked("requireCached");
    cfg.filters = f;

    const playback = { ...(cfg.playback || {}) };
    delete playback.downloads;
    delete playback.proxy;
    delete playback.prefetchNext;
    delete playback.autoCache;
    if (checked("downloads") !== DEF.playback.downloads) playback.downloads = checked("downloads");
    if (checked("prefetchNext") !== DEF.playback.prefetchNext) playback.prefetchNext = checked("prefetchNext");
    if (checked("autoCache") !== DEF.playback.autoCache) playback.autoCache = checked("autoCache");
    delete playback.autoCacheLimit;
    const cacheLimit = num("autoCacheLimit");
    if (cacheLimit !== undefined && cacheLimit !== DEF.playback.autoCacheLimit) {
      playback.autoCacheLimit = Math.max(0, Math.min(20, Math.round(cacheLimit)));
    }
    if (val("proxy") && val("proxy") !== DEF.playback.proxy) playback.proxy = val("proxy");
    cfg.playback = playback;

    // Adult (opt-in).
    const adult = clone(cfg.adult) || {};
    const tpdb = val("tpdb");
    const fansdb = val("fansdb");
    const stashKey = val("stashKey");
    const stashUrl = val("stashUrl");
    markInvalid($("stashUrl"), Boolean(stashUrl) && !validUrl(stashUrl));
    if (stashUrl && !validUrl(stashUrl)) errors.push("StashDB: enter a valid http(s) URL.");
    if (tpdb) adult.tpdb = tpdb;
    else delete adult.tpdb;
    if (fansdb) adult.fansdb = fansdb;
    else delete adult.fansdb;
    if (stashKey) adult.stashdb = { ...(stashUrl && validUrl(stashUrl) ? { url: stashUrl } : {}), key: stashKey };
    else delete adult.stashdb;
    if (checked("webAdult")) adult.web = { ...(adult.web || {}), enabled: true };
    else if (adult.web) adult.web.enabled = false;
    const siteBoxes = [...document.querySelectorAll('input[id^="tubeSite_"]')];
    if (siteBoxes.length) {
      const chosen = siteBoxes.filter((el) => el.checked).map((el) => el.id.slice("tubeSite_".length));
      adult.web = adult.web || {};
      if (chosen.length === siteBoxes.length) delete adult.web.sites;
      else if (chosen.length === 0) {
        // No tube sites chosen: switch direct site search off instead of storing an empty list.
        delete adult.web.sites;
        adult.web.enabled = false;
        const box = $("webAdult");
        if (box) box.checked = false;
      } else adult.web.sites = chosen;
    }
    if (checked("showInMain")) adult.showInMain = true;
    else delete adult.showInMain;
    if (checked("discreet")) adult.discreet = true;
    else delete adult.discreet;
    delete adult.enabled;
    if (checked("adultCatalogs") && !checked("adultAge")) {
      errors.push("Confirm you are 18 or older to turn on adult catalogs.");
      markInvalid($("adultAge"), true);
    } else markInvalid($("adultAge"), false);
    const ageRow = $("adultAgeRow");
    if (ageRow) ageRow.hidden = !checked("adultCatalogs");
    if (checked("adultCatalogs")) adult.enabled = true;
    else if (Object.keys(prune(clone(adult))).length) adult.enabled = false;
    if (adult.web && adult.web.enabled === undefined && !adult.web.sites && !adult.web.maxPerSite) delete adult.web;
    cfg.adult = adult;

    // File hosts (opt-in).
    const files = clone(cfg.files) || {};
    if (checked("fileCatalogs")) files.catalogs = true;
    else if (files.enabled === true) files.catalogs = false;
    else delete files.catalogs;
    const cookie = val("smgCookie");
    if (cookie) files.smgCookie = cookie;
    else delete files.smgCookie;
    if (checked("indexStreams")) delete files.streams;
    else files.streams = false;
    if (checked("pornddEnabled")) delete files.porndd;
    else files.porndd = false;
    if (checked("smgEnabled")) delete files.smg;
    else files.smg = false;

    const feeds = [];
    readRows("rss").forEach((row, i) => {
      const empty = !row.name && !row.url;
      const bad = !empty && !validUrl(row.url);
      markInvalid(row._row.querySelector('[data-k="url"]'), bad);
      if (bad) errors.push(`RSS feed #${i + 1}: enter a valid http(s) URL.`);
      if (empty || bad) return;
      const feed = { ...row._orig, name: row.name || hostOf(row.url), url: row.url };
      if (row.adult) feed.adult = true;
      else delete feed.adult;
      feeds.push(feed);
    });
    files.feeds = feeds;

    const index = clone(files.index) || {};
    const pages = [];
    readRows("indexPages").forEach((row, i) => {
      const empty = !row.name && !row.url && !row.pages;
      const bad = !empty && !validUrl(row.url.replace("{page}", "1"));
      markInvalid(row._row.querySelector('[data-k="url"]'), bad);
      if (bad) errors.push(`Listing page #${i + 1}: enter a valid http(s) URL.`);
      if (empty || bad) return;
      const n = Math.round(Number(row.pages));
      const page = { ...row._orig, name: row.name || hostOf(row.url.replace("{page}", "1")) || "Source", url: row.url };
      if (Number.isFinite(n) && n > 1) page.pages = Math.min(50, n);
      else delete page.pages;
      pages.push(page);
    });
    index.pages = pages;
    const hours = num("indexRefresh");
    if (hours !== undefined && hours >= 0) index.refreshHours = Math.min(168, hours);
    else delete index.refreshHours;
    index.dorks = val("dorks")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 40);
    if (val("indexSearch")) index.search = val("indexSearch");
    else delete index.search;
    const perDork = num("indexDorkResults");
    if (perDork !== undefined && perDork > 0) index.maxResultsPerDork = Math.min(50, perDork);
    else delete index.maxResultsPerDork;
    files.index = index;

    const hosters = clone(files.hosters) || {};
    const fju = val("filejokerUser");
    const fjp = val("filejokerPass");
    const fj = val("filejokerKey");
    const fjc = val("filejokerCookie");
    const gf = val("gofileToken");
    const ku = val("k2sUser");
    const kp = val("k2sPass");
    const tu = val("tezUser");
    const tp = val("tezPass");
    const fjConfig = {};
    if (fju && fjp) {
      fjConfig.user = fju;
      fjConfig.password = fjp;
      if (fj) fjConfig.apiKey = fj;
    } else if (fj) fjConfig.apiKey = fj;
    if (fjc) fjConfig.cookie = fjc;
    if (Object.keys(fjConfig).length) hosters.filejoker = fjConfig;
    else delete hosters.filejoker;
    if (fju && !fjp) errors.push("FileJoker needs the password that goes with the email.");
    if (!fju && fjp) errors.push("FileJoker needs the account email too.");
    if (gf) hosters.gofile = { token: gf };
    else delete hosters.gofile;
    if (ku && kp) hosters.keep2share = { user: ku, password: kp };
    else delete hosters.keep2share;
    if (tu && tp) hosters.tezfiles = { user: tu, password: tp };
    else delete hosters.tezfiles;
    if ((ku && !kp) || (!ku && kp)) errors.push("K2S needs both a user and a password.");
    if ((tu && !tp) || (!tu && tp)) errors.push("TezFiles needs both a user and a password.");
    const wdu = val("webdavUrl");
    const wduser = val("webdavUser");
    const wdpass = val("webdavPass");
    if (wdu && wduser && wdpass) files.webdav = { url: wdu.replace(/\/+$/, ""), user: wduser, password: wdpass };
    else delete files.webdav;
    if (wdu && (!wduser || !wdpass)) errors.push("WebDAV needs the folder URL, user and password together.");
    files.hosters = hosters;
    cfg.files = files;

    const debrid = cfg.debrid;
    prune(cfg);
    cfg.debrid = debrid; // required by the schema, even when empty
    // Canonical key order, so loading and re-saving a link yields the identical link.
    const ORDER = [
      "v",
      "name",
      "useServerKeys",
      "debrid",
      "debridOrder",
      "torrent",
      "newznab",
      "torznab",
      "prowlarr",
      "easynews",
      "arabp2p",
      "tmdb",
      "tvdb",
      "lists",
      "listKeys",
      "anime",
      "subtitles",
      "filters",
      "playback",
      "adult",
      "files",
    ];
    const ordered = { v: 1 };
    for (const key of [...ORDER, ...Object.keys(cfg).sort()])
      if (key !== "v" && key in cfg && !(key in ordered)) ordered[key] = cfg[key];
    return { cfg: ordered, errors };
  }

  // ----------------------------------------------------------------- render
  let lastUrl = `${BASE}/manifest.json`;
  let blocked = false;

  function setLinks(url) {
    const deep = `stremio://${url.replace(/^https?:\/\//, "")}`;
    for (const id of ["install", "install-m"]) {
      const a = $(id);
      if (a) a.href = deep;
    }
    $("download").href = url;
    const files = $("files-link");
    if (files) {
      const rest = url
        .slice(BASE.length)
        .replace(/\/manifest\.json$/, "")
        .replace(/^\//, "");
      files.href = `${BASE}/files${rest ? `?cfg=${rest}` : ""}`;
    }
    const code = $("manifest-url");
    code.textContent = url;
    code.title = url;
  }

  // ------------------------------------------------------------- QR code
  // Encodes the /<config>/configure page (not the manifest): a phone camera opens it in the
  // browser, shows these settings and offers the Install button.
  let lastSetupUrl = `${BASE}/configure`;
  const SVG_NS = "http://www.w3.org/2000/svg";

  function drawQr() {
    const box = $("qr-code");
    const text = $("qr-text");
    box.replaceChildren();
    if (blocked) {
      box.hidden = true;
      text.textContent = "Fix the highlighted fields to get a code for your phone.";
      return;
    }
    const qr = window.QuantumQR?.encode(lastSetupUrl);
    if (!qr) {
      box.hidden = true;
      text.textContent = "This link is too long for a QR code. Copy it and send it to your phone instead.";
      return;
    }
    box.hidden = false;
    const dim = qr.size + 8;
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", `0 0 ${dim} ${dim}`);
    svg.setAttribute("shape-rendering", "crispEdges");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "QR code that opens this setup on another device");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", window.QuantumQR.pathData(qr));
    path.setAttribute("fill", "#000");
    svg.appendChild(path);
    box.appendChild(svg);
    text.textContent =
      (qr.version > 25 ? "Your link is long, so this code is dense: hold the phone close and steady. " : "") +
      "Scan with your phone's camera to open this setup there, then tap Install. Stremio syncs addons to your TV and other devices signed in to the same account.";
  }

  $("qr-toggle")?.addEventListener("click", () => {
    const box = $("qr-box");
    const open = box.hidden;
    box.hidden = !open;
    $("qr-toggle").setAttribute("aria-expanded", String(open));
    if (open) drawQr();
  });

  function setBlocked(state) {
    blocked = state;
    for (const id of ["install", "install-m", "copy", "copy-m", "download", "files-link"]) {
      const el = $(id);
      if (!el) continue;
      if (state) el.setAttribute("aria-disabled", "true");
      else el.removeAttribute("aria-disabled");
    }
  }

  function summaryRow(label, value) {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = label;
    const strong = document.createElement("strong");
    strong.textContent = value;
    li.append(span, strong);
    return li;
  }

  const LABELS = {
    realdebrid: "Real-Debrid",
    torbox: "TorBox",
    alldebrid: "AllDebrid",
    debridlink: "Debrid-Link",
    premiumize: "Premiumize",
    offcloud: "Offcloud",
  };

  // ------------------------------------------------------ encrypted links
  const SEAL_PATH = `${new URL(BASE).pathname.replace(/\/+$/, "")}/api/config/seal`;
  const CHECK_PATH = `${new URL(BASE).pathname.replace(/\/+$/, "")}/api/keys/check`;

  // ------------------------------------------------------------- profiles
  // Optional update-in-place link: the URL carries only a random p_<id> and the settings live
  // (sealed) on the server. Saving here updates the same link, so Stremio needs no reinstall.
  const PROFILE_PATH = `${new URL(BASE).pathname.replace(/\/+$/, "")}/api/profile`;
  let profileTimer = null;
  let profileLastSaved = null;
  let profileError = "";

  function profileUrl(segment) {
    return `${BASE}/${segment}/manifest.json`;
  }

  function showProfileStatus(text) {
    const el = $("profile-status");
    if (el) el.textContent = text;
    const button = $("profile-save");
    if (button) button.textContent = PROFILE ? "Save changes now" : "Keep this link updated automatically";
  }

  function applyProfileLink(segment) {
    PROFILE = segment;
    lastUrl = profileUrl(segment);
    setLinks(lastUrl);
    lastSetupUrl = `${BASE}/${segment}/configure`;
    if (!$("qr-box").hidden) drawQr();
    persist(segment, true);
    const meter = $("len-meter");
    if (meter) {
      meter.firstElementChild.style.width = "8%";
      meter.classList.remove("warn");
    }
    const lenText = $("len-text");
    if (lenText) lenText.textContent = "Short saved-profile link — settings stay on the server, sealed.";
    showProfileStatus("Saved profile — edits apply automatically; no reinstall in Stremio needed.");
  }

  async function saveProfileNow() {
    const { cfg, errors } = build();
    if (errors.length) {
      showProfileStatus("Fix the highlighted fields to save.");
      return;
    }
    const payload = JSON.stringify(cfg);
    if (PROFILE && payload === profileLastSaved && !profileError) {
      showProfileStatus("All changes saved — Stremio uses them right away.");
      return;
    }
    const target = PROFILE ? `${PROFILE_PATH}/${PROFILE}` : PROFILE_PATH;
    try {
      const res = await fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ config: cfg, ...(SEALED_BASE ? { base: SEALED_BASE } : {}) }),
        credentials: "same-origin",
        referrerPolicy: "no-referrer",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || (PROFILE ? !data.ok : typeof data.segment !== "string")) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      profileError = "";
      profileLastSaved = payload;
      if (!PROFILE) {
        const basePath = new URL(BASE).pathname.replace(/\/+$/, "");
        try {
          history.replaceState(null, "", `${basePath}/${data.segment}/configure`);
        } catch {}
        applyProfileLink(data.segment);
        showProfileStatus("Profile link ready — install it in Stremio once; future changes apply automatically.");
      } else {
        showProfileStatus("Saved — Stremio uses the updated settings on its next request.");
      }
      if (JSON.stringify(build().cfg) !== profileLastSaved) {
        clearTimeout(profileTimer);
        profileTimer = setTimeout(() => void saveProfileNow(), 500);
      }
    } catch (error) {
      profileError = String(error.message || error);
      showProfileStatus(`Couldn't save the profile (${profileError}). Try again.`);
    }
  }

  $("profile-save")?.addEventListener("click", () => {
    clearTimeout(profileTimer);
    void saveProfileNow();
  });

  // "Check my keys": ask each service whether its key or login works (read-only, nothing
  // stored). Debrid results go next to each provider; the rest are listed under the button.
  const describe = (result) => {
    const until = result.expires ? ` until ${new Date(result.expires).toLocaleDateString()}` : "";
    if (!result.ok) return result.error || "Key rejected";
    if (result.premium === false) return "Works, but not premium";
    return result.premium ? `Premium${until}` : "Works";
  };
  const good = (result) => Boolean(result.ok && result.premium !== false);
  $("checkKeys")?.addEventListener("click", async () => {
    const button = $("checkKeys");
    const text = $("checkKeysText");
    const list = $("checkOthers");
    list.replaceChildren();
    list.hidden = true;
    button.disabled = true;
    text.textContent = "Checking…";
    try {
      const res = await fetch(CHECK_PATH, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ config: build().cfg, ...(SEALED_BASE ? { base: SEALED_BASE } : {}) }),
      });
      const data = await res.json();
      const results = data.results || {};
      const others = Array.isArray(data.others) ? data.others : [];
      let ok = 0;
      let bad = 0;
      for (const [id, result] of Object.entries(results)) {
        const state = document.querySelector(`[data-state="${id}"]`);
        if (state) {
          state.textContent = describe(result);
          state.classList.toggle("ok", good(result));
          state.classList.toggle("bad", !good(result));
        }
        if (good(result)) ok += 1;
        else bad += 1;
      }
      for (const result of others) {
        const item = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = result.label;
        const state = document.createElement("span");
        state.className = `state ${good(result) ? "ok" : "bad"}`;
        state.textContent = describe(result);
        item.append(label, state);
        list.append(item);
        if (good(result)) ok += 1;
        else bad += 1;
      }
      list.hidden = !others.length;
      text.textContent =
        !ok && !bad
          ? "Nothing to check yet: add a key or login first."
          : bad
            ? `${bad === 1 ? "1 key needs" : `${bad} keys need`} attention.`
            : ok === 1
              ? "Your key works."
              : `All ${ok} keys work.`;
    } catch {
      text.textContent = "Couldn't check right now. Try again in a moment.";
    } finally {
      button.disabled = false;
    }
  });
  let sealTimer = null;
  let sealController = null;
  let sealedFor = null;
  let sealedSegment = null;

  function sealing() {
    return Boolean(SEALED_BASE) || checked("sealLink");
  }

  function showErrors(errors) {
    const errorBox = $("errors");
    errorBox.replaceChildren();
    if (errors.length) {
      const p = document.createElement("p");
      p.textContent = errors.length === 1 ? errors[0] : `Fix ${errors.length} issues: ${errors.join(" ")}`;
      errorBox.appendChild(p);
    }
    errorBox.hidden = !errors.length;
  }

  function requestSeal(cfg, plain) {
    clearTimeout(sealTimer);
    sealController?.abort();
    setBlocked(true);
    $("out-status").textContent = "Encrypting your link…";
    sealTimer = setTimeout(async () => {
      const controller = new AbortController();
      sealController = controller;
      try {
        const res = await fetch(SEAL_PATH, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ config: cfg, ...(SEALED_BASE ? { base: SEALED_BASE } : {}) }),
          signal: controller.signal,
          credentials: "same-origin",
          referrerPolicy: "no-referrer",
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || typeof data.segment !== "string") throw new Error(data.error || `HTTP ${res.status}`);
        sealedFor = plain;
        sealedSegment = data.segment;
        setBlocked(false);
        $("out-status").textContent = "Up to date — your keys are encrypted in this link.";
        applyLink(data.segment, true);
      } catch (error) {
        if (controller.signal.aborted) return;
        showErrors([`Couldn't encrypt your link (${error.message}). Try again in a moment.`]);
        $("out-status").textContent = "Your link is not up to date.";
      }
    }, 450);
  }

  function applyLink(segment, valid) {
    const url = `${BASE}/${segment}/manifest.json`;
    lastUrl = url;
    setLinks(url);
    lastSetupUrl = `${BASE}/${segment}/configure`;
    if (!$("qr-box").hidden) drawQr();
    persist(segment, valid);

    // URL length meter.
    const meter = $("len-meter");
    const pct = Math.min(100, Math.round((url.length / WARN_URL) * 100));
    meter.firstElementChild.style.width = `${pct}%`;
    meter.classList.toggle("warn", url.length > WARN_URL);
    $("len-text").textContent =
      url.length > WARN_URL
        ? `${url.length.toLocaleString()} characters — long links can fail on some TVs.`
        : `${url.length.toLocaleString()} characters`;
  }

  function render() {
    const { cfg, errors } = build();
    const plain = encode(JSON.stringify(cfg));
    const sealed = sealing();
    const tooBig = plain.length > MAX_ENCODED;
    if (tooBig) errors.push("This configuration is too large for an addon link. Remove some dorks, feeds or indexers.");

    showErrors(errors);
    setBlocked(Boolean(errors.length));

    if (PROFILE) {
      clearTimeout(sealTimer);
      sealController?.abort();
      applyProfileLink(PROFILE);
      if (errors.length) {
        $("out-status").textContent = "Fix the highlighted fields to save the profile.";
        showProfileStatus("Fix the highlighted fields to save.");
      } else {
        $("out-status").textContent = "Saved profile — changes apply automatically in Stremio.";
        if (plain !== profileLastSaved) {
          clearTimeout(profileTimer);
          profileTimer = setTimeout(() => void saveProfileNow(), 700);
          showProfileStatus("Saving…");
        }
      }
    } else {
      $("out-status").textContent = errors.length
        ? "Fix the highlighted fields to update your link."
        : "Up to date — install or copy your link.";
      if (!sealed) {
        clearTimeout(sealTimer);
        sealController?.abort();
        applyLink(plain, errors.length === 0);
      } else if (!errors.length) {
        if (sealedFor === plain && sealedSegment) {
          applyLink(sealedSegment, true);
          $("out-status").textContent = "Up to date — your keys are encrypted in this link.";
        } else requestSeal(cfg, plain);
      }
    }

    // Provider state labels.
    const serverOn = checked("useServerKeys");
    let ownKeys = 0;
    const order = [...$("debridOrder").children];
    order.forEach((li, i) => {
      const id = li.dataset.provider;
      const own = Boolean(cfg.debrid[id]);
      const server = serverOn && (SERVER.debrid || []).includes(id);
      if (own) ownKeys += 1;
      li.classList.toggle("has-key", own || server);
      li.querySelector(".rank").textContent = String(i + 1);
      li.querySelector('[data-move="up"]').disabled = i === 0;
      li.querySelector('[data-move="down"]').disabled = i === order.length - 1;
      const state = li.querySelector(`[data-state="${id}"]`);
      state.textContent = own ? "Your key" : server ? "Server key" : "Not set";
      state.classList.toggle("ok", own || server);
      state.classList.remove("bad");
    });

    // Section badges.
    const indexers =
      (cfg.newznab?.length || 0) +
      (cfg.torznab?.length || 0) +
      (cfg.prowlarr ? 1 : 0) +
      (cfg.easynews ? 1 : 0) +
      (cfg.arabp2p ? 1 : 0);
    for (const [key, count] of [
      ["debrid", ownKeys],
      ["indexers", indexers],
    ]) {
      const badge = document.querySelector(`[data-count="${key}"]`);
      if (!badge) continue;
      badge.textContent = String(count);
      badge.hidden = !count;
    }

    // Summary.
    const active = order
      .map((li) => li.dataset.provider)
      .filter((id) => cfg.debrid[id] || (serverOn && (SERVER.debrid || []).includes(id)))
      .map((id) => LABELS[id]);
    const sources = Object.values(SOURCES).filter((id) => checked(id)).length;
    const catalogs = [
      "Standard",
      checked("fileCatalogs") ? "File hosts" : "",
      checked("libraryCatalog") ? "Your library" : "",
      checked("adultCatalogs") ? "Adult" : "",
    ].filter(Boolean);
    const filters = cfg.filters || {};
    const q = (filters.qualities || DEF.filters.qualities)[0] || "any";
    const metadata = [cfg.tmdb?.apiKey ? "TMDB" : "", cfg.tvdb?.apiKey ? "TVDB" : ""].filter(Boolean).join("+");
    const list = $("summary");
    list.replaceChildren(
      summaryRow("Playback", active.length ? active.join(" → ") : "P2P (no debrid)"),
      summaryRow(
        "Sources",
        `${sources} public${indexers ? ` + ${indexers} indexer${indexers === 1 ? "" : "s"}` : ""}${
          metadata ? ` · ${metadata}` : ""
        }`,
      ),
      summaryRow("Catalogs", catalogs.join(", ")),
      summaryRow("Best quality", `${q} · ≤${filters.maxSizeGB ?? DEF.filters.maxSizeGB} GB`),
    );

    // Preset chips reflect the current values.
    for (const chip of document.querySelectorAll("[data-preset]")) {
      const preset = PRESETS[chip.dataset.preset];
      const match =
        preset && val("qualities").replace(/\s+/g, "") === preset.qualities && num("maxSizeGB") === preset.maxSizeGB;
      chip.setAttribute("aria-pressed", match ? "true" : "false");
    }
  }

  function showSaved(text) {
    const row = $("savedRow");
    if (!row) return;
    row.hidden = !text;
    $("savedText").textContent = text || "";
  }

  function persist(encoded, valid) {
    if (!storage) return;
    try {
      if (checked("remember")) {
        if (valid && encoded !== saved) {
          storage.setItem(STORE_KEY, encoded);
          saved = encoded;
          showSaved("Saved on this device.");
        }
      } else if (saved) {
        storage.removeItem(STORE_KEY);
        saved = null;
        showSaved("");
      }
    } catch {
      showSaved("This browser blocked local storage; settings were not saved.");
    }
  }

  let renderTimer;
  const scheduleRender = () => {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(render, 120);
  };

  // ----------------------------------------------------------------- events
  $("lang1")?.addEventListener("change", syncLanguageFields);
  $("lang2")?.addEventListener("change", () => {
    if (!val("lang1")) syncLanguageFields();
  });
  form.addEventListener("input", scheduleRender);
  form.addEventListener("change", scheduleRender);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    render();
  });

  // Entering adult credentials is an explicit opt-in; reflect it in the catalog switch.
  for (const id of ["tpdb", "fansdb", "stashKey", "webAdult", "showInMain"]) {
    $(id)?.addEventListener("change", () => {
      const el = $(id);
      const on = el.type === "checkbox" ? el.checked : Boolean(el.value.trim());
      if (on && !checked("adultCatalogs")) {
        setChecked("adultCatalogs", true);
        toast("Adult catalogs turned on");
        scheduleRender();
      }
    });
  }

  form.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const move = target.closest("[data-move]");
    if (move) {
      const li = move.closest("li");
      const sibling = move.dataset.move === "up" ? li.previousElementSibling : li.nextElementSibling;
      if (sibling) {
        if (move.dataset.move === "up") sibling.before(li);
        else sibling.after(li);
        render();
        // Keep focus on the same control so keyboard users can keep moving it.
        const again = li.querySelector(`[data-move="${move.dataset.move}"]`);
        (again.disabled ? li.querySelector("[data-move]:not([disabled])") : again)?.focus();
        const label = li.querySelector(".name label")?.firstChild?.textContent?.trim();
        toast(`${label} moved to position ${[...li.parentElement.children].indexOf(li) + 1}`);
      }
      return;
    }

    const indexerButton = target.closest("[data-indexer]");
    if (indexerButton) {
      let info;
      try {
        info = JSON.parse(indexerButton.getAttribute("data-indexer") || "{}");
      } catch {
        return;
      }
      const existing = [...$("newznab").children].find(
        (row) => row.querySelector('[data-k="url"]').value.trim() === info.url,
      );
      const row = existing || addRow("newznab", info);
      row?.querySelector('[data-k="key"]')?.focus();
      toast(
        existing ? `${info.name} is already added — paste your API key` : `${info.name} added — paste your API key`,
      );
      scheduleRender();
      return;
    }

    const add = target.closest("[data-add]");
    if (add) {
      const row = addRow(add.dataset.add);
      row?.querySelector("input")?.focus();
      scheduleRender();
      return;
    }

    const remove = target.closest("[data-remove]");
    if (remove) {
      const row = remove.closest(".row-item");
      const list = row.parentElement;
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      (next?.querySelector("[data-remove]") || list.nextElementSibling)?.focus();
      scheduleRender();
      return;
    }

    const reveal = target.closest("[data-reveal]");
    if (reveal) {
      const field = $(reveal.dataset.reveal);
      const show = field.type === "password";
      field.type = show ? "text" : "password";
      reveal.setAttribute("aria-pressed", show ? "true" : "false");
      reveal.setAttribute("aria-label", show ? "Hide value" : "Show value");
      return;
    }

    const all = target.closest("[data-all]");
    if (all) {
      for (const id of Object.values(SOURCES)) setChecked(id, all.dataset.value === "1");
      render();
      return;
    }

    const preset = target.closest("[data-preset]");
    if (preset) {
      const p = PRESETS[preset.dataset.preset];
      setVal("qualities", p.qualities);
      setVal("maxSizeGB", p.maxSizeGB);
      render();
    }
  });

  // Secrets typed into password fields are a natural place for stray spaces.
  for (const el of form.querySelectorAll('input[type="password"]')) {
    el.addEventListener("blur", () => {
      el.value = el.value.trim();
    });
  }

  $("fillDorks")?.addEventListener("click", () => {
    const area = $("dorks");
    const existing = area.value
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    area.value = [...new Set([...existing, ...(DATA.starterDorks || [])])].join("\n");
    render();
  });

  async function copyLink() {
    if (blocked) return toast("Fix the highlighted fields first");
    const ok = await window.Quantum?.copyText(lastUrl);
    toast(ok ? "Install link copied" : "Copy failed — select the link manually");
  }
  $("copy")?.addEventListener("click", copyLink);
  $("copy-m")?.addEventListener("click", copyLink);
  for (const id of ["install", "install-m", "download"]) {
    $(id)?.addEventListener("click", (event) => {
      if (blocked) {
        event.preventDefault();
        toast("Fix the highlighted fields first");
      }
    });
  }

  // Import an existing link: accept https://, stremio:// or a bare config segment.
  function extractConfig(text) {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    const path = trimmed.replace(/^[a-z]+:\/\/[^/]+/i, "").split(/[?#]/)[0];
    const parts = path.split("/").filter(Boolean);
    const marker = parts.findIndex((p) => p === "manifest.json" || p === "configure");
    const candidate = marker > 0 ? parts[marker - 1] : parts.length === 1 ? parts[0] : undefined;
    return candidate && /^[A-Za-z0-9_.-]+$/.test(candidate) ? candidate : undefined;
  }
  $("importBtn")?.addEventListener("click", () => {
    const input = $("import");
    const encoded = extractConfig(input.value);
    let ok = false;
    if (encoded) {
      try {
        // Encrypted links can only be read by the server; let the configure page open them.
        ok = encoded.includes(".") || isObj(decode(encoded));
      } catch {
        ok = false;
      }
    }
    markInvalid(input, !ok);
    if (!ok) {
      toast("That doesn't look like a Quantum addon link");
      input.focus();
      return;
    }
    window.location.href = `${BASE}/${encoded}/configure`;
  });
  $("import")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      $("importBtn").click();
    }
  });

  let resetArmed;
  $("reset")?.addEventListener("click", () => {
    const btn = $("reset");
    if (!resetArmed) {
      btn.textContent = "Click again to reset everything";
      resetArmed = setTimeout(() => {
        resetArmed = undefined;
        btn.textContent = "Reset to defaults";
      }, 4000);
      return;
    }
    try {
      storage?.removeItem(STORE_KEY);
    } catch {
      // ignore
    }
    window.location.href = `${BASE}/configure`;
  });

  // Highlight the section in view.
  const links = [...document.querySelectorAll(".config-nav a")];
  if ("IntersectionObserver" in window && links.length) {
    const byId = new Map(links.map((a) => [a.getAttribute("href").slice(1), a]));
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          for (const a of links) a.classList.remove("on");
          const link = byId.get(entry.target.id);
          if (link) {
            link.classList.add("on");
            // On narrow screens the nav is a horizontal strip; keep the active item visible.
            const nav = link.parentElement;
            if (nav && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = link.offsetLeft - 24;
          }
        }
      },
      { rootMargin: "-30% 0px -60% 0px" },
    );
    for (const id of byId.keys()) {
      const section = $(id);
      if (section) observer.observe(section);
    }
  }

  window.addEventListener("pagehide", () => {
    if (!PROFILE) return;
    const { cfg, errors } = build();
    if (errors.length) return;
    const payload = JSON.stringify(cfg);
    if (payload === profileLastSaved) return;
    try {
      const target = `${PROFILE_PATH}/${PROFILE}`;
      const blob = new Blob([JSON.stringify({ config: cfg })], { type: "application/json" });
      if (navigator.sendBeacon?.(target, blob)) profileLastSaved = payload;
    } catch {
      // The regular save on the next visit covers it.
    }
  });

  hydrate(USER);
  const rememberBox = $("remember");
  if (rememberBox) {
    if (!storage) {
      rememberBox.disabled = true;
      rememberBox
        .closest(".toggle")
        ?.querySelector("small")
        ?.replaceChildren("Unavailable: this browser blocks local storage.");
    }
    rememberBox.checked = Boolean(saved);
  }
  if (restored) showSaved("Loaded the settings saved on this device.");
  $("forget")?.addEventListener("click", () => {
    try {
      storage?.removeItem(STORE_KEY);
    } catch {
      // ignore
    }
    saved = null;
    if (rememberBox) rememberBox.checked = false;
    showSaved("");
    toast("Saved settings removed from this device");
    if (restored) window.location.href = `${BASE}/configure`;
  });
  render();
})();
