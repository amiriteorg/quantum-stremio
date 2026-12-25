import { listKey } from "../meta/lists.js";
import { adultEnabled, fileCatalogsEnabled } from "../core/config.js";
import type { Config, Manifest } from "../core/types.js";
import { VERSION } from "../version.js";

export const ADDON_ID = "community.quantum";

const MOVIE_GENRES = [
  "Action",
  "Adventure",
  "Animation",
  "Comedy",
  "Crime",
  "Documentary",
  "Drama",
  "Family",
  "Fantasy",
  "History",
  "Horror",
  "Music",
  "Mystery",
  "Romance",
  "Sci-Fi",
  "Sport",
  "Thriller",
  "War",
  "Western",
];

const SERIES_GENRES = [
  "Action",
  "Adventure",
  "Animation",
  "Comedy",
  "Crime",
  "Documentary",
  "Drama",
  "Family",
  "Fantasy",
  "History",
  "Horror",
  "Mystery",
  "Romance",
  "Sci-Fi",
  "Sport",
  "Thriller",
  "War",
  "Western",
];

const ANIME_GENRES = [
  "Action",
  "Adventure",
  "Comedy",
  "Drama",
  "Ecchi",
  "Fantasy",
  "Horror",
  "Mahou Shoujo",
  "Mecha",
  "Music",
  "Mystery",
  "Psychological",
  "Romance",
  "Sci-Fi",
  "Slice of Life",
  "Sports",
  "Supernatural",
  "Thriller",
];

const ADULT_GENRES = [
  "Trending",
  "Amateur",
  "Anal",
  "Asian",
  "BBW",
  "BDSM",
  "Big Tits",
  "Big Ass",
  "Blonde",
  "Brunette",
  "Compilation",
  "Cosplay",
  "Creampie",
  "Casting",
  "Deepthroat",
  "Ebony",
  "Fetish",
  "Feet",
  "Gangbang",
  "Hairy",
  "Handjob",
  "Homemade",
  "Interracial",
  "Latina",
  "Lesbian",
  "Lingerie",
  "Massage",
  "MILF",
  "Natural",
  "Office",
  "Outdoor",
  "Petite",
  "POV",
  "Public",
  "Redhead",
  "Romantic",
  "Solo",
  "Softcore",
  "Squirt",
  "Stockings",
  "Teen",
  "Tender",
  "Threesome",
  "Vintage",
  "Vlog",
  "Behind the Scenes",
  "VR",
  "Webcam",
  "Hentai",
  "OnlyFans",
  "Fansly",
  "FanCentro",
  "LoyalFans",
  "ManyVids",
  "Clips4Sale",
  "AVN Stars",
  "Chaturbate",
  "Stripchat",
  "CamSoda",
  "MyFreeCams",
  "LiveJasmin",
  "SexLikeReal",
  "Brazzers",
  "Reality Kings",
  "Blacked",
  "Tushy",
  "Vixen",
  "TeamSkeet",
  "Mofos",
  "Bang Bros",
];

/** Studio picker for the Adult studios catalog (matched against index release names). */
const ADULT_STUDIOS = [
  "Brazzers",
  "Reality Kings",
  "Naughty America",
  "Bang Bros",
  "Team Skeet",
  "Blacked",
  "Tushy",
  "Vixen",
  "Evil Angel",
  "Digital Playground",
  "Pure Taboo",
  "Adult Time",
  "Mofos",
  "Nubiles",
  "OnlyFans",
  "Fansly",
  "FanCentro",
  "ManyVids",
  "LoyalFans",
  "JustForFans",
  "Clips4Sale",
  "AVN Stars",
  "Chaturbate",
  "Stripchat",
  "CamSoda",
  "MyFreeCams",
  "LiveJasmin",
  "SexLikeReal",
  "MetArt",
  "Hegre",
  "Sex Art",
  "Wow Girls",
  "LetsDoeIt",
  "Dorcel",
  "Sweet Sinner",
  "Wicked",
  "Penthouse",
  "Hustler",
  "Jules Jordan",
  "Bellesa",
  "Deeper",
  "Slayed",
  "MILFY",
  "Family Strokes",
  "Passion HD",
  "Private",
];

/** Tag/category picker for the Adult tags catalog. */
const ADULT_TAGS = [
  "Amateur",
  "Anal",
  "Asian",
  "BBW",
  "BDSM",
  "Big Tits",
  "Big Ass",
  "Blonde",
  "Brunette",
  "Casting",
  "Compilation",
  "Cosplay",
  "Creampie",
  "Deepthroat",
  "Ebony",
  "Feet",
  "Fetish",
  "Gangbang",
  "Hairy",
  "Handjob",
  "Homemade",
  "Interracial",
  "Latina",
  "Lesbian",
  "Lingerie",
  "Massage",
  "MILF",
  "Natural",
  "Office",
  "Outdoor",
  "Petite",
  "POV",
  "Public",
  "Redhead",
  "Romantic",
  "Softcore",
  "Solo",
  "Squirt",
  "Stockings",
  "Teen",
  "Tender",
  "Threesome",
  "Vintage",
  "Vlog",
  "VR",
  "Webcam",
  "Behind the Scenes",
  "Passionate",
  "Intimate",
];

const ADULT_FILE_GENRES = [
  "4K",
  "1080p",
  "720p",
  "FileJoker",
  "K2S",
  "TezFiles",
  "Rapidgator",
  "Nitroflare",
  "DDownload",
  "Mega",
  "MediaFire",
  "FileFactory",
  "OnlyFans",
  "Megathreads",
  "Amateur",
  "Anal",
  "Behind the Scenes",
  "Big Tits",
  "Brazzers",
  "Casting",
  "Creampie",
  "Ebony",
  "Fetish",
  "Gangbang",
  "Latina",
  "Lesbian",
  "MILF",
  "POV",
  "Solo",
  "Tender",
  "Threesome",
  "Vlog",
];

const FILE_GENRES = [
  "4K",
  "1080p",
  "720p",
  "TV",
  "Films",
  "FileJoker",
  "K2S",
  "TezFiles",
  "Rapidgator",
  "Nitroflare",
  "DDownload",
  "FileFactory",
  "Mega",
  "MediaFire",
  "1Fichier",
  "GoFile",
  "Bunkr",
  "Turbo.cr",
  "OnlyFans",
  "Megathreads",
  "Fetish",
];

/** "user/my-list-slug" -> "My list slug". */
function listTitle(ref: string): string {
  const slug = ref.split("/").pop() ?? ref;
  const words = slug.replace(/[-_.]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : ref;
}

export function buildManifest(
  baseUrl: string,
  config: Config,
  name?: string,
  opts: { ownDebrid?: boolean } = {},
): Manifest {
  const logo = `${baseUrl}/assets/icon-256.png`;
  const adult = adultEnabled(config);
  const files = fileCatalogsEnabled(config);
  // Other adult addons use catalog types like `Porn` (TPB Porn) instead of `movie`; accept those
  // too when adult catalogs are opted in so sources are asked for items opened from their rows.
  const adultTypes = adult ? ["Porn", "porn", "adult", "Adult", "xxx"] : [];
  const mediaTypes = ["movie", "series", ...adultTypes];
  const catalogs: Manifest["catalogs"] = [
    {
      type: "movie",
      id: "quantum-movies",
      name: "Quantum · Search movies",
      extra: [{ name: "search", isRequired: true }, { name: "skip" }],
    },
    {
      type: "series",
      id: "quantum-series",
      name: "Quantum · Search series",
      extra: [{ name: "search", isRequired: true }, { name: "skip" }],
    },
    {
      type: "movie",
      id: "quantum-movies-discover",
      name: "Quantum · Movies",
      extra: [{ name: "genre", options: MOVIE_GENRES }, { name: "skip" }],
      genres: MOVIE_GENRES,
    },
    {
      type: "series",
      id: "quantum-series-discover",
      name: "Quantum · Series",
      extra: [{ name: "genre", options: SERIES_GENRES }, { name: "skip" }],
      genres: SERIES_GENRES,
    },
    {
      type: "movie",
      id: "quantum-movies-rating",
      name: "Quantum · Top rated",
      extra: [{ name: "genre", options: MOVIE_GENRES }, { name: "skip" }],
      genres: MOVIE_GENRES,
    },
    {
      type: "series",
      id: "quantum-series-rating",
      name: "Quantum · Top rated series",
      extra: [{ name: "genre", options: SERIES_GENRES }, { name: "skip" }],
      genres: SERIES_GENRES,
    },
    {
      type: "series",
      id: "quantum-anime",
      name: "Quantum · Anime",
      extra: [{ name: "search", isRequired: true }, { name: "skip" }],
      genres: ANIME_GENRES,
    },
    {
      type: "series",
      id: "quantum-anime-trending",
      name: "Quantum · Anime trending",
      extra: [{ name: "skip" }],
      genres: ANIME_GENRES,
    },
    {
      type: "series",
      id: "quantum-anime-season",
      name: "Quantum · This season",
      extra: [{ name: "skip" }],
      genres: ANIME_GENRES,
    },
    {
      type: "movie",
      id: "quantum-anime-movies",
      name: "Quantum · Anime films",
      extra: [{ name: "search" }, { name: "skip" }],
      genres: ANIME_GENRES,
    },
    {
      type: "movie",
      id: "quantum-archive",
      name: "Quantum · Public domain",
      extra: [{ name: "search", isRequired: true }, { name: "skip" }],
    },
    {
      type: "movie",
      id: "quantum-torrents",
      name: "Quantum · Torrent & NZB search",
      extra: [{ name: "search", isRequired: true }, { name: "skip" }],
    },
  ];

  // "Your debrid library": opt-in, and only with the user's own debrid key.
  const ownDebrid = opts.ownDebrid ?? Object.keys(config.debrid).length > 0;
  if (config.library && ownDebrid) {
    for (const type of ["movie", "series"] as const) {
      catalogs.push({ type, id: "quantum-library", name: "Your debrid library", extra: [{ name: "skip" }] });
    }
  }

  // Trakt / MDBList lists, one row per type. Lists without a key are left out.
  (config.lists ?? []).forEach((list, index) => {
    if (!listKey(config, list.source)) return;
    const name = list.name || listTitle(list.id);
    for (const type of ["movie", "series"] as const) {
      catalogs.push({ type, id: `quantum-list-${index}`, name, extra: [{ name: "skip" }] });
    }
  });

  if (adult) {
    catalogs.push(
      {
        type: "movie",
        id: "quantum-adult",
        name: "Quantum · Adult",
        extra: [{ name: "search", isRequired: true }, { name: "genre", options: ADULT_GENRES }, { name: "skip" }],
        genres: ADULT_GENRES,
      },
      {
        type: "movie",
        id: "quantum-adult-recent",
        name: "Quantum · Adult new",
        extra: [{ name: "genre", options: ADULT_GENRES }, { name: "skip" }],
        genres: ADULT_GENRES,
      },
      {
        type: "movie",
        id: "quantum-adult-torrents",
        name: "Quantum · Adult torrents & NZB",
        extra: [{ name: "search", isRequired: true }, { name: "skip" }],
      },
      {
        type: "movie",
        id: "quantum-adult-vlogs",
        name: "Quantum · Vlogs & BTS",
        extra: [{ name: "genre", options: ["Trending", "Vlog", "Behind the Scenes", "Tender"] }, { name: "skip" }],
        genres: ["Trending", "Vlog", "Behind the Scenes", "Tender"],
      },
      {
        type: "movie",
        id: "quantum-adult-tube",
        name: "Quantum · Tube",
        extra: [{ name: "skip" }],
      },
      ...(files
        ? [
            {
              type: "movie" as const,
              id: "quantum-adult-files",
              name: "Quantum · Adult files",
              extra: [{ name: "genre", options: ADULT_FILE_GENRES }, { name: "skip" }],
              genres: ADULT_FILE_GENRES,
            },
            {
              type: "movie" as const,
              id: "quantum-adult-studios",
              name: "Quantum · Studios",
              extra: [{ name: "genre", options: ADULT_STUDIOS }, { name: "skip" }],
              genres: ADULT_STUDIOS,
            },
            {
              type: "movie" as const,
              id: "quantum-adult-tags",
              name: "Quantum · Tags",
              extra: [{ name: "genre", options: ADULT_TAGS }, { name: "skip" }],
              genres: ADULT_TAGS,
            },
          ]
        : []),
    );
  }

  if (files) {
    catalogs.push(
      {
        type: "movie",
        id: "quantum-files",
        name: "Quantum · File search",
        extra: [{ name: "search", isRequired: true }, { name: "genre", options: FILE_GENRES }, { name: "skip" }],
        genres: FILE_GENRES,
      },
      {
        type: "movie",
        id: "quantum-files-recent",
        name: "Quantum · New files",
        extra: [{ name: "genre", options: FILE_GENRES }, { name: "skip" }],
        genres: FILE_GENRES,
      },
    );
  }

  // The visitor's own Nextcloud/WebDAV folder as a browsable row in Discover.
  if (config.files?.webdav) {
    catalogs.push({
      type: "movie",
      id: "quantum-webdav",
      name: `Quantum · ${config.files.webdav.name?.trim() || "My cloud"}`,
      extra: [{ name: "skip" }],
    });
  }

  return {
    id: ADDON_ID,
    version: VERSION,
    name: name?.trim() || "Quantum",
    description:
      "Quantum — every source you already use, in one Stremio addon: torrents, Usenet, anime, " +
      "public-domain film and your own file feeds, resolved through the debrid accounts you pay for. " +
      "Relevance-ranked, deduplicated, cached-first.",
    logo,
    background: `${baseUrl}/assets/background.svg`,
    types: mediaTypes,
    resources: [
      {
        name: "catalog",
        types: ["movie", "series"],
      },
      {
        // Metadata for items opened from other addons' catalogs too (TMDB/Tarboosh/custom ids).
        name: "meta",
        types: mediaTypes,
      },
      {
        // Stream requests can carry another addon's catalog id; handleStream resolves it to a
        // title/IMDb/TMDB id before searching, so every installed catalog can use Quantum sources.
        name: "stream",
        types: mediaTypes,
      },
      ...(config.subtitles === false
        ? []
        : [
            {
              name: "subtitles",
              types: ["movie", "series"],
              idPrefixes: ["tt"],
            },
          ]),
    ],
    catalogs,
    behaviorHints: {
      // Stremio opens <addon base>/configure, i.e. /<cfg>/configure, which reloads these settings.
      configurable: true,
      ...(adult ? { adult: true } : {}),
    },
  };
}
