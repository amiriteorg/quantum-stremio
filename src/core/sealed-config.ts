import { open, seal } from "./tokens.js";
import type { Config } from "./types.js";

/**
 * Encrypted addon links (ADR 0003).
 *
 * A plain link carries the config as base64url JSON, so anyone who sees the link can read the
 * debrid keys in it. A sealed link carries the same document encrypted with the server's
 * AES-256-GCM secret (the one play tokens use). Sealed segments always contain a "." and base64url
 * never does, so both kinds are told apart without a flag and old links keep working.
 *
 * Opening a sealed link's Configure page shows the settings with every secret replaced by
 * SECRET_MASK. When the visitor saves, masked values are restored from the original sealed link —
 * but only into the same place, next to the same URL or user name — so holding a link lets you
 * change its settings without ever reading its keys.
 */

export const SECRET_MASK = "__quantum_saved__";

const KIND = "cfg";

const SECRET_NAMES = new Set(["key", "password", "apiKey", "pin", "token", "cookie", "smgCookie"]);
const IDENTITY_FIELDS = ["url", "username", "user"] as const;

export function isSealedSegment(segment: string): boolean {
  return segment.includes(".");
}

export function sealConfig(config: Config): string {
  return seal({ k: KIND, c: config });
}

/** The raw config document inside a sealed segment; throws if it is not one of ours. */
export function openSealedConfig(segment: string): unknown {
  const payload = open<{ k?: string; c?: unknown }>(segment);
  if (payload?.k !== KIND || !payload.c || typeof payload.c !== "object") throw new Error("Not a config token");
  return payload.c;
}

function isSecretPath(path: readonly string[]): boolean {
  const last = path[path.length - 1] ?? "";
  if (path.length === 2 && path[0] === "debrid") return true;
  if (path.length === 2 && path[0] === "listKeys") return true;
  if (path.length === 2 && path[0] === "adult" && last === "tpdb") return true;
  return SECRET_NAMES.has(last);
}

type Json = unknown;

function isObject(value: Json): value is Record<string, Json> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Query parameters that carry credentials in indexer, tracker and feed addresses. */
const SECRET_PARAM =
  /^(?:passkey|apikey|api_key|api-key|apitoken|api_token|access_key|accesskey|key|token|access_token|auth|authkey|secret|password|pass|pwd|sig|signature|rsskey|uid|torrent_pass|torrentpass)$/i;

/** A path segment that is really a credential (tracker RSS URLs such as `/rss/<32-char passkey>`). */
const SECRET_SEGMENT = /^(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{20,}$/;

/**
 * An address with its credentials masked: the password in `user:pass@host` and secret-looking
 * query parameters (`passkey`, `apikey`, `token`…). Addresses without any come back unchanged.
 */
export function maskUrlSecrets(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  let changed = false;
  if (url.password) {
    url.password = SECRET_MASK;
    changed = true;
  } else if (url.username) {
    // A lone user name in an address is usually a token.
    url.username = SECRET_MASK;
    changed = true;
  }
  for (const key of [...url.searchParams.keys()]) {
    if (SECRET_PARAM.test(key) && url.searchParams.get(key) !== SECRET_MASK) {
      url.searchParams.set(key, SECRET_MASK);
      changed = true;
    }
  }
  const segments = url.pathname.split("/");
  const masked = segments.map((segment) => (SECRET_SEGMENT.test(segment) ? SECRET_MASK : segment));
  if (masked.some((segment, i) => segment !== segments[i])) {
    url.pathname = masked.join("/");
    changed = true;
  }
  return changed ? url.toString() : raw;
}

/** An edited address that still contains masked parts: drop them rather than send placeholders. */
function stripMaskedUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw.split(SECRET_MASK).join("");
  }
  if (url.password === SECRET_MASK) url.password = "";
  if (url.username === SECRET_MASK) url.username = "";
  url.pathname = url.pathname
    .split("/")
    .filter((segment) => segment !== SECRET_MASK)
    .join("/");
  for (const [key, value] of [...url.searchParams.entries()]) {
    if (value === SECRET_MASK) url.searchParams.delete(key);
  }
  return url.toString();
}

/**
 * The submitted address is the original one exactly as it was shown (masked). Accepting the
 * unmasked original too would let someone holding a link confirm guesses at a masked value.
 */
function sameUrl(submitted: Json, original: Json): boolean {
  return typeof submitted === "string" && typeof original === "string" && submitted === maskUrlSecrets(original);
}

/** A copy of the config with every credential replaced by SECRET_MASK. */
export function maskSecrets<T>(config: T): T {
  const walk = (node: Json, path: string[]): Json => {
    if (Array.isArray(node)) return node.map((item, i) => walk(item, [...path, String(i)]));
    if (isObject(node)) {
      const out: Record<string, Json> = {};
      for (const [key, value] of Object.entries(node)) {
        out[key] =
          typeof value === "string" && value && isSecretPath([...path, key])
            ? SECRET_MASK
            : key === "url" && typeof value === "string"
              ? maskUrlSecrets(value)
              : walk(value, [...path, key]);
      }
      return out;
    }
    return node;
  };
  return walk(config, []) as T;
}

/**
 * Put back masked secrets from `base`. Array items are matched by `url` when they have one, and a
 * secret is only restored when the object's other plain values (URL, user name) still match the
 * original — so a masked key cannot be pointed at a different server. Anything that cannot be
 * restored is dropped.
 */
export function restoreSecrets(input: Json, base: Json): Json {
  const walk = (node: Json, original: Json, path: string[]): Json => {
    if (Array.isArray(node)) {
      const originals = Array.isArray(original) ? original : [];
      return node.map((item, i) => {
        const match =
          isObject(item) && typeof item.url === "string"
            ? originals.find((candidate) => isObject(candidate) && sameUrl(item.url, candidate.url))
            : originals[i];
        return walk(item, match, [...path, String(i)]);
      });
    }
    if (!isObject(node)) return node === SECRET_MASK ? undefined : node;
    const source = isObject(original) ? original : undefined;
    // Where a secret is sent is decided by its URL or user name: those must be unchanged.
    const siblingsMatch =
      source !== undefined &&
      IDENTITY_FIELDS.every(
        (field) =>
          node[field] === undefined ||
          (field === "url" ? sameUrl(node[field], source[field]) : node[field] === source[field]),
      );
    const out: Record<string, Json> = {};
    for (const [key, value] of Object.entries(node)) {
      if (key === "url" && typeof value === "string" && value.includes(SECRET_MASK)) {
        // Unchanged address: put the real one back. Edited: drop the masked parts.
        out[key] = siblingsMatch && typeof source?.url === "string" ? source.url : stripMaskedUrl(value);
        continue;
      }
      if (value === SECRET_MASK) {
        const before = source?.[key];
        if (siblingsMatch && isSecretPath([...path, key]) && typeof before === "string" && before !== SECRET_MASK)
          out[key] = before;
        continue;
      }
      out[key] = walk(value, source?.[key], [...path, key]);
    }
    return out;
  };
  return walk(input, base, []);
}
