export const DEBRID_IDS = ["realdebrid", "torbox", "alldebrid", "offcloud", "debridlink", "premiumize"] as const;

export type DebridId = (typeof DEBRID_IDS)[number];

export const MEDIA_TYPES = ["movie", "series"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export type Protocol = "torrent" | "nzb" | "web";

export interface DebridKeys {
  realdebrid?: string;
  torbox?: string;
  alldebrid?: string;
  offcloud?: string;
  debridlink?: string;
  premiumize?: string;
}

export interface NewznabIndexerConfig {
  name: string;
  url: string;
  key: string;
  /** Newznab category ids, e.g. [2000, 5000]. Empty = all. */
  categories?: number[];
}

export interface TorznabIndexerConfig {
  name: string;
  url: string;
  key: string;
  /** Torznab category ids. Empty = all. */
  categories?: number[];
}

export interface ListCatalogConfig {
  source: "trakt" | "mdblist";
  /** "user/list-slug" (Trakt, MDBList) or a numeric MDBList id. */
  id: string;
  /** Row name in Stremio. */
  name?: string;
}

export interface ListKeys {
  /** Trakt API app client id. */
  trakt?: string;
  /** MDBList API key. */
  mdblist?: string;
}

export interface EasynewsConfig {
  username: string;
  password: string;
}

export interface ArabP2PConfig {
  username: string;
  password: string;
}

export interface TmdbConfig {
  /** Optional TMDB v3 API key: resolves English/Latin/translated titles for Arabic search. */
  apiKey?: string;
}

export interface TvdbConfig {
  /** Optional TheTVDB v4 API key: resolves English/Arabic series titles. */
  apiKey?: string;
  /** Subscriber PIN, required by some TheTVDB v4 keys. */
  pin?: string;
}

export interface ProwlarrConfig {
  url: string;
  key: string;
  /** Optional indexer ids to restrict the search. */
  indexerIds?: number[];
}

export interface WebAdultConfig {
  enabled?: boolean;
  /**
   * Supported: pornhub, xvideos, xhamster, spankbang, xnxx,
   * hqporner, motherless, redtube, youporn, txxx.
   */
  sites?: string[];
  maxPerSite?: number;
}

export interface AdultConfig {
  /** Advertise adult catalogues in the manifest. Opt-in. */
  enabled?: boolean;
  tpdb?: string;
  stashdb?: {
    url?: string;
    key?: string;
  };
  /** FansDB API key. Fixed https://fansdb.cc/graphql stash-box endpoint. */
  fansdb?: string;
  web?: WebAdultConfig;
  /** Neutral 18+ covers in catalog rows; the detail page still shows the real art. */
  discreet?: boolean;
  /** Also run the adult sources for ordinary movie/series searches. */
  showInMain?: boolean;
}

export interface RssFeedConfig {
  name: string;
  url: string;
  /** Feed items are adult content. */
  adult?: boolean;
  type?: MediaType;
}

export interface FileHosterConfig {
  /**
   * FileJoker has no API key in its account settings; a normal account login is the supported
   * way in. `apiKey` is kept for the reseller API some operators have.
   */
  filejoker?: { apiKey?: string; user?: string; password?: string; cookie?: string };
  keep2share?: { user?: string; password?: string };
  tezfiles?: { user?: string; password?: string };
  gofile?: { token?: string };
}

export interface FileIndexPage {
  name: string;
  /** `{page}` is replaced with 1, 2, 3…; `{offset}` with 0, step, 2·step… when `pages` > 1. */
  url: string;
  pages?: number;
  /** Items per listing page for `{offset}` URLs. Default 50. */
  step?: number;
  /** Follow same-site thread/article links once. Default true. */
  follow?: boolean;
}

export interface FileIndexConfig {
  /** Keep the local FileJoker/hoster index refreshed in the background. */
  enabled?: boolean;
  /** Refresh interval in hours. 0 disables automatic refreshes. */
  refreshHours?: number;
  /** Extra HTML listing pages to crawl for hoster links. */
  pages?: FileIndexPage[];
  /** Search queries ("dorks") used to discover hoster links. */
  dorks?: string[];
  /** Search backend for dorks. Auto-detected when omitted. */
  search?: "google" | "brave" | "brave_api" | "searx";
  /** Maximum results to read per dork. */
  maxResultsPerDork?: number;
}

export interface FilesConfig {
  /** File-sharing forums, RSS feeds and file-hoster link resolution. */
  enabled?: boolean;
  /** Advertise the file-host catalogs in the manifest. Opt-in. */
  catalogs?: boolean;
  porndd?: boolean;
  /**
   * Offer mainstream releases from the file-host index as Stremio streams (needs a debrid
   * account; premium hosts are unlocked through it). Default on.
   */
  streams?: boolean;
  smg?: boolean;
  /** forums.socialmediagirls.com session cookie (for hidden links). */
  smgCookie?: string;
  /** Extra XenForo forum ids to read via RSS, e.g. [155, 20]. */
  smgForums?: number[];
  /** Arbitrary RSS feeds, adult or not. */
  feeds?: RssFeedConfig[];
  hosters?: FileHosterConfig;
  /** Local searchable index of hoster links. */
  index?: FileIndexConfig;
  /** Videos on the user's own Nextcloud/WebDAV drive. */
  webdav?: WebdavConfig;
  /** Maximum file links returned per thread/item. */
  maxLinks?: number;
}

/** A Nextcloud (or any WebDAV) folder the visitor owns; credentials never leave their config. */
export interface WebdavConfig {
  /** Folder URL, e.g. https://cloud.example.com/remote.php/dav/files/me/Videos */
  url: string;
  user: string;
  password: string;
  /** Optional label for stream cards. */
  name?: string;
}

export interface TorrentSourcesConfig {
  apibay?: boolean;
  knaben?: boolean;
  yts?: boolean;
  eztv?: boolean;
  torrentscsv?: boolean;
  /** DHT/meta-search index with an adult section (bitsearch.eu). */
  bitsearch?: boolean;
  /** Anime torrents from nyaa.si. */
  nyaa?: boolean;
  /** Legal public-domain film from archive.org (direct web streams). */
  archive?: boolean;
}

export interface AnimeConfig {
  /** Anime catalogs and AniList metadata. */
  enabled?: boolean;
  /** Also search anime sources for ordinary series searches. */
  showInMain?: boolean;
}

export interface FiltersConfig {
  /** Maximum number of stream entries returned. */
  maxResults?: number;
  /** Maximum candidates per source before ranking. */
  maxPerSource?: number;
  minSeeders?: number;
  minSizeMB?: number;
  maxSizeGB?: number;
  /** Preferred qualities, best first. */
  qualities?: string[];
  /** Drop CAM / TS rips. */
  excludeCam?: boolean;
  /** Drop 3D (SBS/HSBS) rips, which most players and TVs cannot show properly. */
  exclude3d?: boolean;
  /** Drop HDR / Dolby Vision releases (some players wash them out or refuse them). */
  excludeHdr?: boolean;
  /** Keep at most this many streams per resolution after ranking (0 = unlimited). */
  maxPerResolution?: number;
  /** Preferred languages (ISO 639-1), best first; matching releases rank higher. */
  languages?: string[];
  /** Drop releases in none of the preferred languages (multi-language releases stay). */
  languagesOnly?: boolean;
  /** Only return candidates confirmed cached by a debrid service. */
  requireCached?: boolean;
  /** Cache-check budget in milliseconds. */
  cacheCheckTimeoutMs?: number;
}

export interface PlaybackConfig {
  /** Add a second "Download" stream for each result. */
  downloads?: boolean;
  /**
   * auto   = redirect to debrid CDN links, proxy web links only
   * always = proxy every playable link
   * never  = redirect everything
   */
  proxy?: "auto" | "always" | "never";
  /** Total budget for materialising an uncached torrent, in milliseconds. */
  resolveTimeoutMs?: number;
  /** Keep a P2P entry alongside debrid results. */
  p2pFallback?: boolean;
  /** When an episode starts, ask the debrid service to fetch the next one. */
  prefetchNext?: boolean;
  /**
   * In the background, add the best uncached results to the user's own debrid account so the next
   * search finds them cached. Only torrents, only a few per search, and never when the user asked
   * for cached results only.
   */
  autoCache?: boolean;
  /** How many releases to hand to the debrid service per search. Default 4. */
  autoCacheLimit?: number;
}

export interface Config {
  v: 1;
  name?: string;
  /** Use the server's env-configured keys/indexers for anything left blank. */
  useServerKeys?: boolean;
  publicUrl?: string;
  debrid: DebridKeys;
  debridOrder?: DebridId[];
  torrent: TorrentSourcesConfig;
  newznab?: NewznabIndexerConfig[];
  torznab?: TorznabIndexerConfig[];
  prowlarr?: ProwlarrConfig;
  /** Easynews account: Usenet search and streaming without an indexer or debrid. */
  easynews?: EasynewsConfig;
  /** ArabP2P private-tracker login, used server-side to search and fetch torrents. */
  arabp2p?: ArabP2PConfig;
  /** Optional TMDB API key for fast Arabic title alias search. */
  tmdb?: TmdbConfig;
  /** Optional TheTVDB v4 API key for series title aliases (movies use TMDB). */
  tvdb?: TvdbConfig;
  /** Trakt / MDBList lists shown as catalogs. */
  lists?: ListCatalogConfig[];
  /** Show finished downloads in the user's own debrid accounts as Stremio rows (opt-in). */
  library?: boolean;
  listKeys?: ListKeys;
  anime?: AnimeConfig;
  adult?: AdultConfig;
  files?: FilesConfig;
  filters?: FiltersConfig;
  playback?: PlaybackConfig;
  /** Fetch subtitles from the OpenSubtitles v3 Stremio service. */
  subtitles?: boolean;
  /** Optional AIOStreams-style template for the stream name (empty = built-in English layout). */
  streamNameTemplate?: string;
  /** Optional AIOStreams-style template for the stream description/title. */
  streamDescriptionTemplate?: string;
}

export interface SearchQuery {
  type: MediaType;
  title: string;
  /** Alternative spellings (Arabic/Franco/English) to search alongside the primary title. */
  altTitles?: string[];
  year?: number;
  season?: number;
  episode?: number;
  imdbId?: string;
  tvdbId?: string;
  adult?: boolean;
  /** Ordinary search that also includes adult sources (the visitor opted in via showInMain). */
  includeAdult?: boolean;
  /** AniList-backed anime lookup. */
  anime?: boolean;
  animeId?: number;
  performers?: string[];
  site?: string;
  /** Extra search terms that should not dominate title matching. */
  extraTerms?: string[];
  /** Ordinary searches for an Arabic work keep Arabic audio and drop foreign-only releases. */
  arabicAudio?: boolean;
}

export interface ParsedRelease {
  title: string;
  cleanTitle: string;
  year?: number;
  season?: number;
  episode?: number;
  episodeEnd?: number;
  isPack?: boolean;
  quality?: string;
  source?: string;
  codec?: string;
  audio?: string;
  /** Dynamic range tag: "DV", "HDR10+", "HDR10" or "HDR". */
  hdr?: string;
  group?: string;
  /** Language codes tagged in the name (ISO 639-1); untagged releases are usually English. */
  languages?: string[];
  /** Tagged MULTi / dual audio. */
  multi?: boolean;
  /** Streaming platform named in the release (`Shahid`, `Yango`, `Netflix`, ...). */
  platform?: string;
  adult?: boolean;
  cam?: boolean;
  threeD?: boolean;
}

export interface Candidate {
  /** Stable within a search; the dedupe key. */
  key: string;
  title: string;
  parsed: ParsedRelease;
  protocol: Protocol;
  sourceId: string;
  sourceLabel: string;
  infoHash?: string;
  magnet?: string;
  nzbUrl?: string;
  /** Headers required to fetch the NZB file. */
  nzbHeaders?: Record<string, string>;
  webUrl?: string;
  webExtractor?: string;
  /** File-hoster id when webUrl points at a hoster page or file. */
  hoster?: string;
  /** The web URL is already a playable media file (no extractor needed). */
  direct?: boolean;
  /** The web URL lives on the visitor's own WebDAV drive; resolve attaches their Basic auth. */
  webdav?: boolean;
  size?: number;
  seeders?: number;
  peers?: number;
  pubDate?: string;
  adult?: boolean;
  year?: number;
  season?: number;
  episode?: number;
  poster?: string;
  background?: string;
  description?: string;
  performers?: string[];
  site?: string;
  tags?: string[];
  durationMinutes?: number;
  metadataId?: string;
  /** Debrid providers that reported this candidate as cached. */
  cachedBy?: DebridId[];
  /** Auto-cache has just handed this release to one of the user's debrid accounts. */
  warming?: boolean;
  score?: number;
  coverage?: number;
  /** Index of the video file inside the torrent, when known (P2P). */
  fileIdx?: number;
  /** Number of files in the torrent, when known. */
  fileCount?: number;
}

export interface CachedFile {
  id?: string | number;
  name: string;
  size?: number;
}

export interface CachedResult {
  cached: boolean;
  files?: CachedFile[];
  providerFileId?: string | number;
  torrentId?: string | number;
}

export interface ResolveRequest {
  candidate: Candidate;
  query: SearchQuery;
  timeoutMs: number;
  clientIp?: string;
  /** Public base URL of this addon, used for NZB hand-off. */
  baseUrl: string;
}

export interface ResolvedLink {
  url: string;
  filename?: string;
  size?: number;
  /** Headers the player must send (web sources). */
  headers?: Record<string, string>;
  /** Force our HLS rewriting proxy. */
  hls?: boolean;
  provider?: DebridId;
}

export interface AddonMeta {
  id: string;
  type: MediaType;
  name: string;
  poster?: string;
  posterShape?: "poster" | "square" | "landscape";
  background?: string;
  logo?: string;
  description?: string;
  releaseInfo?: string;
  year?: string;
  released?: string;
  runtime?: string;
  genres?: string[];
  /** Country/countries from metadata; used to detect Arabic-origin works. */
  country?: string;
  /** Primary metadata language, when provided (e.g. Cinemeta's "Arabic"). */
  language?: string;
  /** TMDB id when metadata carries one, used for country/language enrichment. */
  tmdbId?: number;
  website?: string;
  imdbRating?: string;
  cast?: string[];
  director?: string[];
  awards?: string;
  links?: Array<{ name: string; category: string; url: string }>;
  trailerStreams?: Array<{ title?: string; ytId?: string; url?: string }>;
  videos?: Array<{
    id: string;
    season?: number;
    episode?: number;
    name?: string;
    released?: string;
    thumbnail?: string;
    overview?: string;
  }>;
  behaviorHints?: Record<string, unknown>;
}

export interface AddonStream {
  name: string;
  title: string;
  /** Newer Stremio clients prefer `description`; `title` stays for older ones. */
  description?: string;
  url?: string;
  /** YouTube video id; Stremio plays it in the built-in YouTube player. */
  ytId?: string;
  /** External page, for sources that play in the browser rather than in Stremio. */
  externalUrl?: string;
  infoHash?: string;
  fileIdx?: number;
  sources?: string[];
  behaviorHints?: Record<string, unknown>;
}

export interface Manifest {
  id: string;
  version: string;
  name: string;
  description: string;
  logo?: string;
  background?: string;
  types: string[];
  resources: Array<{
    name: string;
    types: string[];
    idPrefixes?: string[];
  }>;
  catalogs: Array<{
    type: string;
    id: string;
    name: string;
    extra?: Array<{
      name: string;
      isRequired?: boolean;
      options?: string[];
    }>;
    genres?: string[];
    /** Render as a horizontal row on the Stremio board. */
    extraSupported?: string[];
  }>;
  idPrefixes?: string[];
  behaviorHints?: Record<string, unknown>;
}

export interface CatalogRequest {
  type: MediaType;
  id: string;
  search?: string;
  genre?: string;
  skip?: number;
}

export interface Logger {
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
  child(bindings: Record<string, unknown>): Logger;
}
