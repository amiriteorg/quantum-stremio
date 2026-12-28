import { LANGUAGES, languageName } from "../core/languages.js";
import { DEFAULT_DEBRID_ORDER, DEFAULT_FILTERS, DEFAULT_PLAYBACK, DEFAULT_TORRENT_SOURCES } from "../core/config.js";
import type { Config, DebridId } from "../core/types.js";
import { VERSION } from "../version.js";
import { assetUrl } from "./assets.js";
import { icon, type IconName } from "./ui/icons.js";
import { esc, jsonForScript, relativeTime, shell, stremioLink } from "./ui/layout.js";
import { hosterLabel } from "../sources/hosters/index.js";

export { relativeTime };

const PROVIDERS: Array<{ id: DebridId; label: string; keyUrl: string; usenet: boolean }> = [
  { id: "realdebrid", label: "Real-Debrid", keyUrl: "https://real-debrid.com/apitoken", usenet: false },
  { id: "torbox", label: "TorBox", keyUrl: "https://torbox.app/settings", usenet: true },
  { id: "alldebrid", label: "AllDebrid", keyUrl: "https://alldebrid.com/apikeys/", usenet: false },
  { id: "debridlink", label: "Debrid-Link", keyUrl: "https://debrid-link.com/webapp/apikey", usenet: false },
  { id: "premiumize", label: "Premiumize", keyUrl: "https://www.premiumize.me/account", usenet: false },
  { id: "offcloud", label: "Offcloud", keyUrl: "https://offcloud.com/#/account", usenet: true },
];

const PROVIDER_LABEL = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.label])) as Record<DebridId, string>;

const TORRENT_SOURCES: Array<{ key: keyof typeof DEFAULT_TORRENT_SOURCES; id: string; label: string; note: string }> = [
  { key: "apibay", id: "srcApibay", label: "The Pirate Bay", note: "General movies and TV" },
  { key: "knaben", id: "srcKnaben", label: "Knaben", note: "Meta-search across trackers" },
  { key: "bitsearch", id: "srcBitsearch", label: "BitSearch", note: "DHT index with a large adult section" },
  { key: "yts", id: "srcYts", label: "YTS", note: "Small, high-quality movie encodes" },
  { key: "eztv", id: "srcEztv", label: "EZTV", note: "TV episodes" },
  { key: "torrentscsv", id: "srcCsv", label: "Torrents-CSV", note: "Open torrent database" },
  { key: "nyaa", id: "srcNyaa", label: "Nyaa", note: "Anime releases" },
  { key: "archive", id: "srcArchive", label: "Internet Archive", note: "Public-domain film, direct streams" },
];

/** Popular Newznab indexers (API endpoints verified); users paste their own API key. */
const NEWZNAB_PRESETS = [
  { name: "nzb.life", url: "https://api.nzb.life/api", categories: [2000, 5000] },
  { name: "NZBgeek", url: "https://api.nzbgeek.info/api", categories: [2000, 5000] },
  { name: "NZBFinder", url: "https://nzbfinder.ws/api", categories: [2000, 5000] },
  { name: "DrunkenSlug", url: "https://drunkenslug.com/api", categories: [2000, 5000] },
  { name: "NinjaCentral", url: "https://ninjacentral.co.za/api", categories: [2000, 5000] },
];

/** Tube sites the adult web provider can search; unticking one filters it out of Stremio. */
const TUBE_SITE_OPTIONS: Array<[string, string]> = [
  ["pornhub", "PornHub"],
  ["xvideos", "XVideos"],
  ["xhamster", "xHamster"],
  ["spankbang", "SpankBang"],
  ["xnxx", "XNXX"],
  ["hqporner", "HQPorner"],
  ["motherless", "Motherless"],
  ["redtube", "RedTube"],
  ["youporn", "YouPorn"],
  ["txxx", "TXXX"],
];

const STARTER_DORKS = [
  "site:filejoker.net 1080p",
  '"filejoker" 1080p',
  '"filejoker" 2160p',
  '"filejoker" 720p',
  '"filejoker" mkv',
  '"filejoker" mp4',
  '"filejoker" x265',
  '"filejoker" HEVC',
  '"filejoker exclusive"',
  '"filejoker" S01',
];

/** What the operator configured server-side, reduced to names and counts. Never keys or URLs. */
export interface ServerCapabilities {
  debrid: DebridId[];
  newznab: number;
  torznab: number;
  prowlarr: boolean;
  tpdb: boolean;
  stashdb: boolean;
  feeds: number;
  hosters: string[];
}

export function serverCapabilities(env: Config): ServerCapabilities {
  return {
    debrid: (Object.keys(env.debrid) as DebridId[]).filter((id) => Boolean(env.debrid[id])),
    newznab: env.newznab?.length ?? 0,
    torznab: env.torznab?.length ?? 0,
    prowlarr: Boolean(env.prowlarr),
    tpdb: Boolean(env.adult?.tpdb),
    stashdb: Boolean(env.adult?.stashdb?.key),
    feeds: env.files?.feeds?.length ?? 0,
    hosters: Object.keys(env.files?.hosters ?? {}),
  };
}

function toggle(id: string, label: string, note?: string, checked = false): string {
  return `<label class="toggle" for="${id}"><input type="checkbox" id="${id}"${checked ? " checked" : ""}/><span class="text">${esc(label)}${
    note ? `<small>${esc(note)}</small>` : ""
  }</span></label>`;
}

/** " · down right now" / " · slow lately" for a public source, from live health; "" when fine. */
export function sourceNote(health: ConfigurePageOptions["sourceHealth"], id: string): string {
  const stat = health?.find((s) => s.id === id);
  if (!stat || (stat.recentRequests ?? stat.requests) < 3) return "";
  if ((stat.recentErrorRate ?? stat.errorRate) >= 0.5) return " · down right now";
  if (stat.p95Ms >= 6000) return ` · slow lately (${(stat.p95Ms / 1000).toFixed(0)} s)`;
  return "";
}

function field(id: string, label: string, control: string, hint?: string): string {
  return `<div class="field"><label for="${id}">${esc(label)}</label>${control}${
    hint ? `<p class="hint" id="${id}-hint">${hint}</p>` : ""
  }</div>`;
}

function input(id: string, attrs = "", hint?: boolean): string {
  return `<input id="${id}" ${attrs}${hint ? ` aria-describedby="${id}-hint"` : ""}/>`;
}

function languageSelect(id: string, empty: string): string {
  const options = [...LANGUAGES]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((language) => `<option value="${language.code}">${esc(language.name)}</option>`)
    .join("");
  return `<select id="${id}"><option value="">${esc(empty)}</option>${options}</select>`;
}

function secret(id: string, placeholder = ""): string {
  return `<div class="input-group"><input id="${id}" type="password" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}"/><button class="icon-btn" type="button" data-reveal="${id}" aria-label="Show value" aria-pressed="false">${icon("eye")}</button></div>`;
}

function feature(iconName: IconName, title: string, text: string): string {
  return `<div class="card"><div class="icon">${icon(iconName)}</div><h3>${esc(title)}</h3><p>${text}</p></div>`;
}

// ---------------------------------------------------------------------------
// Landing
// ---------------------------------------------------------------------------

/**
 * Hero mockup: a Stremio-style detail view with Quantum's stream list for a fictional film,
 * drawn in HTML/CSS (no external artwork, CSP-safe). Decorative but described for screen readers.
 */
function heroMockup(baseUrl: string): string {
  const stream = (quality: string, lines: string[], badges: string[], primary = false) =>
    `<li class="mock-stream${primary ? " primary" : ""}">
      <span class="mock-q"><img src="${esc(assetUrl(baseUrl, "icon-64.webp"))}" alt="" width="18" height="18"/>Quantum<b>${esc(quality)}</b></span>
      <span class="mock-lines">${lines.map((l) => `<span>${esc(l)}</span>`).join("")}</span>
      <span class="mock-badges">${badges.map((b) => `<i>${esc(b)}</i>`).join("")}</span>
    </li>`;
  return `<div class="mockup" role="img" aria-label="Example: Quantum's stream list in Stremio, with a cached 4K stream first, a file-host release unlocked through the user's debrid account, a Usenet stream and merged duplicates.">
  <div class="mock-window">
    <div class="mock-bar"><span></span><span></span><span></span><em>Stremio</em></div>
    <div class="mock-body">
      <div class="mock-poster" aria-hidden="true"><div class="mock-sun"></div><div class="mock-ridge"></div><b>NORTHERN<br/>LIGHTS</b></div>
      <div class="mock-detail">
        <div class="mock-title">Northern Lights</div>
        <div class="mock-meta"><span>2025</span><span>2h 14m</span><span>★ 7.9</span></div>
        <ul class="mock-streams">
          ${stream("4K", ["Northern.Lights.2025.2160p.WEB-DL.DV.HDR", "24.1 GB · Knaben, TPB · 1,204 seeders"], ["💾 RD", "HDR"], true)}
          ${stream("1080p", ["Northern.Lights.2025.1080p.WEB.h264", "6.2 GB · Index · Rapidgator"], ["⇄ RD"])}
          ${stream("1080p", ["Northern.Lights.2025.1080p.BluRay.x265", "4.8 GB · Usenet · nzb.life"], ["TorBox"])}
          ${stream("720p", ["Northern.Lights.2025.720p.WEB", "2.1 GB · 3 sources merged"], ["💾 AD"])}
        </ul>
      </div>
    </div>
  </div>
  <div class="mock-float mock-float-a">${icon("zap")}<div><strong>12 sources</strong><span>searched in parallel</span></div></div>
  <div class="mock-float mock-float-b">${icon("lock")}<div><strong>Nothing stored</strong><span>your keys stay in your link</span></div></div>
</div>`;
}

export function landingPage(config: Config, baseUrl: string, opts: { indexed?: number } = {}): string {
  const manifest = `${baseUrl}/manifest.json`;
  const providers = serverCapabilities(config).debrid;
  const status = [
    `<span class="pill"><span class="dot ok"></span>v${esc(VERSION)}</span>`,
    providers.length
      ? `<span class="pill">${icon("zap").replace("<svg", '<svg width="13" height="13"')}${esc(providers.map((p) => PROVIDER_LABEL[p]).join(" · "))} ready</span>`
      : "",
    `<span class="pill">${opts.indexed ? `${opts.indexed.toLocaleString("en")} files indexed` : "Index warming up"}</span>`,
  ].join("");

  return shell({
    title: "Quantum · every source, one Stremio addon",
    baseUrl,
    active: "home",
    body: `
<section class="hero">
  <div>
    <span class="eyebrow">Open-source Stremio addon</span>
    <h1>Every source you use.<br/>One addon.</h1>
    <p class="lead">Quantum searches torrents, Usenet, anime trackers, public-domain film and your own feeds in parallel, then plays the best result through the debrid accounts you already pay for — cached first, duplicates merged, junk filtered.</p>
    <div class="row">
      <a class="btn" href="${esc(stremioLink(manifest))}">${icon("download")}Install in Stremio</a>
      <a class="btn secondary" href="${esc(baseUrl)}/app">${icon("phone")}Open companion app</a>
      <a class="btn ghost" href="${esc(baseUrl)}/configure">${icon("settings")}Configure</a>
    </div>
    <div class="pills">${status}</div>
  </div>
  <div class="hero-art">${heroMockup(baseUrl)}</div>
</section>

<section class="section" aria-labelledby="install-h">
  <div class="glass panel install-card">
    <div>
      <h2 id="install-h">Install in seconds</h2>
      <p>The default addon works without keys — torrents play peer-to-peer. Configure it to add debrid accounts, Usenet indexers and filters; your settings are encoded into a personal addon link.</p>
      <div class="url-box"><code>${esc(manifest)}</code><button class="btn small secondary" type="button" data-copy="${esc(manifest)}">${icon("copy")}Copy</button></div>
      <div class="row mt">
        <a class="btn" href="${esc(stremioLink(manifest))}">${icon("download")}Install</a>
        <a class="btn secondary" href="${esc(baseUrl)}/configure">${icon("settings")}Personalise first</a>
      </div>
    </div>
    <div class="platforms">
      <div class="platform">${icon("phone")}<div><strong>iPhone &amp; iPad</strong><span>Tap Install, or Stremio → Addons → paste the link.</span></div></div>
      <div class="platform">${icon("tv")}<div><strong>Android &amp; TV</strong><span>Tap Install, or paste the link in the addon search box.</span></div></div>
      <div class="platform">${icon("monitor")}<div><strong>Desktop &amp; web</strong><span>Install opens Stremio; on web.stremio.com paste the link under Addons.</span></div></div>
    </div>
  </div>
</section>

<section class="section" aria-labelledby="android-h">
  <div class="glass panel install-card">
    <div>
      <h2 id="android-h">Quantum Discover for Android</h2>
      <p>A native companion for finding films, series, files and 18+ content. It searches this instance, uses your own install link for provider pairing, and hands the result to Stremio or the host page.</p>
      <div class="row mt">
        <a class="btn" href="${esc(baseUrl)}/download/android" download>${icon("download")}Download APK</a>
        <a class="btn secondary" href="https://github.com/amiriteorg/quantum-stremio/tree/main/android" rel="noreferrer">Source &amp; build</a>
      </div>
      <p class="hint m0 mt-sm">Android 8+ · debug-signed sideload build · source in the repository.</p>
    </div>
    <div class="platforms">
      <div class="platform">${icon("phone")}<div><strong>Movies &amp; TV</strong><span>Trending and search from Cinemeta; open in Stremio.</span></div></div>
      <div class="platform">${icon("folder")}<div><strong>Files &amp; 18+</strong><span>Search the index, see the provider that can open each result.</span></div></div>
      <div class="platform">${icon("lock")}<div><strong>Private by design</strong><span>Your install link stays in the app's private storage.</span></div></div>
    </div>
  </div>
</section>

<section class="section" aria-labelledby="features-h">
  <div class="section-head"><div><span class="eyebrow">Why Quantum</span><h2 id="features-h">One search, every service</h2></div></div>
  <div class="grid-3">
    ${feature("layers", "Every indexer at once", "The Pirate Bay, Knaben, YTS, EZTV, Torrents-CSV, Nyaa and the Internet Archive, plus any Newznab, Torznab or Prowlarr indexer — queried in parallel and ranked together.")}
    ${feature("server", "Torrents and Usenet", "NZBs resolve through your Easynews account when configured, or TorBox/Offcloud, so Usenet releases sit next to torrents in the same stream list.")}
    ${feature("sparkles", "Anime, properly", "AniList metadata, episode lists and seasonal catalogs, paired with Nyaa releases as new episodes air.")}
    ${feature("zap", "Cached first", "Cache checks are batched across Real-Debrid, TorBox, AllDebrid, Debrid-Link, Premiumize and Offcloud. Uncached releases only start when you press play.")}
    ${feature("folder", "File hosts, opt-in", "Rapidgator, Nitroflare, FileJoker, K2S, DDownload, 1fichier, GoFile and more, from a public, searchable index. Premium hosts open through your own debrid account.")}
    ${feature("lock", "Private by design", "No accounts. Your configuration lives in your addon link, play tokens are AES-256-GCM sealed, and the server keeps no watch history.")}
  </div>
</section>

<section class="section" aria-labelledby="how-h">
  <div class="section-head"><div><span class="eyebrow">How it works</span><h2 id="how-h">Three steps</h2></div></div>
  <div class="grid-3 steps">
    <div class="card"><h3>Configure</h3><p>Add debrid keys, indexers and filters. Everything is encoded into one link; nothing is stored per user.</p></div>
    <div class="card"><h3>Install</h3><p>Tap Install in Stremio, or paste the link into the addon box on phone, TV or desktop.</p></div>
    <div class="card"><h3>Play</h3><p>Open any title. Cached releases come first with quality, size, seeders and provider badges.</p></div>
  </div>
</section>

<section class="section" aria-labelledby="safe-h">
  <div class="section-head"><div><span class="eyebrow">Fewer, better results</span><h2 id="safe-h">Safe by default</h2></div></div>
  <div class="grid">
    ${feature("check", "Only playable results", "Anything without a usable info hash, NZB or HTTP link is dropped before ranking.")}
    ${feature("merge", "Duplicates merged", "The same release from five trackers becomes one stream with the best seeders and cache status.")}
    ${feature("filter", "Junk filtered", "CAM/TS rips, samples and absurd sizes are excluded, and a minimum seeder count applies.")}
    ${feature("shield", "Adult is opt-in", "Adult and file-host catalogs are never advertised unless you switch them on.")}
  </div>
</section>

<section class="section faq" aria-labelledby="faq-h">
  <div class="section-head"><div><span class="eyebrow">Questions</span><h2 id="faq-h">FAQ</h2></div></div>
  <div class="glass panel">
    <details><summary>Do I need a debrid account?</summary><p>No. Without one, torrents play peer-to-peer inside Stremio. A debrid account (Real-Debrid, TorBox, AllDebrid, Debrid-Link, Premiumize or Offcloud) gives instant cached playback and enables Usenet and file hosts.</p></details>
    <details><summary>Where are my keys stored?</summary><p>In your personal addon link, and — only if you tick "Remember my settings on this device" — in your browser's local storage. The server decodes the link per request and stores nothing. Every user brings their own debrid account; this instance never lends its keys. Treat your link like a password.</p></details>
    <details><summary>How do I change my settings later?</summary><p>In Stremio, open the addon and press <strong>Configure</strong>, or paste your link into the importer on the Configure page. Your current settings load pre-filled; reinstall the new link afterwards.</p></details>
    <details><summary>Is file search family-friendly?</summary><p>By default, yes: file search runs in safe mode, which skips adult sources and hides anything that is not clearly a mainstream release. Adults can switch on 18+ mode from the search page; it is stored only in that browser.</p></details>
    <details><summary>Does Quantum host any content?</summary><p>No. It finds links that indexers and third-party sites already publish and resolves them through your own accounts. You are responsible for following the law and the terms of the services you use.</p></details>
    <details><summary>Can I run my own instance?</summary><p>Yes — Quantum is MIT-licensed and ships a Docker image and compose files. See the <a href="https://github.com/amiriteorg/quantum-stremio#readme" rel="noreferrer">README</a> for self-hosting.</p></details>
  </div>
</section>`,
  });
}

// ---------------------------------------------------------------------------
// Configure
// ---------------------------------------------------------------------------

export interface ConfigurePageOptions {
  indexed?: number;
  updatedAt?: number;
  /** The visitor's own decoded configuration, when opened from /<cfg>/configure. */
  user?: Config;
  /** The encrypted link the page was opened from; its keys are masked in `user`. */
  sealed?: string;
  /** The saved profile segment the page was opened from (updates apply in place). */
  profile?: string;
  /** Shown when the configuration in the URL could not be decoded. */
  error?: string;
  /** Live health of the public sources (from /health), to flag slow or failing ones. */
  sourceHealth?: Array<{
    id: string;
    requests: number;
    errorRate: number;
    p95Ms: number;
    recentRequests?: number;
    recentErrorRate?: number;
  }>;
}

/**
 * The configurator. `config` is the server's env configuration and is only used for
 * capability hints; the form is prefilled from `opts.user`, never from server secrets.
 */
export function configurePage(config: Config, baseUrl: string, opts: ConfigurePageOptions = {}): string {
  const caps = serverCapabilities(config);
  const data = {
    baseUrl,
    user: opts.user ?? null,
    sealed: opts.sealed ?? null,
    profile: opts.profile ?? null,
    server: caps,
    defaults: {
      filters: DEFAULT_FILTERS,
      playback: DEFAULT_PLAYBACK,
      torrent: DEFAULT_TORRENT_SOURCES,
      debridOrder: DEFAULT_DEBRID_ORDER,
    },
    starterDorks: STARTER_DORKS,
  };
  const serverBits = [
    ...caps.debrid.map((id) => PROVIDER_LABEL[id]),
    caps.newznab ? `${caps.newznab} Newznab` : "",
    caps.torznab ? `${caps.torznab} Torznab` : "",
    caps.prowlarr ? "Prowlarr" : "",
  ].filter(Boolean);
  const indexStatus = opts.indexed
    ? `${opts.indexed.toLocaleString("en")} file links indexed${opts.updatedAt ? ` · updated ${relativeTime(opts.updatedAt)}` : ""}`
    : "File index is empty or warming up";

  const providers = PROVIDERS.map(
    (p) => `<li class="provider" data-provider="${p.id}">
      <div class="order">
        <button class="icon-btn" type="button" data-move="up" aria-label="Move ${esc(p.label)} up">${icon("up")}</button>
        <span class="rank" aria-hidden="true"></span>
        <button class="icon-btn" type="button" data-move="down" aria-label="Move ${esc(p.label)} down">${icon("down")}</button>
      </div>
      <div class="name"><label class="m0" for="key-${p.id}">${esc(p.label)}${p.usenet ? ' <span class="tag">Usenet</span>' : ""}</label>
        <span><span class="state" data-state="${p.id}"></span> · <a href="${esc(p.keyUrl)}" target="_blank" rel="noreferrer">Get key</a></span></div>
      <div>${secret(`key-${p.id}`, `${p.label} API key`)}</div>
    </li>`,
  ).join("");

  const body = `
<div class="page-head">
  <div>
    <span class="eyebrow">Configure</span>
    <h1>${opts.user ? "Edit your addon" : "Build your addon"}</h1>
    <p>${
      opts.profile
        ? "Changes are saved to this profile link automatically — no reinstall needed: Stremio uses the updated settings on its next request."
        : "Every setting is encoded into your personal install link — nothing is saved on the server unless you choose a saved profile. The link updates live as you change things."
    }</p>
  </div>
  <div class="pills"><span class="pill">${esc(indexStatus)}</span>${
    serverBits.length
      ? `<span class="pill"><span class="dot ok"></span>Shared by this server: ${esc(serverBits.join(", "))}</span>`
      : ""
  }</div>
</div>
${opts.error ? `<div class="notice bad mb" role="alert">${icon("alert")}<p>${esc(opts.error)} Starting from defaults instead.</p></div>` : ""}
${
  opts.user && !opts.profile
    ? `<div class="notice mb">${icon("info")}<p>Loaded your current settings. After changing anything, install the new link — Stremio keeps using the old one until you do. Or save a profile below to keep this link and update it in place.</p></div>`
    : ""
}
<noscript><div class="notice warn mb">${icon("alert")}<p>The configurator needs JavaScript to build your link. You can still install the <a href="${esc(baseUrl)}/manifest.json">default manifest</a>.</p></div></noscript>

<div class="config-layout">
  <nav class="config-nav" aria-label="Configuration sections">
    <a href="#start">Start</a>
    <a href="#debrid">Debrid <span class="badge" data-count="debrid" hidden></span></a>
    <a href="#sources">Sources</a>
    <a href="#usenet">Indexers <span class="badge" data-count="indexers" hidden></span></a>
    <a href="#results">Results</a>
    <a href="#appearance">Stream formatting</a>
    <a href="#catalogs">Catalogs</a>
    <a href="#files">File hosts</a>
    <a href="#adult">Adult</a>
  </nav>

  <form id="form" class="config-main" novalidate autocomplete="off">
    <section class="glass config-section" id="start" aria-labelledby="start-h">
      <header><div><h2 id="start-h">Start</h2><p>Name your addon, or load an existing link to edit it.</p></div></header>
      ${field("import", "Import an existing addon link", `<div class="input-group">${input("import", 'type="url" inputmode="url" placeholder="https://…/manifest.json or stremio://…"')}<button class="btn secondary small" type="button" id="importBtn">Load</button></div>`, "Your settings load pre-filled. The link never leaves this browser except to this server.")}
      <div class="fields-2">
        ${field("name", "Addon name", input("name", 'maxlength="64" placeholder="Quantum"'))}
      </div>
      ${
        serverBits.length
          ? toggle(
              "useServerKeys",
              "Use this server's shared keys for anything I leave blank",
              `This instance shares: ${serverBits.join(", ")}.`,
              true,
            )
          : `<div class="notice">${icon("lock")}<p>Bring your own keys: this instance never lends its accounts. Your keys live only in your install link and, if you tick the box below, in this browser.</p></div>`
      }
      ${
        opts.sealed
          ? `<div class="notice">${icon("lock")}<p>This link is encrypted, so its keys stay hidden here. Leave a key field as it is to keep that key, or type a new one to replace it.</p></div>`
          : toggle(
              "sealLink",
              "Hide my keys in the link",
              "Encrypts your settings with this server's key, so nobody can read your keys from the link. Only this server can open it.",
              true,
            )
      }
      ${toggle("remember", "Remember my settings on this device", "Saved in this browser's local storage only, so you can come back and edit them. Don't use on a shared computer.")}
      <div class="row" id="savedRow" hidden><span class="hint m0" id="savedText"></span><button class="btn small ghost danger" type="button" id="forget">Forget saved settings</button></div>
    </section>

    <section class="glass config-section" id="debrid" aria-labelledby="debrid-h">
      <header><div><h2 id="debrid-h">Debrid accounts</h2><p>Add any accounts you have. Cached results are tried first; ties use this order — move providers with the arrows.</p></div></header>
      <ol class="provider-list" id="debridOrder">${providers}</ol>
      <div class="row"><button class="btn small secondary" type="button" id="checkKeys" title="Checks your debrid keys, file-host logins, Easynews, indexers and list keys">${icon("zap")}Check my keys</button><span class="hint m0" id="checkKeysText" role="status" aria-live="polite"></span></div>
      <ul class="check-list" id="checkOthers" hidden aria-label="Other accounts and indexers"></ul>
      <p class="hint">No account? Torrents still play peer-to-peer in Stremio.</p>
    </section>

    <section class="glass config-section" id="sources" aria-labelledby="sources-h">
      <header><div><h2 id="sources-h">Sources &amp; metadata</h2><p>Public sources queried on every search. Turn off the ones you don't need for faster results.</p></div>
        <div class="row"><button class="btn small ghost" type="button" data-all="src" data-value="1">All</button><button class="btn small ghost" type="button" data-all="src" data-value="0">None</button></div></header>
      <div class="toggles-2">
        ${TORRENT_SOURCES.map((s) => toggle(s.id, s.label, `${s.note}${sourceNote(opts.sourceHealth, s.key)}`, DEFAULT_TORRENT_SOURCES[s.key])).join("")}
      </div>
      <h3 class="subhead">Extras</h3>
      <div class="toggles-2">
        ${toggle("animeEnabled", "Anime catalogs", "AniList metadata and seasonal catalogs", true)}
        ${toggle("subtitlesEnabled", "Subtitles", "OpenSubtitles v3 inside Stremio", true)}
        ${toggle("indexStreams", "File-host releases", "Rapidgator, Nitroflare and more from the public index, unlocked by your debrid account", true)}
      </div>
      <h3 class="subhead">ArabP2P</h3>
      <p class="hint">Search this private tracker with your own account. The login stays on the server and each result is fetched as a normal torrent file for your debrid or P2P client.</p>
      <div class="fields-2">
        ${field("arabp2pUser", "ArabP2P username", input("arabp2pUser", 'autocomplete="off" spellcheck="false"'))}
        ${field("arabp2pPass", "ArabP2P password", secret("arabp2pPass"))}
      </div>
      <h3 class="subhead">Metadata search</h3>
      <p class="hint">Optional API keys make Arabic searches faster: TMDB is used first for movies, TheTVDB for series (better English titles), with elCinema/local lookup as fallback.</p>
      <div class="fields-2">
        ${field("tmdbKey", "TMDB API key", secret("tmdbKey", "Optional TMDB v3 API key"), "Free key from themoviedb.org → Settings → API.")}
        ${field("tvdbKey", "TheTVDB API key", secret("tvdbKey", "Optional TheTVDB v4 API key"), "Used first for series titles; free key from thetvdb.com.")}
        ${field("tvdbPin", "TheTVDB subscriber PIN", secret("tvdbPin", "Optional PIN"), "Only when your TVDB key requires a subscriber PIN.")}
      </div>
    </section>

    <section class="glass config-section" id="usenet" aria-labelledby="usenet-h">
      <header><div><h2 id="usenet-h">Indexers</h2><p>Your own Newznab (Usenet), Torznab (Jackett) and Prowlarr indexers, or an Easynews account. Newznab playback uses Easynews when configured, otherwise TorBox or Offcloud.</p></div></header>
      <h3 class="subhead">Newznab</h3>
      <div class="rows" id="newznab" data-kind="indexer" data-empty="No Newznab indexers"></div>
      <button class="btn small secondary row-add" type="button" data-add="newznab">${icon("plus")}Add Newznab indexer</button>
      <div class="quick-add" role="group" aria-label="Quick add a Newznab indexer">
        <span class="hint m0">Quick add:</span>
        ${NEWZNAB_PRESETS.map(
          (i) =>
            `<button class="chip small" type="button" data-indexer="${esc(JSON.stringify(i))}">${icon("plus")}${esc(i.name)}</button>`,
        ).join("")}
      </div>
      <p class="hint">Quick add fills in the indexer's API address; paste your own API key from your account on that site.</p>
      <h3 class="subhead">Torznab</h3>
      <div class="rows" id="torznab" data-kind="indexer" data-empty="No Torznab indexers"></div>
      <button class="btn small secondary row-add" type="button" data-add="torznab">${icon("plus")}Add Torznab indexer</button>
      <h3 class="subhead">Prowlarr</h3>
      <div class="fields-2">
        ${field("prowlarrUrl", "Prowlarr URL", input("prowlarrUrl", 'type="url" inputmode="url" placeholder="http://localhost:9696"'))}
        ${field("prowlarrKey", "Prowlarr API key", secret("prowlarrKey"))}
      </div>
      <h3 class="subhead">Easynews</h3>
      <p class="hint">An Easynews account searches and streams Usenet on its own, with no indexer or debrid needed. Playback runs through this server so your password never reaches the player.</p>
      <div class="fields-2">
        ${field("easynewsUser", "Easynews username", input("easynewsUser", 'autocomplete="off" spellcheck="false"'))}
        ${field("easynewsPass", "Easynews password", secret("easynewsPass"))}
      </div>
    </section>

    <section class="glass config-section" id="results" aria-labelledby="results-h">
      <header><div><h2 id="results-h">Results &amp; playback</h2><p>How many streams you see and which ones make the cut.</p></div></header>
      <div class="field"><span class="subhead" id="preset-label">Quality preset</span>
        <div class="chips" role="group" aria-labelledby="preset-label">
          <button class="chip" type="button" data-preset="best">Best available</button>
          <button class="chip" type="button" data-preset="1080">1080p max</button>
          <button class="chip" type="button" data-preset="saver">Data saver</button>
        </div>
      </div>
      <div class="fields-2">
        ${field("qualities", "Preferred qualities, best first", input("qualities", 'placeholder="2160p,1080p,720p,480p"'))}
        ${field("maxResults", "Max streams", input("maxResults", 'type="number" inputmode="numeric" min="0" max="1000"'), "0 = unlimited")}
        ${field("minSeeders", "Minimum seeders", input("minSeeders", 'type="number" inputmode="numeric" min="0"'))}
        ${field("minSizeMB", "Minimum size (MB)", input("minSizeMB", 'type="number" inputmode="numeric" min="0"'))}
        ${field("maxSizeGB", "Maximum size (GB)", input("maxSizeGB", 'type="number" inputmode="numeric" min="1"'))}
      </div>
      <div class="fields-2">
        ${field("lang1", "Preferred language", languageSelect("lang1", "Any language"), "Releases tagged in this language rank first. Untagged releases count as English.")}
        ${field("lang2", "Second choice", languageSelect("lang2", "None"))}
      </div>
      ${toggle("languagesOnly", "Only show my languages", "Hide releases in other languages; multi-language releases stay")}
      ${toggle("excludeCam", "Exclude CAM / TS rips", "Recommended", true)}
      ${toggle("exclude3d", "Exclude 3D rips", "SBS/HSBS releases need a 3D display; most players show them as a split image", true)}
      ${toggle("excludeHdr", "Exclude HDR / Dolby Vision", "Some TVs and players wash out or refuse HDR10/Dolby Vision files")}
      ${toggle("requireCached", "Only show cached results", "Hide anything your debrid service hasn't cached yet")}
      ${toggle("autoCache", "Cache ahead in the background", "Opt-in: hands the best uncached releases to every configured debrid account after a search, so the next one finds them cached")}
      ${toggle("downloads", "Add a download stream per result", "Handy for saving files on desktop", true)}
      ${toggle("prefetchNext", "Get the next episode ready", "Opt-in: when an episode starts, your debrid service starts fetching the next one so it plays instantly")}
      <details class="more"><summary>Advanced</summary>
        <div class="fields-3 mt">
          ${field("maxPerSource", "Candidates per source", input("maxPerSource", 'type="number" inputmode="numeric" min="0" max="1000"'), "0 = unlimited (sources paginate up to 500 each)")}
          ${field("maxPerResolution", "Max streams per resolution", input("maxPerResolution", 'type="number" inputmode="numeric" min="0" max="50" placeholder="0"'), "0 = unlimited; e.g. 10 keeps the best 10 1080p streams")}
          ${field("cacheTimeout", "Cache-check budget (ms)", input("cacheTimeout", 'type="number" inputmode="numeric" min="250" max="15000" step="250"'))}
          ${field(
            "proxy",
            "Proxying",
            `<select id="proxy"><option value="auto">Auto — proxy web, redirect debrid</option><option value="always">Always proxy</option><option value="never">Never proxy</option></select>`,
          )}
          ${field("autoCacheLimit", "Releases cached ahead", input("autoCacheLimit", 'type="number" inputmode="numeric" min="0" max="20" placeholder="4"'), "Per search, added to every debrid account that supports torrents. Runs in the background with your own account; nothing is stored on the Quantum server. 0 turns it off")}
        </div>
      </details>
    </section>

    <section class="glass config-section" id="appearance" aria-labelledby="appearance-h">
      <header><div><h2 id="appearance-h">Stream formatting</h2><p>AIOStreams-style templates for the name and description shown in Stremio and Nuvio. Leave both blank for the built-in English layout.</p></div></header>
      <p class="hint">Variables include <code>{stream.resolution}</code>, <code>{stream.quality}</code>, <code>{stream.visualTags}</code>, <code>{stream.audioTags}</code>, <code>{stream.platform}</code>, <code>{stream.size}</code>, <code>{stream.seeders}</code>, <code>{stream.indexer}</code>, <code>{service.shortName}</code>, <code>{addon.name}</code>. Chain modifiers with <code>::</code> (e.g. <code>::replace('2160p','4K')</code>), choose branches with <code>[true||false]</code>, and wrap optional parts in <code>{? ... ?}</code>.</p>
      <div class="fields-2">
        ${field("streamNameTemplate", "Name template", `<textarea id="streamNameTemplate" class="template-editor" spellcheck="false" rows="5" placeholder="Built-in English AIOStreams-style template"></textarea>`, "Rendered as the bold source name.")}
        ${field("streamDescriptionTemplate", "Description template", `<textarea id="streamDescriptionTemplate" class="template-editor" spellcheck="false" rows="8" placeholder="Built-in English AIOStreams-style template"></textarea>`, "Rendered as the multi-line source description.")}
      </div>
    </section>

    <section class="glass config-section" id="catalogs" aria-labelledby="catalogs-h">
      <header><div><h2 id="catalogs-h">Catalogs</h2><p>Movie, series, anime and public-domain catalogs are always included. These extras stay hidden unless you opt in.</p></div></header>
      ${toggle("fileCatalogs", "File-host catalogs", "File search and New files in Stremio. Safe results unless adult catalogs are also on")}
      ${toggle("adultCatalogs", "Adult catalogs", "18+ only. Also marks the addon as adult in Stremio")}
      <div id="adultAgeRow" hidden>${toggle("adultAge", "I confirm I am 18 or older", "Required before adult catalogs, metadata or sources can be added to your link.")}</div>
      ${toggle("libraryCatalog", "Your debrid library", "Rows in Stremio with what's already downloaded in your own debrid accounts (Real-Debrid, TorBox, AllDebrid, Debrid-Link, Offcloud). Read-only")}
      <h3 class="subhead">Your lists</h3>
      <p class="hint">Show Trakt or MDBList lists as rows in Stremio. Paste the list's address, for example <code>trakt.tv/users/you/lists/weekend</code> or <code>mdblist.com/lists/you/top-picks</code>.</p>
      <div class="rows" id="lists" data-kind="list" data-empty="No lists"></div>
      <button class="btn small secondary row-add" type="button" data-add="lists">${icon("plus")}Add list</button>
      <div class="fields-2 mt">
        ${field("traktKey", "Trakt client ID", secret("traktKey"), 'For Trakt lists. Create a free app at <a href="https://trakt.tv/oauth/applications/new" rel="noreferrer" target="_blank">trakt.tv</a> and copy its Client ID.')}
        ${field("mdblistKey", "MDBList API key", secret("mdblistKey"), 'For MDBList lists. Find it in your <a href="https://mdblist.com/preferences/" rel="noreferrer" target="_blank">MDBList preferences</a>.')}
      </div>
    </section>

    <section class="glass config-section optin" id="files" aria-labelledby="files-h">
      <header><div><h2 id="files-h">File hosts &amp; feeds</h2><p>FileJoker, K2S and TezFiles unlock through your debrid account. Premium hoster logins and extra feeds are optional.</p></div></header>
      <h3 class="subhead">RSS feeds</h3>
      <div class="rows" id="rss" data-kind="feed" data-empty="No extra feeds"></div>
      <button class="btn small secondary row-add" type="button" data-add="rss">${icon("plus")}Add feed</button>
      <h3 class="subhead">Hoster logins</h3>
      <p class="hint">FileJoker has no API key to copy; your normal account email and password work, and so does the same account through a debrid service.</p>
      <div class="fields-2">
        ${field("filejokerUser", "FileJoker user", input("filejokerUser", 'autocomplete="off" placeholder="you@example.com"'))}
        ${field("filejokerPass", "FileJoker password", secret("filejokerPass"))}
        ${field("filejokerCookie", "FileJoker session cookie", secret("filejokerCookie", "xfss=…"), "Optional. If server logins hit FileJoker's captcha, log in in a browser, copy the cookie for filejoker.net from DevTools → Network and paste it here.")}
        ${field("gofileToken", "GoFile token", secret("gofileToken"))}
        ${field("k2sUser", "K2S user", input("k2sUser", 'autocomplete="off"'))}
        ${field("k2sPass", "K2S password", secret("k2sPass"))}
        ${field("tezUser", "TezFiles user", input("tezUser", 'autocomplete="off"'))}
        ${field("tezPass", "TezFiles password", secret("tezPass"))}
      </div>
      <details class="more">
        <summary>Own cloud (Nextcloud / WebDAV)</summary>
        <div class="mt">
          <p class="hint">Search and play videos from your own drive. In Nextcloud, copy the folder's WebDAV address (<code>/remote.php/dav/files/you/Folder</code>) and create an app password under Settings → Security.</p>
          <div class="fields-2">
            ${field("webdavUrl", "WebDAV folder URL", input("webdavUrl", 'type="url" inputmode="url" autocomplete="off" placeholder="https://cloud.example.com/remote.php/dav/files/you/Videos"'))}
            ${field("webdavUser", "WebDAV user", input("webdavUser", 'autocomplete="off"'))}
            ${field("webdavPass", "WebDAV app password", secret("webdavPass"))}
          </div>
        </div>
      </details>
      <details class="more reseller"><summary>FileJoker reseller API key</summary>
        <div class="mt">${field("filejokerKey", "FileJoker API key", secret("filejokerKey"), "Only if you were given one (<code>api.filejoker.net</code>); accounts made on the website have no key.")}</div>
      </details>
      <details class="more"><summary>Forum sources &amp; index crawling</summary>
        <div class="mt">
          ${toggle("pornddEnabled", "PornDD tube site (search and newest files)", undefined, true)}
          ${toggle("smgEnabled", "Social Media Girls forum search", "FileJoker, K2S and TezFiles threads", true)}
          ${field("smgCookie", "Social Media Girls session cookie", secret("smgCookie", "xf_session=…"), "Needed only for links hidden from guests.")}
          <h3 class="subhead">Index sources</h3>
          <div class="rows" id="indexPages" data-kind="page" data-empty="No extra listing pages"></div>
          <button class="btn small secondary row-add" type="button" data-add="indexPages">${icon("plus")}Add listing page</button>
          <p class="hint">Use <code>{page}</code> in a URL to crawl numbered pages; <code>rel=next</code> links are followed automatically. FileJoker itself is never crawled.</p>
          <div class="fields-3 mt">
            ${field("indexRefresh", "Refresh every (hours)", input("indexRefresh", 'type="number" inputmode="numeric" min="0" max="168" placeholder="6"', true), "0 = manual only")}
            ${field(
              "indexSearch",
              "Dork backend",
              `<select id="indexSearch"><option value="">Auto</option><option value="google">Google Custom Search</option><option value="searx">SearxNG</option><option value="brave_api">Brave Search API</option></select>`,
            )}
            ${field("indexDorkResults", "Results per dork", input("indexDorkResults", 'type="number" inputmode="numeric" min="1" max="50" placeholder="10"'))}
          </div>
          ${field("dorks", "Dork queries — one per line", `<textarea id="dorks" spellcheck="false" placeholder="site:filejoker.net 1080p"></textarea>`)}
          <button class="btn small secondary" type="button" id="fillDorks">Insert starter dorks</button>
        </div>
      </details>
    </section>

    <section class="glass config-section optin" id="adult" aria-labelledby="adult-h">
      <header><div><h2 id="adult-h">Adult metadata</h2><p>Only used when adult catalogs are on. Adding a key here counts as opting in.</p></div></header>
      <div class="fields-2">
        ${field("tpdb", "ThePornDB API key", secret("tpdb"))}
        ${field("stashKey", "StashDB API key", secret("stashKey"))}
        ${field("stashUrl", "StashDB GraphQL URL", input("stashUrl", 'type="url" inputmode="url" placeholder="https://stashdb.org/graphql"'))}
        ${field("fansdb", "FansDB API key", secret("fansdb"), "Creator-focused metadata (OnlyFans, Fansly, ManyVids). Invite-only; find the key in your FansDB profile.")}
      </div>
      ${toggle("webAdult", "Direct site search", "Searches tube sites via yt-dlp on the server")}
      <details class="more">
        <summary>Tube sites used in Stremio streams</summary>
        <div class="mt">
          <p class="hint">Untick a site to filter its scenes out of adult searches and the Tube row. File-host links, torrents and Usenet results are not affected by this list.</p>
          ${TUBE_SITE_OPTIONS.map(([site, label]) => toggle(`tubeSite_${site}`, label)).join("\n          ")}
        </div>
      </details>
      ${toggle("showInMain", "Include adult sources in ordinary movie searches")}
      ${toggle("discreet", "Discreet catalog covers", "Show a neutral 18+ cover in catalog rows; the detail page still shows the real poster and metadata")}
    </section>
  </form>

  <aside class="glass install-panel" aria-labelledby="out-h" id="out">
    <h2 id="out-h">Your install link</h2>
    <p class="hint" id="out-status" role="status" aria-live="polite">Ready.</p>
    <div class="url-box mt-sm"><code id="manifest-url">${esc(baseUrl)}/manifest.json</code></div>
    <div class="meter" id="len-meter" aria-hidden="true"><span></span></div>
    <p class="hint" id="len-text"></p>
    <div id="errors" class="notice bad" role="alert" hidden></div>
    <div class="actions">
      <a class="btn" id="install" href="${esc(stremioLink(`${baseUrl}/manifest.json`))}">${icon("download")}Install in Stremio</a>
      <div class="split">
        <button class="btn secondary" type="button" id="copy">${icon("copy")}Copy</button>
        <a class="btn secondary" id="download" href="${esc(baseUrl)}/manifest.json" download="quantum-manifest.json">${icon("external")}Manifest</a>
      </div>
      <button class="btn ghost" type="button" id="qr-toggle" aria-expanded="false" aria-controls="qr-box">${icon("phone")}Set up on your phone</button>
      <a class="btn ghost" id="files-link" href="${esc(baseUrl)}/files">${icon("folder")}Search the file index</a>
    </div>
    <div class="profile-box mt-sm" id="profile-box">
      <button class="btn secondary" type="button" id="profile-save">${
        opts.profile ? "Save changes now" : "Keep this link updated automatically"
      }</button>
      <p class="hint" id="profile-status" role="status" aria-live="polite">${
        opts.profile ? "Saved profile — edits apply automatically; no reinstall in Stremio needed." : ""
      }</p>
    </div>
    <figure class="qr-box" id="qr-box" hidden>
      <div class="qr-code" id="qr-code"></div>
      <figcaption id="qr-text">Scan with your phone's camera to open this setup there, then tap Install. Stremio syncs addons to your TV and other devices signed in to the same account.</figcaption>
    </figure>
    <ul class="summary" id="summary"></ul>
    <hr/>
    <p class="hint">${icon("lock").replace("<svg", '<svg class="inline-icon" width="13" height="13"')} Your link contains your keys. Treat it like a password and only paste it into your own Stremio.</p>
    <button class="btn small ghost danger mt-sm" type="button" id="reset">Reset to defaults</button>
  </aside>
</div>

<div class="mobile-bar" aria-label="Install actions">
  <a class="btn" id="install-m" href="${esc(stremioLink(`${baseUrl}/manifest.json`))}">${icon("download")}Install</a>
  <button class="btn secondary" type="button" id="copy-m">${icon("copy")}Copy link</button>
</div>

<template id="tpl-indexer"><div class="row-item" data-cols="4">
  <input data-k="name" aria-label="Name" placeholder="Name"/>
  <input data-k="url" type="url" inputmode="url" aria-label="API URL" placeholder="https://indexer/api"/>
  <input data-k="key" type="password" autocomplete="off" aria-label="API key" placeholder="API key"/>
  <input data-k="categories" aria-label="Categories" placeholder="2000,5000"/>
  <button class="icon-btn" type="button" data-remove aria-label="Remove">${icon("x")}</button>
</div></template>
<template id="tpl-feed"><div class="row-item" data-cols="3">
  <input data-k="name" aria-label="Feed name" placeholder="Name"/>
  <input data-k="url" type="url" inputmode="url" aria-label="Feed URL" placeholder="https://example.com/rss"/>
  <select data-k="adult" aria-label="Content type"><option value="">General</option><option value="1">Adult</option></select>
  <button class="icon-btn" type="button" data-remove aria-label="Remove">${icon("x")}</button>
</div></template>
<template id="tpl-list"><div class="row-item" data-cols="3">
  <select data-k="source" aria-label="List service"><option value="trakt">Trakt</option><option value="mdblist">MDBList</option></select>
  <input data-k="id" inputmode="url" aria-label="List address" placeholder="trakt.tv/users/you/lists/weekend"/>
  <input data-k="name" aria-label="Row name" placeholder="Row name (optional)"/>
  <button class="icon-btn" type="button" data-remove aria-label="Remove">${icon("x")}</button>
</div></template>
<template id="tpl-page"><div class="row-item" data-cols="3">
  <input data-k="name" aria-label="Source name" placeholder="Name"/>
  <input data-k="url" type="url" inputmode="url" aria-label="Listing URL" placeholder="https://example.com/latest?page={page}"/>
  <input data-k="pages" type="number" min="1" max="50" inputmode="numeric" aria-label="Pages" placeholder="Pages"/>
  <button class="icon-btn" type="button" data-remove aria-label="Remove">${icon("x")}</button>
</div></template>
<script type="application/json" id="qdata">${jsonForScript(data)}</script>`;

  return shell({
    title: opts.user ? "Edit your Quantum addon" : "Configure Quantum",
    description:
      "Build a personal Quantum install link with your debrid accounts, indexers and filters. Nothing is stored on the server.",
    baseUrl,
    active: "configure",
    body,
    scripts: ["qr.js", "configure.js"],
    bodyClass: "has-mobile-bar",
    noindex: Boolean(opts.user),
  });
}

// ---------------------------------------------------------------------------
// File search
// ---------------------------------------------------------------------------

export interface FileResultView {
  title: string;
  hoster: string;
  hosterLabel: string;
  source: string;
  pageUrl?: string;
  playUrl?: string;
  poster?: string;
  /** Preview picture (post cover/screenshot or the host's own thumbnail) via `/files/preview/`. */
  thumb?: string;
  /** Adult preview: shown blurred until the visitor taps it. */
  blur?: boolean;
  /** "Open in Stremio" redirect for releases that look like a film or episode. */
  stremioUrl?: string;
  description?: string;
  size?: string;
  quality?: string;
  /** Language flags ("🇫🇷 🇩🇪", "🌐 Multi") for releases tagged with languages. */
  languages?: string;
  /** Tagged language codes (and "multi"), for the language chips. */
  langCodes?: string[];
  /** Debrid badges ("RD", "TB") that can unlock this host, from the user's own config. */
  unlockers?: string[];
  /** Host login name ("FileJoker") when the visitor saved one for this host. */
  login?: string;
  /** True for a premium host with no configured account that can unlock it. */
  locked?: boolean;
  year?: number;
  /** "S02E07" when the release names an episode. */
  episode?: string;
}

/** Hosts whose links are adult-only; their filter is hidden outside 18+ mode. */
const ADULT_ONLY_HOSTS = new Set(["porndd", "bunkr"]);

/** File-host search: the web counterpart of the quantum-files catalog. */
export function filesPage(
  baseUrl: string,
  query: string,
  results: FileResultView[],
  opts: {
    note?: string;
    hoster?: string;
    sort?: "relevance" | "newest";
    index?: { total: number; updatedAt: number };
    /** "safe" (default) hides adult results; "adult" is the visitor's explicit 18+ opt-in. */
    mode?: "safe" | "adult";
    /** Index matches withheld by safe search. */
    hidden?: number;
    /** Resolution filter: 2160p, 1080p, 720p or sd. */
    quality?: string;
    /** Films or TV only. */
    kind?: "movie" | "series";
    /** Release language (ISO 639-1) or "multi". */
    lang?: string;
    /** Browsing the index without a query. */
    browse?: { page: number; hasMore: boolean };
    /** Per-source results of the last refresh. */
    health?: {
      at: number;
      durationMs: number;
      added: number;
      sources: Array<{ name: string; found: number; errors: number; adult: boolean; error?: string }>;
    };
    /** Public index overview for the current mode. */
    overview?: { total: number; hosts: Record<string, number>; sources: number; refreshHours: number; all: number };
    /** The visitor's own addon config segment, so pairing labels match their accounts. */
    cfg?: string;
  } = {},
): string {
  const sort = opts.sort === "newest" ? "newest" : "relevance";
  const hoster = opts.hoster ?? "";
  const adult = opts.mode === "adult";
  const quality = opts.quality ?? "";
  const kind = opts.kind ?? "";
  const lang = opts.lang ?? "";
  const here = (() => {
    const search = new URLSearchParams({
      ...(query ? { q: query } : {}),
      ...(hoster ? { h: hoster } : {}),
      ...(sort === "newest" ? { sort } : {}),
      ...(quality ? { quality } : {}),
      ...(kind ? { type: kind } : {}),
      ...(lang ? { lang } : {}),
      ...(opts.cfg ? { cfg: opts.cfg } : {}),
    }).toString();
    return `/files${search ? `?${search}` : ""}`;
  })();
  // Links keep the current quality/type filters unless they set them explicitly.
  const href = (params: { h?: string; sort?: string; p?: number; quality?: string; kind?: string; lang?: string }) => {
    const q2 = params.quality ?? quality;
    const k2 = params.kind ?? kind;
    const l2 = params.lang ?? lang;
    const search = new URLSearchParams({
      ...(query ? { q: query } : {}),
      ...(params.h ? { h: params.h } : {}),
      ...(params.sort === "newest" ? { sort: "newest" } : {}),
      ...(q2 ? { quality: q2 } : {}),
      ...(k2 ? { type: k2 } : {}),
      ...(l2 ? { lang: l2 } : {}),
      ...(params.p && params.p > 1 ? { p: String(params.p) } : {}),
      ...(opts.cfg ? { cfg: opts.cfg } : {}),
    }).toString();
    return `${baseUrl}/files${search ? `?${search}` : ""}`;
  };
  // Host filters come from what is actually in the (visible) index, busiest first.
  const hostCounts = opts.overview?.hosts ?? {};
  const hostIds = Object.keys(hostCounts)
    .filter((id) => (hostCounts[id] ?? 0) > 0 && (adult || !ADULT_ONLY_HOSTS.has(id)))
    .sort((a, b) => (hostCounts[b] ?? 0) - (hostCounts[a] ?? 0));
  if (hoster && !hostIds.includes(hoster)) hostIds.push(hoster);
  const chip = (id: string, label: string, count?: number) =>
    `<a class="chip" href="${esc(href({ h: id, sort }))}"${hoster === id ? ' aria-current="true"' : ""}>${esc(label)}${
      count !== undefined ? `<span class="count">${count.toLocaleString("en")}</span>` : ""
    }</a>`;
  const chips = [
    chip("", "All hosts", opts.overview?.total),
    ...hostIds.map((id) => chip(id, hosterLabel(id), hostCounts[id] ?? 0)),
  ].join("");

  // Language chips: the languages tagged in these results (busiest first), plus the active one.
  const langCounts = new Map<string, number>();
  for (const r of results) for (const code of r.langCodes ?? []) langCounts.set(code, (langCounts.get(code) ?? 0) + 1);
  const langIds = [...langCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([code]) => code);
  if (lang && !langIds.includes(lang)) langIds.push(lang);
  const langChoices: Array<[string, string]> = langIds.length
    ? [
        ["en", "English"],
        ...langIds
          .filter((code) => code !== "en")
          .map((code): [string, string] => [code, code === "multi" ? "Multi" : languageName(code)]),
      ]
    : [];

  // One card per release: the same file posted on several hosts becomes one card with a button
  // per host (first = primary). Grouped by a case- and punctuation-insensitive release name.
  const releaseKey = (title: string) =>
    title
      .toLowerCase()
      .replace(/\.(?:mkv|mp4|avi|m4v|ts|wmv|rar|zip|7z)$/i, "")
      .replace(/[^a-z0-9]+/g, "");
  const groups: Array<{ title: string; items: FileResultView[] }> = [];
  const byKey = new Map<string, { title: string; items: FileResultView[] }>();
  for (const r of results) {
    const key = releaseKey(r.title) || r.title;
    let group = byKey.get(key);
    if (!group) {
      group = { title: r.title, items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    if (!group.items.some((item) => item.hoster === r.hoster && item.playUrl === r.playUrl)) group.items.push(r);
  }
  /** "Show.Name.S01E02.1080p.WEB.H.264-GRP.mkv" → "Show Name S01E02 1080p WEB H.264-GRP". */
  const displayTitle = (title: string) => {
    const bare = title.replace(/\.(?:mkv|mp4|avi|m4v|ts|wmv)$/i, "");
    if (/\s/.test(bare) || (bare.match(/\./g) ?? []).length < 3) return bare;
    // Keep the dot in audio channels (DDP5.1, AAC2.0) and codecs (H.264); space out the rest.
    return bare
      .replace(/\.(?!(?<=[^\d.]\d\.)\d(?!\d))(?!(?<=\b[hHxX]\.)26[45])/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  };
  const cards = groups
    .map((g) => {
      const first = g.items[0] as FileResultView;
      const quality = g.items.find((i) => i.quality)?.quality;
      const languages = g.items.find((i) => i.languages)?.languages;
      const size = g.items.find((i) => i.size)?.size;
      const sources = [...new Set(g.items.map((i) => i.source).filter(Boolean))].slice(0, 2);
      // One primary button per hoster; duplicate mirrors on the same host (and any extra hosters)
      // collapse into a details list instead of a wall of identical "K2S" buttons.
      const linkItems = g.items.filter((i): i is FileResultView & { playUrl: string } => Boolean(i.playUrl));
      const byHoster = new Map<string, Array<FileResultView & { playUrl: string }>>();
      for (const item of linkItems) {
        const list = byHoster.get(item.hoster);
        if (list) list.push(item);
        else byHoster.set(item.hoster, [item]);
      }
      const hosterLinks = [...byHoster.values()];
      const primaryLinks = hosterLinks.slice(0, 4).map((items) => items[0] as FileResultView & { playUrl: string });
      const extraLinks = hosterLinks.flatMap((items, index) => items.slice(index < 4 ? 1 : 0));
      const hostButtons =
        primaryLinks
          .map(
            (i, n) =>
              `<a class="btn small${n === 0 ? "" : " secondary"}" href="${esc(i.playUrl)}" data-open rel="noreferrer" aria-label="Open on ${esc(i.hosterLabel)}">${n === 0 ? icon("play") : ""}${esc(i.hosterLabel)}</a>`,
          )
          .join("") +
        (extraLinks.length
          ? `<details class="more-hosts"><summary class="btn small ghost">+${extraLinks.length} more link${extraLinks.length === 1 ? "" : "s"}</summary><div class="extra-hosts">${extraLinks
              .map(
                (i, n) =>
                  `<a class="btn small secondary" href="${esc(i.playUrl)}" data-open rel="noreferrer" aria-label="Open on ${esc(i.hosterLabel)} (${n + 2})">${esc(i.hosterLabel)}</a>`,
              )
              .join("")}</div></details>`
          : "");
      const distinctHosts = new Set(g.items.map((i) => i.hoster));
      const poster = g.items.find((i) => i.poster)?.poster;
      const preview = g.items.find((i) => i.thumb);
      const stremioUrl = g.items.find((i) => i.stremioUrl)?.stremioUrl;
      const unlockers = [...new Set(g.items.flatMap((i) => i.unlockers ?? []))];
      const login = g.items.find((i) => i.login)?.login;
      const locked = g.items.every((i) => i.locked === true);
      const year = g.items.find((i) => i.year)?.year;
      const episode = g.items.find((i) => i.episode)?.episode;
      // Film/TV artwork first; the post's or host's preview fills in when there is none.
      const art = poster
        ? `<img class="poster" src="${esc(poster)}" alt="" width="72" height="108" loading="lazy" decoding="async" data-poster${
            preview?.thumb && !preview.blur ? ` data-fallback="${esc(preview.thumb)}"` : ""
          }/>`
        : preview?.thumb
          ? preview.blur
            ? `<button class="thumb blurred" type="button" data-preview aria-label="Show preview" title="Show preview"><img src="${esc(preview.thumb)}" alt="" width="112" height="84" loading="lazy" decoding="async" data-poster/></button>`
            : `<img class="poster thumb" src="${esc(preview.thumb)}" alt="" width="112" height="84" loading="lazy" decoding="async" data-poster/>`
          : `<div class="poster mono" aria-hidden="true">${esc(
              (g.title.match(/[A-Za-z0-9]/)?.[0] ?? "Q").toUpperCase(),
            )}</div>`;
      return `<article class="glass result has-poster">
  ${art}
  <div class="result-body">
  <div class="title" title="${esc(g.title)}">${esc(displayTitle(g.title))}</div>
  <div class="meta">
    ${quality ? `<span class="tag strong">${esc(quality)}</span>` : ""}
    ${episode ? `<span class="tag">${esc(episode)}</span>` : year ? `<span class="tag">${year}</span>` : ""}
    ${languages ? `<span class="tag" title="Languages tagged in the release name">${esc(languages)}</span>` : ""}
    ${size ? `<span class="tag">${esc(size)}</span>` : ""}
    ${sources.map((src) => `<span class="tag">${esc(src)}</span>`).join("")}
    ${
      distinctHosts.size > 1
        ? `<span class="tag">${distinctHosts.size} hosts</span>`
        : g.items.length > 1
          ? `<span class="tag">${g.items.length} files</span>`
          : ""
    }
    ${
      unlockers.length
        ? `<span class="tag ok" title="Unlocked through your own debrid account">⇄ ${esc(unlockers.join("+"))}</span>`
        : login
          ? `<span class="tag ok" title="Opens with the host login you saved">⇄ ${esc(login)}</span>`
          : locked
            ? `<span class="tag warn" title="Premium host: open it with a debrid account or a host login">Needs debrid</span>`
            : ""
    }
    ${/\.(?:rar|zip|7z)\b|\bpart\d+[ .]rar\b/i.test(g.title) ? `<span class="tag" title="Split or packed archive: download and extract, it will not stream">Archive</span>` : ""}
  </div>
  <div class="hosts">${hostButtons}</div>
  <div class="actions">
    ${stremioUrl ? `<a class="btn small ghost" href="${esc(stremioUrl)}" rel="nofollow" title="Open this title in the Stremio app, where Quantum lists its streams">${icon("external")}Open in Stremio</a>` : ""}
    ${locked ? `<a class="btn small secondary" href="${esc(baseUrl)}/configure#debrid">${icon("lock")}Unlock with debrid</a>` : ""}
    ${first.playUrl ? `<button class="btn small ghost" type="button" data-copy="${esc(first.playUrl)}" aria-label="Copy link to ${esc(g.title.slice(0, 80))}">${icon("copy")}Copy link</button>` : ""}
    ${first.pageUrl ? `<a class="btn small ghost" href="${esc(first.pageUrl)}" target="_blank" rel="noreferrer nofollow">${icon("external")}Host page</a>` : ""}
  </div>
  </div>
</article>`;
    })
    .join("");

  const indexed =
    opts.index && opts.index.total > 0
      ? `${opts.index.total.toLocaleString("en")} links indexed${opts.index.updatedAt ? ` · updated ${relativeTime(opts.index.updatedAt)}` : ""}`
      : "The index is empty — it fills as the background crawler runs.";
  const status = query
    ? `${groups.length ? `${groups.length} release${groups.length === 1 ? "" : "s"}` : "No results"} for “${esc(query)}” · ${esc(opts.note ?? indexed)}`
    : opts.browse
      ? `Newest in the index · page ${opts.browse.page} · ${esc(indexed)}`
      : esc(opts.note ?? indexed);
  const pager =
    opts.browse && (opts.browse.page > 1 || opts.browse.hasMore)
      ? `<nav class="pager row" aria-label="Pages">${
          opts.browse.page > 1
            ? `<a class="btn small secondary" href="${esc(href({ h: hoster, p: opts.browse.page - 1 }))}" rel="prev">${icon("up")}Newer</a>`
            : ""
        }<span class="hint m0">Page ${opts.browse.page}</span>${
          opts.browse.hasMore
            ? `<a class="btn small secondary" href="${esc(href({ h: hoster, p: opts.browse.page + 1 }))}" rel="next">Older${icon("down")}</a>`
            : ""
        }</nav>`
      : "";
  const ov = opts.overview;
  const overviewPanel = ov
    ? `<section class="glass panel mt-lg" aria-labelledby="ov-h">
  <h2 id="ov-h" class="h-sm">About this index</h2>
  <div class="stats">
    <div><strong>${ov.total.toLocaleString("en")}</strong><span>links ${adult ? "in the index" : "visible in safe search"}</span></div>
    <div><strong>${ov.all.toLocaleString("en")}</strong><span>links indexed in total</span></div>
    <div><strong>${ov.sources.toLocaleString("en")}</strong><span>sources contributed</span></div>
    <div><strong>${opts.index?.updatedAt ? esc(relativeTime(opts.index.updatedAt)) : "—"}</strong><span>last refresh${ov.refreshHours > 0 ? ` · every ${ov.refreshHours} h` : ""}</span></div>
  </div>
  ${
    opts.health
      ? (
          () => {
            const h = opts.health;
            const shown = h.sources.filter((src) => adult || !src.adult);
            const hiddenAdult = h.sources.filter((src) => !adult && src.adult);
            const rows = shown
              .map(
                (src) =>
                  `<tr><td>${esc(src.name)}</td><td class="num">${src.found.toLocaleString("en")}</td><td>${
                    src.errors
                      ? `<span class="state bad" title="${esc(src.error ?? "")}">${src.found ? "partly failed" : "failed"}</span>`
                      : `<span class="state ok">ok</span>`
                  }</td></tr>`,
              )
              .join("");
            const adultRow = hiddenAdult.length
              ? `<tr><td class="muted">${hiddenAdult.length} adult source${hiddenAdult.length === 1 ? "" : "s"} (shown in 18+ mode)</td><td class="num">${hiddenAdult
                  .reduce((n, src) => n + src.found, 0)
                  .toLocaleString("en")}</td><td></td></tr>`
              : "";
            return `<details class="health"><summary>Sources · last run ${esc(relativeTime(h.at))} · ${h.added.toLocaleString("en")} new links · ${Math.round(h.durationMs / 1000)} s</summary>
  <div class="table-wrap"><table><thead><tr><th>Source</th><th class="num">Links seen</th><th>Status</th></tr></thead><tbody>${rows}${adultRow}</tbody></table></div>
</details>`;
          }
        )()
      : ""
  }
  <p class="hint">Open to everyone, no account needed. Links come from public forums, RSS feeds and search engines; FileJoker itself is never crawled. Quantum stores links only, never files. Machine-readable: <a href="${esc(baseUrl)}/api/files">/api/files</a> · <a href="${esc(baseUrl)}/api/files/status">/api/files/status</a>.</p>
</section>`
    : "";
  const unlock = `<div class="notice" id="unlock">${icon("lock")}<p><span data-unlock-text>Anyone can search, and keyless hosts open directly. To unlock premium hosts (Rapidgator, Nitroflare, FileJoker…) through <em>your own</em> debrid account, add your key in <a href="${esc(baseUrl)}/configure#debrid">Configure</a> and switch on “Remember my settings on this device”.</span></p></div>`;

  const hiddenNote =
    !adult && opts.hidden
      ? `<p class="hint">${opts.hidden.toLocaleString("en")} more match${opts.hidden === 1 ? "" : "es"} hidden by safe search.</p>`
      : "";
  const modeBar = adult
    ? `<div class="mode-bar adult" role="region" aria-label="Content mode"><span class="pill"><span class="dot warn"></span>18+ mode on</span><span class="hint m0">Adult sources are searched and nothing is filtered.</span>
  <form method="post" action="${esc(baseUrl)}/files/mode"><input type="hidden" name="mode" value="safe"/><input type="hidden" name="next" value="${esc(here)}"/><button class="btn small secondary" type="submit">${icon("shield")}Back to safe search</button></form></div>`
    : `<div class="mode-bar" role="region" aria-label="Content mode"><span class="pill"><span class="dot ok"></span>Safe search on</span><span class="hint m0">Adult results are hidden.</span>
  <a class="btn small ghost" href="${esc(baseUrl)}/files/adult?next=${encodeURIComponent(here)}">Enable 18+ mode</a></div>`;

  const empty = query
    ? `<div class="glass empty-state">${icon("search")}<h2>Nothing found for “${esc(query)}”</h2><p>Try fewer or different words, a release-name fragment, or ${hoster ? `<a href="${esc(href({ sort }))}">all hosts</a>` : "another host"}.</p>${hiddenNote}</div>`
    : `<div class="glass empty-state">${icon("folder")}<h2>Nothing to show yet</h2><p>${hoster ? `No ${esc(hoster)} links ${adult ? "" : "visible in safe search "}yet.` : "The index fills as the background crawler runs."} Type a title, release name or filename to search live sources.</p></div>`;

  const sortForm = `<form method="get" action="${esc(baseUrl)}/files">
    <input type="hidden" name="q" value="${esc(query)}"/>
    ${hoster ? `<input type="hidden" name="h" value="${esc(hoster)}"/>` : ""}
    ${quality ? `<input type="hidden" name="quality" value="${esc(quality)}"/>` : ""}
    ${kind ? `<input type="hidden" name="type" value="${esc(kind)}"/>` : ""}
    ${lang ? `<input type="hidden" name="lang" value="${esc(lang)}"/>` : ""}
    <label class="hint m0" for="sort">Sort</label>
    <select id="sort" name="sort" data-autosubmit>
      <option value="relevance"${sort === "relevance" ? " selected" : ""}>Relevance</option>
      <option value="newest"${sort === "newest" ? " selected" : ""}>Newest</option>
    </select>
    <noscript><button class="btn small secondary" type="submit">Apply</button></noscript>
  </form>`;

  return shell({
    title: query ? `${query} · Quantum file search` : "File search · Quantum",
    baseUrl,
    active: "files",
    noindex: true,
    scripts: ["files.js", "file-search.js"],
    body: `
<div class="page-head"><div>
  <span class="eyebrow">File search</span>
  <h1>Find it on a file host</h1>
  <p>A public index of file-host links — Rapidgator, Nitroflare, FileJoker, K2S, DDownload, 1fichier and more — collected from public release blogs, feeds, forums and search engines. Browse the newest or search, then open through your own debrid account.</p>
</div></div>
<form class="glass searchbar" method="get" action="${esc(baseUrl)}/files" role="search">
  <label class="sr-only" for="q">Search file links</label>
  <input id="q" name="q" type="search" value="${esc(query)}" placeholder="Title, release name or filename" enterkeyhint="search" list="file-suggestions" autocomplete="off" data-search${query ? "" : " autofocus"}/>
  <datalist id="file-suggestions"></datalist>
  ${hoster ? `<input type="hidden" name="h" value="${esc(hoster)}"/>` : ""}
  ${sort === "newest" ? `<input type="hidden" name="sort" value="newest"/>` : ""}
  ${quality ? `<input type="hidden" name="quality" value="${esc(quality)}"/>` : ""}
  ${kind ? `<input type="hidden" name="type" value="${esc(kind)}"/>` : ""}
  <button class="btn" type="submit">${icon("search")}<span>Search</span></button>
</form>
<div class="recent-searches" id="recent-searches" aria-live="polite"></div>
${modeBar}
<nav class="chips hosts" aria-label="Filter by host">${chips}</nav>
<nav class="chips filters" aria-label="Filter by quality and type">
  ${[
    ["", "Any quality"],
    ["2160p", "4K"],
    ["1080p", "1080p"],
    ["720p", "720p"],
    ["sd", "SD"],
  ]
    .map(
      ([id, label]) =>
        `<a class="chip small" href="${esc(href({ h: hoster, sort, quality: id ?? "" }))}"${quality === id ? ' aria-current="true"' : ""}>${esc(label ?? "")}</a>`,
    )
    .join("")}
  <span class="divider" aria-hidden="true"></span>
  ${[
    ["", "Films & TV"],
    ["movie", "Films"],
    ["series", "TV"],
  ]
    .map(
      ([id, label]) =>
        `<a class="chip small" href="${esc(href({ h: hoster, sort, kind: id ?? "" }))}"${kind === id ? ' aria-current="true"' : ""}>${esc(label ?? "")}</a>`,
    )
    .join("")}
  ${
    langChoices.length
      ? `<span class="divider" aria-hidden="true"></span>${[["", "Any language"], ...langChoices]
          .map(
            ([id, label]) =>
              `<a class="chip small" href="${esc(href({ h: hoster, sort, lang: id ?? "" }))}"${lang === id ? ' aria-current="true"' : ""}>${esc(label ?? "")}</a>`,
          )
          .join("")}`
      : ""
  }
</nav>
<div class="toolbar">
  <p class="hint m0" role="status">${status}</p>
  <div class="row">
  ${query ? sortForm : ""}
  ${adult && results.some((r) => r.blur) ? `<button class="btn small ghost" type="button" data-unblur aria-pressed="false" title="Show adult previews without blur on this device">${icon("eye")}Unblur previews</button>` : ""}
  <a class="btn small ghost" href="${esc(`${baseUrl}/files/feed.xml${here.includes("?") ? here.slice(here.indexOf("?")) : ""}`)}" title="Follow this search: an RSS feed of new safe matches for your feed reader">${icon("feed")}Follow (RSS)</a>
  </div>
</div>
${unlock}
${results.length ? `<div class="results">${cards}</div>${hiddenNote}${pager}` : empty}
${overviewPanel}
<div class="notice mt">${icon("info")}<p>The same search is available inside Stremio as the <strong>Quantum · File search</strong> catalog — enable <em>File-host catalogs</em> in <a href="${esc(baseUrl)}/configure#catalogs">Configure</a>.</p></div>`,
  });
}

/** Explicit 18+ opt-in for file search. Nothing adult is shown on this page itself. */
export function adultConfirmPage(baseUrl: string, next: string): string {
  return shell({
    title: "Enable 18+ mode · Quantum",
    baseUrl,
    active: "files",
    noindex: true,
    body: `<div class="page-head"><div>
  <span class="eyebrow">File search</span>
  <h1>Enable 18+ mode?</h1>
  <p>18+ mode searches adult forums and sites as well, keeps more results per search, and stops filtering explicit titles. It applies to file search on this browser only and is stored in a cookie for a year. Your Stremio addon is not affected; adult catalogs there are a separate opt-in in Configure.</p>
</div></div>
<div class="glass panel page-panel">
  <div class="notice warn">${icon("alert")}<p>Only continue if you are at least 18 years old and adult content is legal where you are.</p></div>
  <form method="post" action="${esc(baseUrl)}/files/mode" class="row mt">
    <input type="hidden" name="mode" value="adult"/>
    <input type="hidden" name="confirm" value="yes"/>
    <input type="hidden" name="next" value="${esc(next)}"/>
    <button class="btn" type="submit">I am 18 or older — enable</button>
    <a class="btn secondary" href="${esc(baseUrl)}${esc(next)}">Stay in safe search</a>
  </form>
</div>`,
  });
}

/** What Quantum stores (almost nothing) and the 18+ rules, in plain words. */
export function privacyPage(baseUrl: string): string {
  const row = (title: string, text: string) => `<div class="card"><h3>${title}</h3><p>${text}</p></div>`;
  return shell({
    title: "Privacy & age policy · Quantum",
    description: "What Quantum stores (no accounts, no analytics) and how adult content is kept behind an 18+ opt-in.",
    baseUrl,
    body: `<div class="page-head"><div><span class="eyebrow">Privacy &amp; age policy</span><h1>We keep (almost) nothing</h1>
<p>No accounts, no analytics, no tracking pixels, no third-party scripts or fonts. This page lists everything that is stored, and where.</p></div></div>
<div class="grid-3">
  ${row("Your settings", "Live in your personal install link. By default the link is encrypted with this server's key, so your keys can't be read from it; building it sends your settings to the server once to encrypt them. The server decodes the link for each request and keeps no copy. If you choose “Keep this link updated automatically”, the configuration is stored on this server as a saved profile, sealed with the server key; saving changes updates that same link, and deleting the profile removes it. Treat the link like a password: anyone holding it can use your keys.")}
  ${row("This browser, if you choose", "“Remember my settings on this device” saves the same link in your browser's local storage so you can edit it later. “Forget saved settings” or “Reset to defaults” removes it. It is never sent anywhere else.")}
  ${row("One cookie, if you choose", "<code>qntm_mode=adult</code> is set only after you confirm you are 18 or older on the file-search 18+ page, so the choice survives a reload. “Back to safe search” deletes it. There are no other cookies.")}
  ${row("Your own keys only", "Every user brings their own debrid and indexer keys. This instance never lends the operator's accounts to visitors.")}
  ${row("Server logs", "Quantum logs errors by route pattern only, never full addon URLs. Access logging at the proxy is switched off for Quantum, so request paths (which carry your settings) are not written to disk.")}
  ${row("The file index", "A public, server-wide list of hoster links found on public forums, feeds and search engines. It records links and titles, never who searched for what.")}
</div>
<section class="section"><div class="section-head"><div><span class="eyebrow">18+</span><h2>Adult content is opt-in and age-confirmed</h2></div></div>
<div class="glass panel stack">
  <p>Everything is safe by default. File search runs in safe mode, which skips adult sources and hides anything that is not clearly a mainstream release. Adult catalogs in Stremio are off unless you switch them on.</p>
  <p>Both require you to confirm that you are at least 18 years old and that adult content is legal where you are: the 18+ page for file search, and an explicit confirmation in Configure for adult catalogs. Do not use these features if that is not true for you.</p>
  <p>Quantum hosts no files. It lists links third parties already published and resolves them through your own accounts. You are responsible for complying with the law where you live and with the terms of the services you use.</p>
</div></section>
<p class="hint mt-lg">Self-hosting? The source is public: <a href="https://github.com/amiriteorg/quantum-stremio" rel="noreferrer">github.com/amiriteorg/quantum-stremio</a>. Operators of other instances set their own policies.</p>`,
  });
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export interface StatusView {
  version: string;
  uptimeSeconds: number;
  index: {
    total: number;
    /** Links visible in safe search. */
    safe?: number;
    updatedAt: number;
    refreshHours: number;
    lastRun?: { at: number; added: number; failed: number; sources: number };
  };
  sources: Array<{
    id: string;
    requests: number;
    errorRate: number;
    avgMs: number;
    p95Ms: number;
    /** Error rate over the last few requests; the state follows this so recovery shows at once. */
    recentRequests?: number;
    recentErrorRate?: number;
  }>;
  routes: Array<{ route: string; requests: number; serverErrors: number; p50Ms: number; p95Ms: number }>;
}

const SOURCE_NAMES: Record<string, string> = {
  apibay: "The Pirate Bay",
  knaben: "Knaben",
  bitsearch: "BitSearch",
  yts: "YTS",
  eztv: "EZTV",
  torrentscsv: "Torrents-CSV",
  nyaa: "Nyaa",
  archive: "Internet Archive",
  index: "File index",
};

const ROUTE_NAMES: Record<string, string> = {
  stream: "Stremio streams",
  catalog: "Stremio catalogs",
  meta: "Stremio details",
  subtitles: "Subtitles",
  manifest: "Manifests",
  play: "Play links",
  files: "File search",
  preview: "File previews",
  image: "Posters & images",
  api: "API",
  page: "Pages",
};

function duration(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${Math.max(1, m)} min`;
}

/** Public status: is the server up, how fast is it, how are the public sources doing. */
export function statusPage(baseUrl: string, view: StatusView): string {
  const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${n} ms`);
  const sourceRows = view.sources
    .map((s) => {
      const now = s.recentErrorRate ?? s.errorRate;
      const state = now >= 0.5 ? "bad" : now >= 0.15 ? "warn" : "ok";
      const label = state === "bad" ? "failing" : state === "warn" ? "degraded" : "ok";
      return `<tr><td>${esc(SOURCE_NAMES[s.id] ?? s.id)}</td><td class="num">${s.requests.toLocaleString("en")}</td><td class="num">${ms(s.avgMs)}</td><td class="num">${ms(s.p95Ms)}</td><td class="num">${Math.round(s.errorRate * 100)}%</td><td><span class="state ${state}">${label}</span></td></tr>`;
    })
    .join("");
  const routeRows = view.routes
    .map(
      (r) =>
        `<tr><td>${esc(ROUTE_NAMES[r.route] ?? r.route)}</td><td class="num">${r.requests.toLocaleString("en")}</td><td class="num">${ms(r.p50Ms)}</td><td class="num">${ms(r.p95Ms)}</td><td class="num">${r.serverErrors.toLocaleString("en")}</td></tr>`,
    )
    .join("");
  const empty = (cols: number, text: string) => `<tr><td colspan="${cols}" class="muted">${text}</td></tr>`;
  const last = view.index.lastRun;
  const failing = view.sources.filter(
    (s) => (s.recentRequests ?? s.requests) >= 3 && (s.recentErrorRate ?? s.errorRate) >= 0.5,
  ).length;
  const erroring = view.routes.some((r) => r.requests >= 10 && r.serverErrors / r.requests >= 0.05);
  const headline = erroring
    ? "Running, with errors"
    : failing
      ? `Running · ${failing} source${failing === 1 ? "" : "s"} down`
      : "All systems running";
  return shell({
    title: "Status · Quantum",
    description: "Live status of this Quantum server: uptime, response times and public source health.",
    baseUrl,
    body: `<div class="page-head"><div><span class="eyebrow">Status</span><h1>${esc(headline)}</h1>
<p>Live numbers since the last restart. Only counts and timings are kept: no addresses, settings or searches.</p></div></div>
<div class="glass panel">
  <div class="stats">
    <div><strong>v${esc(view.version)}</strong><span>version</span></div>
    <div><strong>${esc(duration(view.uptimeSeconds))}</strong><span>uptime</span></div>
    <div><strong>${view.index.total.toLocaleString("en")}</strong><span>file links indexed${view.index.safe !== undefined ? ` · ${view.index.safe.toLocaleString("en")} in safe search` : ""}</span></div>
    <div><strong>${view.index.updatedAt ? esc(relativeTime(view.index.updatedAt)) : "—"}</strong><span>index refreshed${view.index.refreshHours > 0 ? ` · every ${view.index.refreshHours} h` : ""}</span></div>
  </div>
  ${last ? `<p class="hint mt">Last index run: ${last.added.toLocaleString("en")} new links from ${last.sources} sources${last.failed ? `, ${last.failed} failed` : ""}.</p>` : ""}
</div>
<section class="section"><div class="section-head"><div><span class="eyebrow">Search sources</span><h2>Public sources</h2></div></div>
<div class="glass panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Source</th><th class="num">Requests</th><th class="num">Average</th><th class="num">p95</th><th class="num">Errors</th><th>State</th></tr></thead><tbody>${sourceRows || empty(6, "No searches yet since the last restart.")}</tbody></table></div>
<p class="hint mt">Your own indexers, Easynews and debrid accounts are private to you and never listed.</p></div></section>
<section class="section"><div class="section-head"><div><span class="eyebrow">This server</span><h2>Response times</h2></div></div>
<div class="glass panel"><div class="table-wrap"><table class="data-table"><thead><tr><th>Route</th><th class="num">Requests</th><th class="num">Median</th><th class="num">p95</th><th class="num">Server errors</th></tr></thead><tbody>${routeRows || empty(5, "No requests yet since the last restart.")}</tbody></table></div></div></section>
<p class="hint mt-lg">Machine-readable: <a href="${esc(baseUrl)}/health">/health</a>.</p>`,
  });
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export function errorPage(baseUrl: string, status: number, title: string, message: string): string {
  return shell({
    title: `${title} · Quantum`,
    baseUrl,
    noindex: true,
    body: `<div class="page-head"><div>
  <span class="eyebrow">Error ${status}</span>
  <h1>${esc(title)}</h1>
  <p>${esc(message)}</p>
</div></div>
<div class="row page-actions">
  <a class="btn" href="${esc(baseUrl)}/">Go to overview</a>
  <a class="btn secondary" href="${esc(baseUrl)}/configure">Configure</a>
  <a class="btn ghost" href="${esc(baseUrl)}/files">File search</a>
</div>`,
  });
}
