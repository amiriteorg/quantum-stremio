import type { Config } from "../core/types.js";
import { apibaySource } from "./torrent/apibay.js";
import { bitsearchSource } from "./torrent/bitsearch.js";
import { archiveSource } from "./torrent/archive.js";
import { eztvSource } from "./torrent/eztv.js";
import { knabenSource } from "./torrent/knaben.js";
import { nyaaSource } from "./torrent/nyaa.js";
import { torrentsCsvSource } from "./torrent/torrentscsv.js";
import { createTorznabSource } from "./torrent/torznab.js";
import { ytsSource } from "./torrent/yts.js";
import { createNewznabSource, createProwlarrSource } from "./nzb/newznab.js";
import { createFansdbProvider, createStashdbProvider } from "./adult/stashdb.js";
import { createTpdbProvider } from "./adult/tpdb.js";
import { createWebAdultProvider } from "./adult/web.js";
import { fileSources } from "./files/index.js";
import { indexSource } from "./files/index-source.js";
import { easynewsSource } from "./easynews.js";
import { createQntmCoreSource, qntmCoreUrl } from "./own-index.js";
import type { AdultProvider, Source } from "./types.js";

// Only these built-in, credential-free sources can share pre-ranking results.
const publicTorrents = new Map<Source, keyof Config["torrent"]>([
  [apibaySource, "apibay"],
  [knabenSource, "knaben"],
  [bitsearchSource, "bitsearch"],
  [ytsSource, "yts"],
  [eztvSource, "eztv"],
  [torrentsCsvSource, "torrentscsv"],
  [nyaaSource, "nyaa"],
]);

export function isPublicTorrentSource(source: Source): boolean {
  return publicTorrents.has(source);
}

/** All torrent/NZB/web sources enabled for this config. */
export function buildSources(config: Config): Source[] {
  const sources: Source[] = [];
  for (const [source, toggle] of publicTorrents) {
    if (config.torrent?.[toggle] !== false) sources.push(source);
  }
  sources.push(archiveSource);
  for (const indexer of config.torznab ?? []) {
    sources.push(createTorznabSource(indexer));
  }
  // NZB results are only playable through a Usenet-capable debrid account (TorBox or Offcloud).
  // Without one, do not spend a request and timeout budget querying Newznab aggregators such as
  // nzb.life just to drop every result later.
  const usenetDebrid = Boolean(config.debrid?.torbox || config.debrid?.offcloud);
  if (usenetDebrid) {
    for (const indexer of config.newznab ?? []) {
      sources.push(createNewznabSource(indexer));
    }
  }
  if (config.prowlarr) sources.push(createProwlarrSource(config.prowlarr));
  if (config.easynews) sources.push(easynewsSource);
  sources.push(...fileSources(config));
  // Mainstream file-host releases from the local index (only with a debrid account).
  sources.push(indexSource);
  // Optional self-hosted own index (qntm-core) configured by the operator; off by default.
  const coreUrl = qntmCoreUrl();
  if (coreUrl) sources.push(createQntmCoreSource(coreUrl));
  return sources;
}

/** Adult metadata providers, in display priority order. */
export function buildAdultProviders(config: Config): AdultProvider[] {
  const providers: AdultProvider[] = [];
  // Keys come only from the resolved config: the user's own, or the operator's when
  // SHARE_SERVER_KEYS merged them in (ADR 0002). A StashDB key is only ever sent to the URL
  // configured alongside it, never to a URL from somewhere else.
  const tpdbKey = config.adult?.tpdb;
  const stash = config.adult?.stashdb;
  const fansdbKey = config.adult?.fansdb;
  if (tpdbKey) providers.push(createTpdbProvider(tpdbKey));
  if (stash?.key) providers.push(createStashdbProvider(stash.key, stash.url));
  if (fansdbKey) providers.push(createFansdbProvider(fansdbKey));
  providers.push(createWebAdultProvider());
  return providers.filter((provider) => provider.enabled(config));
}

export function metadataProviders(config: Config): AdultProvider[] {
  return buildAdultProviders(config).filter((provider) => provider.id !== "web");
}
