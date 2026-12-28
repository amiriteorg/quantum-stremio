// Quantum Companion PWA — vanilla JS, strict CSP (no inline scripts/styles, no eval).
(() => {
  const DATA = (() => {
    try {
      return JSON.parse(document.getElementById("appdata")?.textContent || "{}");
    } catch {
      return {};
    }
  })();
  const VERSION = String(DATA.version || "unknown");
  const HLS_URL = String(DATA.hlsUrl || "/assets/hls.min.js");

  const STORE = {
    cfg: "quantum:app:cfg",
    adult: "quantum:app:adult",
    unblur: "quantum:app:unblur",
    watch: "quantum:app:watchlist",
    cont: "quantum:app:continue",
    recent: "quantum:app:recent",
  };
  const TABS = ["home", "search", "files", "library", "settings"];
  const PROVIDER_BADGES = {
    realdebrid: "RD",
    torbox: "TB",
    alldebrid: "AD",
    offcloud: "OC",
    debridlink: "DL",
    premiumize: "PM",
  };
  const QUALITY_ORDER = ["2160p", "1080p", "720p", "480p"];
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ESC[ch]);
  const normalizeText = (value) =>
    String(value || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

  const storage = (() => {
    try {
      const probe = "__qapp";
      localStorage.setItem(probe, "1");
      localStorage.removeItem(probe);
      return localStorage;
    } catch {
      return null;
    }
  })();

  function readText(key) {
    try {
      return storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
  function writeText(key, value) {
    try {
      if (value === null || value === undefined) storage?.removeItem(key);
      else storage?.setItem(key, String(value));
    } catch {
      // Private mode or quota: state still works for this session.
    }
  }
  function readList(key) {
    try {
      const raw = JSON.parse(readText(key) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }
  function writeList(key, list) {
    writeText(key, JSON.stringify(list));
  }

  const ICONS = {
    play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5Z"/></svg>',
    download:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>',
    check:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    external:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6"/><path d="M10 14 20 4"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg>',
    cloud:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .7-7.94A6 6 0 0 0 6.1 9.3 4.5 4.5 0 0 0 7 18Z"/><path d="M12 12v6"/><path d="m9.5 14.5 2.5-2.5 2.5 2.5"/></svg>',
    search:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    film: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 8h4M3 16h4M17 8h4M17 16h4"/></svg>',
    folder:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>',
    settings:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h10"/><path d="M18 6h2"/><circle cx="16" cy="6" r="2"/><path d="M4 12h3"/><path d="M11 12h9"/><circle cx="9" cy="12" r="2"/><path d="M4 18h12"/><path d="M20 18h0"/><circle cx="18" cy="18" r="2"/></svg>',
    sparkles:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><path d="m6 6 2 2M16 16l2 2M6 18l2-2M16 8l2-2"/></svg>',
    alert:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>',
    refresh:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6"/><path d="M20 4v7h-7"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
    shield:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3Z"/><path d="m9 12 2 2 4-4"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
    filter:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8L3 5Z"/></svg>',
    phone:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 18h2"/></svg>',
  };
  const icon = (name) => ICONS[name] || "";

  // ------------------------------------------------------------------ state
  function cfgFromPath(pathname) {
    const m = pathname.match(/^\/app\/([A-Za-z0-9_.-]{1,65000})\/?$/);
    if (m?.[1]) return m[1];
    const m2 = pathname.match(/^\/([A-Za-z0-9_.-]{1,65000})\/app\/?$/);
    if (m2?.[1] && m2[1] !== "app") return m2[1];
    return "";
  }
  function validCfg(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 65000 && /^[A-Za-z0-9_.-]+$/.test(value);
  }
  function initialCfg() {
    const fromPath = cfgFromPath(location.pathname);
    if (fromPath) return fromPath;
    const queryCfg = new URLSearchParams(location.search).get("cfg");
    if (queryCfg === "default") return "";
    if (queryCfg && validCfg(queryCfg)) return queryCfg;
    const saved = readText(STORE.cfg);
    if (saved === "default") return "";
    if (saved && validCfg(saved)) return saved;
    const configured = readText("quantum:config");
    if (configured && configured !== "default" && validCfg(configured)) return configured;
    return "";
  }
  const initialParams = new URLSearchParams(location.search);
  const initialTab = TABS.includes(initialParams.get("tab") || "") ? initialParams.get("tab") : "home";

  function defaultFilters() {
    const excludeHdr = Boolean(state.bootstrap?.config?.filters?.excludeHdr);
    return {
      protocols: new Set(),
      qualities: new Set(),
      hdr: excludeHdr ? "exclude" : "any",
      codec: "",
      audio: "",
      lang: "",
      hoster: "",
      site: "",
      tag: "",
      performer: "",
      minSeeders: "",
      minSize: "",
      maxSize: "",
      cachedOnly: false,
      provider: "",
      adultOnly: false,
      sort: "relevance",
    };
  }

  const state = {
    cfg: initialCfg(),
    bootstrap: null,
    bootstrapError: "",
    tab: initialTab,
    adult: readText(STORE.adult) === "1",
    unblur: readText(STORE.unblur) === "1",
    watchlist: readList(STORE.watch),
    continueList: readList(STORE.cont),
    recent: readList(STORE.recent)
      .filter((item) => typeof item === "string")
      .slice(0, 12),
    itemIndex: new Map(),
    installPrompt: null,
    home: { rows: null, loading: false, error: "", loadedAt: 0, seq: 0, controller: null },
    search: {
      q: initialParams.get("q") || "",
      type: ["all", "movie", "series"].includes(initialParams.get("type") || "") ? initialParams.get("type") : "all",
      filters: null,
      items: [],
      rawFacets: null,
      total: 0,
      rawHasMore: false,
      offset: 0,
      limit: 60,
      loading: false,
      loadingMore: false,
      quickOnly: false,
      quickLoading: false,
      liveError: false,
      error: "",
      tookMs: 0,
      searched: false,
      showFilters: false,
      pendingResume: null,
      seq: 0,
      controllers: [],
      fullDone: false,
    },
    files: {
      q: initialTab === "files" ? initialParams.get("q") || "" : "",
      hoster: initialTab === "files" ? initialParams.get("hoster") || "" : "",
      quality: "",
      type: "all",
      lang: "",
      sort: "newest",
      items: [],
      total: 0,
      hasMore: false,
      offset: 0,
      loading: false,
      loadingMore: false,
      error: "",
      loaded: false,
      seq: 0,
      controller: null,
    },
    toastTimer: null,
    lastFocus: null,
  };
  state.search.filters = defaultFilters();
  if (!state.watchlist) state.watchlist = [];

  // ------------------------------------------------------------------ helpers
  function apiUrl(path, params) {
    const url = new URL(path, location.origin);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }
  function cfgParams(extra = {}) {
    return { ...(state.cfg ? { cfg: state.cfg } : {}), ...extra };
  }
  async function fetchJson(url, options = {}) {
    const response = await fetch(url, {
      credentials: "same-origin",
      headers: { accept: "application/json", ...(options.headers || {}) },
      ...options,
    });
    let body = {};
    try {
      body = await response.json();
    } catch {
      body = {};
    }
    if (!response.ok) throw new Error(body?.error || `Request failed (${response.status})`);
    return body;
  }
  function formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return "";
    if (value >= 1e9) return `${(value / 1e9).toFixed(value >= 10e9 ? 0 : 1)} GB`;
    if (value >= 1e6) return `${(value / 1e6).toFixed(value >= 100e6 ? 0 : 1)} MB`;
    if (value >= 1e3) return `${(value / 1e3).toFixed(0)} KB`;
    return `${value} B`;
  }
  function formatNumber(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString("en") : "";
  }
  function formatDuration(seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h
      ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
      : `${m}:${String(sec).padStart(2, "0")}`;
  }
  function formatDate(value) {
    if (!value) return "";
    const time = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(time) || time <= 0) return "";
    const diff = Date.now() - time;
    if (diff < 3600_000) return `${Math.max(1, Math.round(diff / 60_000))}m ago`;
    if (diff < 86_400_000) return `${Math.round(diff / 3600_000)}h ago`;
    if (diff < 30 * 86_400_000) return `${Math.round(diff / 86_400_000)}d ago`;
    try {
      return new Date(time).toLocaleDateString();
    } catch {
      return "";
    }
  }
  function providerBadge(id) {
    return (
      state.bootstrap?.config?.providers?.find((provider) => provider.id === id)?.badge ||
      PROVIDER_BADGES[id] ||
      String(id || "").toUpperCase()
    );
  }
  function toast(message) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.className = "sr-only";
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        area.remove();
        return ok;
      } catch {
        return false;
      }
    }
  }
  function syncModalOpen() {
    const open = document.querySelector(
      "#playerRoot .player-modal, #modalRoot .modal-backdrop, #modalRoot .modal-card",
    );
    document.body.classList.toggle("modal-open", Boolean(open));
  }
  function newId() {
    return `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  }
  // ------------------------------------------------------------------ URL + tabs
  function syncUrl() {
    const params = new URLSearchParams();
    if (state.tab !== "home") params.set("tab", state.tab);
    if (state.tab === "search") {
      if (state.search.q) params.set("q", state.search.q);
      if (state.search.type !== "all") params.set("type", state.search.type);
    }
    if (state.tab === "files") {
      if (state.files.q) params.set("q", state.files.q);
      if (state.files.hoster) params.set("hoster", state.files.hoster);
    }
    const query = params.toString();
    const path = state.cfg ? `/app/${state.cfg}` : "/app";
    try {
      history.replaceState(null, "", `${path}${query ? `?${query}` : ""}`);
    } catch {
      // Embedded webviews can refuse history updates; navigation still works.
    }
  }
  function syncTabs() {
    document.querySelectorAll(".app-tab").forEach((tab) => {
      if (tab instanceof HTMLElement) {
        if (tab.dataset.nav === state.tab) tab.setAttribute("aria-current", "page");
        else tab.removeAttribute("aria-current");
      }
    });
  }
  function renderHeader() {
    const text = document.getElementById("connectionText");
    const dot = document.getElementById("connectionDot");
    if (!text || !dot) return;
    dot.classList.remove("ok", "warn", "bad");
    if (state.bootstrap) {
      const config = state.bootstrap.config || {};
      const label =
        config.name ||
        (config.profile
          ? "Saved profile"
          : config.sealed
            ? "Sealed profile"
            : config.hasCfg
              ? "Personal link"
              : "Default addon");
      const providers = config.providers?.length ? ` · ${config.providers.map((p) => p.badge).join("+")}` : "";
      text.textContent = `${label}${providers}`;
      dot.classList.add(config.providers?.length ? "ok" : "warn");
      return;
    }
    if (state.bootstrapError) {
      text.textContent = "Settings error";
      dot.classList.add("bad");
      return;
    }
    text.textContent = "Connecting…";
    dot.classList.add("warn");
  }
  function tabTitle(tab) {
    if (tab === "search") return state.search.q ? `${state.search.q} · Quantum` : "Search · Quantum";
    if (tab === "files") return "File index · Quantum";
    if (tab === "library") return "Library · Quantum";
    if (tab === "settings") return "Settings · Quantum";
    return "Quantum · Companion";
  }
  function setTab(tab) {
    if (!TABS.includes(tab)) tab = "home";
    if (state.tab === tab) {
      if (tab === "home") ensureHomeLoaded();
      return;
    }
    state.tab = tab;
    syncUrl();
    renderView();
  }
  function renderView() {
    syncTabs();
    document.title = tabTitle(state.tab);
    if (state.tab === "home") {
      renderHomeView();
      ensureHomeLoaded();
    } else if (state.tab === "search") {
      renderSearchView();
      if (state.search.q && !state.search.searched && !state.search.loading) runSearch();
    } else if (state.tab === "files") {
      renderFilesView();
      if (!state.files.loaded && !state.files.loading) runFilesSearch();
    } else if (state.tab === "library") {
      renderLibraryView();
    } else {
      renderSettingsView();
    }
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  // ------------------------------------------------------------------ bootstrap
  async function loadBootstrap() {
    try {
      const data = await fetchJson(apiUrl("/api/app/bootstrap", cfgParams()));
      state.bootstrap = data;
      state.bootstrapError = "";
      if (state.search.filters && !state.search.filters._touched) {
        state.search.filters.hdr = data?.config?.filters?.excludeHdr ? "exclude" : "any";
      }
    } catch (error) {
      state.bootstrap = null;
      state.bootstrapError = error?.message || "Could not read your addon settings";
    }
    renderHeader();
    updateInstallButton();
  }
  function applyCfg(cfg) {
    state.cfg = cfg || "";
    writeText(STORE.cfg, state.cfg || "default");
    state.bootstrap = null;
    state.bootstrapError = "";
    if (state.home.controller) state.home.controller.abort();
    state.home.seq += 1;
    state.home.loading = false;
    state.home.rows = null;
    state.home.loadedAt = 0;
    state.home.error = "";
    state.search.items = [];
    state.search.rawFacets = null;
    state.search.total = 0;
    state.search.rawHasMore = false;
    state.search.offset = 0;
    state.search.searched = false;
    state.search.error = "";
    state.search.quickOnly = false;
    state.search.liveError = false;
    state.search.pendingResume = null;
    state.files.items = [];
    state.files.total = 0;
    state.files.hasMore = false;
    state.files.offset = 0;
    state.files.loaded = false;
    state.files.error = "";
    state.itemIndex.clear();
    syncUrl();
  }
  function extractCfgFromInput(text) {
    const raw = String(text || "").trim();
    if (!raw) return undefined;
    if (raw === "default") return "";
    if (validCfg(raw) && (raw.includes(".") || raw.startsWith("p_") || raw.length >= 24)) return raw;
    let url;
    try {
      url = new URL(raw.replace(/^stremio:\/\//i, "https://"));
    } catch {
      return validCfg(raw) ? raw : undefined;
    }
    if (!url.protocol.startsWith("http")) return undefined;
    const parts = url.pathname.split("/").filter(Boolean);
    let candidate = "";
    const appAt = parts.indexOf("app");
    if (appAt >= 0) {
      if (parts[appAt + 1]) candidate = parts[appAt + 1];
      else if (appAt > 0) candidate = parts[appAt - 1];
    }
    if (!candidate) {
      const last = parts[parts.length - 1] || "";
      if (last === "manifest.json" || last === "configure") candidate = parts[parts.length - 2] || "";
      else if (parts.length === 1) candidate = parts[0];
    }
    if (!candidate || candidate === "default") return "";
    return validCfg(candidate) ? candidate : undefined;
  }

  // ------------------------------------------------------------------ icons / badges
  function posterMarkup(src, fallback, alt, extraClass = "", adult = false) {
    const fallbackAttr = fallback && fallback !== src ? ` data-fallback="${esc(fallback)}"` : "";
    const img = src
      ? `<img class="${esc(extraClass)}" src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer"${fallbackAttr}/>`
      : "";
    return `
      <div class="poster-fallback" aria-hidden="true">${icon("film")}</div>
      ${img}
      ${adult ? '<span class="blur-badge">18+</span>' : ""}`;
  }

  function watchKeyFor(q, type) {
    return `${normalizeText(q || "")}|${type || "all"}`;
  }
  function itemContextFor(view) {
    if (view === "files") {
      return {
        q: state.files.q || "",
        type: state.files.type === "series" ? "series" : state.files.type === "movie" ? "movie" : "all",
      };
    }
    return { q: state.search.q || "", type: state.search.type || "all" };
  }
  function watchEntryForItem(item, view) {
    const ctx = itemContextFor(view);
    const q = ctx.q || item.playback?.retryQuery || item.title;
    const title = ctx.q || item.title;
    return {
      key: watchKeyFor(q, ctx.type),
      id: item.id,
      title,
      q,
      type: ctx.type,
      poster: item.poster || null,
      adult: Boolean(item.adult && state.adult),
      addedAt: Date.now(),
    };
  }
  function isWatchedEntry(entry) {
    return state.watchlist.some((item) => item.key === entry.key);
  }
  function saveWatchlist() {
    writeList(STORE.watch, state.watchlist);
  }
  function toggleWatchEntry(entry) {
    const existing = state.watchlist.findIndex((item) => item.key === entry.key);
    if (existing >= 0) {
      state.watchlist.splice(existing, 1);
      toast("Removed from watchlist");
    } else {
      state.watchlist.unshift(entry);
      state.watchlist = state.watchlist.slice(0, 120);
      toast("Added to watchlist");
    }
    saveWatchlist();
    refreshAfterLocalChange();
  }
  function refreshAfterLocalChange() {
    if (state.tab === "search") renderSearchResults();
    else if (state.tab === "files") renderFilesResults();
    else if (state.tab === "home") {
      renderHomeLocalRows();
      renderHomeRows();
    } else if (state.tab === "library") renderLibraryView();
  }
  function rememberRecent(q) {
    const value = String(q || "").trim();
    if (value.length < 2) return;
    state.recent = [value, ...state.recent.filter((item) => item.toLowerCase() !== value.toLowerCase())].slice(0, 12);
    writeList(STORE.recent, state.recent);
  }

  function badgesHtml(item) {
    const badges = [];
    const add = (text, cls = "") => {
      if (text) badges.push(`<span class="badge-item${cls ? ` ${cls}` : ""}">${esc(text)}</span>`);
    };
    if (item.adult) add("18+", "adult");
    if (item.protocol === "torrent") add("Torrent");
    else if (item.protocol === "nzb") add("Usenet");
    else if (item.indexed) add("File index");
    else if (item.hoster) add("Hoster");
    else add("Stream");
    if (item.sourceId === "library") add("Library", "info");
    if (item.quality) add(item.quality);
    if (item.hdr) add(item.hdr);
    if (item.releaseSource === "REMUX") add("REMUX");
    if (item.codec) add(item.codec);
    if (item.audio) add(item.audio);
    if (item.size) add(formatBytes(item.size));
    if (item.seeders !== null && item.seeders !== undefined) add(`${formatNumber(item.seeders)} seeders`);
    if (item.langBadge) add(item.langBadge);
    if (item.cachedBy?.length) add(`Cached · ${item.cachedBy.map(providerBadge).join("+")}`, "ok");
    if (item.warming) add("Caching…", "info");
    if (item.site) add(item.site, item.adult ? "adult" : "");
    if (item.hosterLabel) add(item.hosterLabel);
    if (item.unlockers?.length) add(`Unlocked by ${item.unlockers.join("+")}`, "ok");
    else if (item.hostLogin) add(`Login: ${item.hostLoginLabel || "host"}`, "ok");
    if (item.locked) add("Locked", "warn");
    if (item.playback?.cloudProvider)
      add(`Cloud: ${item.playback.cloudProviderLabel || item.playback.cloudProvider}`, "info");
    return badges.slice(0, 14).join("");
  }

  function renderResultCard(item, view) {
    const ctx = itemContextFor(view);
    const entry = watchEntryForItem(item, view);
    const watched = isWatchedEntry(entry);
    const fallback = item.adult && state.bootstrap?.baseUrl ? `${state.bootstrap.baseUrl}/assets/adult-cover.png` : "";
    const poster = item.poster
      ? posterMarkup(item.poster, fallback, "", "result-poster-img", item.adult)
      : `<div class="poster-fallback" aria-hidden="true">${icon("film")}</div>${item.adult ? '<span class="blur-badge">18+</span>' : ""}`;
    const actions = [];
    if (item.playable && item.playback?.play) {
      actions.push(
        `<button class="btn small primary" type="button" data-play-id="${esc(item.id)}">${icon("play")}Play</button>`,
      );
      if (item.playback.cloud) {
        actions.push(
          `<a class="btn small ghost" href="${esc(item.playback.cloud)}" target="_blank" rel="noreferrer" title="Save to ${esc(item.playback.cloudProviderLabel || "cloud")}">${icon("cloud")}Cloud</a>`,
        );
      }
      if (item.playback.download) {
        actions.push(
          `<a class="icon-btn small" href="${esc(item.playback.download)}" target="_blank" rel="noreferrer" title="Download this stream" aria-label="Download">${icon("download")}</a>`,
        );
      }
    } else if (item.locked) {
      if (item.playback?.pageUrl) {
        actions.push(
          `<a class="btn small secondary" href="${esc(item.playback.pageUrl)}" target="_blank" rel="noreferrer">${icon("external")}Host page</a>`,
        );
      }
      actions.push(
        `<button class="btn small ghost" type="button" data-alt-query="${esc(item.playback?.retryQuery || ctx.q || item.title)}">${icon("search")}Find streams</button>`,
      );
    } else if (item.requiresAccount) {
      const configure = state.bootstrap?.links?.configureUrl || "/configure";
      actions.push(
        `<a class="btn small secondary" href="${esc(configure)}" target="_blank" rel="noreferrer">${icon("lock")}Configure</a>`,
      );
    }
    if (item.playback?.magnet || item.playback?.play) {
      actions.push(
        `<button class="icon-btn small" type="button" data-copy-id="${esc(item.id)}" data-copy-view="${esc(view)}" title="${item.playback?.magnet ? "Copy magnet" : "Copy stream link"}" aria-label="${item.playback?.magnet ? "Copy magnet" : "Copy stream link"}">${icon("copy")}</button>`,
      );
    }
    if (!item.locked && item.playback?.pageUrl) {
      actions.push(
        `<a class="icon-btn small" href="${esc(item.playback.pageUrl)}" target="_blank" rel="noreferrer" title="Open source page" aria-label="Open source page">${icon("external")}</a>`,
      );
    }
    actions.push(
      `<button class="icon-btn small${watched ? " done" : ""}" type="button" data-watch-id="${esc(item.id)}" data-watch-view="${esc(view)}" aria-pressed="${watched}" title="${watched ? "Remove from watchlist" : "Add to watchlist"}" aria-label="${watched ? "Remove from watchlist" : "Add to watchlist"}">${icon(watched ? "check" : "plus")}</button>`,
    );
    const metaBits = [item.source];
    if (item.indexed) metaBits.push("index");
    if (item.hosterLabel) metaBits.push(item.hosterLabel);
    if (item.year) metaBits.push(String(item.year));
    const stamp = formatDate(item.pubDate || item.addedAt);
    if (stamp) metaBits.push(stamp);
    const tags = [...(item.tags || []).slice(0, 6)];
    const performers = (item.performers || []).slice(0, 4);
    const tagsHtml =
      tags.length || performers.length
        ? `<div class="result-tags">${performers.length ? `<span>With ${esc(performers.join(", "))}</span>` : ""}${tags.map((tag) => `<span>${esc(tag)}</span>`).join("")}</div>`
        : "";
    const reason = item.reason ? `<p class="locked-note">${esc(item.reason)}</p>` : "";
    const revealAttrs = item.adult
      ? ' data-reveal-preview role="button" tabindex="0" aria-label="Reveal adult preview"'
      : "";
    return `<article class="result-card" data-item-id="${esc(item.id)}">
      <div class="poster-wrap${item.adult ? " adult" : ""}"${revealAttrs}>${poster}</div>
      <div class="result-body">
        <h3 class="result-title">${esc(item.title)}</h3>
        <div class="badges">${badgesHtml(item)}</div>
        ${item.description ? `<p class="result-desc">${esc(item.description)}</p>` : ""}
        ${tagsHtml}
        <div class="result-meta"><span>${esc(metaBits.filter(Boolean).join(" · "))}</span></div>
        ${reason}
        <div class="result-actions">${actions.join("")}</div>
      </div>
    </article>`;
  }

  function registerItems(items) {
    for (const item of items) if (item?.id) state.itemIndex.set(item.id, item);
  }
  function findItem(id) {
    return state.itemIndex.get(id) || null;
  }

  // ------------------------------------------------------------------ player
  let hlsScriptPromise = null;
  function loadHlsScript() {
    if (window.Hls) return Promise.resolve();
    if (!hlsScriptPromise) {
      hlsScriptPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = HLS_URL;
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => {
          hlsScriptPromise = null;
          reject(new Error("The HLS player failed to load"));
        };
        document.head.appendChild(script);
      });
    }
    return hlsScriptPromise;
  }

  function saveContinueEntry(entry) {
    const key = `${normalizeText(entry.q)}|${entry.type || "all"}|${normalizeText(entry.title)}`;
    const position = Math.max(0, Number(entry.position) || 0);
    const duration = Number(entry.duration);
    if (!Number.isFinite(position) || position < 3) return;
    state.continueList = state.continueList.filter((item) => item.key !== key);
    if (Number.isFinite(duration) && duration > 0 && position >= duration - 12) {
      writeList(STORE.cont, state.continueList);
      return;
    }
    state.continueList.unshift({
      key,
      title: entry.title,
      q: entry.q,
      type: entry.type || "all",
      poster: entry.poster || null,
      adult: Boolean(entry.adult),
      position,
      duration: Number.isFinite(duration) ? duration : 0,
      updatedAt: Date.now(),
    });
    state.continueList = state.continueList.slice(0, 30);
    writeList(STORE.cont, state.continueList);
  }
  function removeContinueItem(key) {
    state.continueList = state.continueList.filter((item) => item.key !== key);
    writeList(STORE.cont, state.continueList);
  }

  function openPlayer(item, opts = {}) {
    const root = document.getElementById("playerRoot");
    if (!root) return;
    if (!item?.playable || !item.playback?.play) {
      toast(item?.reason || "This result is not playable in the browser");
      return;
    }
    if (state.playerCleanup) {
      try {
        state.playerCleanup();
      } catch {
        // ignore
      }
    }
    const context = opts.context || {
      q: state.search.q || item.title,
      type: state.search.type || "all",
    };
    const startAt = Number(opts.startAt) || 0;
    const posterUrl = item.poster || "";
    root.innerHTML = `<div class="player-modal" role="dialog" aria-modal="true" aria-label="${esc(item.title)}">
      <div class="player-box">
        <header class="player-head">
          <div class="player-head-title"><strong>${esc(item.title)}</strong><span>${esc([item.quality, item.hdr, item.source, item.hosterLabel].filter(Boolean).join(" · "))}</span></div>
          <button class="icon-btn small" type="button" data-close-player aria-label="Close player" title="Close">${icon("x")}</button>
        </header>
        <div class="player-stage">
          <video class="player-video" id="playerVideo" controls playsinline preload="metadata"${posterUrl ? ` poster="${esc(posterUrl)}"` : ""}></video>
          <div class="player-status" id="playerStatus" role="status">Resolving stream…</div>
          <div class="player-error" id="playerError" hidden>
            <p id="playerErrorText"></p>
            <div class="actions-row">
              <button class="btn small secondary" type="button" data-player-retry>${icon("refresh")}Try again</button>
              <a class="btn small ghost" href="${esc(item.playback.play)}" target="_blank" rel="noreferrer">Open stream link</a>
            </div>
          </div>
        </div>
        <footer class="player-foot">
          <button class="icon-btn small" type="button" data-player-copy title="Copy stream link" aria-label="Copy stream link">${icon("copy")}</button>
          ${item.playback.download ? `<a class="icon-btn small" href="${esc(item.playback.download)}" target="_blank" rel="noreferrer" title="Download" aria-label="Download">${icon("download")}</a>` : ""}
          ${item.playback.cloud ? `<a class="btn small ghost" href="${esc(item.playback.cloud)}" target="_blank" rel="noreferrer">${icon("cloud")}Save to cloud</a>` : ""}
          ${item.adult ? '<span class="badge-item adult">18+</span>' : ""}
        </footer>
      </div>
    </div>`;
    const modal = root.querySelector(".player-modal");
    const video = root.querySelector("#playerVideo");
    const status = root.querySelector("#playerStatus");
    const errorBox = root.querySelector("#playerError");
    const errorText = root.querySelector("#playerErrorText");
    const closeBtn = root.querySelector("[data-close-player]");
    const copyBtn = root.querySelector("[data-player-copy]");
    const retryBtn = root.querySelector("[data-player-retry]");
    state.lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.classList.add("modal-open");
    let hls = null;
    let usingHls = false;
    let triedHls = false;
    let ended = false;
    let lastSaved = 0;
    let closed = false;
    let startApplied = false;

    function persist(force = false) {
      const current = Number(video.currentTime) || 0;
      const duration = Number(video.duration);
      if (current < 3) return;
      if (!force && Date.now() - lastSaved < 5000) return;
      lastSaved = Date.now();
      saveContinueEntry({
        title: item.title,
        q: context.q || item.title,
        type: context.type || "all",
        poster: item.poster || null,
        adult: Boolean(item.adult && state.adult),
        position: current,
        duration: Number.isFinite(duration) ? duration : 0,
      });
    }
    function cleanup() {
      if (closed) return;
      closed = true;
      if (!ended) persist(true);
      try {
        if (hls) hls.destroy();
      } catch {
        // ignore
      }
      document.removeEventListener("keydown", onKeydown);
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch {
        // ignore
      }
      root.innerHTML = "";
      syncModalOpen();
      if (state.lastFocus && document.contains(state.lastFocus)) {
        try {
          state.lastFocus.focus();
        } catch {
          // ignore
        }
      }
      state.playerCleanup = null;
    }
    function reportPlayFailure(error) {
      toast(error?.name === "NotAllowedError" ? "Playback was blocked — press play again" : "Playback could not start");
    }
    function playVideo() {
      const promise = video.play();
      if (promise && typeof promise.catch === "function") promise.catch(reportPlayFailure);
    }
    function togglePlay() {
      if (video.paused) playVideo();
      else video.pause();
    }
    function changeVolume(delta) {
      const next = Math.max(0, Math.min(1, (Number(video.volume) || 0) + delta));
      video.volume = next;
      video.muted = next === 0;
      toast(`Volume ${Math.round(next * 100)}%`);
    }
    function toggleFullscreen() {
      const box = root.querySelector(".player-box") || video;
      if (document.fullscreenElement) {
        const exit = document.exitFullscreen?.();
        if (exit && typeof exit.catch === "function") exit.catch(() => toast("Could not exit fullscreen"));
        return;
      }
      if (typeof box.requestFullscreen !== "function") {
        toast("Fullscreen is not available in this browser");
        return;
      }
      const request = box.requestFullscreen();
      if (request && typeof request.catch === "function") request.catch(() => toast("Fullscreen was blocked"));
    }
    function onKeydown(event) {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (/^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)
      ) {
        return;
      }
      const key = event.key;
      if (key === "Escape") {
        event.preventDefault();
        cleanup();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (key === " " || key === "k" || key === "K" || key === "MediaPlayPause") {
        event.preventDefault();
        togglePlay();
        return;
      }
      if (key === "MediaPlay") {
        event.preventDefault();
        playVideo();
        return;
      }
      if (key === "MediaPause") {
        event.preventDefault();
        video.pause();
        return;
      }
      if (key === "ArrowLeft" || key === "ArrowRight") {
        event.preventDefault();
        const delta = (key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 30 : 10);
        const duration = Number(video.duration);
        const current = Number(video.currentTime) || 0;
        let next = current + delta;
        if (next < 0) next = 0;
        if (Number.isFinite(duration) && duration > 0) next = Math.min(duration, next);
        try {
          video.currentTime = next;
          if (!event.repeat) toast(`Seek ${formatDuration(next)}`);
        } catch {
          toast("This stream cannot seek");
        }
        return;
      }
      if (key === "ArrowUp" || key === "ArrowDown") {
        event.preventDefault();
        changeVolume(key === "ArrowUp" ? 0.05 : -0.05);
        return;
      }
      if (key === "m" || key === "M") {
        event.preventDefault();
        video.muted = !video.muted;
        toast(video.muted ? "Muted" : "Unmuted");
        return;
      }
      if (key === "f" || key === "F") {
        event.preventDefault();
        toggleFullscreen();
      }
    }
    function applyStart() {
      if (startApplied) return;
      startApplied = true;
      if (!startAt || startAt < 5) return;
      const duration = Number(video.duration);
      if (Number.isFinite(duration) && duration > 0 && startAt >= duration - 5) return;
      try {
        video.currentTime = startAt;
        toast(`Resuming at ${formatDuration(startAt)}`);
      } catch {
        // Some streams are not seekable.
      }
    }
    function hideStatus() {
      if (status) status.hidden = true;
    }
    function showError(message) {
      hideStatus();
      if (errorText) errorText.textContent = message || "This stream could not be played.";
      if (errorBox) errorBox.hidden = false;
    }
    function resetVideo() {
      if (hls) {
        try {
          hls.destroy();
        } catch {
          // ignore
        }
        hls = null;
      }
      usingHls = false;
      triedHls = false;
      endHlsSwitch = false;
      startApplied = false;
      if (errorBox) errorBox.hidden = true;
      if (status) {
        status.hidden = false;
        status.textContent = "Resolving stream…";
      }
    }
    let endHlsSwitch = false;
    function startNative() {
      resetVideo();
      try {
        video.src = item.playback.play;
        video.load();
      } catch {
        // ignore
      }
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === "function") playPromise.catch(() => {});
    }
    function attemptHls() {
      if (triedHls) {
        showError("This stream could not be played in the browser. Try another result or the download.");
        return;
      }
      triedHls = true;
      usingHls = true;
      endHlsSwitch = true;
      hideStatus();
      if (status) {
        status.hidden = false;
        status.textContent = "Loading adaptive stream…";
      }
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch {
        // ignore
      }
      loadHlsScript()
        .then(() => {
          if (closed) return;
          if (!window.Hls?.isSupported()) throw new Error("HLS playback is not supported in this browser");
          // The strict CSP allows workers only from 'self'; hls.js's blob worker would be blocked.
          hls = new window.Hls({ enableWorker: false });
          hls.loadSource(item.playback.play);
          hls.attachMedia(video);
          hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
            hideStatus();
            applyStart();
            const promise = video.play();
            if (promise && typeof promise.catch === "function") promise.catch(() => {});
          });
          hls.on(window.Hls.Events.ERROR, (_event, data) => {
            if (!data?.fatal) return;
            if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR && !hls._retried) {
              hls._retried = true;
              try {
                hls.startLoad();
                return;
              } catch {
                // fall through
              }
            }
            if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && !hls._mediaRetried) {
              hls._mediaRetried = true;
              try {
                hls.recoverMediaError();
                return;
              } catch {
                // fall through
              }
            }
            showError("The adaptive stream failed (network or codec error). Try another result or download.");
          });
        })
        .catch((error) => {
          if (!closed) showError(error?.message || "Could not load the HLS player.");
        });
      endHlsSwitch = false;
    }
    video.addEventListener("loadedmetadata", () => {
      hideStatus();
      applyStart();
    });
    video.addEventListener("canplay", hideStatus);
    video.addEventListener("playing", hideStatus);
    video.addEventListener("error", () => {
      if (closed || usingHls || endHlsSwitch) return;
      attemptHls();
    });
    video.addEventListener("timeupdate", () => persist(false));
    video.addEventListener("pause", () => persist(true));
    video.addEventListener("ended", () => {
      ended = true;
      const key = `${normalizeText(context.q || item.title)}|${context.type || "all"}|${normalizeText(item.title)}`;
      removeContinueItem(key);
    });
    modal?.addEventListener("click", (event) => {
      if (event.target === modal) cleanup();
    });
    closeBtn?.addEventListener("click", cleanup);
    copyBtn?.addEventListener("click", async () => {
      const ok = await copyText(item.playback.play);
      toast(ok ? "Stream link copied" : "Copy failed");
    });
    retryBtn?.addEventListener("click", startNative);
    document.addEventListener("keydown", onKeydown);
    state.playerCleanup = cleanup;
    try {
      closeBtn?.focus();
    } catch {
      // ignore
    }
    startNative();
  }
  state.playerCleanup = null;

  // ------------------------------------------------------------------ home
  function posterForMeta(item) {
    if (!item.poster) return `<div class="poster-fallback" aria-hidden="true">${icon("film")}</div>`;
    const fallback = item.adult && state.bootstrap?.baseUrl ? `${state.bootstrap.baseUrl}/assets/adult-cover.png` : "";
    return posterMarkup(item.poster, fallback, "", "", Boolean(item.adult));
  }

  function renderHomeView() {
    const view = document.getElementById("view");
    if (!view) return;
    const b = state.bootstrap;
    const config = b?.config;
    const index = b?.index;
    const providerBadges = (config?.providers || []).map((provider) => provider.badge);
    const stats = [];
    if (providerBadges.length)
      stats.push(`<span class="pill ok"><span class="dot ok"></span>${esc(providerBadges.join(" + "))} ready</span>`);
    else if (config) stats.push('<span class="pill warn">No debrid account yet</span>');
    if (index) stats.push(`<span class="pill">${formatNumber(index.entries)} files indexed</span>`);
    if (index?.updatedAt) stats.push(`<span class="pill">Index updated ${esc(formatDate(index.updatedAt))}</span>`);
    if (state.adult) stats.push('<span class="pill adult">18+ mode on</span>');
    const recentChips = state.recent.length
      ? `<div class="chips">${state.recent
          .slice(0, 6)
          .map((query) => `<button class="chip" type="button" data-recent-q="${esc(query)}">${esc(query)}</button>`)
          .join("")}</div>`
      : "";
    view.innerHTML = `
      <section class="hero">
        <div>
          <span class="eyebrow">Companion app</span>
          <h1>Search everything. Play it here.</h1>
          <p class="lead">Torrents, Usenet, tube sites and the hoster index — resolved through your own accounts. No server-side history; your watchlist lives on this device.</p>
        </div>
        <form class="hero-search" id="homeForm" role="search">
          <span class="search-icon" aria-hidden="true">${icon("search")}</span>
          <label class="sr-only" for="homeInput">Search everything</label>
          <input id="homeInput" type="search" placeholder="Search films, shows, files…" autocomplete="off" enterkeyhint="search"/>
          <button class="btn primary" type="submit">${icon("search")}<span>Search</span></button>
        </form>
        <div class="hero-stats">${stats.join("")}</div>
        ${state.bootstrapError ? `<div class="banner bad">${icon("alert")}<span>Could not load your addon settings: ${esc(state.bootstrapError)} <button class="linkish" type="button" data-nav="settings">Open settings</button></span></div>` : ""}
        ${recentChips ? `<div><span class="hint">Recent searches</span>${recentChips}</div>` : ""}
        <div class="quick-actions">
          <button class="chip" type="button" data-nav="search">${icon("search")}Open full search</button>
          <button class="chip" type="button" data-nav="files">${icon("folder")}Browse file index</button>
          <button class="chip${state.adult ? " adult" : ""}" type="button" data-adult-toggle aria-pressed="${state.adult}">${icon("shield")}${state.adult ? "18+ mode on" : "Enable 18+ mode"}</button>
        </div>
      </section>
      <div id="homeLocalRows"></div>
      <div id="homeRows"></div>`;
    renderHomeLocalRows();
    renderHomeRows();
  }

  function renderHomeLocalRows() {
    const host = document.getElementById("homeLocalRows");
    if (!host) return;
    const continueCards = state.continueList.slice(0, 12);
    const watchCards = state.watchlist.slice(0, 12);
    let html = "";
    if (continueCards.length) {
      html += `<section class="row-section" aria-labelledby="continue-h">
        <div class="row-head"><div><h2 id="continue-h">Continue watching</h2><p>Saved in this browser only</p></div></div>
        <div class="row-scroller">${continueCards
          .map((entry) => {
            const pct = entry.duration > 0 ? Math.min(100, Math.round((entry.position / entry.duration) * 100)) : 0;
            const poster = entry.poster
              ? `<img src="${esc(entry.poster)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"/>`
              : "";
            return `<div class="continue-card-wrap">
              <button class="continue-card" type="button" data-resume-key="${esc(entry.key)}" title="Resume ${esc(entry.title)}">
                <span class="continue-poster${entry.adult ? " adult" : ""}">${poster}</span>
                <span class="continue-body">
                  <span class="continue-title">${esc(entry.title)}</span>
                  <progress class="progress" max="${Math.max(1, entry.duration || 100)}" value="${Math.min(entry.duration || 100, entry.position || 0)}"></progress>
                  <span class="progress-row"><span>Resume</span><span>${pct}%</span></span>
                </span>
              </button>
              <button class="remove-x" type="button" data-remove-continue="${esc(entry.key)}" aria-label="Remove ${esc(entry.title)} from continue watching" title="Remove">${icon("x")}</button>
            </div>`;
          })
          .join("")}</div>
      </section>`;
    }
    if (watchCards.length) {
      html += `<section class="row-section" aria-labelledby="watchlist-h">
        <div class="row-head"><div><h2 id="watchlist-h">Watchlist</h2><p>Kept on this device</p></div><button class="linkish" type="button" data-nav="library">Manage</button></div>
        <div class="row-scroller">${watchCards
          .map((entry) => {
            const fallback =
              entry.adult && state.bootstrap?.baseUrl ? `${state.bootstrap.baseUrl}/assets/adult-cover.png` : "";
            const poster = `<div class="media-poster${entry.adult ? " adult" : ""}">${posterMarkup(entry.poster, fallback, "", "", Boolean(entry.adult))}</div>`;
            return `<button class="media-card" type="button" data-open-watch="${esc(entry.key)}" title="Search ${esc(entry.title)}">
              ${poster}
              <span class="media-title">${esc(entry.title)}</span>
              <span class="media-sub">${entry.type === "series" ? "Series" : entry.type === "movie" ? "Film" : "Search"}</span>
            </button>`;
          })
          .join("")}</div>
      </section>`;
    }
    host.innerHTML = html;
  }

  function ensureHomeLoaded() {
    const h = state.home;
    if (h.loading) return;
    if (h.rows && Date.now() - h.loadedAt < 5 * 60_000) return;
    void loadHome();
  }
  async function loadHome() {
    const h = state.home;
    h.loading = true;
    h.error = "";
    const seq = ++h.seq;
    if (h.controller) h.controller.abort();
    const controller = new AbortController();
    h.controller = controller;
    if (!h.rows) renderHomeRows();
    try {
      const data = await fetchJson(apiUrl("/api/app/home", cfgParams(state.adult ? { nsfw: "1" } : {})), {
        signal: controller.signal,
      });
      if (seq !== h.seq) return;
      h.rows = Array.isArray(data.rows) ? data.rows : [];
      h.loadedAt = Date.now();
      h.loading = false;
      renderHomeRows();
    } catch (error) {
      if (error?.name === "AbortError") return;
      if (seq !== h.seq) return;
      h.loading = false;
      h.error = error?.message || "Could not load the home rows";
      renderHomeRows();
    }
  }
  function renderHomeRows() {
    const host = document.getElementById("homeRows");
    if (!host) return;
    const h = state.home;
    if (h.loading && !h.rows) {
      host.innerHTML = `<section class="row-section"><div class="skeleton skeleton-line short"></div><div class="skeleton-row"><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div><div class="skeleton skeleton-card"></div></div></section>`;
      return;
    }
    if (h.error && !h.rows) {
      host.innerHTML = `<div class="error-state">${icon("alert")}<h2>Could not load home rows</h2><p>${esc(h.error)}</p><button class="btn secondary small" type="button" data-retry-home>${icon("refresh")}Try again</button></div>`;
      return;
    }
    const rows = h.rows || [];
    if (!rows.length && !h.loading) {
      host.innerHTML = `<div class="empty-state">${icon("search")}<h2>Start with a search</h2><p>Type a title above, or browse the file index. Trending rows appear when the metadata sources answer.</p></div>`;
      return;
    }
    host.innerHTML = rows
      .map((row) => {
        const items = (row.items || [])
          .slice(0, 18)
          .map((item) => {
            const poster = `<div class="media-poster${item.adult ? " adult" : ""}">${posterForMeta(item)}</div>`;
            const meta = [
              item.year ? String(item.year) : "",
              item.releaseInfo && String(item.releaseInfo) !== String(item.year) ? String(item.releaseInfo) : "",
            ]
              .filter(Boolean)
              .join(" · ");
            return `<div class="media-wrap">
              <button class="media-card" type="button" data-open-media data-name="${esc(item.name)}" data-type="${esc(item.type || "movie")}" data-adult="${item.adult ? "1" : "0"}">
                ${poster}
                <span class="media-title">${esc(item.name)}</span>
                <span class="media-sub">${esc(meta)}</span>
              </button>
              <button class="media-add" type="button" data-watch-home data-name="${esc(item.name)}" data-type="${esc(item.type || "movie")}" data-poster="${esc(item.poster || "")}" data-adult="${item.adult ? "1" : "0"}" aria-label="Add ${esc(item.name)} to watchlist" title="Watchlist">${icon("plus")}</button>
            </div>`;
          })
          .join("");
        if (!items) return "";
        return `<section class="row-section" aria-labelledby="row-${esc(row.id)}">
          <div class="row-head"><div><h2 id="row-${esc(row.id)}">${esc(row.title)}</h2>${row.subtitle ? `<p>${esc(row.subtitle)}</p>` : ""}</div></div>
          <div class="row-scroller">${items}</div>
        </section>`;
      })
      .join("");
  }

  // ------------------------------------------------------------------ search filters
  function activeFilterCount() {
    const f = state.search.filters;
    if (!f) return 0;
    let count = 0;
    if (f.protocols.size) count += f.protocols.size;
    if (f.qualities.size) count += f.qualities.size;
    if (f.hdr && f.hdr !== (state.bootstrap?.config?.filters?.excludeHdr ? "exclude" : "any")) count += 1;
    for (const key of [
      "codec",
      "audio",
      "lang",
      "hoster",
      "site",
      "tag",
      "performer",
      "provider",
      "minSeeders",
      "minSize",
      "maxSize",
    ]) {
      if (f[key]) count += 1;
    }
    if (f.cachedOnly) count += 1;
    if (f.adultOnly && state.adult) count += 1;
    return count;
  }
  function markFiltersTouched() {
    if (state.search.filters) state.search.filters._touched = true;
  }
  function filterChipsHtml(group, options) {
    const set = state.search.filters[group];
    return options
      .map(
        ([value, label]) =>
          `<button class="chip small" type="button" data-fchip="${esc(group)}" data-fvalue="${esc(value)}" aria-pressed="${set.has(value)}">${esc(label)}</button>`,
      )
      .join("");
  }
  function languageSelectHtml(id, current, anyLabel) {
    const languages = state.bootstrap?.languages || [];
    return `<select id="${id}"><option value="">${esc(anyLabel)}</option>${languages
      .map(
        (language) =>
          `<option value="${esc(language.code)}"${current === language.code ? " selected" : ""}>${esc(language.name)}</option>`,
      )
      .join("")}<option value="multi"${current === "multi" ? " selected" : ""}>Multi-language</option></select>`;
  }
  function searchFilterControlsHtml() {
    const f = state.search.filters;
    const providers = state.bootstrap?.config?.providers || [];
    const hosters = state.bootstrap?.index?.hosts || [];
    const excludeDefault = state.bootstrap?.config?.filters?.excludeHdr ? "exclude" : "any";
    return `
      <div class="filter-group"><span class="filter-title">Source</span>
        <div class="chips">${filterChipsHtml("protocols", [
          ["torrent", "Torrents"],
          ["nzb", "NZB"],
          ["files", "File hosts"],
          ["tube", "Streams"],
          ["index", "Index"],
        ])}</div>
      </div>
      <div class="filter-group"><span class="filter-title">Resolution</span>
        <div class="chips">${filterChipsHtml("qualities", [
          ["2160p", "4K"],
          ["1080p", "1080p"],
          ["720p", "720p"],
          ["sd", "SD"],
        ])}</div>
      </div>
      <div class="filter-grid">
        <label class="filter-group"><span class="filter-title">HDR</span>
          <select data-sfilter="hdr">
            <option value="any"${(f.hdr || "any") === "any" ? " selected" : ""}>Any</option>
            <option value="exclude"${f.hdr === "exclude" ? " selected" : ""}>Hide HDR / DV</option>
            <option value="only"${f.hdr === "only" ? " selected" : ""}>HDR only</option>
          </select>
        </label>
        <label class="filter-group"><span class="filter-title">Codec</span>
          <select data-sfilter="codec">
            <option value="">Any codec</option>
            ${["x265", "x264", "AV1", "VP9"].map((codec) => `<option value="${codec.toLowerCase()}"${f.codec === codec.toLowerCase() ? " selected" : ""}>${codec}</option>`).join("")}
          </select>
        </label>
        <label class="filter-group"><span class="filter-title">Audio</span>
          <select data-sfilter="audio">
            <option value="">Any audio</option>
            ${["Atmos", "TrueHD", "DTS-HD", "DTS", "DD", "AAC", "FLAC"].map((audio) => `<option value="${audio.toLowerCase()}"${f.audio === audio.toLowerCase() ? " selected" : ""}>${audio}</option>`).join("")}
          </select>
        </label>
        <label class="filter-group"><span class="filter-title">Language</span>${languageSelectHtml("searchLang", f.lang || "", "Any language")}</label>
        <label class="filter-group"><span class="filter-title">Host</span>
          <select data-sfilter="hoster">
            <option value="">Any host</option>
            ${hosters.map((host) => `<option value="${esc(host.id)}"${f.hoster === host.id ? " selected" : ""}>${esc(host.label)} (${formatNumber(host.count)})</option>`).join("")}
          </select>
        </label>
        <label class="filter-group"><span class="filter-title">Cached on</span>
          <select data-sfilter="provider">
            <option value="">Any provider</option>
            ${providers.map((provider) => `<option value="${esc(provider.id)}"${f.provider === provider.id ? " selected" : ""}>${esc(provider.label)}</option>`).join("")}
          </select>
        </label>
        <label class="filter-group"><span class="filter-title">Site / studio</span>
          <input type="text" data-sfilter="site" list="siteSuggestions" value="${esc(f.site)}" placeholder="Any site" autocomplete="off"/>
        </label>
        <label class="filter-group"><span class="filter-title">Tag</span>
          <input type="text" data-sfilter="tag" list="tagSuggestions" value="${esc(f.tag)}" placeholder="Any tag" autocomplete="off"/>
        </label>
        <label class="filter-group"><span class="filter-title">Performer</span>
          <input type="text" data-sfilter="performer" list="performerSuggestions" value="${esc(f.performer)}" placeholder="Any performer" autocomplete="off"/>
        </label>
        <label class="filter-group"><span class="filter-title">Min seeders</span>
          <input type="number" inputmode="numeric" min="0" data-sfilter="minSeeders" value="${esc(f.minSeeders)}" placeholder="0"/>
        </label>
        <label class="filter-group"><span class="filter-title">Min size (MB)</span>
          <input type="number" inputmode="numeric" min="0" data-sfilter="minSize" value="${esc(f.minSize)}" placeholder="Any"/>
        </label>
        <label class="filter-group"><span class="filter-title">Max size (GB)</span>
          <input type="number" inputmode="numeric" min="0" step="0.1" data-sfilter="maxSize" value="${esc(f.maxSize)}" placeholder="Any"/>
        </label>
      </div>
      <div class="chips">
        <label class="check"><input type="checkbox" data-sfilter="cachedOnly"${f.cachedOnly ? " checked" : ""}/> Cached only</label>
        ${state.adult ? `<label class="check"><input type="checkbox" data-sfilter="adultOnly"${f.adultOnly ? " checked" : ""}/> Adult only</label>` : ""}
        <span class="hint" id="filterDefaultHint">${state.bootstrap?.config?.filters?.languages?.length ? "Your addon's language preferences still affect ranking." : ""}</span>
      </div>
      <div class="filter-actions">
        <span class="hint">Filters apply instantly to the results loaded on this page.</span>
        <button class="btn small ghost" type="button" data-clear-filters>Clear filters</button>
      </div>
      <datalist id="siteSuggestions"></datalist>
      <datalist id="tagSuggestions"></datalist>
      <datalist id="performerSuggestions"></datalist>
      <span class="sr-only" aria-live="polite">Default HDR filter: ${esc(excludeDefault)}</span>`;
  }

  function populateFacetDatalists() {
    const facets = state.search.rawFacets;
    if (!facets) return;
    const fill = (id, entries) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerHTML = (entries || []).map((entry) => `<option value="${esc(entry.value)}"></option>`).join("");
    };
    fill("siteSuggestions", facets.sites);
    fill("tagSuggestions", facets.tags);
    fill("performerSuggestions", facets.performers);
  }

  function itemMatchesFilters(item) {
    const f = state.search.filters;
    if (f.protocols.size) {
      let matched = false;
      for (const token of f.protocols) {
        if (token === "torrent" && item.protocol === "torrent") matched = true;
        if (token === "nzb" && item.protocol === "nzb") matched = true;
        if (token === "files" && (item.indexed || item.hoster)) matched = true;
        if (token === "index" && item.indexed) matched = true;
        if (token === "tube" && item.protocol === "web" && !item.indexed && !item.hoster) matched = true;
      }
      if (!matched) return false;
    }
    if (f.qualities.size) {
      const q = item.quality === "2160p" || item.quality === "1080p" || item.quality === "720p" ? item.quality : "sd";
      if (!f.qualities.has(q)) return false;
    }
    if (f.hdr === "exclude" && item.hdr) return false;
    if (f.hdr === "only" && !item.hdr) return false;
    if (f.codec && String(item.codec || "").toLowerCase() !== f.codec) return false;
    if (f.audio) {
      const audio = String(item.audio || "")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
      if (!audio || audio !== f.audio.toLowerCase().replace(/[^a-z0-9]/g, "")) return false;
    }
    if (f.lang) {
      const tags = item.languages || [];
      const ok =
        f.lang === "multi"
          ? item.multi === true
          : f.lang === "en"
            ? tags.includes("en") || (!tags.length && item.multi !== true)
            : tags.includes(f.lang);
      if (!ok) return false;
    }
    if (f.hoster && String(item.hoster || "").toLowerCase() !== f.hoster.toLowerCase()) return false;
    if (f.site && String(item.site || "").toLowerCase() !== f.site.trim().toLowerCase()) return false;
    if (f.tag) {
      const wanted = f.tag.trim().toLowerCase();
      const hit =
        (item.tags || []).some((tag) => String(tag).toLowerCase() === wanted) ||
        String(item.title || "")
          .toLowerCase()
          .includes(wanted);
      if (!hit) return false;
    }
    if (f.performer) {
      const wanted = f.performer.trim().toLowerCase();
      const hit =
        (item.performers || []).some((performer) => String(performer).toLowerCase() === wanted) ||
        String(item.title || "")
          .toLowerCase()
          .includes(wanted);
      if (!hit) return false;
    }
    if (f.provider && !(item.cachedBy || []).includes(f.provider)) return false;
    if (f.cachedOnly && item.protocol !== "web" && !(item.cachedBy || []).length) return false;
    if (f.adultOnly && state.adult && !item.adult) return false;
    if (f.minSeeders !== "" && item.protocol === "torrent" && (item.seeders ?? 0) < Number(f.minSeeders || 0))
      return false;
    if (f.minSize !== "" && item.size && item.size < Number(f.minSize || 0) * 1e6) return false;
    if (f.maxSize !== "" && item.size && item.size > Number(f.maxSize || 0) * 1e9) return false;
    return true;
  }
  function filteredSearchItems() {
    const items = state.search.items.filter((item) => itemMatchesFilters(item));
    const sort = state.search.filters.sort;
    if (sort === "relevance") return items;
    const copy = [...items];
    const qualityRank = (quality) => {
      const index = QUALITY_ORDER.indexOf(quality || "");
      return index >= 0 ? index : QUALITY_ORDER.length;
    };
    const timestamp = (item) => {
      if (item.addedAt) return Number(item.addedAt) || 0;
      if (item.pubDate) return Date.parse(item.pubDate) || 0;
      return 0;
    };
    copy.sort((a, b) => {
      if (sort === "seeders") return (b.seeders ?? -1) - (a.seeders ?? -1) || (b.size ?? 0) - (a.size ?? 0);
      if (sort === "size") return (b.size ?? -1) - (a.size ?? -1) || (b.seeders ?? -1) - (a.seeders ?? -1);
      if (sort === "quality")
        return qualityRank(a.quality) - qualityRank(b.quality) || (b.seeders ?? -1) - (a.seeders ?? -1);
      return timestamp(b) - timestamp(a) || (b.size ?? 0) - (a.size ?? 0);
    });
    return copy;
  }

  function renderSearchView() {
    const view = document.getElementById("view");
    if (!view) return;
    const s = state.search;
    const active = activeFilterCount();
    view.innerHTML = `
      <section class="search-shell">
        <div class="panel search-panel">
          <form class="search-form" id="searchForm" role="search">
            <label class="sr-only" for="searchInput">Search everything</label>
            <input id="searchInput" type="search" value="${esc(s.q)}" placeholder="Search films, series, performers, release names, hosts…" autocomplete="off" enterkeyhint="search" list="searchSuggestions"/>
            <datalist id="searchSuggestions"></datalist>
            <button class="btn primary" type="submit">${icon("search")}<span>Search</span></button>
          </form>
          <div class="search-controls">
            <div class="search-controls-left">
              <div class="seg" role="group" aria-label="Media type">
                ${[
                  ["all", "All"],
                  ["movie", "Movies"],
                  ["series", "Series"],
                ]
                  .map(
                    ([value, label]) =>
                      `<button class="seg-btn" type="button" data-stype="${value}" aria-pressed="${s.type === value}">${label}</button>`,
                  )
                  .join("")}
              </div>
              <button class="chip${state.adult ? " adult" : ""}" type="button" data-adult-toggle aria-pressed="${state.adult}">${icon("shield")}${state.adult ? "18+ on" : "18+"}</button>
              <button class="chip" type="button" data-toggle-filters aria-expanded="${s.showFilters}">${icon("filter")}Filters${active ? ` <span class="badge-count">${active}</span>` : ""}</button>
            </div>
            <div class="search-controls-right">
              <label class="sr-only" for="searchSort">Sort results</label>
              <select id="searchSort" data-sfilter="sort">
                ${[
                  ["relevance", "Relevance"],
                  ["seeders", "Seeders"],
                  ["size", "Size"],
                  ["quality", "Quality"],
                  ["newest", "Newest"],
                ]
                  .map(
                    ([value, label]) =>
                      `<option value="${value}"${s.filters.sort === value ? " selected" : ""}>${label}</option>`,
                  )
                  .join("")}
              </select>
            </div>
          </div>
          <div class="filters-panel" id="searchFilters"${s.showFilters ? "" : " hidden"}>${searchFilterControlsHtml()}</div>
        </div>
        <div id="searchResults" class="results-area"></div>
      </section>`;
    renderSearchResults();
    populateFacetDatalists();
  }

  function renderSearchResults() {
    const host = document.getElementById("searchResults");
    if (!host) return;
    const s = state.search;
    const filtered = filteredSearchItems();
    const queryLabel = s.q || "";
    let html = "";
    if (s.loading && !s.items.length) {
      host.innerHTML = `<div class="banner info">${icon("info")}<span>Searching torrents, Usenet, streams and the file index…</span></div>
        <div class="results">${Array.from({ length: 5 })
          .map(() => '<div class="skeleton skeleton-result"></div>')
          .join("")}</div>`;
      return;
    }
    if (s.error && !s.items.length) {
      host.innerHTML = `<div class="error-state">${icon("alert")}<h2>Search failed</h2><p>${esc(s.error)}</p><button class="btn secondary small" type="button" data-retry-search>${icon("refresh")}Try again</button></div>`;
      return;
    }
    if (s.quickOnly && s.loading) {
      html += `<div class="banner info">${icon("info")}<span>Showing file-index matches instantly — live torrent, Usenet and tube sources are still searching…</span></div>`;
    } else if (s.liveError) {
      html += `<div class="banner warn">${icon("alert")}<span>Live sources failed or timed out — showing file-index matches only. <button class="linkish" type="button" data-retry-search>Retry</button></span></div>`;
    }
    if (!s.q) {
      host.innerHTML = `<div class="empty-state">${icon("search")}<h2>Search all your sources</h2><p>Type a film, series, performer or release name. Use the filters to narrow by source, resolution, HDR, codec, language, host or cached provider.</p></div>`;
      return;
    }
    if (!s.searched && !s.loading && !s.items.length) {
      host.innerHTML = "";
      return;
    }
    if (!filtered.length) {
      if (s.items.length) {
        html += `<div class="empty-state">${icon("filter")}<h2>No results match these filters</h2><p>${formatNumber(s.items.length)} result${s.items.length === 1 ? "" : "s"} loaded for “${esc(queryLabel)}”, but none pass the current filters.</p><button class="btn secondary small" type="button" data-clear-filters>Clear filters</button></div>`;
      } else {
        html += `<div class="empty-state">${icon("search")}<h2>Nothing found for “${esc(queryLabel)}”</h2><p>Try fewer words, a release-name fragment, or check the spelling.${state.adult ? "" : " Adult results stay hidden until 18+ mode is enabled."}</p>${state.adult ? "" : '<button class="chip adult" type="button" data-adult-toggle>Enable 18+ mode</button>'}</div>`;
      }
      host.innerHTML = html;
      return;
    }
    const shownOf =
      s.total > s.items.length
        ? `${formatNumber(filtered.length)} shown of ${formatNumber(s.total)} found`
        : `${formatNumber(filtered.length)} result${filtered.length === 1 ? "" : "s"}`;
    const took = s.tookMs > 0 ? ` · ${s.tookMs} ms` : "";
    const active = activeFilterCount();
    html += `<div class="results-toolbar">
      <p class="hint m0" role="status"><strong>${esc(shownOf)}</strong> for “${esc(queryLabel)}”${esc(took)}${s.loading ? " · live search running…" : ""}</p>
      <div class="row">
        ${active ? `<button class="btn small ghost" type="button" data-clear-filters>Clear ${active} filter${active === 1 ? "" : "s"}</button>` : ""}
      </div>
    </div>
    <div class="results">${filtered.map((item) => renderResultCard(item, "search")).join("")}</div>`;
    if (s.rawHasMore && !s.loading) {
      html += `<div class="load-more"><button class="btn secondary" type="button" data-load-more="search"${s.loadingMore ? " disabled" : ""}>${s.loadingMore ? "Loading…" : `${icon("plus")}Load more results`}</button></div>`;
    }
    host.innerHTML = html;
    populateFacetDatalists();
  }

  function suggestDatalist(input, datalist, nsfw) {
    if (!input || !datalist) return;
    const query = String(input.value || "").trim();
    clearTimeout(input._suggestTimer);
    input._suggestController?.abort();
    if (query.length < 2) {
      datalist.innerHTML = "";
      return;
    }
    const controller = new AbortController();
    input._suggestController = controller;
    input._suggestTimer = setTimeout(async () => {
      try {
        const data = await fetchJson(
          apiUrl("/api/files/suggest", { q: query, limit: 8, ...(nsfw ? { nsfw: "1" } : {}) }),
          {
            signal: controller.signal,
          },
        );
        const items = Array.isArray(data?.suggestions) ? data.suggestions : [];
        datalist.innerHTML = items
          .map(
            (item) =>
              `<option value="${esc(item.title)}" label="${esc([item.quality, item.hoster].filter(Boolean).join(" · "))}"></option>`,
          )
          .join("");
      } catch (error) {
        if (error?.name !== "AbortError") datalist.innerHTML = "";
      }
    }, 160);
  }

  function currentSearchParams(extra = {}) {
    return cfgParams({
      q: state.search.q,
      ...(state.search.type !== "all" ? { type: state.search.type } : {}),
      ...(state.adult ? { nsfw: "1" } : {}),
      // The companion filters HDR client-side so toggling Any/Exclude/HDR-only is instant.
      hdr: "any",
      ...extra,
    });
  }
  function abortSearch() {
    for (const controller of state.search.controllers) {
      try {
        controller.abort();
      } catch {
        // ignore
      }
    }
    state.search.controllers = [];
  }
  async function runSearch() {
    const s = state.search;
    s.q = String(s.q || "").trim();
    s.searched = true;
    s.error = "";
    s.liveError = false;
    s.quickOnly = false;
    s.loading = false;
    s.loadingMore = false;
    s.quickLoading = false;
    s.items = [];
    s.rawFacets = null;
    s.total = 0;
    s.rawHasMore = false;
    s.offset = 0;
    s.tookMs = 0;
    s.fullDone = false;
    abortSearch();
    state.itemIndex.clear();
    const seq = ++s.seq;
    rememberRecent(s.q);
    if (!s.q) {
      renderSearchResults();
      return;
    }
    s.loading = true;
    s.quickLoading = true;
    renderSearchResults();
    const quickController = new AbortController();
    const fullController = new AbortController();
    s.controllers = [quickController, fullController];
    const quickPromise = fetchJson(apiUrl("/api/app/search", currentSearchParams({ indexOnly: "1", limit: 60 })), {
      signal: quickController.signal,
    })
      .then((data) => {
        if (seq !== s.seq) return;
        if (s.fullDone && !s.error) return;
        s.quickLoading = false;
        if (!s.items.length) {
          s.items = Array.isArray(data.results) ? data.results : [];
          registerItems(s.items);
          s.rawFacets = data.facets || null;
          s.total = Number(data.total) || 0;
          s.tookMs = Number(data.tookMs) || 0;
          s.quickOnly = !s.fullDone;
          if (s.fullDone) s.liveError = true;
          s.error = "";
          renderSearchResults();
          populateFacetDatalists();
        }
      })
      .catch((error) => {
        if (error?.name === "AbortError" || seq !== s.seq) return;
        s.quickLoading = false;
      });
    const fullPromise = fetchJson(
      apiUrl("/api/app/search", currentSearchParams({ limit: 60, offset: 0, sort: "relevance" })),
      {
        signal: fullController.signal,
      },
    )
      .then((data) => {
        if (seq !== s.seq) return;
        s.fullDone = true;
        s.loading = false;
        s.liveError = false;
        s.quickOnly = false;
        s.items = Array.isArray(data.results) ? data.results : [];
        registerItems(s.items);
        s.rawFacets = data.facets || null;
        s.total = Number(data.total) || 0;
        s.rawHasMore = Boolean(data.hasMore);
        s.offset = s.items.length;
        s.tookMs = Number(data.tookMs) || 0;
        renderSearchResults();
        populateFacetDatalists();
        maybeResume();
      })
      .catch((error) => {
        if (error?.name === "AbortError" || seq !== s.seq) return;
        s.fullDone = true;
        s.loading = false;
        if (!s.items.length) s.error = error?.message || "Search failed";
        else s.liveError = true;
        renderSearchResults();
        maybeResume();
      });
    await Promise.allSettled([quickPromise, fullPromise]);
  }
  function maybeResume() {
    const s = state.search;
    if (!s.pendingResume) return;
    if (s.loading) return;
    const entry = s.pendingResume;
    s.pendingResume = null;
    const wanted = normalizeText(entry.title);
    const found = s.items.find((item) => normalizeText(item.title) === wanted);
    if (found) {
      openPlayer(found, {
        startAt: entry.position,
        context: { q: entry.q || s.q || found.title, type: entry.type || s.type || "all" },
      });
    } else {
      toast("That title is not in the results anymore — pick another release");
    }
  }
  async function loadMoreSearch() {
    const s = state.search;
    if (s.loadingMore || !s.rawHasMore || s.loading) return;
    s.loadingMore = true;
    renderSearchResults();
    const seq = s.seq;
    const offset = s.items.length;
    try {
      const data = await fetchJson(
        apiUrl("/api/app/search", currentSearchParams({ limit: 60, offset, sort: "relevance" })),
      );
      if (seq !== s.seq) return;
      const more = Array.isArray(data.results) ? data.results : [];
      const seen = new Set(s.items.map((item) => item.id));
      for (const item of more) {
        if (item?.id && !seen.has(item.id)) {
          seen.add(item.id);
          s.items.push(item);
          state.itemIndex.set(item.id, item);
        }
      }
      s.rawHasMore = Boolean(data.hasMore);
      s.offset = s.items.length;
      s.total = Math.max(Number(data.total) || 0, s.items.length);
    } catch (error) {
      toast(error?.message || "Could not load more results");
    } finally {
      if (seq === s.seq) {
        s.loadingMore = false;
        renderSearchResults();
      }
    }
  }
  function clearSearchFilters() {
    state.search.filters = defaultFilters();
    state.search.filters._touched = true;
    renderSearchView();
  }
  function resetSearchForQuery(q, opts = {}) {
    const s = state.search;
    s.q = String(q || "").trim();
    s.type = opts.type || "all";
    s.filters = defaultFilters();
    s.filters._touched = Boolean(opts.touchFilters);
    if (opts.protocols) s.filters.protocols = new Set(opts.protocols);
    s.showFilters = Boolean(opts.showFilters);
    s.items = [];
    s.rawFacets = null;
    s.total = 0;
    s.rawHasMore = false;
    s.offset = 0;
    s.loading = false;
    s.loadingMore = false;
    s.quickOnly = false;
    s.liveError = false;
    s.error = "";
    s.searched = false;
    s.tookMs = 0;
    s.pendingResume = opts.resume || null;
    abortSearch();
    state.itemIndex.clear();
  }
  function openSearch(q, opts = {}) {
    resetSearchForQuery(q, opts);
    state.tab = "search";
    state.search.searched = true;
    syncUrl();
    renderView();
    if (state.search.q) runSearch();
  }

  // ------------------------------------------------------------------ files view
  function filesParams(extra = {}) {
    return cfgParams({
      ...(state.files.q ? { q: state.files.q } : {}),
      ...(state.files.hoster ? { hoster: state.files.hoster } : {}),
      ...(state.files.quality ? { quality: state.files.quality } : {}),
      ...(state.files.type !== "all" ? { type: state.files.type } : {}),
      ...(state.files.lang ? { lang: state.files.lang } : {}),
      sort: state.files.sort,
      indexOnly: "1",
      limit: 48,
      ...(state.adult ? { nsfw: "1" } : {}),
      ...extra,
    });
  }
  function renderFilesView() {
    const view = document.getElementById("view");
    if (!view) return;
    const f = state.files;
    const hosts = state.bootstrap?.index?.hosts || [];
    const hostChips = [
      `<button class="chip small" type="button" data-file-hoster="" aria-pressed="${!f.hoster}">All hosts</button>`,
      ...hosts.map(
        (host) =>
          `<button class="chip small" type="button" data-file-hoster="${esc(host.id)}" aria-pressed="${f.hoster === host.id}">${esc(host.label)} <small>${formatNumber(host.count)}</small></button>`,
      ),
    ].join("");
    view.innerHTML = `
      <div class="page-head">
        <span class="eyebrow">File index</span>
        <h1>Find it on a file host</h1>
        <p>A local searchable index of hoster links (FileJoker, K2S, Rapidgator, Nitroflare and more) — browse newest or search, then unlock with your own debrid accounts or a host login.</p>
      </div>
      <div class="panel search-panel files-head">
        <form class="search-form" id="filesForm" role="search">
          <label class="sr-only" for="filesInput">Search the file index</label>
          <input id="filesInput" type="search" value="${esc(f.q)}" placeholder="Release name, filename, performer, host…" autocomplete="off" enterkeyhint="search" list="filesSuggestions"/>
          <datalist id="filesSuggestions"></datalist>
          <button class="btn primary" type="submit">${icon("search")}<span>Search</span></button>
        </form>
        <div class="chips scroll" aria-label="Filter by host">${hostChips}</div>
        <div class="filter-grid">
          <label class="filter-group"><span class="filter-title">Quality</span>
            <select id="filesQuality">
              <option value="">Any quality</option>
              ${[
                ["2160p", "4K"],
                ["1080p", "1080p"],
                ["720p", "720p"],
                ["sd", "SD"],
              ]
                .map(
                  ([value, label]) =>
                    `<option value="${value}"${f.quality === value ? " selected" : ""}>${label}</option>`,
                )
                .join("")}
            </select>
          </label>
          <label class="filter-group"><span class="filter-title">Type</span>
            <select id="filesType">
              <option value="all"${f.type === "all" ? " selected" : ""}>Films &amp; TV</option>
              <option value="movie"${f.type === "movie" ? " selected" : ""}>Films</option>
              <option value="series"${f.type === "series" ? " selected" : ""}>TV</option>
            </select>
          </label>
          <label class="filter-group"><span class="filter-title">Language</span>${languageSelectHtml("filesLang", f.lang, "Any language")}</label>
          <label class="filter-group"><span class="filter-title">Sort</span>
            <select id="filesSort">
              <option value="newest"${f.sort === "newest" ? " selected" : ""}>Newest</option>
              <option value="relevance"${f.sort === "relevance" ? " selected" : ""}>Relevance</option>
            </select>
          </label>
        </div>
        <div class="search-controls">
          <div class="search-controls-left">
            <button class="chip${state.adult ? " adult" : ""}" type="button" data-adult-toggle aria-pressed="${state.adult}">${icon("shield")}${state.adult ? "18+ mode on" : "Enable 18+ mode"}</button>
            <button class="chip" type="button" data-nav="search">${icon("search")}Search everything</button>
          </div>
          <span class="hint" id="filesSummary"></span>
        </div>
      </div>
      <div id="filesResults" class="results-area"></div>`;
    renderFilesResults();
  }
  function renderFilesResults() {
    const host = document.getElementById("filesResults");
    if (!host) return;
    const f = state.files;
    const summary = document.getElementById("filesSummary");
    if (f.loading && !f.items.length) {
      host.innerHTML = `<div class="results">${Array.from({ length: 5 })
        .map(() => '<div class="skeleton skeleton-result"></div>')
        .join("")}</div>`;
      if (summary) summary.textContent = "Loading index…";
      return;
    }
    if (f.error && !f.items.length) {
      host.innerHTML = `<div class="error-state">${icon("alert")}<h2>Could not search the file index</h2><p>${esc(f.error)}</p><button class="btn secondary small" type="button" data-retry-files>${icon("refresh")}Try again</button></div>`;
      return;
    }
    if (!f.items.length) {
      host.innerHTML = `<div class="empty-state">${icon("folder")}<h2>${f.q ? `Nothing found for “${esc(f.q)}”` : "Nothing to browse yet"}</h2><p>${f.hoster ? "Try another host or clear the host filter." : "The index fills as the background crawler runs. Search all sources instead."}</p>${f.hoster ? '<button class="btn secondary small" type="button" data-clear-file-hoster>All hosts</button>' : '<button class="btn secondary small" type="button" data-nav="search">Search everything</button>'}</div>`;
      if (summary) summary.textContent = "";
      return;
    }
    const label = f.q
      ? `${formatNumber(f.total || f.items.length)} match${f.total === 1 ? "" : "es"} for “${f.q}”`
      : `Newest in the index · showing ${formatNumber(f.items.length)}`;
    if (summary) summary.textContent = label;
    host.innerHTML = `<div class="results-toolbar"><p class="hint m0" role="status"><strong>${esc(label)}</strong>${f.loading ? " · loading…" : ""}</p><div class="row">${f.hoster ? '<button class="btn small ghost" type="button" data-clear-file-hoster>All hosts</button>' : ""}</div></div>
      <div class="results">${f.items.map((item) => renderResultCard(item, "files")).join("")}</div>
      ${f.hasMore ? `<div class="load-more"><button class="btn secondary" type="button" data-load-more="files"${f.loadingMore ? " disabled" : ""}>${f.loadingMore ? "Loading…" : `${icon("plus")}Load more`}</button></div>` : ""}`;
  }
  async function runFilesSearch(append = false) {
    const f = state.files;
    if (append && (f.loading || f.loadingMore)) return;
    if (append && !f.hasMore) return;
    const seq = ++f.seq;
    if (f.controller) f.controller.abort();
    const controller = new AbortController();
    f.controller = controller;
    if (append) {
      f.loading = false;
      f.loadingMore = true;
      renderFilesResults();
    } else {
      f.loading = true;
      f.loadingMore = false;
      f.error = "";
      f.items = [];
      f.total = 0;
      f.hasMore = false;
      f.offset = 0;
      state.itemIndex.clear();
      renderFilesResults();
    }
    const offset = append ? f.items.length : 0;
    f.q = String(f.q || "").trim();
    rememberRecent(f.q);
    try {
      const data = await fetchJson(apiUrl("/api/app/search", filesParams({ offset })), { signal: controller.signal });
      if (seq !== f.seq) return;
      const incoming = Array.isArray(data.results) ? data.results : [];
      if (append) {
        const seen = new Set(f.items.map((item) => item.id));
        for (const item of incoming) {
          if (item?.id && !seen.has(item.id)) {
            seen.add(item.id);
            f.items.push(item);
          }
        }
      } else {
        f.items = incoming;
      }
      registerItems(f.items);
      f.total = Number(data.total) || f.items.length;
      f.hasMore = Boolean(data.hasMore);
      f.offset = f.items.length;
      f.loaded = true;
      f.loading = false;
      f.loadingMore = false;
      renderFilesResults();
    } catch (error) {
      if (error?.name === "AbortError" || seq !== f.seq) return;
      f.loading = false;
      f.loadingMore = false;
      if (!f.items.length) f.error = error?.message || "File search failed";
      else toast(error?.message || "Could not load more files");
      renderFilesResults();
    }
  }

  // ------------------------------------------------------------------ library
  function renderLibraryView() {
    const view = document.getElementById("view");
    if (!view) return;
    const cont = state.continueList;
    const watch = state.watchlist;
    const recent = state.recent;
    const continueHtml = cont.length
      ? `<div class="library-grid">${cont
          .map((entry) => {
            const pct = entry.duration > 0 ? Math.min(100, Math.round((entry.position / entry.duration) * 100)) : 0;
            const poster = entry.poster
              ? `<img src="${esc(entry.poster)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"/>`
              : "";
            return `<div class="watch-card">
              <div class="watch-poster${entry.adult ? " adult" : ""}">${poster}</div>
              <div class="watch-body">
                <span class="watch-title">${esc(entry.title)}</span>
                <span class="hint">${esc(formatDuration(entry.position))}${entry.duration ? ` / ${esc(formatDuration(entry.duration))}` : ""} · ${pct}%</span>
                <progress class="progress" max="${Math.max(1, entry.duration || 100)}" value="${Math.min(entry.duration || 100, entry.position || 0)}"></progress>
                <div class="watch-actions">
                  <button class="btn small primary" type="button" data-resume-key="${esc(entry.key)}">${icon("play")}Resume</button>
                  <button class="icon-btn small" type="button" data-remove-continue="${esc(entry.key)}" aria-label="Remove ${esc(entry.title)}" title="Remove">${icon("x")}</button>
                </div>
              </div>
            </div>`;
          })
          .join("")}</div>`
      : `<div class="empty-state">${icon("play")}<h2>Nothing in progress</h2><p>Play a result from Search or the file index and it will show up here — stored only in this browser.</p></div>`;
    const watchHtml = watch.length
      ? `<div class="library-grid">${watch
          .map((entry) => {
            const fallback =
              entry.adult && state.bootstrap?.baseUrl ? `${state.bootstrap.baseUrl}/assets/adult-cover.png` : "";
            const poster = entry.poster
              ? `<img src="${esc(entry.poster)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"${fallback && fallback !== entry.poster ? ` data-fallback="${esc(fallback)}"` : ""}/>`
              : "";
            return `<div class="watch-card">
              <div class="watch-poster${entry.adult ? " adult" : ""}">${entry.adult ? '<span class="blur-badge">18+</span>' : ""}${poster}</div>
              <div class="watch-body">
                <span class="watch-title">${esc(entry.title)}</span>
                <span class="hint">${entry.adult ? "18+ · " : ""}${entry.type === "series" ? "Series" : entry.type === "movie" ? "Film" : "Search"}</span>
                <div class="watch-actions">
                  <button class="btn small primary" type="button" data-open-watch="${esc(entry.key)}">${icon("search")}Search</button>
                  <button class="icon-btn small" type="button" data-remove-watch="${esc(entry.key)}" aria-label="Remove ${esc(entry.title)} from watchlist" title="Remove">${icon("x")}</button>
                </div>
              </div>
            </div>`;
          })
          .join("")}</div>`
      : `<div class="empty-state">${icon("plus")}<h2>Your watchlist is empty</h2><p>Add titles from search results or home rows. It stays on this device and is never sent to the server.</p></div>`;
    const recentHtml = recent.length
      ? `<div class="recent-list">${recent
          .map((query) => `<button class="chip" type="button" data-recent-q="${esc(query)}">${esc(query)}</button>`)
          .join("")}<button class="linkish" type="button" data-clear-recent>Clear recent</button></div>`
      : '<p class="hint">Searches you run in this browser appear here.</p>';
    view.innerHTML = `
      <div class="page-head">
        <span class="eyebrow">Library</span>
        <h1>Your device, your list</h1>
        <p>Continue watching, watchlist and recent searches are stored in this browser only — no accounts and no server watch history.</p>
      </div>
      <div class="settings-grid">
        <section class="panel library-section" aria-labelledby="lib-continue">
          <div class="panel-head"><div><h2 id="lib-continue">Continue watching</h2><p>Progress is remembered per browser</p></div>${cont.length ? '<button class="linkish" type="button" data-clear-continue>Clear all</button>' : ""}</div>
          ${continueHtml}
        </section>
        <section class="panel library-section" aria-labelledby="lib-watch">
          <div class="panel-head"><div><h2 id="lib-watch">Watchlist</h2><p>${watch.length} saved</p></div>${watch.length ? '<button class="linkish" type="button" data-clear-watch>Clear all</button>' : ""}</div>
          ${watchHtml}
        </section>
        <section class="panel library-section" aria-labelledby="lib-recent">
          <div class="panel-head"><div><h2 id="lib-recent">Recent searches</h2><p>Local history of your queries</p></div></div>
          ${recentHtml}
        </section>
      </div>`;
  }

  // ------------------------------------------------------------------ settings
  function renderSettingsView() {
    const view = document.getElementById("view");
    if (!view) return;
    const b = state.bootstrap;
    const config = b?.config;
    const links = b?.links;
    const providers = config?.providers || [];
    const providerHtml = providers.length
      ? providers
          .map(
            (provider) =>
              `<span class="pill ${provider.own ? "ok" : ""}" title="${provider.own ? "Your key" : "Shared by this server"}">${esc(provider.badge)} ${esc(provider.label)}${provider.own ? "" : " · shared"}</span>`,
          )
          .join("")
      : '<span class="pill warn">No debrid account configured</span>';
    const summary = config
      ? `<dl class="kv">
          <dt>Profile</dt><dd>${esc(config.name || (config.profile ? "Saved profile" : config.sealed ? "Sealed personal link" : config.hasCfg ? "Personal addon link" : "Default addon"))}</dd>
          <dt>Debrid</dt><dd>${providerHtml}</dd>
          <dt>Usenet indexers</dt><dd>${config.indexers.newznab} Newznab · ${config.indexers.torznab} Torznab · Prowlarr ${config.indexers.prowlarr ? "on" : "off"}</dd>
          <dt>Extras</dt><dd>${[config.easynews ? "Easynews" : "", config.tmdb?.apiKey ? "TMDB" : "", config.tvdb?.apiKey ? "TVDB" : "", config.library ? "Debrid library" : "", config.animeEnabled ? "Anime" : "", config.adultEnabled ? "Adult catalogs" : "", config.files?.hosters?.length ? `Host logins: ${config.files.hosters.map((h) => h.label).join(", ")}` : ""].filter(Boolean).join(" · ") || "Standard"}</dd>
          <dt>File index</dt><dd>${formatNumber(b.index.entries)} links · ${formatNumber(b.index.safe)} in safe search · updated ${esc(formatDate(b.index.updatedAt) || "—")}</dd>
          <dt>Key sharing</dt><dd>${b.shareServerKeys ? "Operator keys are shared only for gaps in your config (ADR 0002)" : "Your own keys only — this instance never lends accounts"}</dd>
        </dl>`
      : `<div class="banner bad">${icon("alert")}<span>${esc(state.bootstrapError || "Could not load your addon settings.")}</span></div>`;
    const iosHint = /iphone|ipad|ipod/i.test(navigator.userAgent)
      ? "On iPhone or iPad: open the Share sheet and choose Add to Home Screen."
      : "Use your browser's Install app or Add to Home Screen action.";
    const standalone = window.matchMedia?.("(display-mode: standalone)")?.matches;
    view.innerHTML = `
      <div class="page-head">
        <span class="eyebrow">Settings</span>
        <h1>Companion settings</h1>
        <p>Connection, playback source and browser-local preferences. Addon keys and filters are edited in Configure and stay sealed inside your link.</p>
      </div>
      <div class="settings-grid">
        <section class="panel" aria-labelledby="set-conn">
          <div class="panel-head"><div><h2 id="set-conn">Addon profile</h2><p>Install link, manifest and connection details</p></div><span class="pill ${b ? "" : "bad"}">${b ? "Connected" : "Error"}</span></div>
          ${summary}
          ${
            links
              ? `<div class="mt">
                  <span class="hint">Manifest URL</span>
                  <div class="copy-row"><code>${esc(links.manifestUrl)}</code><button class="icon-btn small" type="button" data-copy="${esc(links.manifestUrl)}" aria-label="Copy manifest URL" title="Copy">${icon("copy")}</button></div>
                  <div class="actions-row mt">
                    <a class="btn small" href="${esc(links.installUrl)}">${icon("download")}Install in Stremio</a>
                    <a class="btn small secondary" href="${esc(links.configureUrl)}" target="_blank" rel="noreferrer">${icon("settings")}Open Configure</a>
                    <a class="btn small ghost" href="${esc(links.filesUrl)}" target="_blank" rel="noreferrer">${icon("folder")}Classic file search</a>
                    <a class="btn small ghost" href="${esc(links.appUrl)}" target="_blank" rel="noreferrer">${icon("external")}App link</a>
                  </div>
                </div>`
              : ""
          }
        </section>

        <section class="panel" aria-labelledby="set-import">
          <div class="panel-head"><div><h2 id="set-import">Use another addon link</h2><p>Paste a Quantum manifest, configure or app URL (or its profile segment)</p></div></div>
          <form class="import-row" id="importForm">
            <label class="sr-only" for="importInput">Addon link or profile segment</label>
            <input id="importInput" type="text" placeholder="https://qntm.sh/p_…/manifest.json or p_…" autocomplete="off" spellcheck="false"/>
            <button class="btn small secondary" type="submit">Load</button>
          </form>
          <p class="hint mt" id="importStatus" role="status" aria-live="polite"></p>
          <div class="actions-row mt">
            <button class="btn small ghost" type="button" data-disconnect>Use instance default addon</button>
          </div>
        </section>

        <section class="panel" aria-labelledby="set-adult">
          <div class="panel-head"><div><h2 id="set-adult">Content &amp; previews</h2><p>Adult sources are opt-in and age-confirmed in this browser</p></div></div>
          <div class="toggle-row">
            <div><strong>18+ mode</strong><span>Search adult sources, tube sites and unfiltered index entries. Requires confirming you are 18 or older.</span></div>
            <button class="chip${state.adult ? " adult" : ""}" type="button" data-adult-toggle aria-pressed="${state.adult}">${icon("shield")}${state.adult ? "On" : "Off"}</button>
          </div>
          <div class="toggle-row">
            <div><strong>Unblur adult previews</strong><span>Show preview art without the blur on this device. You can always tap a blurred preview to reveal it.</span></div>
            <button class="chip" type="button" data-unblur-toggle aria-pressed="${state.unblur}">${icon("eye")}${state.unblur ? "On" : "Off"}</button>
          </div>
          <p class="hint mt">Saving adult preferences stores a flag in this browser only. No cookie or account is created by the companion.</p>
        </section>

        <section class="panel" aria-labelledby="set-pwa">
          <div class="panel-head"><div><h2 id="set-pwa">App &amp; offline</h2><p>Quantum v${esc(VERSION)}</p></div><span class="pill ${standalone ? "ok" : ""}">${standalone ? "Installed" : "Browser tab"}</span></div>
          <p class="hint">${esc(standalone ? "Running as an installed app. The shell is cached for offline opening; live search needs a connection." : `${iosHint} The app shell is cached for offline opening; live search still needs a connection.`)}</p>
          <div class="actions-row mt">
            <button class="btn small secondary" type="button" data-install>${icon("download")}Install app</button>
            <button class="btn small ghost" type="button" data-reload>${icon("refresh")}Reload app</button>
          </div>
        </section>

        <section class="panel" aria-labelledby="set-privacy">
          <div class="panel-head"><div><h2 id="set-privacy">Local data &amp; privacy</h2><p>Stored only in this browser</p></div></div>
          <p class="hint">Watchlist (${state.watchlist.length}), continue watching (${state.continueList.length}) and recent searches (${state.recent.length}) are saved in localStorage on this device. Configuration lives in your addon link or saved profile; play tokens are sealed server-side and never reveal keys.</p>
          <div class="actions-row mt">
            <button class="btn small danger" type="button" data-clear-local>Clear local app data</button>
            <a class="btn small ghost" href="${esc(links?.privacyUrl || "/privacy")}" target="_blank" rel="noreferrer">Privacy policy</a>
            <a class="btn small ghost" href="${esc(links?.statusUrl || "/status")}" target="_blank" rel="noreferrer">Server status</a>
          </div>
        </section>
      </div>`;
  }

  // ------------------------------------------------------------------ adult gating
  function askAdultConfirm() {
    return new Promise((resolve) => {
      const root = document.getElementById("modalRoot");
      if (!root) {
        resolve(false);
        return;
      }
      root.innerHTML = `<div class="modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="adultConfirmTitle">
          <span class="eyebrow">18+ content</span>
          <h2 id="adultConfirmTitle">Enable 18+ mode?</h2>
          <p>18+ mode searches adult tube sites, adult file sources and unfiltered index entries. Only continue if you are at least 18 years old and adult content is legal where you are.</p>
          <p class="hint">This choice is remembered in this browser only. You can turn it off at any time.</p>
          <div class="modal-actions">
            <button class="btn secondary" type="button" data-adult-no>Cancel</button>
            <button class="btn" type="button" data-adult-yes>I am 18 or older</button>
          </div>
        </div>
      </div>`;
      const modal = root.querySelector(".modal-backdrop");
      const close = (result) => {
        root.innerHTML = "";
        syncModalOpen();
        resolve(result);
      };
      modal.addEventListener("click", (event) => {
        if (event.target === modal) close(false);
      });
      modal.querySelector("[data-adult-no]")?.addEventListener("click", () => close(false));
      modal.querySelector("[data-adult-yes]")?.addEventListener("click", () => close(true));
      syncModalOpen();
      try {
        modal.querySelector("[data-adult-no]")?.focus();
      } catch {
        // ignore
      }
    });
  }
  async function toggleAdult() {
    if (state.adult) {
      setAdultMode(false);
      toast("18+ mode off");
      refreshForAdultChange();
      return;
    }
    const ok = await askAdultConfirm();
    if (!ok) return;
    setAdultMode(true);
    toast("18+ mode on");
    refreshForAdultChange();
  }
  function setAdultMode(on) {
    state.adult = Boolean(on);
    writeText(STORE.adult, state.adult ? "1" : null);
    document.documentElement.classList.toggle("adult-mode", state.adult);
  }
  function refreshForAdultChange() {
    renderHeader();
    if (state.tab === "home") {
      if (state.home.controller) state.home.controller.abort();
      state.home.seq += 1;
      state.home.loading = false;
      state.home.rows = null;
      state.home.loadedAt = 0;
      renderHomeView();
      ensureHomeLoaded();
    } else if (state.tab === "search") {
      renderSearchView();
      if (state.search.q) runSearch();
    } else if (state.tab === "files") {
      state.files.loaded = false;
      renderFilesView();
      runFilesSearch();
    } else if (state.tab === "settings") {
      renderSettingsView();
    } else {
      renderView();
    }
  }
  function setUnblurMode(on) {
    state.unblur = Boolean(on);
    writeText(STORE.unblur, state.unblur ? "1" : null);
    document.documentElement.classList.toggle("unblur", state.unblur);
  }

  // ------------------------------------------------------------------ install / sw / network
  function isStandalone() {
    return Boolean(window.matchMedia?.("(display-mode: standalone)")?.matches || navigator.standalone);
  }
  function updateInstallButton() {
    const btn = document.getElementById("installBtn");
    if (!btn) return;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const show = !isStandalone() && (Boolean(state.installPrompt) || ios);
    btn.hidden = !show;
  }
  async function promptInstall() {
    if (state.installPrompt) {
      const prompt = state.installPrompt;
      state.installPrompt = null;
      try {
        await prompt.prompt();
        await prompt.userChoice.catch(() => null);
      } catch {
        // ignore
      }
      updateInstallButton();
      return;
    }
    if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
      toast("On iPhone/iPad: Share → Add to Home Screen");
    } else if (isStandalone()) {
      toast("Already running as an installed app");
    } else {
      toast("Open your browser menu to install this app");
    }
  }
  function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    const start = () => {
      navigator.serviceWorker.register("/app/sw.js", { scope: "/app", updateViaCache: "none" }).catch(() => {
        // Service worker unavailable (e.g. private mode or unsupported browser): app still works.
      });
    };
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
  }
  function updateOnline() {
    const bar = document.getElementById("offlineBar");
    if (bar) bar.hidden = navigator.onLine;
  }

  // ------------------------------------------------------------------ actions
  function openContinueEntry(key) {
    const entry = state.continueList.find((item) => item.key === key);
    if (!entry) return;
    void (async () => {
      if (entry.adult && !state.adult) {
        const ok = await askAdultConfirm();
        if (!ok) return;
        setAdultMode(true);
      }
      openSearch(entry.q || entry.title, { type: entry.type || "all", resume: entry });
    })();
  }
  function openWatchEntry(key) {
    const entry = state.watchlist.find((item) => item.key === key);
    if (!entry) return;
    void (async () => {
      if (entry.adult && !state.adult) {
        const ok = await askAdultConfirm();
        if (!ok) return;
        setAdultMode(true);
      }
      openSearch(entry.q || entry.title, {
        type: entry.type === "series" || entry.type === "movie" ? entry.type : "all",
      });
    })();
  }
  function openHomeMedia(card) {
    if (!(card instanceof HTMLElement)) return;
    const name = card.dataset.name || "";
    const type = ["movie", "series"].includes(card.dataset.type || "") ? card.dataset.type : "all";
    if (!name) return;
    openSearch(name, { type });
  }
  function handleCopyId(id, view) {
    const item = findItem(id);
    if (!item) return;
    const text = item.playback?.magnet || item.playback?.play || item.playback?.pageUrl || "";
    if (!text) {
      toast("Nothing to copy");
      return;
    }
    void copyText(text).then((ok) =>
      toast(ok ? (item.playback?.magnet ? "Magnet copied" : "Link copied") : "Copy failed"),
    );
    void view;
  }
  function handleWatchId(id, view) {
    const item = findItem(id);
    if (!item) return;
    toggleWatchEntry(watchEntryForItem(item, view === "files" ? "files" : "search"));
  }
  function clearLocalData() {
    state.watchlist = [];
    state.continueList = [];
    state.recent = [];
    writeList(STORE.watch, []);
    writeList(STORE.cont, []);
    writeList(STORE.recent, []);
    toast("Local app data cleared");
    renderView();
  }

  // ------------------------------------------------------------------ global events
  function onDocumentClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const nav = target.closest("[data-nav]");
    if (nav) {
      const tab = nav.getAttribute("data-nav");
      if (tab && TABS.includes(tab)) {
        event.preventDefault();
        closePlayerIfOpen();
        setTab(tab);
        return;
      }
    }

    const install = target.closest("[data-install]");
    if (install) {
      event.preventDefault();
      void promptInstall();
      return;
    }

    const adultToggle = target.closest("[data-adult-toggle]");
    if (adultToggle) {
      event.preventDefault();
      void toggleAdult();
      return;
    }

    const unblur = target.closest("[data-unblur-toggle]");
    if (unblur) {
      event.preventDefault();
      setUnblurMode(!state.unblur);
      if (state.tab === "settings") renderSettingsView();
      else toast(state.unblur ? "Previews unblurred" : "Previews blurred");
      return;
    }

    const recentQ = target.closest("[data-recent-q]");
    if (recentQ) {
      event.preventDefault();
      openSearch(recentQ.getAttribute("data-recent-q") || "");
      return;
    }

    const clearRecent = target.closest("[data-clear-recent]");
    if (clearRecent) {
      event.preventDefault();
      state.recent = [];
      writeList(STORE.recent, []);
      renderLibraryView();
      return;
    }

    const openMedia = target.closest("[data-open-media]");
    if (openMedia) {
      if (target.closest("[data-watch-home]")) return;
      openHomeMedia(openMedia);
      return;
    }

    const watchHome = target.closest("[data-watch-home]");
    if (watchHome) {
      event.preventDefault();
      const name = watchHome.getAttribute("data-name") || "";
      const type = watchHome.getAttribute("data-type") === "series" ? "series" : "movie";
      const poster = watchHome.getAttribute("data-poster") || null;
      const adult = watchHome.getAttribute("data-adult") === "1" && state.adult;
      if (!name) return;
      toggleWatchEntry({
        key: watchKeyFor(name, type),
        id: newId(),
        title: name,
        q: name,
        type,
        poster,
        adult,
        addedAt: Date.now(),
      });
      return;
    }

    const openWatch = target.closest("[data-open-watch]");
    if (openWatch) {
      event.preventDefault();
      openWatchEntry(openWatch.getAttribute("data-open-watch") || "");
      return;
    }

    const removeWatch = target.closest("[data-remove-watch]");
    if (removeWatch) {
      event.preventDefault();
      const key = removeWatch.getAttribute("data-remove-watch") || "";
      state.watchlist = state.watchlist.filter((item) => item.key !== key);
      saveWatchlist();
      toast("Removed from watchlist");
      renderLibraryView();
      return;
    }

    const removeContinue = target.closest("[data-remove-continue]");
    if (removeContinue) {
      event.preventDefault();
      const key = removeContinue.getAttribute("data-remove-continue") || "";
      removeContinueItem(key);
      if (state.tab === "library") renderLibraryView();
      else refreshAfterLocalChange();
      return;
    }

    const resume = target.closest("[data-resume-key]");
    if (resume) {
      event.preventDefault();
      openContinueEntry(resume.getAttribute("data-resume-key") || "");
      return;
    }

    const clearWatch = target.closest("[data-clear-watch]");
    if (clearWatch) {
      event.preventDefault();
      state.watchlist = [];
      saveWatchlist();
      renderLibraryView();
      return;
    }
    const clearContinue = target.closest("[data-clear-continue]");
    if (clearContinue) {
      event.preventDefault();
      state.continueList = [];
      writeList(STORE.cont, []);
      renderLibraryView();
      return;
    }
    const clearLocal = target.closest("[data-clear-local]");
    if (clearLocal) {
      event.preventDefault();
      clearLocalData();
      return;
    }

    const copy = target.closest("[data-copy]");
    if (copy) {
      event.preventDefault();
      const text = copy.getAttribute("data-copy") || "";
      void copyText(text).then((ok) => toast(ok ? "Copied" : "Copy failed"));
      return;
    }
    const copyId = target.closest("[data-copy-id]");
    if (copyId) {
      event.preventDefault();
      handleCopyId(copyId.getAttribute("data-copy-id") || "", copyId.getAttribute("data-copy-view") || "search");
      return;
    }
    const watchId = target.closest("[data-watch-id]");
    if (watchId) {
      event.preventDefault();
      handleWatchId(watchId.getAttribute("data-watch-id") || "", watchId.getAttribute("data-watch-view") || "search");
      return;
    }

    const play = target.closest("[data-play-id]");
    if (play) {
      event.preventDefault();
      const item = findItem(play.getAttribute("data-play-id") || "");
      if (!item) return;
      const view = state.tab === "files" ? "files" : "search";
      const ctx = itemContextFor(view);
      openPlayer(item, { context: { q: ctx.q || item.title, type: ctx.type } });
      return;
    }

    const alt = target.closest("[data-alt-query]");
    if (alt) {
      event.preventDefault();
      const query = alt.getAttribute("data-alt-query") || state.search.q || "";
      if (!query) return;
      openSearch(query, {
        type: "all",
        protocols: ["torrent", "nzb"],
        showFilters: true,
        touchFilters: true,
      });
      return;
    }

    const clearFilters = target.closest("[data-clear-filters]");
    if (clearFilters) {
      event.preventDefault();
      clearSearchFilters();
      return;
    }

    const toggleFilters = target.closest("[data-toggle-filters]");
    if (toggleFilters) {
      event.preventDefault();
      state.search.showFilters = !state.search.showFilters;
      const panel = document.getElementById("searchFilters");
      if (panel) panel.hidden = !state.search.showFilters;
      toggleFilters.setAttribute("aria-expanded", String(state.search.showFilters));
      return;
    }

    const fchip = target.closest("[data-fchip]");
    if (fchip) {
      event.preventDefault();
      const group = fchip.getAttribute("data-fchip") || "";
      const value = fchip.getAttribute("data-fvalue") || "";
      const set = state.search.filters?.[group];
      if (!(set instanceof Set)) return;
      markFiltersTouched();
      if (set.has(value)) set.delete(value);
      else set.add(value);
      fchip.setAttribute("aria-pressed", String(set.has(value)));
      updateFilterBadge();
      renderSearchResults();
      return;
    }
    const stype = target.closest("[data-stype]");
    if (stype) {
      event.preventDefault();
      const value = stype.getAttribute("data-stype") || "all";
      if (!["all", "movie", "series"].includes(value)) return;
      state.search.type = value;
      syncUrl();
      renderSearchView();
      if (state.search.q) runSearch();
      return;
    }

    const fileHoster = target.closest("[data-file-hoster]");
    if (fileHoster) {
      event.preventDefault();
      state.files.hoster = fileHoster.getAttribute("data-file-hoster") || "";
      syncUrl();
      document.querySelectorAll("[data-file-hoster]").forEach((chip) => {
        chip.setAttribute("aria-pressed", String((chip.getAttribute("data-file-hoster") || "") === state.files.hoster));
      });
      runFilesSearch();
      return;
    }
    const clearFileHoster = target.closest("[data-clear-file-hoster]");
    if (clearFileHoster) {
      event.preventDefault();
      state.files.hoster = "";
      syncUrl();
      renderFilesView();
      runFilesSearch();
      return;
    }
    const retryFiles = target.closest("[data-retry-files]");
    if (retryFiles) {
      event.preventDefault();
      runFilesSearch();
      return;
    }
    const loadMore = target.closest("[data-load-more]");
    if (loadMore) {
      event.preventDefault();
      const kind = loadMore.getAttribute("data-load-more");
      if (kind === "files") void runFilesSearch(true);
      else void loadMoreSearch();
      return;
    }
    const retrySearch = target.closest("[data-retry-search]");
    if (retrySearch) {
      event.preventDefault();
      runSearch();
      return;
    }
    const retryHome = target.closest("[data-retry-home]");
    if (retryHome) {
      event.preventDefault();
      state.home.loadedAt = 0;
      state.home.rows = null;
      loadHome();
      return;
    }
    const disconnect = target.closest("[data-disconnect]");
    if (disconnect) {
      event.preventDefault();
      applyCfg("");
      void (async () => {
        await loadBootstrap();
        renderView();
        if (state.tab === "home") ensureHomeLoaded();
      })();
      toast("Using the instance default addon");
      return;
    }
    const reload = target.closest("[data-reload]");
    if (reload) {
      event.preventDefault();
      location.reload();
      return;
    }
    const previewWrap = target.closest(".poster-wrap.adult");
    if (previewWrap) {
      if (target.closest("a, button")) return;
      previewWrap.classList.toggle("revealed");
      const shown = previewWrap.classList.contains("revealed");
      previewWrap.setAttribute("aria-label", shown ? "Blur adult preview" : "Reveal adult preview");
      return;
    }
  }

  function updateFilterBadge() {
    const toggle = document.querySelector("[data-toggle-filters]");
    if (!toggle) return;
    const active = activeFilterCount();
    const existing = toggle.querySelector(".badge-count");
    if (active) {
      if (existing) existing.textContent = String(active);
      else toggle.insertAdjacentHTML("beforeend", ` <span class="badge-count">${active}</span>`);
    } else if (existing) {
      existing.remove();
    }
  }

  function onDocumentChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === "searchSort" || target.id === "searchLang" || target.hasAttribute("data-sfilter")) {
      const key =
        target.id === "searchSort" ? "sort" : target.id === "searchLang" ? "lang" : target.getAttribute("data-sfilter");
      if (!key) return;
      markFiltersTouched();
      const f = state.search.filters;
      if (key === "cachedOnly" || key === "adultOnly") {
        f[key] = target instanceof HTMLInputElement ? target.checked : false;
      } else if (key === "sort") {
        f.sort = target instanceof HTMLSelectElement ? target.value : "relevance";
      } else {
        f[key] = target instanceof HTMLInputElement || target instanceof HTMLSelectElement ? target.value.trim() : "";
      }
      updateFilterBadge();
      renderSearchResults();
      return;
    }
    if (target.id === "filesQuality" && target instanceof HTMLSelectElement) {
      state.files.quality = target.value;
      runFilesSearch();
      return;
    }
    if (target.id === "filesType" && target instanceof HTMLSelectElement) {
      state.files.type = target.value;
      runFilesSearch();
      return;
    }
    if (target.id === "filesLang" && target instanceof HTMLSelectElement) {
      state.files.lang = target.value;
      runFilesSearch();
      return;
    }
    if (target.id === "filesSort" && target instanceof HTMLSelectElement) {
      state.files.sort = target.value;
      runFilesSearch();
      return;
    }
  }

  function onDocumentSubmit(event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.id === "homeForm") {
      event.preventDefault();
      const input = document.getElementById("homeInput");
      const q = input instanceof HTMLInputElement ? input.value.trim() : "";
      if (!q) {
        input?.focus();
        return;
      }
      openSearch(q);
      return;
    }
    if (form.id === "searchForm") {
      event.preventDefault();
      const input = document.getElementById("searchInput");
      if (!(input instanceof HTMLInputElement)) return;
      state.search.q = input.value.trim();
      state.search.items = [];
      state.search.rawFacets = null;
      state.itemIndex.clear();
      syncUrl();
      runSearch();
      return;
    }
    if (form.id === "filesForm") {
      event.preventDefault();
      const input = document.getElementById("filesInput");
      if (!(input instanceof HTMLInputElement)) return;
      state.files.q = input.value.trim();
      syncUrl();
      runFilesSearch();
      return;
    }
    if (form.id === "importForm") {
      event.preventDefault();
      const input = document.getElementById("importInput");
      const status = document.getElementById("importStatus");
      const raw = input instanceof HTMLInputElement ? input.value : "";
      const cfg = extractCfgFromInput(raw);
      if (cfg === undefined) {
        if (status) status.textContent = "That doesn't look like a Quantum addon link or profile segment.";
        return;
      }
      if (status) status.textContent = "Loading addon profile…";
      applyCfg(cfg);
      void (async () => {
        await loadBootstrap();
        if (!state.bootstrap) {
          if (status)
            status.textContent = state.bootstrapError || "That addon link could not be opened on this server.";
          return;
        }
        renderView();
        if (state.tab === "home") ensureHomeLoaded();
        toast("Addon profile loaded");
      })();
      return;
    }
  }

  function onDocumentInput(event) {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.id === "searchInput") {
      suggestDatalist(target, document.getElementById("searchSuggestions"), state.adult);
    } else if (target.id === "filesInput") {
      suggestDatalist(target, document.getElementById("filesSuggestions"), state.adult);
    }
  }

  function onDocumentKeydown(event) {
    if ((event.key === "Enter" || event.key === " ") && document.activeElement instanceof Element) {
      const preview = document.activeElement.closest(".poster-wrap.adult[data-reveal-preview]");
      if (preview) {
        event.preventDefault();
        preview.classList.toggle("revealed");
        const shown = preview.classList.contains("revealed");
        preview.setAttribute("aria-label", shown ? "Blur adult preview" : "Reveal adult preview");
        return;
      }
    }
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    const active = document.activeElement;
    if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
    const input =
      document.getElementById("searchInput") ||
      document.getElementById("homeInput") ||
      document.getElementById("filesInput");
    if (input instanceof HTMLInputElement) {
      event.preventDefault();
      input.focus();
      input.select();
    }
  }

  function closePlayerIfOpen() {
    if (state.playerCleanup) {
      try {
        state.playerCleanup();
      } catch {
        // ignore
      }
    }
  }

  function clearStaleModals() {
    const root = document.getElementById("modalRoot");
    if (root) root.innerHTML = "";
    syncModalOpen();
  }

  // ------------------------------------------------------------------ startup
  function bindEvents() {
    document.addEventListener("click", onDocumentClick);
    document.addEventListener("change", onDocumentChange);
    document.addEventListener("submit", onDocumentSubmit);
    document.addEventListener("input", onDocumentInput);
    document.addEventListener("keydown", onDocumentKeydown);
    // Image fallbacks: adult cover or drop broken art without exposing referrers.
    document.addEventListener(
      "error",
      (event) => {
        const el = event.target;
        if (!(el instanceof HTMLImageElement)) return;
        const fallback = el.getAttribute("data-fallback");
        if (fallback && el.getAttribute("src") !== fallback) {
          el.setAttribute("src", fallback);
          el.removeAttribute("data-fallback");
          return;
        }
        el.remove();
      },
      true,
    );
    window.addEventListener("online", () => {
      updateOnline();
      toast("Back online");
    });
    window.addEventListener("offline", updateOnline);
    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      state.installPrompt = event;
      updateInstallButton();
      if (state.tab === "settings") renderSettingsView();
    });
    window.addEventListener("appinstalled", () => {
      state.installPrompt = null;
      updateInstallButton();
      toast("Quantum installed");
      if (state.tab === "settings") renderSettingsView();
    });
  }

  async function init() {
    document.documentElement.classList.toggle("adult-mode", state.adult);
    document.documentElement.classList.toggle("unblur", state.unblur);
    state.search.filters = defaultFilters();
    bindEvents();
    registerServiceWorker();
    updateOnline();
    clearStaleModals();
    // Canonical path when a cfg segment arrived as ?cfg=.
    if (state.cfg && cfgFromPath(location.pathname) !== state.cfg) {
      try {
        history.replaceState(
          null,
          "",
          `/app/${state.cfg}${location.search.replace(/([?&])cfg=[^&]*&?/, "$1").replace(/[?&]$/, "")}`,
        );
      } catch {
        // ignore
      }
    }
    await loadBootstrap();
    if (state.bootstrap) {
      const excludeHdr = Boolean(state.bootstrap.config?.filters?.excludeHdr);
      if (!state.search.filters._touched) state.search.filters.hdr = excludeHdr ? "exclude" : "any";
    }
    renderView();
  }

  // Kick-off once the DOM is parsed (script is deferred, so it already is).
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => void init());
  else void init();
})();
