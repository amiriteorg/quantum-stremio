import { shortHash } from "../../core/tokens.js";
import type { HttpClient } from "../../core/http.js";
import type { Config, DebridId, Logger } from "../../core/types.js";
import { createCache, cacheKey } from "../../core/cache.js";
import { configuredDebrids } from "../../core/config.js";
import { createLogger } from "../../core/logger.js";
import { unrestrictWithDebrid } from "../../debrid/index.js";
import { basename as basenameOf, decodeHtmlEntities } from "../../core/util.js";
import { bindHosterLookup, debridSupportsHost } from "./debrid-hosts.js";
import { bestMediaUrl, fetchHtml, pageTitle, type ScrapeContext } from "./scrape.js";

bindHosterLookup(hosterIdForUrl);

/** Domains for the wider debrid-only hosts: recognition, link extraction and labels. */
const EXTRA_HOSTS = [
  { id: "mega", label: "Mega", domains: ["mega.nz", "mega.co.nz", "mega.io"] },
  { id: "uploadgig", label: "UploadGig", domains: ["uploadgig.com"] },
  { id: "filefactory", label: "FileFactory", domains: ["filefactory.com"] },
  { id: "filefox", label: "FileFox", domains: ["filefox.cc"] },
  { id: "fileboom", label: "FileBoom", domains: ["fboom.me"] },
  { id: "filerio", label: "FileRio", domains: ["filerio.in"] },
  {
    id: "hitfile",
    label: "HitFile",
    domains: ["hitfile.net", "hitfile.com", "hitf.cc", "hitf.to", "htfl.net", "htfl.cc", "htfl.to"],
  },
  { id: "worldbytez", label: "WorldBytez", domains: ["worldbytez.com", "worldbytez.net", "worldbytez.xyz"] },
  { id: "wupfile", label: "WupFile", domains: ["wupfile.com", "salefiles.com"] },
  { id: "dropbox", label: "Dropbox", domains: ["dropbox.com"] },
  {
    id: "gdrive",
    label: "Google Drive",
    domains: ["drive.google.com", "drive.usercontent.google.com", "docs.google.com"],
  },
  {
    id: "yandexdisk",
    label: "Yandex Disk",
    domains: ["disk.yandex.com", "disk.yandex.net", "disk.yandex.ru", "yadi.sk"],
  },
  { id: "zippyshare", label: "Zippyshare", domains: ["zippyshare.com"] },
  { id: "uptobox", label: "Uptobox", domains: ["uptobox.com"] },
  { id: "depositfiles", label: "DepositFiles", domains: ["depositfiles.com"] },
  { id: "4shared", label: "4shared", domains: ["4shared.com", "4s.io", "4shared-china.com"] },
  { id: "sendspace", label: "SendSpace", domains: ["sendspace.com"] },
  { id: "easybytez", label: "EasyBytez", domains: ["easybytez.com"] },
  { id: "uploadhaven", label: "UploadHaven", domains: ["uploadhaven.com"] },
  { id: "filespace", label: "FileSpace", domains: ["filespace.com"] },
  { id: "alfafile", label: "AlfaFile", domains: ["alfafile.net"] },
  { id: "uploadbox", label: "UploadBox", domains: ["uploadbox.io"] },
  { id: "fileal", label: "File.al", domains: ["file.al"] },
  { id: "exload", label: "ExLoad", domains: ["ex-load.com", "exload.com"] },
  { id: "extmatrix", label: "ExtMatrix", domains: ["extmatrix.com"] },
  { id: "faststore", label: "FastStore", domains: ["faststore.org"] },
  { id: "filestore", label: "FileStore", domains: ["filestore.me"] },
  { id: "hexload", label: "HexLoad", domains: ["hexupload.net", "hexload.com", "hexupload.com"] },
  { id: "dropapk", label: "DropAPK", domains: ["drop.download", "dropapk.com", "dropapk.to"] },
  { id: "krakenfiles", label: "KrakenFiles", domains: ["krakenfiles.com"] },
  { id: "buzzheavier", label: "BuzzHeavier", domains: ["buzzheavier.com", "bzzhr.co", "bzzhr.to"] },
  { id: "datanodes", label: "DataNodes", domains: ["datanodes.to"] },
  { id: "sharemods", label: "ShareMods", domains: ["sharemods.com", "sharemods.org"] },
  { id: "fikper", label: "Fikper", domains: ["fikper.com"] },
  { id: "uploadrar", label: "UploadRar", domains: ["uploadrar.com"] },
  { id: "usersdrive", label: "UsersDrive", domains: ["usersdrive.com"] },
  { id: "filezip", label: "FileZip", domains: ["filezip.cc"] },
  {
    id: "dailyuploads",
    label: "DailyUploads",
    domains: ["dailyuploads.net", "dailyuploads.in", "dailyuploads.io", "dailyuploads.vip"],
  },
  { id: "sendcm", label: "Send", domains: ["send.cm", "send.now"] },
  { id: "2shared", label: "2shared", domains: ["2shared.com"] },
  { id: "9xupload", label: "9xupload", domains: ["9xupload.asia", "9xupload.info"] },
  { id: "akirabox", label: "AkiraBox", domains: ["akirabox.com", "akirabox.to"] },
  { id: "anzfile", label: "AnzFile", domains: ["anzfile.net"] },
  { id: "backin", label: "Backin", domains: ["backin.net"] },
  { id: "bayfiles", label: "BayFiles", domains: ["bayfiles.com"] },
  { id: "bdupload", label: "BdUpload", domains: ["bdupload.in"] },
  { id: "brupload", label: "BrUpload", domains: ["brupload.net"] },
  { id: "btafile", label: "BtaFile", domains: ["btafile.com"] },
  { id: "catshare", label: "CatShare", domains: ["catshare.net"] },
  {
    id: "clicknupload",
    label: "ClicknUpload",
    domains: [
      "clicknupload.me",
      "clicknupload.org",
      "clicknupload.co",
      "clicknupload.com",
      "clicknupload.to",
      "clicknupload.link",
      "clicknupload.cc",
      "clicknupload.download",
      "clicknupload.club",
      "clicknupload.vip",
      "clicknupload.space",
      "clicknupload.name",
      "clickndownload.org",
      "clickndownload.space",
      "clickndownload.click",
      "clickndownload.link",
      "clickndownload.name",
      "clickndownload.one",
    ],
  },
  { id: "cosmobox", label: "CosmoBox", domains: ["cosmobox.org"] },
  { id: "daofile", label: "DaoFile", domains: ["daofile.com"] },
  { id: "dlfree", label: "dl.free.fr", domains: ["dl.free.fr"] },
  { id: "douploads", label: "DoUploads", domains: ["douploads.net"] },
  { id: "earn4files", label: "Earn4Files", domains: ["earn4files.com"] },
  { id: "fastclick", label: "FastClick", domains: ["fastclick.to"] },
  { id: "fastdown", label: "FastDown", domains: ["fast-down.com"] },
  { id: "fileup", label: "File-Up", domains: ["file-up.org"] },
  { id: "file4safe", label: "File4Safe", domains: ["file4safe.com"] },
  { id: "filenext", label: "FileNext", domains: ["filenext.com"] },
  { id: "filer", label: "Filer.net", domains: ["filer.net"] },
  { id: "filesabc", label: "FilesABC", domains: ["filesabc.com"] },
  { id: "fileupload", label: "FileUpload", domains: ["fileupload.pw"] },
  { id: "filextras", label: "FileXtras", domains: ["filextras.com"] },
  { id: "fireget", label: "FireGet", domains: ["fireget.com"] },
  { id: "flashbit", label: "FlashBit", domains: ["flashbit.cc"] },
  { id: "florenfile", label: "FlorenFile", domains: ["florenfile.com"] },
  { id: "fshare", label: "Fshare", domains: ["fshare.vn"] },
  { id: "gigapeta", label: "GigaPeta", domains: ["gigapeta.com"] },
  { id: "goloady", label: "GoLoady", domains: ["goloady.com", "jumploads.com"] },
  { id: "heroupload", label: "HeroUpload", domains: ["heroupload.com"] },
  { id: "hotlink", label: "HotLink", domains: ["hotlink.cc"] },
  { id: "hulkshare", label: "HulkShare", domains: ["hulkshare.com"] },
  { id: "icerbox", label: "IcerBox", domains: ["icerbox.com"] },
  { id: "icloud", label: "iCloud Drive", domains: ["icloud.com"] },
  { id: "inclouddrive", label: "InCloudDrive", domains: ["inclouddrive.com"] },
  { id: "isracloud", label: "IsraCloud", domains: ["isra.cloud", "isracloud.com"] },
  { id: "letsupload", label: "LetsUpload", domains: ["letsupload.cc"] },
  { id: "loadto", label: "Load.to", domains: ["load.to"] },
  { id: "mdiaload", label: "MdiaLoad", domains: ["mdiaload.com", "down.mdiaload.com"] },
  { id: "megaup", label: "MegaUp", domains: ["megaup.net"] },
  { id: "mixloads", label: "MixLoads", domains: ["mixloads.com"] },
  { id: "mp4upload", label: "Mp4Upload", domains: ["mp4upload.com"] },
  { id: "nelion", label: "Nelion", domains: ["nelion.me"] },
  { id: "oboom", label: "Oboom", domains: ["oboom.com"] },
  { id: "prefiles", label: "PreFiles", domains: ["prefiles.com"] },
  { id: "rapidrar", label: "RapidRAR", domains: ["rapidrar.com"] },
  { id: "rapidu", label: "Rapidu", domains: ["rapidu.net"] },
  { id: "rarefile", label: "RareFile", domains: ["rarefile.net"] },
  { id: "redbunker", label: "RedBunker", domains: ["redbunker.net"] },
  { id: "rockfile", label: "RockFile", domains: ["rockfile.eu"] },
  { id: "sendit", label: "Sendit", domains: ["sendit.cloud"] },
  { id: "simfileshare", label: "SimFileShare", domains: ["simfileshare.net"] },
  { id: "solidfiles", label: "SolidFiles", domains: ["solidfiles.com"] },
  { id: "speeddown", label: "Speed-Down", domains: ["speed-down.org"] },
  { id: "takefile", label: "TakeFile", domains: ["takefile.link"] },
  { id: "terabytez", label: "Terabytez", domains: ["terabytez.org"] },
  { id: "tusfiles", label: "TusFiles", domains: ["tusfiles.com", "tusfiles.net"] },
  { id: "ubiqfile", label: "UbiqFile", domains: ["ubiqfile.com"] },
  { id: "ulozto", label: "Uloz.to", domains: ["uloz.to", "ulozto.net"] },
  { id: "unibytes", label: "UniBytes", domains: ["unibytes.com"] },
  { id: "up4ever", label: "Up4Ever", domains: ["up-4ever.net"] },
  { id: "uploadbank", label: "UploadBank", domains: ["uploadbank.com"] },
  { id: "uploadboy", label: "UploadBoy", domains: ["uploadboy.com"] },
  { id: "uploadc", label: "UploadC", domains: ["uploadc.com"] },
  { id: "uploader", label: "Uploader", domains: ["uploader.link"] },
  { id: "uploadev", label: "UploadEv", domains: ["uploadev.org"] },
  { id: "uploady", label: "Uploady", domains: ["uploady.io", "uploady.to"] },
  { id: "uppit", label: "Uppit", domains: ["uppit.com"] },
  { id: "upstore", label: "UpStore", domains: ["upstore.net"] },
  { id: "userscloud", label: "UsersCloud", domains: ["userscloud.com"] },
  { id: "usersfiles", label: "UsersFiles", domains: ["usersfiles.com"] },
  { id: "vikingfile", label: "VikingFile", domains: ["vikingfile.com", "vik1ngfile.site", "vikingf1le.us.to"] },
  { id: "wdupload", label: "WdUpload", domains: ["wdupload.com"] },
  { id: "webshare", label: "Webshare", domains: ["webshare.cz", "beta.webshare.cz", "en.webshare.cz"] },
  { id: "wushare", label: "WuShare", domains: ["wushare.com"] },
  { id: "xubster", label: "Xubster", domains: ["xubster.com"] },
  { id: "zerofs", label: "ZeroFS", domains: ["zerofs.link"] },
  { id: "catbox", label: "Catbox", domains: ["catbox.moe"] },
  { id: "filesvc", label: "Files.vc", domains: ["files.vc"] },
  { id: "fuckingfast", label: "FuckingFast", domains: ["fuckingfast.co"] },
  { id: "qiwi", label: "Qiwi.gg", domains: ["qiwi.gg"] },
  { id: "pillowcase", label: "Pillowcase", domains: ["pillowcase.su", "pillows.su"] },
  { id: "koofr", label: "Koofr", domains: ["koofr.eu"] },
  { id: "datavaults", label: "DataVaults", domains: ["datavaults.co"] },
  { id: "swisstransfer", label: "SwissTransfer", domains: ["swisstransfer.com"] },
  { id: "transferit", label: "Transfer.it", domains: ["transfer.it"] },
  { id: "transfernow", label: "TransferNow", domains: ["transfernow.net"] },
  // Hosts from the Debrid-Link / Premiumize public service lists.
  { id: "elitefile", label: "EliteFile", domains: ["elitefile.net", "elfile.net", "elfile.ga"] },
  { id: "fileaxa", label: "FileAxa", domains: ["fileaxa.com"] },
  { id: "filecat", label: "FileCat", domains: ["filecat.net"] },
  {
    id: "filedot",
    label: "FileDot",
    domains: ["filedot.xyz", "filedot.to", "filedot.top", "filedot.st", "filedot.sc"],
  },
  { id: "filezz", label: "FileZZ", domains: ["filezz.cloud"] },
  { id: "kshared", label: "KShared", domains: ["kshared.com"] },
  { id: "silkfiles", label: "SilkFiles", domains: ["silkfiles.com", "silkfile.com"] },
  { id: "workupload", label: "WorkUpload", domains: ["workupload.com"] },
  { id: "pcloud", label: "pCloud", domains: ["u.pcloud.link", "e.pcloud.link", "pcloud.link"] },
  { id: "filesmonster", label: "FilesMonster", domains: ["filesmonster.com"] },
  { id: "filestoreto", label: "Filestore.to", domains: ["filestore.to"] },
  { id: "fastfile", label: "FastFile", domains: ["fastfile.cc"] },
  { id: "downup", label: "DownUp", domains: ["downup.me"] },
  { id: "shareplace", label: "SharePlace", domains: ["shareplace.org"] },
  { id: "emload", label: "EmLoad", domains: ["emload.com", "emload.al"] },
  { id: "worldfiles", label: "World-Files", domains: ["world-files.com", "upl.wf", "dlwf.link"] },
  { id: "wipfiles", label: "WipFiles", domains: ["wipfiles.net"] },
  { id: "fastbit", label: "FastBit", domains: ["fastbit.cc"] },
  { id: "hot4share", label: "Hot4Share", domains: ["hot4share.com"] },
  { id: "fileq", label: "FileQ", domains: ["fileq.net"] },
  { id: "hubcloud", label: "HubCloud", domains: ["hubcloud.cx", "hubcloud.foo", "hubcloud.ist"] },
  { id: "hubdrive", label: "HubDrive", domains: ["hubdrive.pics", "hubdrive.space", "hubdrive.tips"] },
  { id: "darkibox", label: "DarkiBox", domains: ["darkibox.com"] },
] as const satisfies ReadonlyArray<{ id: string; label: string; domains: readonly string[] }>;

/** Premium hosts that only resolve through a debrid account (no scraping, no free downloads). */
const BASE_DEBRID_ONLY_IDS = [
  "rapidgator",
  "nitroflare",
  "ddownload",
  "1fichier",
  "katfile",
  "turbobit",
  "mediafire",
] as const;

export type DebridOnlyHoster = (typeof BASE_DEBRID_ONLY_IDS)[number] | (typeof EXTRA_HOSTS)[number]["id"];

export type HosterId =
  | "filejoker"
  | "keep2share"
  | "tezfiles"
  | "gofile"
  | "bunkr"
  | "pixeldrain"
  | "turbo"
  | "porndd"
  | "streamtape"
  | "doodstream"
  | "mixdrop"
  | "voe"
  | "generic"
  | DebridOnlyHoster;

/** Premium hosts that only resolve through a debrid account (no scraping, no free downloads). */
export const DEBRID_ONLY_HOSTERS: ReadonlySet<HosterId> = new Set<HosterId>([
  ...BASE_DEBRID_ONLY_IDS,
  ...EXTRA_HOSTS.map((host) => host.id),
]);

/**
 * The user's own debrid services that can unlock this host, in their configured order. Backed by
 * the live host lists (see debrid-hosts.ts), so a link is only labelled with a debrid that
 * actually lists the host.
 */
export function hosterUnlockers(hoster: string | undefined, configured: readonly DebridId[]): DebridId[] {
  if (!hoster) return [];
  return configured.filter((id) => debridSupportsHost(id, hoster));
}

const LOGIN_HOSTERS: ReadonlySet<HosterId> = new Set(["filejoker", "keep2share", "tezfiles"]);

/** Premium hosts that only open with a debrid account or the host's own login. */
export function hosterNeedsDebrid(hoster: string | undefined): boolean {
  if (!hoster) return false;
  return DEBRID_ONLY_HOSTERS.has(hoster as HosterId) || LOGIN_HOSTERS.has(hoster as HosterId);
}

/** A host login the visitor configured for this host (FileJoker, K2S, TezFiles). */
export function hosterHasLogin(hoster: string | undefined, config: Config): boolean {
  if (!hoster) return false;
  const hosters = config.files?.hosters;
  if (hoster === "filejoker") {
    return Boolean(
      hosters?.filejoker?.apiKey ||
        hosters?.filejoker?.cookie ||
        (hosters?.filejoker?.user && hosters?.filejoker?.password && !filejokerChallenged(config)),
    );
  }
  if (hoster === "keep2share") return Boolean(hosters?.keep2share?.user && hosters?.keep2share?.password);
  if (hoster === "tezfiles") return Boolean(hosters?.tezfiles?.user && hosters?.tezfiles?.password);
  return false;
}

/** True when this visitor can open the link: a debrid account unlocks it, or they have its login. */
export function hosterPlayable(hoster: string | undefined, config: Config): boolean {
  if (!hosterNeedsDebrid(hoster)) return true;
  return hosterUnlockers(hoster, configuredDebrids(config)).length > 0 || hosterHasLogin(hoster, config);
}

export interface HosterResolveContext {
  http: HttpClient;
  config: Config;
  logger?: Logger;
  signal?: AbortSignal;
  baseUrl?: string;
}

export interface HosterResolved {
  url: string;
  hls?: boolean;
  filename?: string;
  headers?: Record<string, string>;
}

export const HOSTER_LABELS = {
  filejoker: "FileJoker",
  keep2share: "K2S",
  tezfiles: "TezFiles",
  gofile: "GoFile",
  bunkr: "Bunkr",
  pixeldrain: "Pixeldrain",
  turbo: "Turbo.cr",
  porndd: "PornDD",
  streamtape: "StreamTape",
  doodstream: "DoodStream",
  mixdrop: "MixDrop",
  voe: "VOE",
  rapidgator: "Rapidgator",
  nitroflare: "Nitroflare",
  ddownload: "DDownload",
  "1fichier": "1fichier",
  katfile: "Katfile",
  turbobit: "Turbobit",
  mediafire: "MediaFire",
  generic: "Hoster",
  ...Object.fromEntries(EXTRA_HOSTS.map((host) => [host.id, host.label])),
} as Record<HosterId, string>;

const TURBOBIT_DOMAINS = [
  "depositfiles.com.ua",
  "forum.flacmania.ru",
  "fayloobmennik.com",
  "файлообменник.рф",
  "turbobit.online",
  "turbobit.cloud",
  "filedeluxe.com",
  "ifolder.com.ua",
  "turbobit.live",
  "turbobit5.net",
  "turbobita.net",
  "turbobite.net",
  "turbobith.net",
  "turbobitt.net",
  "turbobiyt.net",
  "turbobyte.net",
  "tourbobit.net",
  "turbobbit.com",
  "turbobeet.net",
  "wayupload.com",
  "filemaster.ru",
  "turbobit.net",
  "turbobit.com",
  "turbobyt.com",
  "turboget.net",
  "turo-bit.net",
  "torbobit.net",
  "turbo-bit.pw",
  "turbabit.net",
  "turbobif.com",
  "turbobif.net",
  "rapidfile.tk",
  "kilofile.com",
  "hotshare.biz",
  "turbobit.cc",
  "turbobit.ru",
  "turbobit.pw",
  "tourbit.com",
  "turbobif.cc",
  "turboot.ru",
  "turbobi.pw",
  "turbabit.com",
  "trubobit.com",
  "turboblt.co",
  "turbo.cc",
  "tbit.to",
  "xrfiles.ru",
  "filhost.ru",
  "twobit.ru",
  "trbbt.net",
  "sibit.net",
  "dlbit.net",
  "turbo.to",
  "trbt.cc",
  "turb.cc",
  "turb.to",
  "turb.pw",
  "cccy.su",
];

const HOSTER_DOMAINS: Array<{ id: HosterId; match: RegExp }> = [
  { id: "filejoker", match: /(^|\.)filejoker\.(?:net|com)$/i },
  { id: "keep2share", match: /(^|\.)(?:k2s\.cc|keep2share\.cc|k2share\.cc)$/i },
  { id: "tezfiles", match: /(^|\.)tezfiles\.com$/i },
  { id: "gofile", match: /(^|\.)gofile\.io$/i },
  {
    id: "bunkr",
    match: /(^|\.)(?:bunkr\.(?:si|cr|sk|fi|ws|ru|media|site|red|black|ac|is|to|ph|pk)|bunkrrr\.org)$/i,
  },
  { id: "pixeldrain", match: /(^|\.)(?:pixeldrain\.(?:com|net|dev)|pixeldra\.in)$/i },
  { id: "turbo", match: /(^|\.)turbo\.(?:cr|sh)$/i },
  { id: "porndd", match: /(^|\.)porndd\.com$/i },
  {
    id: "streamtape",
    match:
      /(^|\.)(?:(?:streamtape|strtape)\.(?:com|net|to|xyz|cloud|cc|tech|site|pe)|streamta\.(?:pe|site)|strcloud\.(?:club|in|link)|strtpe\.link|tapecontent\.net|shavetape\.cash|tapeadvertisement\.com|watchadsontape\.com|streamadblocker\.xyz)$/i,
  },
  { id: "doodstream", match: /(^|\.)(?:dood|doodstream|ds2play|dood\.)\.?[a-z]+$/i },
  {
    id: "mixdrop",
    match:
      /(^|\.)(?:(?:mixdrop|mdb)\.(?:co|to|ch|sx|bz|ce|ag|club|is|ms|my|ps|si|sn|vc|nu|cfd|sb|cv|net)|mxdrop\.to|mixdroop\.bz|mixdrop23\.net|m1xdrop\.(?:com|net|bz|click))$/i,
  },
  { id: "voe", match: /(^|\.)voe\.(?:sx|re|bz|st)$/i },
  { id: "rapidgator", match: /(^|\.)(?:rapidgator\.(?:net|asia)|rg\.to)$/i },
  { id: "nitroflare", match: /(^|\.)(?:nitroflare\.com|nitro\.download)$/i },
  { id: "ddownload", match: /(^|\.)(?:ddownload\.com|ddl\.to)$/i },
  {
    id: "1fichier",
    match:
      /(^|\.)(?:1fichier\.com|alterupload\.com|cjoint\.net|desfichiers\.com|dfichiers\.com|dl4free\.com|megadl\.fr|mesfichiers\.org|piecejointe\.net|pjointe\.com|tenvoi\.com)$/i,
  },
  { id: "katfile", match: /(^|\.)katfile\.(?:com|cloud|net|online|vip|ws|space|biz|co|cc|to)$/i },
  {
    id: "turbobit",
    match: new RegExp(`(^|\\.)(?:${TURBOBIT_DOMAINS.map((domain) => domain.replace(/\./g, "\\.")).join("|")})$`, "i"),
  },
  { id: "mediafire", match: /(^|\.)mediafire\.com$/i },
  ...EXTRA_HOSTS.map((host) => ({
    id: host.id,
    match: new RegExp(`(^|\\.)(?:${host.domains.map((domain) => domain.replace(/\./g, "\\.")).join("|")})$`, "i"),
  })),
];

export function hosterIdForUrl(url: string): HosterId | undefined {
  try {
    const host = new URL(url).hostname;
    return HOSTER_DOMAINS.find((entry) => entry.match.test(host))?.id;
  } catch {
    return undefined;
  }
}

export function isHosterUrl(url: string): boolean {
  return hosterIdForUrl(url) !== undefined;
}

export function hosterLabel(id: string | undefined): string {
  return HOSTER_LABELS[(id ?? "generic") as HosterId] ?? "Hoster";
}

const resolveCache = createCache<HosterResolved | undefined>({ max: 800, ttlMs: 20 * 60_000 });
/** K2S/TezFiles auth tokens are reusable across links for the same credentials. */
const keep2shareAuthCache = createCache<{ token: string }>({ max: 64, ttlMs: 30 * 60_000 });
/** Pause only the password login that encountered a CAPTCHA. */
const filejokerChallenges = createCache<true>({ max: 256, ttlMs: 120_000 });

export function filejokerChallenged(config: Config): boolean {
  const account = config.files?.hosters?.filejoker;
  return Boolean(
    account?.user && account.password && filejokerChallenges.get(shortHash(`${account.user}\0${account.password}`, 32)),
  );
}

const filejokerSessionCache = createCache<{ cookieHeader: string }>({ max: 64, ttlMs: 25 * 60_000 });

/** Test hook: clear per-account hoster caches. */
export function resetHosterCachesForTests(): void {
  resolveCache.clear();
  keep2shareAuthCache.clear();
  filejokerChallenges.clear();
  filejokerSessionCache.clear();
}

function fileIdFrom(url: URL, pattern: RegExp): string | undefined {
  const match = url.pathname.match(pattern);
  return match?.[1];
}

/**
 * GoFile's API only serves premium accounts (guests get `error-notPremium`), so links resolve with
 * the user's own account token, sent as a bearer token and as the `accountToken` cookie downloads
 * need. Without a token there is nothing to try.
 */
async function gofileResolve(url: URL, ctx: HosterResolveContext): Promise<HosterResolved | undefined> {
  const code = fileIdFrom(url, /\/(?:d|f)\/([A-Za-z0-9_-]{4,})/);
  const token = ctx.config.files?.hosters?.gofile?.token;
  if (!code || !token) return undefined;
  const contents = await ctx.http.json<{
    status?: string;
    data?: {
      children?: Record<string, { link?: string; name?: string; type?: string; size?: number }>;
    };
  }>(`https://api.gofile.io/contents/${encodeURIComponent(code)}`, {
    headers: { authorization: `Bearer ${token}` },
    timeoutMs: 15_000,
    signal: ctx.signal,
  });
  if (contents.status !== "ok") return undefined;
  const files = Object.values(contents.data?.children ?? {})
    .filter((child) => child.type !== "folder" && child.link && /^https:\/\//.test(child.link))
    .sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
  const best = files[0];
  if (!best?.link) return undefined;
  return {
    url: best.link,
    headers: { cookie: `accountToken=${token}` },
    ...(best.name ? { filename: best.name } : {}),
  };
}

/** Pixeldrain's public API: a file streams from /api/file/{id}; a list plays its largest video. */
export function pixeldrainIds(url: URL): { file?: string; list?: string } {
  const match = url.pathname.match(/^\/(u|l|api\/file|api\/list)\/([A-Za-z0-9]{4,20})/);
  if (!match) return {};
  return match[1] === "l" || match[1] === "api/list" ? { list: match[2] } : { file: match[2] };
}

async function pixeldrainResolve(url: URL, ctx: HosterResolveContext): Promise<HosterResolved | undefined> {
  const { file, list } = pixeldrainIds(url);
  if (file) return { url: `https://pixeldrain.com/api/file/${file}` };
  if (!list) return undefined;
  const info = await ctx.http.json<{
    files?: Array<{ id?: string; name?: string; size?: number; mime_type?: string }>;
  }>(`https://pixeldrain.com/api/list/${list}`, { timeoutMs: 12_000, signal: ctx.signal });
  const best = (info.files ?? [])
    .filter((f) => f.id && (!f.mime_type || f.mime_type.startsWith("video/")))
    .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0];
  if (!best?.id) return undefined;
  return { url: `https://pixeldrain.com/api/file/${best.id}`, ...(best.name ? { filename: best.name } : {}) };
}

function keep2shareAccountKey(apiBase: string, credentials: { user?: string; password?: string }): string {
  return cacheKey(["k2s-auth", apiBase, shortHash(`${credentials.user ?? ""}\0${credentials.password ?? ""}`, 16)]);
}

async function keep2shareLogin(
  ctx: HosterResolveContext,
  apiBase: string,
  credentials: { user?: string; password?: string },
  accountKey: string,
): Promise<string | undefined> {
  const login = await ctx.http.json<{ status?: string; auth_token?: string }>(apiBase, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      method: "login",
      params: { username: credentials.user, password: credentials.password },
    }),
    timeoutMs: 15_000,
    signal: ctx.signal,
  });
  if (!login.auth_token) {
    keep2shareAuthCache.delete(accountKey);
    return undefined;
  }
  keep2shareAuthCache.set(accountKey, { token: login.auth_token });
  return login.auth_token;
}

async function keep2shareResolve(
  url: URL,
  ctx: HosterResolveContext,
  apiBase: string,
  credentials: { user?: string; password?: string } | undefined,
  label: string,
): Promise<HosterResolved | undefined> {
  if (!credentials?.user || !credentials.password) return undefined;
  const fileId = fileIdFrom(url, /\/file\/([A-Za-z0-9]+)/) ?? fileIdFrom(url, /\/([A-Za-z0-9]{8,})(?:\/|$)/);
  if (!fileId) return undefined;
  const accountKey = keep2shareAccountKey(apiBase, credentials);
  let token =
    keep2shareAuthCache.get(accountKey)?.token ?? (await keep2shareLogin(ctx, apiBase, credentials, accountKey));
  for (let attempt = 0; attempt < 2 && token; attempt += 1) {
    const link = await ctx.http.json<{ status?: string; message?: string; link?: string }>(apiBase, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ method: "getLink", params: { file_id: fileId }, auth_token: token }),
      timeoutMs: 15_000,
      signal: ctx.signal,
    });
    if (link.link) {
      ctx.logger?.debug({ hoster: label }, "resolved premium link");
      return { url: link.link };
    }
    // The token may have expired or been invalidated server-side: log in again once and retry.
    if (attempt === 0) {
      keep2shareAuthCache.delete(accountKey);
      token = await keep2shareLogin(ctx, apiBase, credentials, accountKey);
    }
  }
  return undefined;
}

async function filejokerResolve(url: URL, ctx: HosterResolveContext): Promise<HosterResolved | undefined> {
  const credentials = ctx.config.files?.hosters?.filejoker;
  const fileId = fileIdFrom(url, /\/([A-Za-z0-9]{10,})(?:\/|$)/) ?? url.pathname.split("/").filter(Boolean)[0];
  if (!fileId) return undefined;
  if (credentials?.apiKey) {
    try {
      const response = await ctx.http.json<Record<string, unknown>>(
        `https://api.filejoker.net/getFileDownloadLink?file_id=${encodeURIComponent(fileId)}&api_key=${encodeURIComponent(credentials.apiKey)}`,
        { timeoutMs: 15_000, signal: ctx.signal, throwOnError: false },
      );
      const link = [response.link, response.download_link, response.download_url, response.url].find(
        (value): value is string => typeof value === "string" && /^https?:\/\//.test(value),
      );
      if (link) return { url: link, headers: { referer: "https://filejoker.net/" } };
    } catch {
      // Fall through to the account login: most FileJoker accounts have no API key.
    }
  }
  if (credentials?.cookie) {
    const resolved = await filejokerCookieResolve(url, ctx, credentials.cookie).catch(() => undefined);
    if (resolved) return resolved;
  }
  if (credentials?.user && credentials.password && !filejokerChallenged(ctx.config)) {
    return await filejokerAccountResolve(url, ctx, credentials.user, credentials.password).catch(() => undefined);
  }
  return undefined;
}

/** Cookie jar for the XFileSharing login flow; fetch does not keep cookies between requests. */
function cookieJar(): { absorb(headers: Headers): void; header(): string | undefined } {
  const cookies = new Map<string, string>();
  return {
    absorb(headers) {
      for (const raw of headers.getSetCookie?.() ?? [headers.get("set-cookie") ?? ""]) {
        const pair = raw.split(";")[0] ?? "";
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    },
    header() {
      return cookies.size ? [...cookies].map(([name, value]) => `${name}=${value}`).join("; ") : undefined;
    },
  };
}

interface PageForm {
  action: string;
  fields: Record<string, string>;
}

/** A form whose `op` input means login or download; payment forms use `op=payments`. */
function parseDownloadForm(html: string, base: string, downloadOnly = false): PageForm | undefined {
  const forms = [...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi)];
  let loginFallback: PageForm | undefined;
  let fallback: PageForm | undefined;
  for (const form of forms) {
    const tag = form[0].slice(0, form[0].indexOf(">") + 1);
    const action = tag.match(/\baction\s*=\s*["']([^"']*)["']/i)?.[1];
    const fields: Record<string, string> = {};
    for (const input of form[1]?.matchAll(/<input\b[^>]*>/gi) ?? []) {
      const name = input[0].match(/\bname\s*=\s*["']([^"']*)["']/i)?.[1];
      if (!name) continue;
      const value = input[0].match(/\bvalue\s*=\s*["']([^"']*)["']/i)?.[1] ?? "";
      fields[name] = value;
    }
    if (!fields.op) continue;
    let parsed: PageForm;
    try {
      parsed = { action: new URL(action || base, base).toString(), fields };
    } catch {
      parsed = { action: base, fields };
    }
    // A file page can carry the site's login modal before the download form: prefer download1/2.
    if (fields.op === "download1" || fields.op === "download2") return parsed;
    if (fields.op === "login") {
      if (!downloadOnly) loginFallback ??= parsed;
      continue;
    }
    fallback ??= parsed;
  }
  if (downloadOnly) return undefined;
  return loginFallback ?? fallback;
}

/** A direct download link in a FileJoker page, once the account is allowed to take it. */
function directDownloadLink(html: string, baseUrl: string): string | undefined {
  const resolve = (raw: string | undefined): string | undefined => {
    if (!raw) return undefined;
    const value = decodeHtmlEntities(raw.trim());
    try {
      const url = new URL(value, baseUrl);
      return /^https?:$/.test(url.protocol) ? url.toString() : undefined;
    } catch {
      return undefined;
    }
  };
  // Anchors: id/class/text may appear before or after href, and href can be relative or protocol-relative.
  for (const match of html.matchAll(/<a\b[^>]*>[\s\S]{0,200}?<\/a>/gi)) {
    const tag = match[0].slice(0, match[0].indexOf(">") + 1);
    const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const text = match[0]
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const downloadAttr =
      /\b(?:id|class|data-action)\s*=\s*["'][^"']*download[^"']*["']/i.test(tag) ||
      /^download(?:\s+(?:file|now|link))?$/i.test(text);
    if (!downloadAttr) continue;
    const resolved = resolve(href);
    if (resolved && !/\/(?:login|register|premium|payments?|faq|terms)(?:[/?#]|$)/i.test(resolved)) return resolved;
  }
  // Absolute or relative URLs in markup/scripts that point at a FileJoker download host or path.
  const patterns = [
    /https?:\/\/[^"'\\\s<>]*filejoker\.(?:net|com)\/(?:download|get)\/[^"'\\\s<>]+/i,
    /(?:https?:)?\/\/s\d+\.filejoker\.(?:net|com)\/[^"'\\\s<>]+/i,
    /(?:https?:)?\/\/[^"'\\\s<>]*filejoker\.(?:net|com)\/download\/[^"'\\\s<>]+/i,
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    const resolved = resolve(match?.[0]);
    if (resolved) return resolved;
  }
  // JS redirects ("window.location = '...'", "location.replace('...')").
  for (const match of html.matchAll(
    /(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']|location\.(?:replace|assign)\(\s*["']([^"']+)["']\s*\)/gi,
  )) {
    const resolved = resolve(match[1] ?? match[2]);
    if (
      resolved &&
      /(?:^|\/\/)s\d+\.filejoker\.|filejoker\.(?:net|com)\/(?:download|get)\/|\.(?:mp4|mkv|avi|wmv|mov|webm|zip|rar)(?:$|\?)/i.test(
        resolved,
      )
    ) {
      return resolved;
    }
  }
  return undefined;
}

async function filejokerForm(
  pageUrl: string,
  action: string,
  fields: Record<string, string>,
  cookie: string | undefined,
  ctx: HosterResolveContext,
): Promise<string> {
  const response = await ctx.http.text(action, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "text/html,application/xhtml+xml",
      referer: pageUrl,
      ...(cookie ? { cookie } : {}),
    },
    body: new URLSearchParams(fields).toString(),
    timeoutMs: 20_000,
    signal: ctx.signal,
    throwOnError: false,
    redirect: "manual",
  });
  // A premium account usually gets a 302 straight to the file host.
  const location = response.headers.get("location")?.replace(/&amp;/g, "&");
  if (location) {
    try {
      const target = new URL(location, action).toString();
      if (
        /(?:^|\/\/)s\d+\.filejoker\.|filejoker\.(?:net|com)\/(?:download|get)\/|\.(?:mp4|mkv|avi|wmv|mov|webm|zip|rar)(?:$|\?)/i.test(
          target,
        )
      ) {
        return target;
      }
    } catch {
      // Ignore malformed redirect targets and use the page body instead.
    }
  }
  return response.body;
}

/** Resolve a FileJoker file using a browser session cookie (bypasses server-login captchas). */
async function filejokerCookieResolve(
  url: URL,
  ctx: HosterResolveContext,
  configuredCookie: string,
): Promise<HosterResolved | undefined> {
  const pageUrl = url.toString();
  const initial = configuredCookie.replace(/^cookie:\s*/i, "").trim();
  if (!initial) return undefined;
  const jar = cookieJar();
  const cookieHeader = (): string => [initial, jar.header()].filter(Boolean).join("; ");
  const linkHeaders = (): Record<string, string> => ({
    referer: "https://filejoker.net/",
    origin: "https://filejoker.net",
    cookie: cookieHeader(),
  });
  const filePage = await ctx.http.text(pageUrl, {
    headers: { accept: "text/html,application/xhtml+xml", cookie: cookieHeader() },
    timeoutMs: 20_000,
    signal: ctx.signal,
    throwOnError: false,
  });
  jar.absorb(filePage.headers);
  const direct = directDownloadLink(filePage.body, pageUrl);
  if (direct) return { url: direct, headers: linkHeaders() };
  let html = filePage.body;
  let attempts = 0;
  for (let step = 0; step < 3; step++) {
    const form = parseDownloadForm(html, pageUrl, true);
    if (!form) break;
    attempts += 1;
    const op = step === 0 && form.fields.op === "download1" ? "download1" : "download2";
    html = await filejokerForm(pageUrl, form.action, { ...form.fields, op, method_premium: "1" }, cookieHeader(), ctx);
    const link = directDownloadLink(html, form.action || pageUrl);
    if (link) return { url: link, headers: linkHeaders() };
  }
  ctx.logger?.warn(
    {
      hoster: "filejoker",
      mode: "cookie",
      filePageStatus: filePage.status,
      filePageLength: filePage.body.length,
      hasLoginMarker: /op["']?\s*[:=]\s*["']?login/i.test(filePage.body),
      downloadForms: attempts,
      finalLength: html.length,
    },
    "filejoker resolve found no download link",
  );
  return undefined;
}

export interface FileJokerLoginResult {
  ok: boolean;
  captcha: boolean;
  status: number;
  cookieHeader?: string;
  location?: string;
  dataStatus?: string;
}

/**
 * XFileSharing/FileJoker login. The AJAX login answers with `data-status="ok"` / `data-captcha`
 * markers (or a redirect to the target page) rather than a plain 200; use the login form's own
 * action and hidden fields, and send `X-Requested-With: XMLHttpRequest` like the web client.
 */
export async function filejokerLogin(
  ctx: { http: HttpClient; signal?: AbortSignal },
  user: string,
  password: string,
  redirectUrl = "https://filejoker.net/",
): Promise<FileJokerLoginResult> {
  const jar = cookieJar();
  const requestText = async (url: string, opts: Parameters<HttpClient["text"]>[1]) => {
    if (typeof ctx.http.raw === "function") {
      const response = await ctx.http.raw(url, opts);
      return { status: response.status, headers: response.headers, body: await response.text().catch(() => "") };
    }
    return ctx.http.text(url, opts);
  };
  const loginPageResponse = await requestText("https://filejoker.net/login", {
    headers: { accept: "text/html,application/xhtml+xml" },
    timeoutMs: 20_000,
    signal: ctx.signal,
    throwOnError: false,
  });
  jar.absorb(loginPageResponse.headers);
  const form = parseDownloadForm(loginPageResponse.body, "https://filejoker.net/login");
  const fields: Record<string, string> = {
    ...(form?.fields ?? { op: "login" }),
    op: "login",
    redirect: redirectUrl,
    email: user,
    login: user,
    password,
    recaptcha_response_field: form?.fields.recaptcha_response_field ?? "",
  };
  const response = await requestText(form?.action ?? "https://filejoker.net/login", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "text/html,application/xhtml+xml,application/json",
      referer: "https://filejoker.net/login",
      "x-requested-with": "XMLHttpRequest",
      ...(jar.header() ? { cookie: jar.header() as string } : {}),
    },
    body: new URLSearchParams(fields).toString(),
    timeoutMs: 20_000,
    signal: ctx.signal,
    throwOnError: false,
    redirect: "manual",
  });
  jar.absorb(response.headers);
  const body = response.body;
  const statusMatch = body.match(/data-status\s*=\s*["']([^"']+)["']/i);
  const dataStatus = statusMatch?.[1]?.toLowerCase();
  const location = response.headers.get("location") ?? "";
  const captcha =
    /data-captcha\s*=\s*["']?yes/i.test(body) ||
    /captcha/i.test(location) ||
    (dataStatus === "bad" && /captcha/i.test(body));
  const redirectOk = response.status >= 300 && response.status < 400 && !/login|captcha/i.test(location);
  const xfssSet = /(?:^|,\s*)xfss=[^;,\s]+/i.test(response.headers.get("set-cookie") ?? "");
  const ok = dataStatus === "ok" || redirectOk || (xfssSet && !captcha && dataStatus !== "bad");
  return {
    ok,
    captcha,
    status: response.status,
    ...(jar.header() ? { cookieHeader: jar.header() } : {}),
    ...(location ? { location } : {}),
    ...(dataStatus ? { dataStatus } : {}),
  };
}

/**
 * FileJoker is an XFileSharing host: a normal account login is enough. There is no API key to copy
 * from the account page, which is why most users have only an email and a password.
 */
type FileJokerAttempt =
  | { resolved: HosterResolved }
  | {
      resolved?: undefined;
      filePageStatus: number;
      filePageLength: number;
      finalLength: number;
      attempts: number;
      hasLoginMarker: boolean;
    };

async function filejokerAccountResolve(
  url: URL,
  ctx: HosterResolveContext,
  user: string,
  password: string,
): Promise<HosterResolved | undefined> {
  const pageUrl = url.toString();
  const log = ctx.logger;
  const sessionKey = cacheKey(["fj-session", shortHash(`${user}\0${password}`, 16)]);
  const tryWithCookie = async (cookieHeader: string | undefined): Promise<FileJokerAttempt> => {
    const linkHeaders = (): Record<string, string> => ({
      referer: "https://filejoker.net/",
      origin: "https://filejoker.net",
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
    });
    const filePage = await ctx.http.text(pageUrl, {
      headers: {
        accept: "text/html,application/xhtml+xml",
        ...(cookieHeader ? { cookie: cookieHeader } : {}),
      },
      timeoutMs: 20_000,
      signal: ctx.signal,
      throwOnError: false,
    });
    const direct = directDownloadLink(filePage.body, pageUrl);
    if (direct) return { resolved: { url: direct, headers: linkHeaders() } };

    // Premium accounts skip the countdown, but some still want `download1` first and then
    // `download2`. Follow up to three of the page's own download forms, each time asking for premium.
    let html = filePage.body;
    let attempts = 0;
    for (let step = 0; step < 3; step += 1) {
      const form = parseDownloadForm(html, pageUrl, true);
      if (!form) break;
      attempts += 1;
      // Prefer a form that already names download2; otherwise submit download1 on the first pass.
      const op = step === 0 && form.fields.op === "download1" ? "download1" : "download2";
      html = await filejokerForm(pageUrl, form.action, { ...form.fields, op, method_premium: "1" }, cookieHeader, ctx);
      const link = directDownloadLink(html, form.action || pageUrl);
      if (link) return { resolved: { url: link, headers: linkHeaders() } };
    }
    return {
      filePageStatus: filePage.status,
      filePageLength: filePage.body.length,
      finalLength: html.length,
      attempts,
      hasLoginMarker: /op["']?\s*[:=]\s*["']?login/i.test(filePage.body),
    };
  };

  // Reuse a recent successful login for the same account: logging in for every FileJoker link
  // invites captchas and adds two extra round-trips per play. Fall back to a fresh login when the
  // cached session no longer yields a download link.
  const cachedCookie = filejokerSessionCache.get(sessionKey)?.cookieHeader;
  if (cachedCookie) {
    const cached = await tryWithCookie(cachedCookie).catch(() => undefined);
    if (cached?.resolved) return cached.resolved;
    filejokerSessionCache.delete(sessionKey);
  }

  const login = await filejokerLogin(
    { http: ctx.http, ...(ctx.signal ? { signal: ctx.signal } : {}) },
    user,
    password,
    pageUrl,
  );
  if (login.captcha) {
    filejokerChallenges.set(shortHash(`${user}\0${password}`, 32), true);
    log?.warn(
      {
        hoster: "filejoker",
        loginStatus: login.status,
        loginDataStatus: login.dataStatus,
        loginCaptcha: true,
      },
      "filejoker login blocked by captcha — paste a browser session cookie instead",
    );
    return undefined;
  }
  const cookieHeader = login.cookieHeader;
  if (login.ok && cookieHeader) filejokerSessionCache.set(sessionKey, { cookieHeader });
  const fresh = await tryWithCookie(cookieHeader).catch(() => undefined);
  if (fresh?.resolved) return fresh.resolved;
  log?.warn(
    {
      hoster: "filejoker",
      loginStatus: login.status,
      loginDataStatus: login.dataStatus,
      loginCookie: Boolean(cookieHeader && /xfss=/i.test(cookieHeader)),
      loginRedirect: (login.location ?? "").replace(/^https?:\/\/[^/]+/i, "").slice(0, 80),
      loginCaptcha: login.captcha,
      filePageStatus: fresh?.filePageStatus,
      filePageLength: fresh?.filePageLength,
      hasLoginMarker: fresh?.hasLoginMarker ?? false,
      downloadForms: fresh?.attempts ?? 0,
      finalLength: fresh?.finalLength ?? 0,
    },
    "filejoker resolve found no download link",
  );
  return undefined;
}

async function scrapeResolve(
  url: string,
  ctx: HosterResolveContext,
  scraper?: (html: string) => { url: string; hls: boolean } | undefined,
): Promise<HosterResolved | undefined> {
  const html = await fetchHtml(url, ctx as ScrapeContext);
  const media = scraper?.(html) ?? bestMediaUrl(html);
  if (!media) return undefined;
  const title = pageTitle(html);
  return {
    url: media.url,
    ...(media.hls ? { hls: true } : {}),
    ...(title ? { filename: title } : {}),
  };
}

const hosterLogger = createLogger({ module: "hosters" });

async function viaDebrid(pageUrl: string, ctx: HosterResolveContext): Promise<HosterResolved | undefined> {
  const configured = configuredDebrids(ctx.config);
  if (!configured.length) return undefined;
  // Ask only about this host: a debrid that lists the host goes first, and when none of the
  // visitor's debrids lists it at all the attempt is skipped entirely — TorBox/Offcloud web
  // downloads can otherwise poll for a minute on a host they cannot open.
  const hoster = hosterIdForUrl(pageUrl);
  const preferred = hoster && hoster !== "generic" ? hosterUnlockers(hoster, configured) : [];
  if (hoster && hoster !== "generic" && preferred.length === 0) return undefined;
  const resolved = await unrestrictWithDebrid(
    pageUrl,
    ctx.config,
    {
      http: ctx.http,
      logger: ctx.logger ?? hosterLogger,
      baseUrl: ctx.baseUrl ?? "https://qntm.sh",
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    },
    preferred,
  );
  if (!resolved?.url) return undefined;
  return {
    url: resolved.url,
    ...(resolved.filename ? { filename: resolved.filename } : {}),
  };
}

/** Resolve a file-hoster page into a directly playable URL. */
export async function resolveHoster(pageUrl: string, ctx: HosterResolveContext): Promise<HosterResolved | undefined> {
  const hoster = hosterIdForUrl(pageUrl);
  if (!hoster) return undefined;
  // Unlocked links are bound to the account that unlocked them, so the cache is per account:
  // keyed by a hash of every credential that can take part, never shared between users.
  const account = shortHash(
    JSON.stringify([
      configuredDebrids(ctx.config).map((id) => [id, ctx.config.debrid[id]]),
      ctx.config.files?.hosters ?? {},
    ]),
    16,
  );
  const cacheId = cacheKey(["hoster", hoster, pageUrl, account]);
  const result = await resolveCache.getOrSet(cacheId, 20 * 60_000, async () => {
    let url: URL;
    try {
      url = new URL(pageUrl);
    } catch {
      return undefined;
    }
    try {
      switch (hoster) {
        case "gofile":
          // Free/API paths first; TorBox's web-download hosters include GoFile, Bunkr and
          // Pixeldrain, so a failed scrape can still play through the visitor's debrid.
          return (await gofileResolve(url, ctx).catch(() => undefined)) ?? (await viaDebrid(pageUrl, ctx));
        case "pixeldrain":
          return (await pixeldrainResolve(url, ctx).catch(() => undefined)) ?? (await viaDebrid(pageUrl, ctx));
        case "bunkr":
          return (
            (await scrapeResolve(pageUrl, ctx, (html) => {
              const match = html.match(/https?:\/\/[^"'\\\s]+\/v\/[^"'\\\s]+\.mp4[^"'\\\s]*/i);
              if (match?.[0]) return { url: match[0], hls: false };
              return bestMediaUrl(html);
            }).catch(() => undefined)) ?? (await viaDebrid(pageUrl, ctx))
          );
        case "turbo":
        case "porndd":
        case "streamtape":
        case "doodstream":
        case "mixdrop":
        case "voe":
        case "generic":
          return (await scrapeResolve(pageUrl, ctx).catch(() => undefined)) ?? (await viaDebrid(pageUrl, ctx));
        case "filejoker":
          // The account login (or reseller API key) is the only way FileJoker opens for most
          // visitors — no major debrid lists the host. Try it before any debrid so slow
          // web-download pollers cannot stall a working login.
          return (
            (await filejokerResolve(url, ctx).catch(() => undefined)) ??
            (await viaDebrid(pageUrl, ctx)) ??
            (await scrapeResolve(pageUrl, ctx).catch(() => undefined))
          );
        case "keep2share":
          return (
            (await keep2shareResolve(
              url,
              ctx,
              "https://keep2share.cc/api/v2",
              ctx.config.files?.hosters?.keep2share,
              "k2s",
            ).catch(() => undefined)) ??
            (await viaDebrid(pageUrl, ctx)) ??
            (await scrapeResolve(pageUrl, ctx).catch(() => undefined))
          );
        case "tezfiles":
          return (
            (await keep2shareResolve(
              url,
              ctx,
              "https://tezfiles.com/api/v2",
              ctx.config.files?.hosters?.tezfiles,
              "tezfiles",
            ).catch(() => undefined)) ??
            (await viaDebrid(pageUrl, ctx)) ??
            (await scrapeResolve(pageUrl, ctx).catch(() => undefined))
          );
        default:
          // Every other debrid-only host (rapidgator, nitroflare, mega, uploadgig, dropbox, …)
          // opens only through a debrid service that lists it; the shared fallback chain handles
          // the unlock across the visitor's configured providers.
          return DEBRID_ONLY_HOSTERS.has(hoster) ? await viaDebrid(pageUrl, ctx) : undefined;
      }
    } catch (error) {
      ctx.logger?.debug({ err: String(error), hoster }, "hoster resolve failed");
      return undefined;
    }
  });
  // Never cache a failure: a transient login timeout or debrid hiccup would otherwise poison
  // this link for the whole 20-minute cache window.
  if (!result) resolveCache.delete(cacheId);
  return result;
}

const LINK_RE =
  /(?:https?:)?\/\/(?:[a-z0-9-]+\.)*(?:filejoker\.(?:net|com)|k2s\.cc|keep2share\.cc|tezfiles\.com|gofile\.io|pixeldrain\.(?:com|net)|pixeldra\.in|bunkr\.(?:si|cr|sk|fi|ws|ru|media|site|red|black|ac|is|to|ph)|turbo\.(?:cr|sh)|porndd\.com|streamtape\.(?:com|net|to|xyz|cloud)|(?:dood|doodstream|ds2play)\.[a-z]+|(?:mixdrop|mdb)\.(?:co|to|ch|sx|bz|ce)|voe\.(?:sx|re|bz|st)|rapidgator\.net|rg\.to|nitroflare\.com|nitro\.download|ddownload\.com|ddl\.to|1fichier\.com|katfile\.(?:com|cloud)|turbobit\.(?:net|cc)|mediafire\.com)(?:\/[^"'\s<>\\]*)?/gi;

const EXTRA_LINK_RE = new RegExp(
  `(?:https?:)?\\/\\/(?:[a-z0-9-]+\\.)*(?:${EXTRA_HOSTS.flatMap((host) => host.domains)
    .map((domain) => domain.replace(/\./g, "\\."))
    .join("|")})(?:\\/[^"'\\s<>\\\\]*)?`,
  "gi",
);

export interface HosterLink {
  url: string;
  hoster: HosterId;
}

/** Extract every file-hoster link from text/HTML, de-duplicated and clean. */
export function extractHosterLinks(text: string): HosterLink[] {
  const out: HosterLink[] = [];
  const seen = new Set<string>();
  const collect = (match: RegExpMatchArray): void => {
    let value = match[0]
      .replace(/&amp;/g, "&")
      .replace(/\\\//g, "/")
      .replace(/[),.;]+$/, "");
    if (value.startsWith("//")) value = `https:${value}`;
    if (!/^https?:\/\//i.test(value)) return;
    const clean = value.split(/["'<>\s]/)[0];
    if (!clean || seen.has(clean)) return;
    const hoster = hosterIdForUrl(clean);
    if (!hoster) return;
    seen.add(clean);
    out.push({ url: clean, hoster });
  };
  for (const match of text.matchAll(LINK_RE)) collect(match);
  for (const match of text.matchAll(EXTRA_LINK_RE)) collect(match);
  return out;
}

export function hosterFilename(url: string, fallback: string): string {
  try {
    const name = basenameOf(new URL(url).pathname);
    return name || fallback;
  } catch {
    return fallback;
  }
}
